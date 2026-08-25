import { getWeatherData, resolveDistrict } from "@/lib/city";
import type { WeatherCurrent, WeatherHour } from "@/lib/types";

export interface GetWeatherParams {
  location: string;
  forecast_hours?: number;
}

export interface GetWeatherResult {
  location: string | null;
  current: WeatherCurrent | null;
  forecast_hours: number;
  forecast: WeatherHour[];
  /** Advisory flags derived from the SOP-004 operational thresholds. */
  threshold_flags: string[];
  error?: string;
}

const DEFAULT_FORECAST_HOURS = 6;
const MAX_FORECAST_HOURS = 12;

/**
 * Thresholds mirror SOP-004 section 3 (Severe Weather Protocol).
 *
 * Exported so the risk forecast uses the same numbers this tool flags on,
 * rather than a second copy that could drift away from the SOP.
 */
export const GUST_THRESHOLD_KPH = 80;
export const RAIN_THRESHOLD_MM_H = 15;

function thresholdFlags(
  current: WeatherCurrent,
  forecast: WeatherHour[]
): string[] {
  const flags: string[] = [];

  if (current.gust_kph > GUST_THRESHOLD_KPH) {
    flags.push(
      `Gusts ${current.gust_kph} km/h exceed the ${GUST_THRESHOLD_KPH} km/h aerial-work suspension threshold (SOP-004 s3).`
    );
  } else if (forecast.some((h) => h.gust_kph > GUST_THRESHOLD_KPH)) {
    const hour = forecast.find((h) => h.gust_kph > GUST_THRESHOLD_KPH)!;
    flags.push(
      `Gusts forecast to exceed ${GUST_THRESHOLD_KPH} km/h in ${hour.hour_offset}h (SOP-004 s3).`
    );
  }

  if (current.precip_mm_h > RAIN_THRESHOLD_MM_H) {
    flags.push(
      `Rainfall ${current.precip_mm_h} mm/h exceeds the ${RAIN_THRESHOLD_MM_H} mm/h surface water protocol threshold (SOP-004 s3).`
    );
  } else if (forecast.some((h) => h.precip_mm_h > RAIN_THRESHOLD_MM_H)) {
    const hour = forecast.find((h) => h.precip_mm_h > RAIN_THRESHOLD_MM_H)!;
    flags.push(
      `Rainfall forecast to exceed ${RAIN_THRESHOLD_MM_H} mm/h in ${hour.hour_offset}h (SOP-004 s3).`
    );
  }

  for (const alert of current.alerts) {
    flags.push(`Active alert: ${alert}.`);
  }

  return flags;
}

export function getWeather(params: GetWeatherParams): GetWeatherResult {
  const { location, forecast_hours = DEFAULT_FORECAST_HOURS } = params;

  const hours = Math.min(Math.max(Math.trunc(forecast_hours), 0), MAX_FORECAST_HOURS);

  const district = resolveDistrict(location);
  if (!district) {
    return {
      location: null,
      current: null,
      forecast_hours: hours,
      forecast: [],
      threshold_flags: [],
      error: `Unknown location "${location}".`,
    };
  }

  const entry = getWeatherData().find((w) => w.location === district.name);
  if (!entry) {
    return {
      location: district.name,
      current: null,
      forecast_hours: hours,
      forecast: [],
      threshold_flags: [],
      error: `No weather data for "${district.name}".`,
    };
  }

  const forecast = entry.hourly
    .filter((h) => h.hour_offset <= hours)
    .sort((a, b) => a.hour_offset - b.hour_offset);

  return {
    location: district.name,
    current: entry.current,
    forecast_hours: hours,
    forecast,
    threshold_flags: thresholdFlags(entry.current, forecast),
  };
}
