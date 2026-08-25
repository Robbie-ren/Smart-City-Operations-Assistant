/**
 * Email bodies.
 *
 * Both templates are written plain-text first and the HTML is a light wrapper
 * around the same facts. An operations alert is read on a phone, often badly,
 * and the useful version is the one that survives being rendered as raw text.
 */
import type { Incident } from "@/lib/types";
import type { SitrepStats } from "@/lib/agent/capabilities";
import type { SituationReport } from "@/lib/agent/schemas";
import type { EmailMessage } from "./client";

const titleCase = (value: string): string =>
  value
    .replace(/_/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());

/** Escapes text going into the HTML body. Descriptions are free text from a form. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const SHELL_OPEN = `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:15px;line-height:1.6;color:#1a1a1a;max-width:620px">`;
const SHELL_CLOSE = `</div>`;

const FOOTER_TEXT =
  "Meridian City Operations Assistant — simulated city data, sent by an automated demo. Do not act on this.";

const FOOTER_HTML = `<p style="margin-top:24px;padding-top:12px;border-top:1px solid #ddd;color:#777;font-size:12px">${FOOTER_TEXT}</p>`;

// ---------------------------------------------------------------------------
// Trigger 1: a new high-severity incident
// ---------------------------------------------------------------------------

const SOURCE_LABEL: Record<string, string> = {
  operator_report: "operator console",
  citizen_report: "citizen report",
};

export function highSeverityAlert(incident: Incident): EmailMessage {
  const type = titleCase(incident.type);
  const reportedAt = new Date(incident.timestamp).toUTCString();
  const source = incident.source ? SOURCE_LABEL[incident.source] ?? incident.source : "city systems";

  // The subject carries the whole alert: severity, what, where. An operator
  // scanning a phone lock screen should not have to open it to triage.
  const subject = `[High Severity Alert] ${type} in ${incident.location}`;

  const lines = [
    `A high-severity incident has been logged.`,
    ``,
    `Incident:  ${incident.id}`,
    `Type:      ${type}`,
    `Severity:  ${incident.severity}`,
    `Location:  ${incident.location}`,
    `Reported:  ${reportedAt}`,
    `Source:    ${source}`,
  ];

  if (incident.department) lines.push(`Department: ${incident.department}`);
  if (incident.has_photo) lines.push(`Photo:     attached to the incident in the dashboard`);

  lines.push(``, `Details:`, incident.description, ``, FOOTER_TEXT);

  const rows = [
    ["Incident", incident.id],
    ["Type", type],
    ["Severity", incident.severity],
    ["Location", incident.location],
    ["Reported", reportedAt],
    ["Source", source],
    ...(incident.department ? [["Department", incident.department]] : []),
  ];

  const html = [
    SHELL_OPEN,
    `<h2 style="margin:0 0 4px;font-size:19px;color:#b3261e">High severity: ${escapeHtml(type)} in ${escapeHtml(incident.location)}</h2>`,
    `<p style="margin:0 0 16px;color:#555">A high-severity incident has been logged.</p>`,
    `<table style="border-collapse:collapse;font-size:14px">`,
    rows
      .map(
        ([label, value]) =>
          `<tr><td style="padding:3px 16px 3px 0;color:#777">${label}</td><td style="padding:3px 0"><strong>${escapeHtml(String(value))}</strong></td></tr>`
      )
      .join(""),
    `</table>`,
    `<p style="margin:16px 0 0">${escapeHtml(incident.description)}</p>`,
    FOOTER_HTML,
    SHELL_CLOSE,
  ].join("");

  return { subject, text: lines.join("\n"), html };
}

// ---------------------------------------------------------------------------
// Trigger 2: the daily situation report
// ---------------------------------------------------------------------------

export function situationReportEmail(
  report: SituationReport,
  stats: SitrepStats
): EmailMessage {
  const stamp = new Date().toUTCString();
  const subject = `[Daily Situation Report] ${stats.active} active, ${stats.resolved} resolved — Meridian City`;

  const text = [
    `MERIDIAN CITY — DAILY SITUATION REPORT`,
    stamp,
    ``,
    report.headline,
    ``,
    `AT A GLANCE`,
    `  Active:   ${stats.active}`,
    `  Resolved: ${stats.resolved}`,
    `  Total:    ${stats.total}`,
    `  Severity: ${Object.entries(stats.by_severity)
      .map(([key, value]) => `${key} ${value}`)
      .join(", ")}`,
    ``,
    `ACTIVE`,
    report.active_summary,
    ``,
    `RESOLVED`,
    report.resolved_summary,
    ``,
    `RESPONSE TIMES`,
    report.response_time_commentary,
    ``,
    `RECURRING ISSUES`,
    ...report.recurring_issues.flatMap((issue) => [
      `  - ${issue.issue}`,
      `    Evidence:    ${issue.evidence}`,
      `    Recommended: ${issue.recommendation}`,
    ]),
    ``,
    `WATCH ITEMS`,
    ...report.watch_items.map((item) => `  - ${item}`),
    ``,
    FOOTER_TEXT,
  ].join("\n");

  const section = (heading: string, body: string) =>
    `<h3 style="margin:20px 0 4px;font-size:14px;text-transform:uppercase;letter-spacing:.05em;color:#777">${heading}</h3><p style="margin:0">${escapeHtml(body)}</p>`;

  const html = [
    SHELL_OPEN,
    `<h2 style="margin:0 0 2px;font-size:19px">Daily Situation Report</h2>`,
    `<p style="margin:0 0 16px;color:#777;font-size:13px">Meridian City · ${stamp}</p>`,
    `<p style="margin:0 0 16px;font-size:16px"><strong>${escapeHtml(report.headline)}</strong></p>`,
    `<table style="border-collapse:collapse;font-size:14px">`,
    [
      ["Active", stats.active],
      ["Resolved", stats.resolved],
      ["Total", stats.total],
    ]
      .map(
        ([label, value]) =>
          `<tr><td style="padding:3px 16px 3px 0;color:#777">${label}</td><td style="padding:3px 0"><strong>${value}</strong></td></tr>`
      )
      .join(""),
    `</table>`,
    section("Active", report.active_summary),
    section("Resolved", report.resolved_summary),
    section("Response times", report.response_time_commentary),
    `<h3 style="margin:20px 0 4px;font-size:14px;text-transform:uppercase;letter-spacing:.05em;color:#777">Recurring issues</h3>`,
    `<ul style="margin:0;padding-left:20px">`,
    report.recurring_issues
      .map(
        (issue) =>
          `<li style="margin-bottom:8px">${escapeHtml(issue.issue)}<br><span style="color:#555;font-size:13px">Evidence: ${escapeHtml(issue.evidence)}<br>Recommended: ${escapeHtml(issue.recommendation)}</span></li>`
      )
      .join(""),
    `</ul>`,
    `<h3 style="margin:20px 0 4px;font-size:14px;text-transform:uppercase;letter-spacing:.05em;color:#777">Watch items</h3>`,
    `<ul style="margin:0;padding-left:20px">`,
    report.watch_items.map((item) => `<li>${escapeHtml(item)}</li>`).join(""),
    `</ul>`,
    FOOTER_HTML,
    SHELL_CLOSE,
  ].join("");

  return { subject, text, html };
}
