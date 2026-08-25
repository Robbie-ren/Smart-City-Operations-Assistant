import { getTrafficSegments, resolveDistrict } from "@/lib/city";
import { detourSummary } from "@/lib/detours";
import type { CongestionLevel, TrafficSegment } from "@/lib/types";

/**
 * A segment plus whatever the closure lookup knows about it.
 *
 * `alternate_route` is present on EVERY segment, either as a scenario or as the
 * literal string "No predefined alternate route data for this segment.". That
 * is deliberate: an absent field is something a model has to notice, whereas an
 * explicit "no data" is something it can quote. It is what stops a plausible
 * diversion being invented for a road nobody planned one for.
 */
export interface TrafficSegmentWithDetour extends TrafficSegment {
  alternate_route:
    | string
    | { alternate_route: string; estimated_impact: string; caveats: string };
}

export interface GetTrafficStatusParams {
  location?: string;
}

export interface GetTrafficStatusResult {
  scope: string;
  count: number;
  worst_level: CongestionLevel | null;
  blocked_segments: string[];
  segments: TrafficSegmentWithDetour[];
  error?: string;
}

const SEVERITY_ORDER: CongestionLevel[] = [
  "free_flow",
  "light",
  "moderate",
  "heavy",
  "gridlock",
];

export function congestionRank(level: CongestionLevel): number {
  return SEVERITY_ORDER.indexOf(level);
}

/**
 * Returns traffic segments for one district, or the whole city when no
 * location is given. Sorted worst-first so the operator sees problems first.
 */
export function getTrafficStatus(
  params: GetTrafficStatusParams = {}
): GetTrafficStatusResult {
  const { location } = params;

  let segments = getTrafficSegments();
  let scope = "city-wide";

  if (location) {
    const district = resolveDistrict(location);
    if (!district) {
      return {
        scope: location,
        count: 0,
        worst_level: null,
        blocked_segments: [],
        segments: [],
        error: `Unknown location "${location}".`,
      };
    }
    scope = district.name;
    segments = segments.filter((s) => s.location === district.name);
  }

  const sorted = [...segments].sort(
    (a, b) => congestionRank(b.congestion_level) - congestionRank(a.congestion_level)
  );

  const worst = sorted.length > 0 ? sorted[0].congestion_level : null;

  return {
    scope,
    count: sorted.length,
    worst_level: worst,
    // A segment at zero speed is impassable, not merely slow — that distinction
    // is what drives rerouting decisions.
    blocked_segments: sorted
      .filter((s) => s.avg_speed_kph === 0)
      .map((s) => s.segment),
    segments: sorted.map((segment) => ({
      ...segment,
      alternate_route: detourSummary(segment.id),
    })),
  };
}
