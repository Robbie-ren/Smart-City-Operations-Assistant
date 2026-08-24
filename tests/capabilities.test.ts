import { findCascadeCandidates, situationStats } from "@/lib/agent/capabilities";
import { getIncidents } from "@/lib/city";

const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

// Only the deterministic halves of the Step 4 capabilities are unit-tested
// here: candidate detection and the situation-report statistics. The narrative
// halves are model output and are covered by the LangSmith eval suite.

describe("findCascadeCandidates", () => {
  it("finds the three seeded clusters as candidate groups", () => {
    const candidates = findCascadeCandidates(180, NOW);
    const locations = candidates.map((c) => c.location).sort();

    expect(locations).toContain("Riverside");
    expect(locations).toContain("Ward 7");
    expect(locations).toContain("Harbor Point");
    expect(locations).toContain("Anna Nagar");
  });

  it("groups the whole Riverside water-main chain together", () => {
    const riverside = findCascadeCandidates(180, NOW).find(
      (c) => c.location === "Riverside"
    )!;

    expect(riverside.incident_ids).toEqual(
      expect.arrayContaining([
        "INC-1001",
        "INC-1002",
        "INC-1003",
        "INC-1004",
        "INC-1005",
      ])
    );
    expect(riverside.span_minutes).toBeLessThanOrEqual(180);
  });

  it("only ever groups active incidents", () => {
    const activeIds = new Set(
      getIncidents(NOW)
        .filter((i) => i.status === "active")
        .map((i) => i.id)
    );

    for (const candidate of findCascadeCandidates(180, NOW)) {
      for (const id of candidate.incident_ids) {
        expect(activeIds.has(id)).toBe(true);
      }
    }
  });

  it("never returns a group of fewer than two incidents", () => {
    for (const candidate of findCascadeCandidates(180, NOW)) {
      expect(candidate.incident_ids.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("splits a group when the time window is too tight to span it", () => {
    const wide = findCascadeCandidates(180, NOW).find((c) => c.location === "Riverside")!;
    const tight = findCascadeCandidates(10, NOW).filter((c) => c.location === "Riverside");

    const tightMax = Math.max(...tight.map((c) => c.incident_ids.length), 0);
    expect(tightMax).toBeLessThan(wide.incident_ids.length);
    for (const candidate of tight) {
      expect(candidate.span_minutes).toBeLessThanOrEqual(10);
    }
  });

  it("returns nothing at a zero window, since no two reports share a minute", () => {
    expect(findCascadeCandidates(0, NOW)).toHaveLength(0);
  });
});

describe("situationStats", () => {
  it("counts incidents consistently", () => {
    const stats = situationStats(NOW);
    expect(stats.total).toBe(37);
    expect(stats.active + stats.resolved).toBe(stats.total);

    const severitySum = Object.values(stats.by_severity).reduce((a, b) => a + b, 0);
    const typeSum = Object.values(stats.by_type).reduce((a, b) => a + b, 0);
    const locationSum = Object.values(stats.by_location).reduce((a, b) => a + b, 0);
    expect(severitySum).toBe(37);
    expect(typeSum).toBe(37);
    expect(locationSum).toBe(37);
  });

  it("computes response times only over resolved incidents", () => {
    const stats = situationStats(NOW);
    expect(stats.response_minutes.count).toBe(stats.resolved);
    expect(stats.response_minutes.fastest).toBeLessThanOrEqual(
      stats.response_minutes.median
    );
    expect(stats.response_minutes.median).toBeLessThanOrEqual(
      stats.response_minutes.slowest
    );
    expect(stats.response_minutes.mean).toBeGreaterThan(0);
  });

  it("reports a mean response time per severity", () => {
    const stats = situationStats(NOW);
    for (const severity of ["low", "medium", "high"]) {
      expect(stats.response_minutes.by_severity).toHaveProperty(severity);
    }
  });

  it("surfaces repeat location/type pairs for the recurring-issues section", () => {
    const stats = situationStats(NOW);
    expect(stats.repeat_location_type.length).toBeGreaterThan(0);

    for (const repeat of stats.repeat_location_type) {
      expect(repeat.count).toBeGreaterThanOrEqual(2);
    }
    // Sorted most frequent first.
    const counts = stats.repeat_location_type.map((r) => r.count);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);

    // Riverside water problems are the headline recurring issue in the seed data.
    expect(
      stats.repeat_location_type.some(
        (r) => r.location === "Riverside" && r.type === "water_issue"
      )
    ).toBe(true);
  });
});
