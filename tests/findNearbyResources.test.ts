import { findNearbyResources } from "@/lib/tools/findNearbyResources";
import { haversineKm } from "@/lib/geo";

describe("haversineKm", () => {
  it("is zero for the same point", () => {
    expect(haversineKm(40.758, -73.9855, 40.758, -73.9855)).toBe(0);
  });

  it("is symmetric", () => {
    const a = haversineKm(40.758, -73.9855, 40.705, -74.015);
    const b = haversineKm(40.705, -74.015, 40.758, -73.9855);
    expect(a).toBeCloseTo(b, 10);
  });

  it("computes a plausible distance between two districts", () => {
    // Anna Nagar to Harbor Point is roughly 6-7 km apart in the seeded geography.
    const km = haversineKm(40.758, -73.9855, 40.705, -74.015);
    expect(km).toBeGreaterThan(5);
    expect(km).toBeLessThan(8);
  });
});

describe("findNearbyResources", () => {
  it("returns resources near a known district, nearest first", () => {
    const result = findNearbyResources({ location: "Riverside" });
    expect(result.origin).toBe("Riverside");
    expect(result.count).toBeGreaterThan(0);

    const distances = result.resources.map((r) => r.distance_km);
    expect([...distances].sort((a, b) => a - b)).toEqual(distances);
  });

  it("reports an error for an unknown location instead of returning everything", () => {
    const result = findNearbyResources({ location: "Nowhere-on-Sea" });
    expect(result.error).toBeDefined();
    expect(result.count).toBe(0);
    expect(result.resources).toHaveLength(0);
  });

  it("filters by resource type", () => {
    const result = findNearbyResources({
      location: "Anna Nagar",
      resource_type: "ambulance",
      radius_km: 10,
    });
    expect(result.count).toBeGreaterThan(0);
    expect(result.resources.every((r) => r.type === "ambulance")).toBe(true);
  });

  it("respects the radius", () => {
    const tight = findNearbyResources({ location: "Anna Nagar", radius_km: 1 });
    const wide = findNearbyResources({ location: "Anna Nagar", radius_km: 15 });

    expect(wide.count).toBeGreaterThan(tight.count);
    expect(tight.resources.every((r) => r.distance_km <= 1)).toBe(true);
    expect(wide.resources.every((r) => r.distance_km <= 15)).toBe(true);
  });

  it("includes deployed units by default and counts both states", () => {
    const result = findNearbyResources({ location: "Riverside", radius_km: 10 });
    expect(result.available_count + result.deployed_count).toBe(result.count);
    expect(result.deployed_count).toBeGreaterThan(0);
  });

  it("excludes deployed units when only_available is set", () => {
    const result = findNearbyResources({
      location: "Riverside",
      radius_km: 10,
      only_available: true,
    });
    expect(result.resources.every((r) => r.status === "available")).toBe(true);
    expect(result.deployed_count).toBe(0);
  });

  it("uses a 5 km default radius", () => {
    const result = findNearbyResources({ location: "Old Town" });
    expect(result.radius_km).toBe(5);
    expect(result.resources.every((r) => r.distance_km <= 5)).toBe(true);
  });
});
