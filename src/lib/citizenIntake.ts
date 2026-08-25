/**
 * Citizen complaint intake for the public /report page.
 *
 * Two things happen here that do not happen on the operator path:
 *
 *  1. **Duplicate detection.** Ten people calling in the same burst main should
 *     produce one incident with ten reports against it, not ten incidents. The
 *     matching is deliberately deterministic — same district, same type, still
 *     active, inside a time window — rather than asking a model whether two
 *     complaints are "the same". A model would be slower, cost a call, and be
 *     unpredictable on exactly the borderline cases that matter.
 *
 *  2. **Department routing.** A static type -> department table, so a citizen
 *     complaint always lands with the same desk regardless of how the model
 *     phrased its classification.
 *
 * Everything else is reused: the same vision assessment as the operator photo
 * path, and the same `classifyIncident()` used for every other report.
 */
import { classifyIncident } from "./agent/capabilities";
import { assessIncidentImage, composeReportText } from "./agent/vision";
import { getIncidents, resolveDistrict } from "./city";
import { addCitizenReport, addReportedIncident } from "./incidentStore";
import type {
  CitizenReport,
  ImageAssessment,
  Incident,
  IncidentType,
} from "./types";
import type { IncidentClassification } from "./agent/schemas";

/**
 * Static type -> department routing.
 *
 * Names match `src/data/departments.json` exactly, so the department shown on a
 * citizen-reported incident is one `get_department_status` can actually report
 * on. Note this is routing by category alone: unlike the classifier — which
 * escalates a traffic accident involving injury or entrapment to Emergency
 * Services — this table always sends a traffic accident to Traffic Management.
 * That is what "static lookup" means, and it is the right default for a public
 * intake form, but it is a category router and not a triage decision.
 */
export const DEPARTMENT_BY_TYPE: Record<IncidentType, string> = {
  traffic_accident: "Traffic Management",
  road_blockage: "Public Works",
  water_issue: "Water & Utilities",
  power_outage: "Power Grid Operations",
  complaint: "Public Works",
  waste: "Sanitation",
  weather: "Emergency Services",
};

export function departmentFor(type: IncidentType): string {
  return DEPARTMENT_BY_TYPE[type];
}

/** How far back a complaint can match an existing incident. */
export const MERGE_WINDOW_MINUTES = 180;

/**
 * Finds the active incident a complaint is most likely another report of.
 *
 * Matching requires all of: same district, same type, still active, and
 * reported inside the window. An unresolved location never matches — "Unknown"
 * is not a place, and merging on it would silently attach a complaint to an
 * incident somewhere else entirely.
 *
 * Where several qualify, the *oldest* wins: it is the original report of the
 * problem, and later ones are themselves likely duplicates of it. Merging into
 * the newest would scatter complaints about one burst main across whichever
 * report happened to be filed most recently.
 */
export function findMatchingIncident(
  type: IncidentType,
  location: string,
  now: number = Date.now(),
  windowMinutes: number = MERGE_WINDOW_MINUTES
): Incident | null {
  if (!location || location === "Unknown") return null;

  const candidates = getIncidents(now).filter(
    (incident) =>
      incident.status === "active" &&
      incident.type === type &&
      incident.location === location &&
      incident.minutes_ago <= windowMinutes
  );

  if (candidates.length === 0) return null;

  return [...candidates].sort((a, b) => b.minutes_ago - a.minutes_ago)[0];
}

export interface CitizenIntakeInput {
  reported_by?: string | null;
  description?: string | null;
  location?: string | null;
  image?: string | null;
}

export interface CitizenIntakeResult {
  /** The incident the complaint ended up attached to. */
  incident: Incident | null;
  report: CitizenReport | null;
  classification: IncidentClassification | null;
  assessment: ImageAssessment | null;
  /** True when the complaint was linked to an incident that already existed. */
  merged: boolean;
  /** How many complaints are now linked to that incident, this one included. */
  linked_count: number;
  department: string | null;
  /** Set when nothing could be filed, with the reason to show the citizen. */
  rejected: string | null;
  elapsed_ms: number;
}

const ANONYMOUS = "Anonymous";

/**
 * Runs a citizen complaint through classification, then either links it to an
 * existing incident or creates a new one.
 */
export async function submitCitizenReport(
  input: CitizenIntakeInput,
  now: number = Date.now()
): Promise<CitizenIntakeResult> {
  const started = Date.now();

  const reportedBy = input.reported_by?.trim() || ANONYMOUS;
  const description = input.description?.trim() || null;
  const locationText = input.location?.trim() || null;
  const image = input.image?.trim() || null;

  const empty = (rejected: string): CitizenIntakeResult => ({
    incident: null,
    report: null,
    classification: null,
    assessment: null,
    merged: false,
    linked_count: 0,
    department: null,
    rejected,
    elapsed_ms: Date.now() - started,
  });

  if (!description && !image) {
    return empty("Please describe the problem, attach a photo, or both.");
  }

  // Same vision path as the operator console — one implementation, not two.
  const assessment = image
    ? await assessIncidentImage(image, description ?? undefined)
    : null;

  if (assessment && !assessment.identifiable && !description) {
    return empty(
      assessment.unclear_reason ??
        "That photo does not clearly show a problem we can identify. Please add a short description."
    );
  }

  // The citizen's own location box is folded into the text the classifier sees,
  // so a typed street name resolves through exactly the same district logic as
  // one read off a street sign in a photo.
  const reportText = [
    composeReportText(assessment, description),
    locationText ? `Location given by the reporter: ${locationText}.` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const classification = await classifyIncident(reportText);

  const district = resolveDistrict(classification.location);
  const location = district?.name ?? "Unknown";
  const department = departmentFor(classification.type);

  const match = findMatchingIncident(classification.type, location, now);

  // --- merge into the existing incident -----------------------------------
  if (match) {
    const report = addCitizenReport(
      {
        incident_id: match.id,
        reported_by: reportedBy,
        description: description ?? `Photo report. ${assessment?.visible ?? ""}`.trim(),
        location_text: locationText,
        merged: true,
        photo: image ?? undefined,
        photo_assessment: assessment ?? undefined,
      },
      now
    );

    // Re-read so the count reflects the complaint just added.
    const updated = getIncidents(now).find((i) => i.id === match.id) ?? match;

    return {
      incident: updated,
      report,
      classification,
      assessment,
      merged: true,
      linked_count: updated.citizen_report_count ?? 1,
      department,
      rejected: null,
      elapsed_ms: Date.now() - started,
    };
  }

  // --- or create a new incident -------------------------------------------
  const incident = addReportedIncident(
    {
      type: classification.type,
      severity: classification.severity,
      location,
      description: citizenDescription(description, assessment, reportedBy),
      origin: "citizen_report",
      department,
      photo: image ?? undefined,
      photo_assessment: assessment ?? undefined,
    },
    now
  );

  const report = addCitizenReport(
    {
      incident_id: incident.id,
      reported_by: reportedBy,
      description: description ?? `Photo report. ${assessment?.visible ?? ""}`.trim(),
      location_text: locationText,
      merged: false,
      photo: image ?? undefined,
      photo_assessment: assessment ?? undefined,
    },
    now
  );

  return {
    incident: { ...incident, citizen_report_count: 1 },
    report,
    classification,
    assessment,
    merged: false,
    linked_count: 1,
    department,
    rejected: null,
    elapsed_ms: Date.now() - started,
  };
}

/**
 * The description that lands in the operator's incident log.
 *
 * It names the reporter, because an operator reading the log needs to know this
 * came from a member of the public and is unverified — a self-declared name is
 * not an identity, and the wording should not imply it is.
 */
function citizenDescription(
  description: string | null,
  assessment: ImageAssessment | null,
  reportedBy: string
): string {
  const attribution = `Citizen report from ${reportedBy}.`;

  if (description && assessment?.identifiable) {
    return `${attribution} ${description} Photo shows: ${assessment.visible}`;
  }
  if (description) return `${attribution} ${description}`;
  if (assessment) return `${attribution} Submitted as a photo. ${assessment.visible}`;
  return attribution;
}
