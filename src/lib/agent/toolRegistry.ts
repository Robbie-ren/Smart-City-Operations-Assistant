/**
 * The bridge between the plain tool functions (unit-tested, no LLM) and the
 * graph. Each entry knows how to read the flat planned-call arguments and how
 * to describe itself to the planner.
 */
import { searchIncidents } from "@/lib/tools/searchIncidents";
import { findNearbyResources } from "@/lib/tools/findNearbyResources";
import { getTrafficStatus } from "@/lib/tools/getTrafficStatus";
import { getWeather } from "@/lib/tools/getWeather";
import { searchCityPolicies } from "@/lib/tools/searchCityPolicies";
import { getDepartmentStatus } from "@/lib/tools/getDepartmentStatus";
import type { PlannedToolCall, ToolName } from "./schemas";

export interface ToolObservation {
  tool: ToolName;
  args: Record<string, unknown>;
  reason: string;
  ok: boolean;
  result: unknown;
  /** Wall-clock duration in ms, shown in the UI trace panel. */
  duration_ms: number;
  /** Which tool round produced this, so a multi-hop trace can be grouped. */
  round?: number;
}

interface ToolSpec {
  name: ToolName;
  description: string;
  run: (call: PlannedToolCall) => Promise<unknown> | unknown;
  /** The subset of the flat call object this tool actually used. */
  argsOf: (call: PlannedToolCall) => Record<string, unknown>;
}

/**
 * The planner emits every argument field, using null for the ones a given tool
 * does not need (OpenAI strict schemas require all keys to be present). Strip
 * those back out so each tool sees only the arguments it was actually given.
 */
const defined = (obj: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined && v !== null)
  );

const opt = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

export const TOOL_SPECS: Record<ToolName, ToolSpec> = {
  search_incidents: {
    name: "search_incidents",
    description:
      "Search the incident log. Filters: location, incident_type, severity, status, since_minutes. Use with no filters for a city-wide picture.",
    argsOf: (c) =>
      defined({
        location: c.location,
        type: c.incident_type,
        severity: c.severity,
        status: c.status,
        since_minutes: c.since_minutes,
      }),
    run: (c) =>
      searchIncidents({
        location: opt(c.location),
        type: opt(c.incident_type),
        severity: opt(c.severity),
        status: opt(c.status),
        since_minutes: opt(c.since_minutes),
      }),
  },

  find_nearby_resources: {
    name: "find_nearby_resources",
    description:
      "Find response units near a district. Requires location. Optional resource_type (ambulance, fire, police, utility_crew, waste_crew) and radius_km.",
    argsOf: (c) =>
      defined({
        location: c.location,
        resource_type: c.resource_type,
        radius_km: c.radius_km,
      }),
    run: (c) =>
      findNearbyResources({
        location: c.location ?? "",
        resource_type: opt(c.resource_type),
        radius_km: opt(c.radius_km),
      }),
  },

  get_traffic_status: {
    name: "get_traffic_status",
    description:
      "Congestion by road segment. Optional location; omit it for the whole city.",
    argsOf: (c) => defined({ location: c.location }),
    run: (c) => getTrafficStatus({ location: opt(c.location) }),
  },

  get_weather: {
    name: "get_weather",
    description:
      "Current conditions plus an hourly forecast for a district, with SOP-004 threshold flags. Requires location. Optional forecast_hours (max 12).",
    argsOf: (c) => defined({ location: c.location, forecast_hours: c.forecast_hours }),
    run: (c) =>
      getWeather({
        location: c.location ?? "",
        forecast_hours: opt(c.forecast_hours),
      }),
  },

  search_city_policies: {
    name: "search_city_policies",
    description:
      "Semantic search over the city's standard operating procedures (SOP-001 major accidents, SOP-002 water pipeline failure, SOP-003 power outage escalation, SOP-004 severe weather). Requires query. Use this whenever the operator asks what the procedure is, what the threshold is, or who should be notified.",
    argsOf: (c) => defined({ query: c.query, department: c.department }),
    run: (c) =>
      searchCityPolicies({
        query: c.query ?? "",
        department: opt(c.department),
      }),
  },

  get_department_status: {
    name: "get_department_status",
    description:
      "Current load and availability for one department: Emergency Services, Water & Utilities, Power Grid Operations, Traffic Management, Sanitation, Public Works. Requires department.",
    argsOf: (c) => defined({ department: c.department }),
    run: (c) => getDepartmentStatus({ department: c.department ?? "" }),
  },
};

export function toolCatalogue(): string {
  return Object.values(TOOL_SPECS)
    .map((spec) => `- ${spec.name}: ${spec.description}`)
    .join("\n");
}

export async function executeToolCall(
  call: PlannedToolCall
): Promise<ToolObservation> {
  const spec = TOOL_SPECS[call.tool];
  const started = Date.now();

  if (!spec) {
    return {
      tool: call.tool,
      args: {},
      reason: call.reason,
      ok: false,
      result: { error: `Unknown tool "${call.tool}".` },
      duration_ms: 0,
    };
  }

  const args = spec.argsOf(call);

  try {
    const result = await spec.run(call);
    return {
      tool: spec.name,
      args,
      reason: call.reason,
      ok: true,
      result,
      duration_ms: Date.now() - started,
    };
  } catch (err) {
    // A failing tool must not abort the graph — the synthesis node can still
    // answer from whatever else succeeded, and say what was unavailable.
    // Not everything thrown is an Error, and `.message` on a bare string is
    // undefined, which would reach the prompt as an empty failure.
    const message =
      err instanceof Error ? err.message : `Tool threw a non-Error value: ${String(err)}`;

    return {
      tool: spec.name,
      args,
      reason: call.reason,
      ok: false,
      result: { error: message },
      duration_ms: Date.now() - started,
    };
  }
}

/** Trims tool output before it goes into a prompt, to keep token cost sane. */
export function summariseObservation(obs: ToolObservation): string {
  const json = JSON.stringify(obs.result);
  const MAX = 4000;
  const body = json.length > MAX ? `${json.slice(0, MAX)}... [truncated]` : json;
  return `Tool: ${obs.tool}\nArguments: ${JSON.stringify(obs.args)}\nWhy: ${obs.reason}\nResult: ${body}`;
}
