/**
 * Minimal Resend client.
 *
 * Deliberately plain `fetch` against Resend's REST API rather than their SDK:
 * one POST with a bearer token needs no dependency, and every package added to
 * this project is another thing that has to resolve correctly on Vercel's Node
 * runtime.
 *
 * The contract every caller relies on: **this never throws**. Email is a side
 * effect of filing an incident, not part of it, so a missing key, a network
 * failure or a 4xx from Resend must all come back as a result object that the
 * caller can log and ignore. Nothing here is allowed to break incident
 * creation or report generation.
 */

/** Overridable so tests can point at a local stub instead of the real API. */
const API_BASE = process.env.RESEND_API_BASE ?? "https://api.resend.com";

/**
 * Resend allows this sender with no domain verification, but only delivers to
 * the address that owns the API key. A verified domain is needed to mail anyone
 * else — noted in .env.local.example.
 */
const DEFAULT_FROM = "Meridian City Ops <onboarding@resend.dev>";

/** Well under Vercel's function ceiling: a hung mail call must not eat the request. */
const TIMEOUT_MS = 8_000;

export type EmailOutcome =
  | { ok: true; id: string; skipped?: false }
  | { ok: false; skipped: true; reason: string }
  | { ok: false; skipped?: false; error: string; status?: number };

export interface EmailMessage {
  subject: string;
  /** Plain text body. Kept readable on its own — not a fallback for the HTML. */
  text: string;
  html?: string;
}

export interface EmailConfig {
  configured: boolean;
  to: string | null;
  from: string;
  /** Which piece is missing, for the UI to say so precisely. */
  missing: string[];
}

export function emailConfig(): EmailConfig {
  const missing: string[] = [];
  if (!process.env.RESEND_API_KEY) missing.push("RESEND_API_KEY");
  if (!process.env.EMAIL_NOTIFY_TO) missing.push("EMAIL_NOTIFY_TO");

  return {
    configured: missing.length === 0,
    to: process.env.EMAIL_NOTIFY_TO ?? null,
    from: process.env.EMAIL_FROM ?? DEFAULT_FROM,
    missing,
  };
}

export async function sendEmail(message: EmailMessage): Promise<EmailOutcome> {
  const config = emailConfig();

  // Not configured is a skip, not an error: running this project without email
  // set up is a supported state, and it should say so quietly rather than
  // logging a failure on every high-severity incident.
  if (!config.configured || !config.to) {
    return {
      ok: false,
      skipped: true,
      reason: `email not configured (missing ${config.missing.join(", ")})`,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(`${API_BASE}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: config.from,
        to: [config.to],
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
      }),
      signal: controller.signal,
    });

    const raw = await response.text();

    if (!response.ok) {
      // Resend returns a JSON error body; fall back to the raw text if it is
      // something else entirely, such as a gateway HTML page.
      let detail = raw.slice(0, 300);
      try {
        const parsed = JSON.parse(raw) as { message?: string; name?: string };
        detail = parsed.message ?? parsed.name ?? detail;
      } catch {
        /* keep the raw text */
      }
      return { ok: false, error: detail, status: response.status };
    }

    const body = JSON.parse(raw) as { id?: string };
    return { ok: true, id: body.id ?? "(no id returned)" };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error:
        (err as Error)?.name === "AbortError"
          ? `timed out after ${TIMEOUT_MS}ms`
          : error,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** One-line log of an outcome, so every caller reports failures the same way. */
export function logOutcome(context: string, outcome: EmailOutcome): void {
  if (outcome.ok) {
    console.log(`[email] ${context}: sent (${outcome.id})`);
  } else if (outcome.skipped) {
    console.log(`[email] ${context}: skipped — ${outcome.reason}`);
  } else {
    console.error(
      `[email] ${context}: FAILED${outcome.status ? ` (${outcome.status})` : ""} — ${outcome.error}`
    );
  }
}
