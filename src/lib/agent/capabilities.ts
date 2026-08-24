/**
 * Step 4 capabilities. These reuse the same model layer and the same tool
 * functions as the graph — no new infrastructure, and every call is traced to
 * LangSmith automatically because it goes through the same ChatOpenAI wrapper.
 *
 * Anything that can be computed exactly (counts, response-time statistics,
 * time/location proximity) is computed in code and handed to the model as
 * fact. The model is only asked to do the part that needs judgement: naming a
 * causal link, ordering by urgency, spotting a pattern.
 */
import { chatModel, assertOpenAIKey } from "./model";
import {
  CascadeAnalysisSchema,
  IncidentClassificationSchema,
  PriorityRankingSchema,
  SituationReportSchema,
  type CascadeAnalysis,
  type IncidentClassification,
  type PriorityRanking,
  type SituationReport,
} from "./schemas";
import { getDepartments, getDistricts, getIncidents, getResources } from "@/lib/city";
import { searchIncidents } from "@/lib/tools/searchIncidents";
import type { Incident } from "@/lib/types";

function departmentList(): string {
  return getDepartments()
    .map((d) => `${d.name} — handles ${d.covers.join(", ")}`)
    .join("\n- ");
}

function districtList(): string {
  return getDistricts()
    .map((d) => `${d.name}: ${d.profile} Known names here: ${d.landmarks.join(", ")}.`)
    .join("\n- ");
}

/** The incident fields the model is allowed to see. */
function forModel(incident: Incident) {
  return {
    id: incident.id,
    type: incident.type,
    severity: incident.severity,
    location: incident.location,
    minutes_ago: incident.minutes_ago,
    status: incident.status,
    description: incident.description,
  };
}

// ---------------------------------------------------------------------------
// 4a. Incident classification from raw text
// ---------------------------------------------------------------------------

const CLASSIFY_SYSTEM = `You classify raw incident reports for a city operations centre.
The report may come from a phone call transcript, a field radio message, or a resident's
message, so it will be informal and incomplete.

Districts:
- ${districtList()}

Departments, and the incident types each owns:
- ${departmentList()}

suggested_department must be one of the department names above. Pick the owner of the
incident type you assigned; where a major accident involves injury, entrapment, fire, or
a spill, Emergency Services owns it and Traffic Management only supports.

Severity guidance:
- high: risk to life, a trapped or injured person, loss of a critical service to many
  people, or anything blocking an emergency response route.
- medium: significant disruption or property damage, but no immediate risk to life.
- low: nuisance, minor damage, or a routine service request.

If the text names no district you recognise, set location to "Unknown" — do not guess.`;

export async function classifyIncident(
  text: string
): Promise<IncidentClassification> {
  assertOpenAIKey();

  const model = chatModel("fast").withStructuredOutput(IncidentClassificationSchema, {
    name: "classify_incident",
  });

  return (await model.invoke(
    [
      { role: "system", content: CLASSIFY_SYSTEM },
      { role: "user", content: `Incident report:\n"""\n${text}\n"""` },
    ],
    { runName: "capability:classify_incident" }
  )) as IncidentClassification;
}

// ---------------------------------------------------------------------------
// 4b. Priority ranking of active incidents
// ---------------------------------------------------------------------------

const PRIORITY_SYSTEM = `You rank a city's active incidents so an operator knows what to
handle first. Weigh three things, and say how each contributed:

1. Intrinsic severity — risk to life first, then scale of disruption.
2. Cascading effect — an incident that is causing or worsening other incidents outranks
   an equally severe one that is self-contained. Treat a root cause as more urgent than
   its downstream consequences.
3. Emergency response impact — anything that degrades the city's ability to respond to
   the NEXT incident (a blocked emergency route, a department with no spare units, dark
   signals on a response corridor) is a force multiplier and must be ranked up.

Rank every incident you are given, from 1 downwards. Do not invent incident ids.`;

export async function rankPriorities(): Promise<PriorityRanking> {
  assertOpenAIKey();

  const active = searchIncidents({ status: "active", limit: 100 }).incidents;
  const departments = getDepartments().map((d) => ({
    name: d.name,
    status: d.status,
    load_pct: d.load_pct,
    available_units: d.available_units,
  }));
  const resources = getResources();
  const availability = getDistricts().map((d) => ({
    district: d.name,
    available_units: resources.filter(
      (r) => r.location === d.name && r.status === "available"
    ).length,
    deployed_units: resources.filter(
      (r) => r.location === d.name && r.status === "deployed"
    ).length,
  }));

  const model = chatModel("quality").withStructuredOutput(PriorityRankingSchema, {
    name: "rank_priorities",
  });

  return (await model.invoke(
    [
      { role: "system", content: PRIORITY_SYSTEM },
      {
        role: "user",
        content: `Active incidents:\n${JSON.stringify(active.map(forModel), null, 1)}

Department load:\n${JSON.stringify(departments, null, 1)}

Unit availability by district:\n${JSON.stringify(availability, null, 1)}`,
      },
    ],
    { runName: "capability:rank_priorities" }
  )) as PriorityRanking;
}

// ---------------------------------------------------------------------------
// 4c. Cascading incident detection
// ---------------------------------------------------------------------------

export interface CascadeCandidate {
  location: string;
  incident_ids: string[];
  span_minutes: number;
}

/**
 * Deterministic pre-filter: active incidents in the same district whose reports
 * fall inside `windowMinutes` of each other. This is proximity, not causation —
 * the model decides which of these are genuinely linked.
 */
export function findCascadeCandidates(
  windowMinutes = 180,
  now: number = Date.now()
): CascadeCandidate[] {
  const active = getIncidents(now).filter((i) => i.status === "active");
  const byDistrict = new Map<string, Incident[]>();

  for (const incident of active) {
    const list = byDistrict.get(incident.location) ?? [];
    list.push(incident);
    byDistrict.set(incident.location, list);
  }

  const candidates: CascadeCandidate[] = [];

  for (const [location, incidents] of byDistrict) {
    // Oldest first: within a causal chain the root cause is reported first.
    const ordered = [...incidents].sort((a, b) => b.minutes_ago - a.minutes_ago);

    let group: Incident[] = [];
    for (const incident of ordered) {
      if (group.length === 0) {
        group = [incident];
        continue;
      }
      const earliest = group[0].minutes_ago;
      if (earliest - incident.minutes_ago <= windowMinutes) {
        group.push(incident);
      } else {
        if (group.length >= 2) candidates.push(toCandidate(location, group));
        group = [incident];
      }
    }
    if (group.length >= 2) candidates.push(toCandidate(location, group));
  }

  return candidates;
}

function toCandidate(location: string, group: Incident[]): CascadeCandidate {
  const ages = group.map((i) => i.minutes_ago);
  return {
    location,
    incident_ids: group.map((i) => i.id),
    span_minutes: Math.max(...ages) - Math.min(...ages),
  };
}

const CASCADE_SYSTEM = `You explain whether incidents that happened close together in
time and place are causally linked, for a city operations centre.

You are given groups of active incidents that are merely NEAR each other in time and
location. Proximity is not causation. For each group, decide whether there is a
plausible physical or operational mechanism connecting them, and if so, narrate it:
what failed first, and how each later incident follows from it.

Rules:
- Identify the root cause as the incident that best explains the others, which is
  usually but not always the earliest.
- State confidence honestly. Use "low" when the link is speculative, and put unrelated
  incidents in unlinked_incident_ids rather than forcing them into a chain.
- Only use incident ids that appear in the input.
- Say what changes operationally if these are treated as one event instead of several:
  which department should hold command, what fixing the root cause resolves downstream,
  and what will keep recurring until it is fixed.`;

export async function detectCascades(windowMinutes = 180): Promise<CascadeAnalysis> {
  assertOpenAIKey();

  const candidates = findCascadeCandidates(windowMinutes);
  const active = getIncidents().filter((i) => i.status === "active");
  const relevantIds = new Set(candidates.flatMap((c) => c.incident_ids));

  // The seed data carries a `cluster` label. It is deliberately withheld here:
  // the model has to infer the link from timing, location, and description, or
  // the demo proves nothing.
  const incidents = active
    .filter((i) => relevantIds.has(i.id))
    .map(forModel)
    .sort((a, b) => b.minutes_ago - a.minutes_ago);

  if (candidates.length === 0) {
    return { chains: [], unlinked_incident_ids: active.map((i) => i.id) };
  }

  const model = chatModel("quality").withStructuredOutput(CascadeAnalysisSchema, {
    name: "detect_cascades",
  });

  return (await model.invoke(
    [
      { role: "system", content: CASCADE_SYSTEM },
      {
        role: "user",
        content: `Groups of incidents within ${windowMinutes} minutes of each other in the same district:
${JSON.stringify(candidates, null, 1)}

Incident detail (oldest first):
${JSON.stringify(incidents, null, 1)}`,
      },
    ],
    { runName: "capability:detect_cascades" }
  )) as CascadeAnalysis;
}

// ---------------------------------------------------------------------------
// 4d. Daily situation report
// ---------------------------------------------------------------------------

export interface SitrepStats {
  total: number;
  active: number;
  resolved: number;
  by_severity: Record<string, number>;
  by_type: Record<string, number>;
  by_location: Record<string, number>;
  response_minutes: {
    count: number;
    mean: number;
    median: number;
    fastest: number;
    slowest: number;
    /** Null where nothing of that severity has been resolved yet. */
    by_severity: Record<string, number | null>;
  };
  repeat_location_type: Array<{ location: string; type: string; count: number }>;
}

const mean = (xs: number[]) =>
  xs.length === 0 ? 0 : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round((s[mid - 1] + s[mid]) / 2) : s[mid];
};

const tally = <T extends string>(items: T[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const item of items) out[item] = (out[item] ?? 0) + 1;
  return out;
};

/**
 * Every number in the situation report is computed here, not by the model.
 * Response times are simulated, since the seed data records resolution offsets
 * rather than real dispatch telemetry.
 */
export function situationStats(now: number = Date.now()): SitrepStats {
  const incidents = getIncidents(now);
  const resolved = incidents.filter((i) => i.response_minutes !== null);
  const times = resolved.map((i) => i.response_minutes as number);

  const bySeverity: Record<string, number | null> = {};
  for (const severity of ["low", "medium", "high"]) {
    const subset = resolved
      .filter((i) => i.severity === severity)
      .map((i) => i.response_minutes as number);
    // Null, not 0 — an empty bucket means "nothing resolved yet", and 0 would
    // read as an instant response.
    bySeverity[severity] = subset.length === 0 ? null : mean(subset);
  }

  const pairs = tally(incidents.map((i) => `${i.location}||${i.type}`));
  const repeats = Object.entries(pairs)
    .filter(([, count]) => count >= 2)
    .map(([key, count]) => {
      const [location, type] = key.split("||");
      return { location, type, count };
    })
    .sort((a, b) => b.count - a.count);

  return {
    total: incidents.length,
    active: incidents.filter((i) => i.status === "active").length,
    resolved: incidents.filter((i) => i.status === "resolved").length,
    by_severity: tally(incidents.map((i) => i.severity)),
    by_type: tally(incidents.map((i) => i.type)),
    by_location: tally(incidents.map((i) => i.location)),
    response_minutes: {
      count: times.length,
      mean: mean(times),
      median: median(times),
      fastest: times.length ? Math.min(...times) : 0,
      slowest: times.length ? Math.max(...times) : 0,
      by_severity: bySeverity,
    },
    repeat_location_type: repeats,
  };
}

const SITREP_SYSTEM = `You write the daily situation report for a city operations centre.
The audience is an operations manager taking over the desk.

The statistics you are given are already computed and correct — quote them, never
recompute or estimate them. Response times are simulated for this exercise; say so once,
plainly, rather than presenting them as measured performance.

Be specific and short. Name incident ids. A recurring issue must be a real pattern in the
data with the evidence named, not a generality. Watch items should be things that could
plausibly deteriorate in the next few hours given what is still active.`;

export async function dailySituationReport(): Promise<{
  stats: SitrepStats;
  report: SituationReport;
}> {
  assertOpenAIKey();

  const stats = situationStats();
  const incidents = getIncidents().map((i) => ({
    ...forModel(i),
    response_minutes: i.response_minutes,
  }));

  const model = chatModel("quality").withStructuredOutput(SituationReportSchema, {
    name: "daily_situation_report",
  });

  const report = (await model.invoke(
    [
      { role: "system", content: SITREP_SYSTEM },
      {
        role: "user",
        content: `Computed statistics:\n${JSON.stringify(stats, null, 1)}

All incidents in the reporting period:\n${JSON.stringify(incidents, null, 1)}`,
      },
    ],
    { runName: "capability:daily_situation_report" }
  )) as SituationReport;

  return { stats, report };
}
