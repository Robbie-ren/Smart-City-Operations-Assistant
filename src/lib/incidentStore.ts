/**
 * In-memory store for incidents filed through the operator report form.
 *
 * There is no database in this project, and the seed data is a bundled JSON
 * file that ships read-only (the filesystem is read-only on Vercel anyway). So
 * reported incidents live in process memory for the lifetime of the server and
 * are lost on restart. That is the honest scope of the demo: process and
 * discard, exactly as the image itself is handled.
 *
 * The one thing that matters architecturally is that what comes out of here is
 * an ordinary `Incident`. `getIncidents()` concatenates these with the seed
 * data, so the incident list, the map, priority ranking, cascade detection and
 * the agent's own `search_incidents` tool all pick them up with no special
 * casing anywhere downstream.
 */
import type { ImageAssessment, Incident, IncidentType, Severity } from "./types";

/**
 * Stored with an absolute report time, not a `minutes_ago` offset, because
 * unlike the seed data these are real events at a real moment — the offset is
 * derived at read time so a report ages naturally while the server runs.
 */
interface StoredReport {
  id: string;
  type: IncidentType;
  severity: Severity;
  location: string;
  description: string;
  reported_at_ms: number;
  photo?: string;
  photo_assessment?: ImageAssessment;
}

/**
 * Bounded so a long-running demo cannot grow without limit — each stored photo
 * is a base64 data URL held in memory. Oldest reports are dropped first.
 */
const MAX_REPORTS = 12;

interface StoreState {
  reports: StoredReport[];
  /** Seed ids run to INC-1038; reports start at 2001 so their origin is obvious. */
  nextId: number;
}

/**
 * The store hangs off globalThis rather than living in a module-level `const`.
 *
 * This is not defensive boilerplate — a plain module variable is measurably
 * wrong here. Next.js compiles server components and route handlers into
 * separate module graphs, so each layer gets its OWN copy of a module-level
 * binding. Filing a report through /api/report then reloading the page showed
 * exactly that: /api/city reported 39 incidents while the server-rendered page
 * still had 38, because the page render was reading a different empty array.
 * globalThis is per-process, so both layers now share one store.
 *
 * It does not survive a process restart, and on a serverless platform a second
 * instance starts with an empty store. Both are accepted limits of a demo with
 * no database.
 */
const globalRef = globalThis as typeof globalThis & {
  __smartCityReports?: StoreState;
};

const state: StoreState = (globalRef.__smartCityReports ??= {
  reports: [],
  nextId: 2001,
});

export interface NewReport {
  type: IncidentType;
  severity: Severity;
  location: string;
  description: string;
  photo?: string;
  photo_assessment?: ImageAssessment;
}

/**
 * Note what is NOT copied out: the photo and the raw assessment. An Incident
 * travels into model prompts via the `search_incidents` tool, so it carries a
 * `has_photo` flag and nothing heavier. `getReportDetail` serves the image to
 * the UI separately.
 */
function toIncident(report: StoredReport, now: number): Incident {
  const minutesAgo = Math.max(0, Math.floor((now - report.reported_at_ms) / 60_000));

  return {
    id: report.id,
    type: report.type,
    severity: report.severity,
    location: report.location,
    status: "active",
    description: report.description,
    // Seed clusters are authored by hand; a fresh report belongs to none until
    // cascade detection reasons about it, which it does from time and place.
    cluster: null,
    minutes_ago: minutesAgo,
    timestamp: new Date(report.reported_at_ms).toISOString(),
    resolved_at: null,
    response_minutes: null,
    source: "operator_report",
    has_photo: !!report.photo,
  };
}

export function addReportedIncident(
  input: NewReport,
  now: number = Date.now()
): Incident {
  const report: StoredReport = {
    id: `INC-${state.nextId++}`,
    type: input.type,
    severity: input.severity,
    location: input.location,
    description: input.description,
    reported_at_ms: now,
    photo: input.photo,
    photo_assessment: input.photo_assessment,
  };

  state.reports.push(report);
  while (state.reports.length > MAX_REPORTS) state.reports.shift();

  return toIncident(report, now);
}

/** Newest first, matching how the incident list reads. */
export function getReportedIncidents(now: number = Date.now()): Incident[] {
  return [...state.reports]
    .sort((a, b) => b.reported_at_ms - a.reported_at_ms)
    .map((report) => toIncident(report, now));
}

export function countReportedIncidents(): number {
  return state.reports.length;
}

/**
 * The parts held back from the Incident object: the photo and the vision
 * model's read of it. Fetched by the incident detail card on demand.
 */
export function getReportDetail(
  id: string
): { photo: string | null; assessment: ImageAssessment | null } | null {
  const needle = id.trim().toLowerCase();
  const report = state.reports.find((r) => r.id.toLowerCase() === needle);
  if (!report) return null;

  return {
    photo: report.photo ?? null,
    assessment: report.photo_assessment ?? null,
  };
}

/** Test-only: the store is process-global, so a test that files a report must clear it. */
export function resetReportedIncidents(): void {
  state.reports.length = 0;
  state.nextId = 2001;
}
