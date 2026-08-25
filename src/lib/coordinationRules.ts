/**
 * The pure half of coordination: which departments an incident type pulls in,
 * and whether an incident warrants a plan at all.
 *
 * This is a separate module from `agent/coordination.ts` on purpose. The
 * incident detail card is a client component and needs `qualifiesForCoordination`
 * to decide whether to show the button — but `agent/coordination.ts` reaches the
 * incident store, which reaches `node:fs`, and importing it from the browser
 * bundle broke the production build outright ("the chunking context does not
 * support external modules (request: node:fs)").
 *
 * Everything here imports types only, so it is safe on both sides.
 */
import type { Incident, IncidentType, Severity } from "./types";

/**
 * Which departments an incident type plausibly pulls in, beyond its owner.
 *
 * Static and deliberately conservative: these are the knock-on effects an
 * operator would expect, not everything that could conceivably be involved. A
 * list naming every department on every incident would be useless. Names match
 * departments.json so `get_department_status` can actually report on each one.
 */
export const IMPACT_MAP: Record<
  IncidentType,
  { lead: string; secondary: string[]; rationale: string }
> = {
  water_issue: {
    lead: "Water & Utilities",
    secondary: ["Traffic Management", "Public Works"],
    rationale:
      "Water across a carriageway closes lanes, and a sustained leak undermines the road surface.",
  },
  power_outage: {
    lead: "Power Grid Operations",
    secondary: ["Traffic Management", "Emergency Services"],
    rationale:
      "Dark signals change how junctions must be managed, and loss of supply puts vulnerable premises at risk.",
  },
  traffic_accident: {
    lead: "Emergency Services",
    secondary: ["Traffic Management", "Public Works"],
    rationale:
      "Casualty care leads, diversion and signal control follow, and debris or spills need clearing before reopening.",
  },
  road_blockage: {
    lead: "Public Works",
    secondary: ["Traffic Management", "Emergency Services"],
    rationale:
      "Clearance is the fix, but the diversion and any blocked emergency route matter first.",
  },
  weather: {
    lead: "Emergency Services",
    secondary: ["Public Works", "Traffic Management", "Power Grid Operations"],
    rationale:
      "Severe weather produces debris, surface water and network faults at the same time across several districts.",
  },
  waste: {
    lead: "Sanitation",
    secondary: ["Public Works"],
    rationale: "Obstruction or contamination of the highway becomes a Public Works matter.",
  },
  complaint: {
    lead: "Public Works",
    secondary: [],
    rationale: "Routine service requests are handled by a single owner.",
  },
};

const EMERGENCY_SERVICES = "Emergency Services";

/**
 * Whether an incident warrants a coordination plan.
 *
 * Two conditions, both deliberate: high severity, because a routine incident
 * does not need a multi-department plan; and more than one department involved,
 * because a plan naming one department is just a task.
 */
export function qualifiesForCoordination(incident: Incident): boolean {
  return (
    incident.severity === "high" &&
    incident.status === "active" &&
    (IMPACT_MAP[incident.type]?.secondary.length ?? 0) > 0
  );
}

/**
 * The departments a plan may name.
 *
 * High severity pulls in Emergency Services whatever the type, because at high
 * severity the defining feature is risk to life and they are the authority for
 * it. This is not a convenience: the first plan generated here was for a
 * high-severity incident involving evacuation and people at risk, and the model
 * — correctly — gave the first two steps to Emergency Services. The table was
 * what was wrong, not the model. It also matches the rule the incident
 * classifier already applies, where a major accident involving injury,
 * entrapment, fire or a spill belongs to Emergency Services.
 */
export function departmentsInvolved(
  type: IncidentType,
  severity?: Severity
): string[] {
  const impact = IMPACT_MAP[type];
  if (!impact) return [];

  const involved = [impact.lead, ...impact.secondary];
  if (severity === "high" && !involved.includes(EMERGENCY_SERVICES)) {
    involved.push(EMERGENCY_SERVICES);
  }
  return involved;
}
