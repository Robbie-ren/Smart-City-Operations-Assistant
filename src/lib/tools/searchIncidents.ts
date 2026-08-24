import { getIncidents, resolveDistrict } from "@/lib/city";
import type { Incident, IncidentStatus, IncidentType, Severity } from "@/lib/types";

export interface SearchIncidentsParams {
  location?: string;
  type?: IncidentType;
  severity?: Severity;
  status?: IncidentStatus;
  /** Only incidents reported within this many minutes of now. */
  since_minutes?: number;
  limit?: number;
  /** Injectable clock, for deterministic tests. */
  now?: number;
}

export interface SearchIncidentsResult {
  count: number;
  total_matched: number;
  filters_applied: Record<string, string | number>;
  incidents: Incident[];
}

const DEFAULT_LIMIT = 20;

/**
 * Filters the incident log. Every filter is optional; with no arguments this
 * returns the most recent incidents across the whole city.
 */
export function searchIncidents(
  params: SearchIncidentsParams = {}
): SearchIncidentsResult {
  const {
    location,
    type,
    severity,
    status,
    since_minutes,
    limit = DEFAULT_LIMIT,
    now = Date.now(),
  } = params;

  const filters: Record<string, string | number> = {};
  let results = getIncidents(now);

  if (location) {
    const district = resolveDistrict(location);
    // An unrecognised location must match nothing rather than silently
    // returning the whole city, which would look like a confident wrong answer.
    const name = district?.name ?? location;
    filters.location = name;
    results = results.filter((i) => i.location === name);
  }

  if (type) {
    filters.type = type;
    results = results.filter((i) => i.type === type);
  }

  if (severity) {
    filters.severity = severity;
    results = results.filter((i) => i.severity === severity);
  }

  if (status) {
    filters.status = status;
    results = results.filter((i) => i.status === status);
  }

  if (typeof since_minutes === "number") {
    filters.since_minutes = since_minutes;
    results = results.filter((i) => i.minutes_ago <= since_minutes);
  }

  // Most recent first — that is the order an operator scans a log in.
  results.sort((a, b) => a.minutes_ago - b.minutes_ago);

  const totalMatched = results.length;
  const capped = results.slice(0, Math.max(0, limit));

  return {
    count: capped.length,
    total_matched: totalMatched,
    filters_applied: filters,
    incidents: capped,
  };
}
