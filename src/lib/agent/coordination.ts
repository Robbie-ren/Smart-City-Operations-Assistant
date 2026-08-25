/**
 * Cross-department coordination plans.
 *
 * A high-severity incident rarely belongs to one department. A burst main is
 * Water's job, but the flooded carriageway is Traffic's and the subsidence is
 * Public Works'. This turns that into a short ordered list of who does what,
 * grounded in each department's *current* load rather than an org chart.
 *
 * The division of labour is the same as everywhere else in this project: code
 * decides which departments are plausibly involved and looks up their real
 * status through the existing `get_department_status` tool; the model decides
 * the order of operations and phrases each action.
 */
import { getIncidentById } from "@/lib/city";
import { getDepartmentStatus } from "@/lib/tools/getDepartmentStatus";
import { findNearbyResources } from "@/lib/tools/findNearbyResources";
import { getTrafficStatus } from "@/lib/tools/getTrafficStatus";
import { chatModel, assertOpenAIKey } from "./model";
import { CoordinationPlanSchema, type CoordinationPlan } from "./schemas";
import type { Incident } from "@/lib/types";
import {
  IMPACT_MAP,
  departmentsInvolved,
  qualifiesForCoordination,
} from "@/lib/coordinationRules";

// Re-exported so server-side callers have one import for the whole capability.
export { IMPACT_MAP, departmentsInvolved, qualifiesForCoordination };

const COORDINATION_SYSTEM = `You write the coordination plan for a city operations centre
when one incident needs several departments at once.

You are given the incident, the departments involved, and each department's CURRENT load
and available units. Use that load: a department at 90% with no spare units cannot take on
the same work as one running normally, and the plan must say what that means — hold, request
mutual aid, or take a reduced role.

Format rules, and they matter more than eloquence:
- One line per action. An action is a single sentence in the imperative: "Isolate the
  main at the Riverside valve chamber."
- Order the steps by what has to happen first. Life safety and making the scene safe come
  before restoring service, which comes before clearing up.
- Every step names exactly one department, and only from the list you are given.
- Where a step cannot start until another finishes, say which one in depends_on.
- No preamble, no essay, no restating the incident back.
- Note a real constraint where the load data shows one. Do not invent constraints.`;

export async function generateCoordinationPlan(
  incidentId: string
): Promise<{ incident: Incident; plan: CoordinationPlan } | { error: string }> {
  const incident = getIncidentById(incidentId);
  if (!incident) return { error: `No incident with id ${incidentId}.` };

  const impact = IMPACT_MAP[incident.type];
  if (!impact || impact.secondary.length === 0) {
    return {
      error: `A ${incident.type.replace(/_/g, " ")} is handled by ${impact?.lead ?? "one department"} alone, so there is nothing to coordinate.`,
    };
  }

  assertOpenAIKey();

  // Every one of these is an existing tool, called exactly as the agent calls it.
  const departments = departmentsInvolved(incident.type, incident.severity).map((name) => {
    const status = getDepartmentStatus({ department: name });
    return {
      name,
      role: name === impact.lead ? "lead" : "supporting",
      status: status.department?.status,
      load_pct: status.department?.load_pct,
      available_units: status.department?.available_units,
      active_assignments: status.department?.active_assignments,
      notes: status.department?.notes,
    };
  });

  const resources = findNearbyResources({
    location: incident.location,
    radius_km: 5,
  });

  const traffic = getTrafficStatus({ location: incident.location });

  const model = chatModel("quality").withStructuredOutput(CoordinationPlanSchema, {
    name: "coordination_plan",
  });

  const plan = (await model.invoke(
    [
      { role: "system", content: COORDINATION_SYSTEM },
      {
        role: "user",
        content: `Incident:
${JSON.stringify(
  {
    id: incident.id,
    type: incident.type,
    severity: incident.severity,
    location: incident.location,
    minutes_ago: incident.minutes_ago,
    description: incident.description,
  },
  null,
  1
)}

Why this needs more than one department: ${impact.rationale}

Departments involved, with current load:
${JSON.stringify(departments, null, 1)}

Units available near ${incident.location}:
${JSON.stringify(
  resources.resources.map((r) => ({
    callsign: r.callsign,
    type: r.type,
    status: r.status,
    distance_km: r.distance_km,
  })),
  null,
  1
)}

Traffic on the surrounding network:
${JSON.stringify(
  traffic.segments.map((s) => ({
    segment: s.segment,
    congestion: s.congestion_level,
    notes: s.notes,
  })),
  null,
  1
)}`,
      },
    ],
    { runName: "capability:coordination_plan" }
  )) as CoordinationPlan;

  return { incident, plan };
}
