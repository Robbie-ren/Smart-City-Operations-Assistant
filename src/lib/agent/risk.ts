/**
 * Predictive risk forecasting.
 *
 * This is a rule-based heuristic, not a forecast in any statistical sense, and
 * the code is written so that stays obvious. Every flag is produced by three
 * if/then rules over data the app already has — the existing `get_weather` tool
 * and the incident history — and each one records exactly which rule fired and
 * on what numbers. The model's only job is to phrase what the rules found.
 *
 * The shape of every rule is the same, and it is the point of the feature:
 *
 *     bad weather ahead  AND  this district has a history of that failure
 *
 * Either half alone is not a risk. Harbor Point is the case that proves it:
 * 26 mm/h of rain forecast, which is well over the surface-water threshold, but
 * no water incident has ever been logged there — so it is not flagged for
 * flooding. Riverside, with less rain but three past water failures, is.
 */
import { getWeather, GUST_THRESHOLD_KPH, RAIN_THRESHOLD_MM_H } from "@/lib/tools/getWeather";
import { getDistricts, getIncidents } from "@/lib/city";
import { chatModel, assertOpenAIKey } from "./model";
import { RiskForecastSchema, type RiskForecast } from "./schemas";
import type { IncidentType } from "@/lib/types";

/** How many past incidents of a kind make a district's history count as a pattern. */
const HISTORY_THRESHOLD = 2;

/** Hours of forecast the rules look ahead over. */
const FORECAST_HOURS = 6;

export type RiskLevel = "none" | "elevated" | "high";

export interface RiskSignal {
  /** Short id of the rule that fired, so the UI can group and the model cannot invent one. */
  rule: "surface_water" | "wind_power" | "wind_debris";
  /** The failure this predicts, in the incident vocabulary the rest of the app uses. */
  expects: IncidentType;
  /** The weather half of the rule, with its numbers. */
  weather: string;
  /** The history half of the rule, with its count. */
  history: string;
}

export interface DistrictRisk {
  location: string;
  level: RiskLevel;
  peak_rain_mm_h: number;
  peak_gust_kph: number;
  alerts: string[];
  /** Counts across the whole incident log, seeded and runtime alike. */
  history: Record<string, number>;
  active_incidents: number;
  signals: RiskSignal[];
}

function peak(values: number[]): number {
  return values.length === 0 ? 0 : Math.max(...values);
}

/**
 * The deterministic half. No model call, no network — this runs on page load
 * and is what the dashboard panel renders.
 */
export function assessRisk(now: number = Date.now()): DistrictRisk[] {
  const incidents = getIncidents(now);

  return getDistricts().map((district) => {
    // The existing tool, unchanged, is the only source of weather here.
    const weather = getWeather({
      location: district.name,
      forecast_hours: FORECAST_HOURS,
    });

    const forecast = weather.forecast ?? [];
    const peakRain = peak([
      weather.current?.precip_mm_h ?? 0,
      ...forecast.map((hour) => hour.precip_mm_h),
    ]);
    const peakGust = peak([
      weather.current?.gust_kph ?? 0,
      ...forecast.map((hour) => hour.gust_kph),
    ]);
    const alerts = weather.current?.alerts ?? [];

    const local = incidents.filter((incident) => incident.location === district.name);
    const history: Record<string, number> = {};
    for (const incident of local) {
      history[incident.type] = (history[incident.type] ?? 0) + 1;
    }
    const count = (type: IncidentType) => history[type] ?? 0;

    const signals: RiskSignal[] = [];

    // Rule 1 — surface water. Heavy rain where water has failed before.
    if (peakRain >= RAIN_THRESHOLD_MM_H && count("water_issue") >= HISTORY_THRESHOLD) {
      signals.push({
        rule: "surface_water",
        expects: "water_issue",
        weather: `peak rainfall ${peakRain} mm/h over the next ${FORECAST_HOURS}h, at or above the ${RAIN_THRESHOLD_MM_H} mm/h surface water threshold (SOP-004 s3)`,
        history: `${count("water_issue")} water incidents already logged here`,
      });
    }

    // Rule 2 — wind against the power network.
    if (peakGust >= GUST_THRESHOLD_KPH && count("power_outage") >= HISTORY_THRESHOLD) {
      signals.push({
        rule: "wind_power",
        expects: "power_outage",
        weather: `peak gusts ${peakGust} km/h, at or above the ${GUST_THRESHOLD_KPH} km/h threshold (SOP-004 s3)`,
        history: `${count("power_outage")} power outages already logged here`,
      });
    }

    // Rule 3 — wind bringing things down onto roads.
    if (peakGust >= GUST_THRESHOLD_KPH && count("road_blockage") >= HISTORY_THRESHOLD) {
      signals.push({
        rule: "wind_debris",
        expects: "road_blockage",
        weather: `peak gusts ${peakGust} km/h, at or above the ${GUST_THRESHOLD_KPH} km/h threshold (SOP-004 s3)`,
        history: `${count("road_blockage")} road blockages already logged here`,
      });
    }

    // Escalation, kept as simple as the rules themselves: one signal is
    // elevated; two or more, or one alongside a live weather alert, is high.
    let level: RiskLevel = "none";
    if (signals.length === 1) level = alerts.length > 0 ? "high" : "elevated";
    if (signals.length >= 2) level = "high";

    return {
      location: district.name,
      level,
      peak_rain_mm_h: peakRain,
      peak_gust_kph: peakGust,
      alerts,
      history,
      active_incidents: local.filter((incident) => incident.status === "active").length,
      signals,
    };
  });
}

export function flaggedAreas(assessments: DistrictRisk[]): DistrictRisk[] {
  return assessments
    .filter((assessment) => assessment.level !== "none")
    .sort((a, b) => {
      if (a.level !== b.level) return a.level === "high" ? -1 : 1;
      return b.signals.length - a.signals.length;
    });
}

const RISK_SYSTEM = `You brief a city operations centre on where trouble is most likely to
develop in the next few hours.

The risk flags you are given were computed by fixed rules, not by you. Each one pairs a
weather threshold with that district's own incident history. Your job is to put them into
words an operator can act on — what to watch, and what to do before it happens.

Rules you must follow:
- Only write about districts that appear in the flagged list. Never introduce another.
- Never invent a number. Every figure you quote must appear in the input.
- Say plainly that this is a rule-based heuristic over simulated data, not a statistical
  forecast, and do not write as though the incident is certain to occur.
- A district can be flagged for one hazard and be fine for another. Do not generalise a
  single flag into "this district is at risk" without saying what of.
- Recommended actions must be things a city operations desk can actually do now:
  pre-position a crew, inspect a known weak point, warn a department, stage equipment.
  Keep each to one sentence.`;

/**
 * The model layer over the rules. It receives the computed assessment as fact
 * and is asked only to phrase it — which is why the deterministic flags can be
 * rendered without ever calling this.
 */
export async function riskForecast(now: number = Date.now()): Promise<{
  assessments: DistrictRisk[];
  flagged: DistrictRisk[];
  forecast: RiskForecast | null;
}> {
  const assessments = assessRisk(now);
  const flagged = flaggedAreas(assessments);

  // Nothing flagged is a real answer, and it costs no model call to give it.
  if (flagged.length === 0) {
    return { assessments, flagged, forecast: null };
  }

  assertOpenAIKey();

  const model = chatModel("quality").withStructuredOutput(RiskForecastSchema, {
    name: "risk_forecast",
  });

  const clear = assessments
    .filter((assessment) => assessment.level === "none")
    .map((assessment) => assessment.location);

  const forecast = (await model.invoke(
    [
      { role: "system", content: RISK_SYSTEM },
      {
        role: "user",
        content: `Flagged districts, with the rule that fired for each:
${JSON.stringify(flagged, null, 1)}

Districts the rules did not flag: ${clear.join(", ") || "none"}.`,
      },
    ],
    { runName: "capability:risk_forecast" }
  )) as RiskForecast;

  return { assessments, flagged, forecast };
}
