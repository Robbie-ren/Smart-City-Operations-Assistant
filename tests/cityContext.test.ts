import { getTrafficStatus, congestionRank } from "@/lib/tools/getTrafficStatus";
import { getWeather } from "@/lib/tools/getWeather";
import { getDepartmentStatus } from "@/lib/tools/getDepartmentStatus";
import { resolveDistrict, getDistrictNames } from "@/lib/city";

describe("resolveDistrict", () => {
  it("matches exactly, case-insensitively, and on partials", () => {
    expect(resolveDistrict("Harbor Point")?.name).toBe("Harbor Point");
    expect(resolveDistrict("harbor point")?.name).toBe("Harbor Point");
    expect(resolveDistrict("harbor")?.name).toBe("Harbor Point");
    expect(resolveDistrict("ward 7")?.name).toBe("Ward 7");
  });

  it("resolves street and landmark names to their district", () => {
    expect(resolveDistrict("Dock Street")?.name).toBe("Harbor Point");
    expect(resolveDistrict("guild row")?.name).toBe("Old Town");
    expect(resolveDistrict("Innovation Ave")?.name).toBe("Ward 7");
    expect(resolveDistrict("Riverside Bridge")?.name).toBe("Riverside");
    expect(resolveDistrict("Anna Nagar Hospital")?.name).toBe("Anna Nagar");
    expect(resolveDistrict("Ward 7 main road")?.name).toBe("Ward 7");
  });

  it("returns null for an unknown place", () => {
    expect(resolveDistrict("Gotham")).toBeNull();
    expect(resolveDistrict("")).toBeNull();
  });

  it("knows the five seeded districts", () => {
    expect(getDistrictNames()).toHaveLength(5);
  });
});

describe("getTrafficStatus", () => {
  it("returns city-wide segments when no location is given", () => {
    const result = getTrafficStatus();
    expect(result.scope).toBe("city-wide");
    expect(result.count).toBe(16);
  });

  it("scopes to one district", () => {
    const result = getTrafficStatus({ location: "Ward 7" });
    expect(result.scope).toBe("Ward 7");
    expect(result.segments.every((s) => s.location === "Ward 7")).toBe(true);
  });

  it("sorts worst-congested first and reports the worst level", () => {
    const result = getTrafficStatus({ location: "Riverside" });
    const ranks = result.segments.map((s) => congestionRank(s.congestion_level));
    expect([...ranks].sort((a, b) => b - a)).toEqual(ranks);
    expect(result.worst_level).toBe("gridlock");
  });

  it("lists impassable segments separately from merely slow ones", () => {
    const result = getTrafficStatus({ location: "Harbor Point" });
    expect(result.blocked_segments).toContain("Harbor Road (Gate 3 - Dock St)");
    // Dock Street is heavy but still moving, so it is not "blocked".
    expect(result.blocked_segments).not.toContain("Dock Street");
  });

  it("errors on an unknown location", () => {
    const result = getTrafficStatus({ location: "Springfield" });
    expect(result.error).toBeDefined();
    expect(result.count).toBe(0);
  });
});

describe("getWeather", () => {
  it("returns current conditions and a default 6-hour forecast", () => {
    const result = getWeather({ location: "Harbor Point" });
    expect(result.location).toBe("Harbor Point");
    expect(result.current?.condition).toBe("storm");
    expect(result.forecast_hours).toBe(6);
    expect(result.forecast).toHaveLength(6);
  });

  it("honours a requested forecast length", () => {
    expect(getWeather({ location: "Riverside", forecast_hours: 3 }).forecast).toHaveLength(3);
  });

  it("clamps the forecast to the 12 hours of data available", () => {
    const result = getWeather({ location: "Riverside", forecast_hours: 48 });
    expect(result.forecast_hours).toBe(12);
    expect(result.forecast).toHaveLength(12);
  });

  it("returns the forecast in chronological order", () => {
    const offsets = getWeather({ location: "Old Town", forecast_hours: 12 }).forecast.map(
      (h) => h.hour_offset
    );
    expect([...offsets].sort((a, b) => a - b)).toEqual(offsets);
  });

  it("flags the SOP-004 wind threshold when gusts exceed 80 km/h", () => {
    const result = getWeather({ location: "Harbor Point" });
    expect(result.threshold_flags.some((f) => f.includes("80 km/h"))).toBe(true);
  });

  it("flags the SOP-004 rainfall threshold when rain exceeds 15 mm/h", () => {
    const result = getWeather({ location: "Old Town" });
    expect(result.threshold_flags.some((f) => f.includes("15 mm/h"))).toBe(true);
  });

  it("raises no threshold flags in a quiet district", () => {
    const result = getWeather({ location: "Ward 7", forecast_hours: 1 });
    expect(result.threshold_flags).toHaveLength(0);
  });

  it("surfaces active alerts", () => {
    const result = getWeather({ location: "Harbor Point" });
    expect(
      result.threshold_flags.some((f) => f.includes("Coastal storm surge warning"))
    ).toBe(true);
  });

  it("errors on an unknown location", () => {
    const result = getWeather({ location: "Atlantis" });
    expect(result.error).toBeDefined();
    expect(result.current).toBeNull();
  });
});

describe("getDepartmentStatus", () => {
  it("matches an exact department name", () => {
    const result = getDepartmentStatus({ department: "Water & Utilities" });
    expect(result.matched).toBe(true);
    expect(result.department?.status).toBe("critical");
  });

  it("matches loosely on a single word", () => {
    expect(getDepartmentStatus({ department: "water" }).department?.name).toBe(
      "Water & Utilities"
    );
    expect(getDepartmentStatus({ department: "sanitation" }).department?.name).toBe(
      "Sanitation"
    );
  });

  it("is case-insensitive", () => {
    expect(getDepartmentStatus({ department: "EMERGENCY SERVICES" }).matched).toBe(true);
  });

  it("reports the known departments when it cannot match", () => {
    const result = getDepartmentStatus({ department: "Ministry of Silly Walks" });
    expect(result.matched).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.known_departments).toHaveLength(6);
  });

  it("rejects an empty department name", () => {
    expect(getDepartmentStatus({ department: "  " }).matched).toBe(false);
  });
});
