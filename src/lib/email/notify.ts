/**
 * The one place incident creation touches email.
 *
 * Everything here is fire-and-forget by design. `notifyHighSeverity` returns
 * void and swallows every failure, so the call site — which is inside incident
 * creation — cannot be made slower, cannot be made to throw, and cannot be made
 * to wait on a mail server. An incident being logged must never depend on an
 * email being sent.
 *
 * That means a caller gets no delivery confirmation. That is the right trade
 * for an alert: the incident is the record, the email is a courtesy.
 */
import type { Incident } from "@/lib/types";
import { logOutcome, sendEmail } from "./client";
import { highSeverityAlert } from "./templates";

/**
 * Sends an alert if this incident is high severity. Returns immediately; the
 * send continues in the background.
 */
export function notifyHighSeverity(incident: Incident): void {
  if (incident.severity !== "high") return;

  // No await, and a catch on the promise itself: an unhandled rejection here
  // would be an unhandled rejection inside a request handler.
  void sendEmail(highSeverityAlert(incident))
    .then((outcome) => logOutcome(`high-severity ${incident.id}`, outcome))
    .catch((err) => {
      console.error(
        `[email] high-severity ${incident.id}: unexpected failure — ${(err as Error).message}`
      );
    });
}

/**
 * The awaited variant, for tests and for the manual "email me this" path where
 * the caller genuinely wants to report the outcome back to the operator.
 */
export async function notifyHighSeverityAndWait(incident: Incident) {
  if (incident.severity !== "high") {
    return { ok: false as const, skipped: true as const, reason: "not high severity" };
  }
  const outcome = await sendEmail(highSeverityAlert(incident));
  logOutcome(`high-severity ${incident.id}`, outcome);
  return outcome;
}
