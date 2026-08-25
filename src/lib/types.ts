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

  /**
   * Present only on incidents filed at runtime. Seed incidents leave these
   * undefined, so every existing consumer is unaffected — a reported incident
   * is an ordinary Incident that happens to carry a photo.
   */
  source?: "operator_report" | "citizen_report";

  /**
   * How many citizen complaints are linked to this incident.
   *
   * Set on *any* incident, seeded ones included, because a citizen complaint
   * about an existing problem is linked to it rather than duplicated. Undefined
   * or 0 means nobody has called it in.
   */
  citizen_report_count?: number;

  /** Owning department, from the static type lookup used by citizen intake. */
  department?: string;
  /**
   * Whether a photo was filed with this report — a flag, not the image.
   *
   * The image itself is deliberately NOT on this object. `searchIncidents`
   * hands whole Incident objects to the agent as tool observations, so a base64
   * data URL here would be serialised straight into a model prompt. The UI
   * fetches the photo by id from /api/report instead.
   */
  has_photo?: boolean;
}

/**
 * A complaint submitted through the public /report page.
 *
 * Always attached to an incident — either a new one it created, or an existing
 * active incident it was recognised as another report of. There is no citizen
 * account behind `reported_by`; it is a self-declared label, and is treated as
 * such everywhere it is displayed.
 */
export interface CitizenReport {
  id: string;
  /** The incident this complaint is linked to. */
  incident_id: string;
  reported_by: string;
  description: string;
  /** What the citizen typed, before the classifier resolved it to a district. */
  location_text: string | null;
  timestamp: string;
  minutes_ago: number;
  has_photo: boolean;
  /** True when this complaint was merged into an incident that already existed. */
  merged: boolean;
}

/** What a vision model reads off an uploaded incident photo. */
export interface ImageAssessment {
  visible: string;
  identifiable: boolean;
  unclear_reason: string | null;
  type: IncidentType | null;
  severity: Severity | null;
  location_hint: string | null;
  safety_concerns: string[];
  confidence: number;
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
