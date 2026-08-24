export type IncidentType =
  | "traffic_accident"
  | "road_blockage"
  | "water_issue"
  | "power_outage"
  | "complaint"
  | "waste"
  | "weather";

export type Severity = "low" | "medium" | "high";
export type IncidentStatus = "active" | "resolved";

export type ResourceType =
  | "ambulance"
  | "fire"
  | "police"
  | "utility_crew"
  | "waste_crew";

export type ResourceStatus = "available" | "deployed";

export type CongestionLevel =
  | "free_flow"
  | "light"
  | "moderate"
  | "heavy"
  | "gridlock";

export type DepartmentStatus = "normal" | "elevated" | "strained" | "critical";

export interface District {
  name: string;
  lat: number;
  lng: number;
  profile: string;
  /** Street and landmark names that belong to this district, so free text resolves. */
  landmarks: string[];
}

/** An incident as stored on disk. `minutes_ago` is relative so the seed data never goes stale. */
export interface RawIncident {
  id: string;
  type: IncidentType;
  severity: Severity;
  location: string;
  minutes_ago: number;
  resolved_minutes_ago: number | null;
  status: IncidentStatus;
  description: string;
  cluster: string | null;
}

/** An incident as the rest of the app sees it: relative offsets resolved to real timestamps. */
export interface Incident extends Omit<RawIncident, "minutes_ago" | "resolved_minutes_ago"> {
  timestamp: string;
  minutes_ago: number;
  resolved_at: string | null;
  /** Minutes between report and resolution. Null while the incident is active. */
  response_minutes: number | null;
}

export interface Resource {
  id: string;
  type: ResourceType;
  callsign: string;
  location: string;
  lat: number;
  lng: number;
  status: ResourceStatus;
  assigned_incident: string | null;
}

export interface ResourceWithDistance extends Resource {
  distance_km: number;
}

export interface Department {
  name: string;
  status: DepartmentStatus;
  load_pct: number;
  active_assignments: number;
  available_units: number;
  on_call_supervisor: string;
  covers: IncidentType[];
  notes: string;
}

export interface TrafficSegment {
  id: string;
  segment: string;
  location: string;
  congestion_level: CongestionLevel;
  avg_speed_kph: number;
  notes: string;
}

export interface WeatherHour {
  hour_offset: number;
  condition: string;
  temp_c: number;
  wind_kph: number;
  gust_kph: number;
  precip_mm_h: number;
}

export interface WeatherCurrent {
  condition: string;
  temp_c: number;
  wind_kph: number;
  gust_kph: number;
  precip_mm_h: number;
  visibility_km: number;
  alerts: string[];
}

export interface DistrictWeather {
  location: string;
  current: WeatherCurrent;
  hourly: WeatherHour[];
}

export interface SopDocument {
  id: string;
  title: string;
  file: string;
  source: string;
  department: string | null;
  supporting_departments: string[];
  applies_to: string[];
  version: string | null;
}

export interface SopChunk {
  id: string;
  doc_id: string;
  doc_title: string;
  source: string;
  department: string | null;
  applies_to: string[];
  section: string;
  text: string;
}

export interface PolicySearchHit {
  source: string;
  doc_id: string;
  section: string;
  department: string | null;
  passage: string;
  score: number;
}
