import { NextResponse } from "next/server";
import { emailConfig, logOutcome, sendEmail } from "@/lib/email/client";
import { situationReportEmail } from "@/lib/email/templates";
import type { SitrepStats } from "@/lib/agent/capabilities";
import type { SituationReport } from "@/lib/agent/schemas";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Whether email is configured, so the UI can label the button honestly rather
 * than offering an action that will silently do nothing. Only ever reports
 * which variables are missing — never the key, and never the address.
 */
export async function GET() {
  const config = emailConfig();
  return NextResponse.json({
    configured: config.configured,
    missing: config.missing,
    // Enough to confirm the right inbox without printing it in full.
    to_hint: config.to ? maskAddress(config.to) : null,
  });
}

function maskAddress(address: string): string {
  const [user, domain] = address.split("@");
  if (!domain) return "configured";
  const head = user.slice(0, 2);
  return `${head}${"*".repeat(Math.max(1, user.length - 2))}@${domain}`;
}

/**
 * Emails an already-generated situation report.
 *
 * The report is passed in rather than regenerated: the operator is asking to
 * send *the report on their screen*, and regenerating would cost another model
 * call and could produce different words from the ones they just read.
 */
export async function POST(request: Request) {
  let body: { action?: string; report?: SituationReport; stats?: SitrepStats };

  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (body.action !== "sitrep") {
    return NextResponse.json(
      { error: 'action must be "sitrep".' },
      { status: 400 }
    );
  }
  if (!body.report || !body.stats) {
    return NextResponse.json(
      { error: "Generate the situation report first, then send it." },
      { status: 400 }
    );
  }

  const outcome = await sendEmail(situationReportEmail(body.report, body.stats));
  logOutcome("situation report", outcome);

  if (outcome.ok) {
    return NextResponse.json({ sent: true, id: outcome.id });
  }

  // Not configured is a 200 with `sent: false`: the request was valid and the
  // server is working, email simply is not set up. Only a real send failure is
  // an error, and even that must not read as though the report was lost.
  if (outcome.skipped) {
    return NextResponse.json({ sent: false, skipped: true, reason: outcome.reason });
  }

  return NextResponse.json(
    { sent: false, error: `The email could not be sent: ${outcome.error}` },
    { status: 502 }
  );
}
