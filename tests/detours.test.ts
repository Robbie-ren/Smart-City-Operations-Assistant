/**
 * Tests for the pre-authored closure scenarios.
 *
 * The matching is what matters here. A lookup that is too eager returns a
 * diversion for the wrong road, which is worse than returning none — so the
 * negative cases carry as much weight as the positive ones.
 */
import {
  NO_DETOUR_DATA,
  detourForSegment,
  detourSummary,
  findDetour,
  getDetours,
} from "@/lib/detours";
import { getTrafficStatus } from "@/lib/tools/getTrafficStatus";
import { getTrafficSegments } from "@/lib/city";

describe("scenario data", () => {
  it("defines a handful of scenarios, each on a real traffic segment", () => {
    const segmentIds = new Set(getTrafficSegments().map((s) => s.id));
    const scenarios = getDetours();

    expect(scenarios.length).toBeGreaterThanOrEqual(3);
    for (const scenario of scenarios) {
      expect({ id: scenario.id, real: segmentIds.has(scenario.segment_id) }).toEqual({
        id: scenario.id,
        real: true,
      });
    }
  });

  it("names each closed segment exactly as the traffic data does", () => {
    const byId = new Map(getTrafficSegments().map((s) => [s.id, s.segment]));
    for (const scenario of getDetours()) {
      expect(scenario.closed_segment).toBe(byId.get(scenario.segment_id));
    }
  });

  it("gives every scenario a drawable path and an impact estimate", () => {
    for (const scenario of getDetours()) {
      expect(scenario.path.length).toBeGreaterThanOrEqual(2);
      for (const [lat, lng] of scenario.path) {
        expect(typeof lat).toBe("number");
        expect(typeof lng).toBe("number");
      }
      expect(scenario.estimated_impact).toMatch(/\d/);
      expect(scenario.alternate_route.length).toBeGreaterThan(0);
    }
  });

  it("uses a unique scenario id per segment", () => {
    const ids = getDetours().map((d) => d.id);
    const segments = getDetours().map((d) => d.segment_id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(segments).size).toBe(segments.length);
  });
});

describe("findDetour", () => {
  it("matches on the segment id", () => {
    expect(findDetour("what about SEG-07")?.segment_id).toBe("SEG-07");
  });

  it("matches on the full segment name", () => {
    expect(findDetour("Harbor Road (Gate 3 - Dock St) is shut")?.id).toBe("DET-01");
  });

  it("matches on an alias, case-insensitively", () => {
    expect(findDetour("close MARKET LANE tonight")?.id).toBe("DET-04");
    expect(findDetour("the anna nagar arterial is blocked")?.id).toBe("DET-03");
  });

  it("matches an alias only as a whole word", () => {
    // "market" must not fire on "supermarket" — a partial match here would
    // attach the Old Town diversion to an unrelated report.
    expect(findDetour("supermarket delivery bay is full")).toBeNull();
  });

  it("returns null for a road with no scenario", () => {
    expect(findDetour("Innovation Ave is closed")).toBeNull();
    expect(findDetour("Ward 7 Ring Road")).toBeNull();
  });

  it("does not fall back to matching on district alone", () => {
    // "Somewhere in Harbor Point" is not the same road as Harbor Road.
    expect(findDetour("something is happening in Harbor Point")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(findDetour("")).toBeNull();
  });
});

describe("what the agent sees", () => {
  it("attaches the scenario to a segment that has one", () => {
    const summary = detourSummary("SEG-04");
    expect(typeof summary).toBe("object");
    expect(summary).toMatchObject({
      alternate_route: "Route via Riverside West Loop and 4th Street",
    });
  });

  it("states plainly that there is no data, rather than omitting the field", () => {
    // This is the whole point: an absent field is something a model has to
    // notice, an explicit sentence is something it can quote.
    expect(detourSummary("SEG-13")).toBe(NO_DETOUR_DATA);
    expect(detourForSegment("SEG-13")).toBeNull();
  });

  it("puts alternate_route on every segment the traffic tool returns", () => {
    const result = getTrafficStatus();
    expect(result.segments.length).toBeGreaterThan(0);
    for (const segment of result.segments) {
      expect(segment.alternate_route).toBeDefined();
    }
  });

  it("carries the scenario through the traffic tool for a covered segment", () => {
    const harbor = getTrafficStatus({ location: "Harbor Point" });
    const seg07 = harbor.segments.find((s) => s.id === "SEG-07");
    expect(seg07?.alternate_route).toMatchObject({
      alternate_route: "Route via Port Access Ramp and Dock Street",
    });
  });

  it("carries the no-data sentence through for an uncovered segment", () => {
    const ward7 = getTrafficStatus({ location: "Ward 7" });
    expect(ward7.segments.length).toBeGreaterThan(0);
    for (const segment of ward7.segments) {
      expect(segment.alternate_route).toBe(NO_DETOUR_DATA);
    }
  });
});
