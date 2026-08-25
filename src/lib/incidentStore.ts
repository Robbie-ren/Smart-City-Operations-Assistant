/**
 * In-memory store for incidents filed through the operator report form.
 *
 * There is no database in this project, and the seed data is a bundled JSON
 * file that ships read-only. Reports filed at runtime are held here in memory
 * and mirrored to JSON files under `.data/` (see ./reportStorage), so they
 * survive a server restart during local development. Where the filesystem is
 * read-only — Vercel — the mirror silently fails and the store is memory-only
 * for the life of that instance.
 *
 * The one thing that matters architecturally is that what comes out of here is
 * an ordinary `Incident`. `getIncidents()` concatenates these with the seed
 * data, so the incident list, the map, priority ranking, cascade detection and
 * the agent's own `search_incidents` tool all pick them up with no special
 * casing anywhere downstream.
 */
import type {
  CitizenReport,
  ImageAssessment,
  Incident,
  IncidentType,
  Severity,
} from "./types";
import { loadPersisted, savePersisted, type PhotoMap } from "./reportStorage";
import { notifyHighSeverity } from "./email/notify";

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
  /** Who filed it: the operator console, or the public /report page. */
  origin: "operator_report" | "citizen_report";
  /** Owning department, from the static type lookup. Only citizen intake sets it. */
  department?: string;
  photo?: string;
  photo_assessment?: ImageAssessment;
}

/**
 * Bounded so a long-running demo cannot grow without limit — each stored photo
 * is a base64 data URL held in memory. Oldest reports are dropped first.
 */
const MAX_REPORTS = 12;

/**
 * A citizen complaint, held separately from the incidents themselves.
 *
 * It has to be separate: a complaint can attach to a *seeded* incident, and the
 * seed data is a bundled JSON file that cannot be written to. Keeping the link
 * on this side means any incident — seeded, operator-filed or citizen-created —
 * can accumulate complaints without the incident record being mutable.
 */
interface StoredCitizenReport {
  id: string;
  incident_id: string;
  reported_by: string;
  description: string;
  location_text: string | null;
  submitted_at_ms: number;
  merged: boolean;
  photo?: string;
  photo_assessment?: ImageAssessment;
}

interface StoreState {
  reports: StoredReport[];
  /** Seed ids run to INC-1038; reports start at 2001 so their origin is obvious. */
  nextId: number;
  citizenReports: StoredCitizenReport[];
  nextCitizenId: number;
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
  __smartCityHydrated?: boolean;
};

const state: StoreState = (globalRef.__smartCityReports ??= {
  reports: [],
  nextId: 2001,
  citizenReports: [],
  nextCitizenId: 1,
});

// A store created before citizen intake existed can survive a dev hot reload,
// since globalThis outlives the module. Fill in anything a stale shape lacks.
state.citizenReports ??= [];
state.nextCitizenId ??= 1;

/**
 * Hydrate from disk once per process.
 *
 * Guarded on globalThis rather than module scope for the same reason the store
 * is: server components and route handlers are separate module graphs, and
 * without the guard the second graph to load would re-read the file and could
 * clobber writes the first had already made.
 */
if (!globalRef.__smartCityHydrated) {
  globalRef.__smartCityHydrated = true;

  const { state: saved, photos } = loadPersisted<StoredReport, StoredCitizenReport>();
  if (saved) {
    // Photos live in their own file, so they are re-attached on the way in.
    state.reports = saved.reports.map((r) => ({ ...r, photo: photos[r.id] }));
    state.citizenReports = saved.citizenReports.map((r) => ({
      ...r,
      photo: photos[r.id],
    }));
    // Never reuse an id: continue from whatever the saved file reached, even if
    // the records themselves were trimmed by the size cap.
    state.nextId = Math.max(state.nextId, saved.nextId);
    state.nextCitizenId = Math.max(state.nextCitizenId, saved.nextCitizenId);
  }
}

/** Writes the whole store to disk. Called after every mutation; the data is tiny. */
function persist(): void {
  const photos: PhotoMap = {};
  for (const report of state.reports) {
    if (report.photo) photos[report.id] = report.photo;
  }
  for (const report of state.citizenReports) {
    if (report.photo) photos[report.id] = report.photo;
  }

  savePersisted<StoredReport, StoredCitizenReport>(
    {
      // The photo is stripped from the record file and lives in photos.json, so
      // reports.json stays something a person can open and read.
      reports: state.reports.map(({ photo: _photo, ...rest }) => rest as StoredReport),
      nextId: state.nextId,
      citizenReports: state.citizenReports.map(
        ({ photo: _photo, ...rest }) => rest as StoredCitizenReport
      ),
      nextCitizenId: state.nextCitizenId,
    },
    photos
  );
}

export interface NewReport {
  type: IncidentType;
  severity: Severity;
  location: string;
  description: string;
  /** Defaults to the operator console when not stated. */
  origin?: "operator_report" | "citizen_report";
  department?: string;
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
    source: report.origin,
    department: report.department,
    citizen_report_count: countCitizenReportsFor(report.id),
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
    origin: input.origin ?? "operator_report",
    department: input.department,
    photo: input.photo,
    photo_assessment: input.photo_assessment,
  };

  state.reports.push(report);
  while (state.reports.length > MAX_REPORTS) state.reports.shift();
  persist();

  const incident = toIncident(report, now);

  // The single hook for high-severity email alerts. It lives here rather than
  // in the report routes because this is the one place an incident is created,
  // so every source — the operator console and citizen intake alike — is
  // covered by one line. It returns void and swallows its own failures, so
  // filing an incident can never be slowed or broken by the mail path.
  notifyHighSeverity(incident);

  return incident;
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

// ---------------------------------------------------------------------------
// Citizen complaints
// ---------------------------------------------------------------------------

/**
 * Bounded like the operator reports, and for the same reason — a complaint can
 * carry a photo. Higher, because a public intake form is the one place a demo
 * plausibly gets several submissions in a row.
 */
const MAX_CITIZEN_REPORTS = 40;

export interface NewCitizenReport {
  incident_id: string;
  reported_by: string;
  description: string;
  location_text: string | null;
  merged: boolean;
  photo?: string;
  photo_assessment?: ImageAssessment;
}

function toCitizenReport(
  report: StoredCitizenReport,
  now: number
): CitizenReport {
  return {
    id: report.id,
    incident_id: report.incident_id,
    reported_by: report.reported_by,
    description: report.description,
    location_text: report.location_text,
    timestamp: new Date(report.submitted_at_ms).toISOString(),
    minutes_ago: Math.max(0, Math.floor((now - report.submitted_at_ms) / 60_000)),
    has_photo: !!report.photo,
    merged: report.merged,
  };
}

export function addCitizenReport(
  input: NewCitizenReport,
  now: number = Date.now()
): CitizenReport {
  const report: StoredCitizenReport = {
    // Padded so ids sort lexicographically as well as numerically.
    id: `CR-${String(state.nextCitizenId++).padStart(3, "0")}`,
    incident_id: input.incident_id,
    reported_by: input.reported_by,
    description: input.description,
    location_text: input.location_text,
    submitted_at_ms: now,
    merged: input.merged,
    photo: input.photo,
    photo_assessment: input.photo_assessment,
  };

  state.citizenReports.push(report);
  while (state.citizenReports.length > MAX_CITIZEN_REPORTS) {
    state.citizenReports.shift();
  }
  persist();

  return toCitizenReport(report, now);
}

export function countCitizenReportsFor(incidentId: string): number {
  return state.citizenReports.filter((r) => r.incident_id === incidentId).length;
}

/** Complaint counts for every incident that has any, as one pass rather than N. */
export function citizenReportCounts(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const report of state.citizenReports) {
    counts.set(report.incident_id, (counts.get(report.incident_id) ?? 0) + 1);
  }
  return counts;
}

/** The complaints linked to one incident, newest first. */
export function getCitizenReportsFor(
  incidentId: string,
  now: number = Date.now()
): CitizenReport[] {
  const needle = incidentId.trim().toLowerCase();
  return state.citizenReports
    .filter((r) => r.incident_id.toLowerCase() === needle)
    .sort((a, b) => b.submitted_at_ms - a.submitted_at_ms)
    .map((r) => toCitizenReport(r, now));
}

export function getCitizenReportPhoto(reportId: string): string | null {
  const needle = reportId.trim().toLowerCase();
  return (
    state.citizenReports.find((r) => r.id.toLowerCase() === needle)?.photo ?? null
  );
}

/** Test-only: the store is process-global, so a test that files a report must clear it. */
export function resetReportedIncidents(): void {
  state.reports.length = 0;
  state.nextId = 2001;
  state.citizenReports.length = 0;
  state.nextCitizenId = 1;
  persist();
}
