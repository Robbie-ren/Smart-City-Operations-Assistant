/**
 * Data access for the simulated city.
 *
 * All seed data is bundled JSON — there is no database. Incident times are
 * stored as offsets (`minutes_ago`) rather than fixed timestamps so the demo
 * data is always "now"-relative, and so `since_minutes` filters stay meaningful
 * however long after seeding the project is run.
 *
 * Every loader takes an optional `now` so tests can pin the clock.
 */
import incidentsRaw from "@/data/incidents.json";
import resourcesRaw from "@/data/resources.json";
import departmentsRaw from "@/data/departments.json";
import trafficRaw from "@/data/traffic.json";
import weatherRaw from "@/data/weather.json";
import locationsRaw from "@/data/locations.json";
import sopsRaw from "@/data/sops.json";
import { citizenReportCounts, getReportedIncidents } from "./incidentStore";

import type {
  Department,
  District,
  DistrictWeather,
  Incident,
  RawIncident,
  Resource,
  SopChunk,
  SopDocument,
  TrafficSegment,
} from "./types";

export const CITY_NAME: string = locationsRaw.city;

export function getDistricts(): District[] {
  return locationsRaw.districts as District[];
}

export function getDistrictNames(): string[] {
  return getDistricts().map((d) => d.name);
}

/**
 * Resolves a user-supplied location string to a known district.
 * Tolerant of case and partial names ("harbor" -> "Harbor Point") because the
 * model produces these strings and will not always match exactly.
 */
export function resolveDistrict(input: string): District | null {
  if (!input) return null;
  const needle = input.trim().toLowerCase();
  const districts = getDistricts();

  const exact = districts.find((d) => d.name.toLowerCase() === needle);
  if (exact) return exact;

  const starts = districts.find((d) => d.name.toLowerCase().startsWith(needle));
  if (starts) return starts;

  const contains = districts.find(
    (d) =>
      d.name.toLowerCase().includes(needle) ||
      needle.includes(d.name.toLowerCase())
  );
  if (contains) return contains;

  // Last resort: a street or landmark name. The model often answers with the
  // place a caller actually mentioned ("Dock Street") rather than the district.
  return (
    districts.find((d) =>
      d.landmarks.some((landmark) => {
        const l = landmark.toLowerCase();
        return l === needle || needle.includes(l) || l.includes(needle);
      })
    ) ?? null
  );
}

/**
 * The seed log plus anything filed through the operator report form this
 * process lifetime, newest reports first.
 *
 * This concatenation is the *only* place the multimodal reporting feature
 * touches the existing system. Because everything downstream — the incident
 * list, the map, priority ranking, cascade detection, the situation report and
 * the agent's own `search_incidents` tool — reads incidents through this one
 * function, a photo-reported incident participates in all of them without a
 * single conditional anywhere else.
 */
export function getIncidents(now: number = Date.now()): Incident[] {
  // Complaint counts are applied here rather than inside either loader, because
  // a citizen complaint can be linked to a *seeded* incident just as easily as
  // to one filed at runtime, and the seed JSON is not writable.
  const counts = citizenReportCounts();
  const withCounts = (incident: Incident): Incident => {
    const count = counts.get(incident.id) ?? 0;
    return count === 0 ? incident : { ...incident, citizen_report_count: count };
  };

  return [
    ...getReportedIncidents(now).map(withCounts),
    ...getSeedIncidents(now).map(withCounts),
  ];
}

function getSeedIncidents(now: number): Incident[] {
  return (incidentsRaw as RawIncident[]).map((raw) => {
    const reportedAt = now - raw.minutes_ago * 60_000;
    const resolvedAt =
      raw.resolved_minutes_ago === null
        ? null
        : now - raw.resolved_minutes_ago * 60_000;

    return {
      id: raw.id,
      type: raw.type,
      severity: raw.severity,
      location: raw.location,
      status: raw.status,
      description: raw.description,
      cluster: raw.cluster,
      minutes_ago: raw.minutes_ago,
      timestamp: new Date(reportedAt).toISOString(),
      resolved_at: resolvedAt === null ? null : new Date(resolvedAt).toISOString(),
      response_minutes:
        raw.resolved_minutes_ago === null
          ? null
          : raw.minutes_ago - raw.resolved_minutes_ago,
    };
  });
}

export function getIncidentById(id: string, now: number = Date.now()): Incident | null {
  const needle = id.trim().toLowerCase();
  return getIncidents(now).find((i) => i.id.toLowerCase() === needle) ?? null;
}

export function getResources(): Resource[] {
  return resourcesRaw as Resource[];
}

export function getDepartments(): Department[] {
  return departmentsRaw as Department[];
}

export function getTrafficSegments(): TrafficSegment[] {
  return trafficRaw as TrafficSegment[];
}

export function getWeatherData(): DistrictWeather[] {
  return weatherRaw.districts as DistrictWeather[];
}

export function getSopDocuments(): SopDocument[] {
  return sopsRaw.documents as SopDocument[];
}

export function getSopChunks(): SopChunk[] {
  return sopsRaw.chunks as SopChunk[];
}
