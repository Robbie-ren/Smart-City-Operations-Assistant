import { getResources, resolveDistrict } from "@/lib/city";
import { haversineKm, roundKm } from "@/lib/geo";
import type { ResourceType, ResourceWithDistance } from "@/lib/types";

export interface FindNearbyResourcesParams {
  location: string;
  resource_type?: ResourceType;
  radius_km?: number;
  /** When true, deployed units are excluded from the list entirely. */
  only_available?: boolean;
}

export interface FindNearbyResourcesResult {
  origin: string | null;
  radius_km: number;
  count: number;
  available_count: number;
  deployed_count: number;
  resources: ResourceWithDistance[];
  error?: string;
}

const DEFAULT_RADIUS_KM = 5;

/**
 * Finds resources within a radius of a district centre, nearest first.
 *
 * Deployed units are returned alongside available ones by default: an operator
 * deciding whether to reassign needs to see what is committed and where.
 */
export function findNearbyResources(
  params: FindNearbyResourcesParams
): FindNearbyResourcesResult {
  const {
    location,
    resource_type,
    radius_km = DEFAULT_RADIUS_KM,
    only_available = false,
  } = params;

  const district = resolveDistrict(location);
  if (!district) {
    return {
      origin: null,
      radius_km,
      count: 0,
      available_count: 0,
      deployed_count: 0,
      resources: [],
      error: `Unknown location "${location}".`,
    };
  }

  let resources: ResourceWithDistance[] = getResources()
    .map((r) => ({
      ...r,
      distance_km: roundKm(haversineKm(district.lat, district.lng, r.lat, r.lng)),
    }))
    .filter((r) => r.distance_km <= radius_km);

  if (resource_type) {
    resources = resources.filter((r) => r.type === resource_type);
  }
  if (only_available) {
    resources = resources.filter((r) => r.status === "available");
  }

  resources.sort((a, b) => a.distance_km - b.distance_km);

  return {
    origin: district.name,
    radius_km,
    count: resources.length,
    available_count: resources.filter((r) => r.status === "available").length,
    deployed_count: resources.filter((r) => r.status === "deployed").length,
    resources,
  };
}
