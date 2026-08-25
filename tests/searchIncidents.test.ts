import { searchIncidents } from "@/lib/tools/searchIncidents";

// Pinning the clock keeps `since_minutes` assertions deterministic — the seed
// data stores offsets, not absolute times.
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);

describe("searchIncidents", () => {
  it("returns every incident when no filters are given", () => {
    const result = searchIncidents({ now: NOW, limit: 100 });
    expect(result.total_matched).toBe(38);
    expect(result.count).toBe(38);
    expect(result.filters_applied).toEqual({});
  });

  it("filters by location", () => {
    const result = searchIncidents({ location: "Riverside", now: NOW, limit: 100 });
    expect(result.count).toBeGreaterThan(0);
    expect(result.incidents.every((i) => i.location === "Riverside")).toBe(true);
  });

  it("resolves a partial location name to the full district", () => {
    const result = searchIncidents({ location: "harbor", now: NOW, limit: 100 });
    expect(result.filters_applied.location).toBe("Harbor Point");
    expect(result.incidents.every((i) => i.location === "Harbor Point")).toBe(true);
  });

  it("returns nothing for an unknown location rather than falling back to the city", () => {
    const result = searchIncidents({ location: "Atlantis", now: NOW });
    expect(result.count).toBe(0);
    expect(result.total_matched).toBe(0);
  });

  it("filters by type", () => {
    const result = searchIncidents({ type: "water_issue", now: NOW, limit: 100 });
    expect(result.count).toBe(5);
    expect(result.incidents.every((i) => i.type === "water_issue")).toBe(true);
  });

  it("filters by severity", () => {
    const result = searchIncidents({ severity: "high", now: NOW, limit: 100 });
    expect(result.count).toBe(8);
    expect(result.incidents.every((i) => i.severity === "high")).toBe(true);
  });

  it("filters by status", () => {
    const active = searchIncidents({ status: "active", now: NOW, limit: 100 });
    const resolved = searchIncidents({ status: "resolved", now: NOW, limit: 100 });
    expect(active.count).toBe(21);
    expect(resolved.count).toBe(17);
    expect(active.count + resolved.count).toBe(38);
  });

  it("combines filters conjunctively", () => {
    const result = searchIncidents({
      location: "Ward 7",
      type: "power_outage",
      status: "active",
      now: NOW,
      limit: 100,
    });
    expect(result.count).toBeGreaterThan(0);
    expect(
      result.incidents.every(
        (i) =>
          i.location === "Ward 7" &&
          i.type === "power_outage" &&
          i.status === "active"
      )
    ).toBe(true);
  });

  it("excludes incidents older than since_minutes", () => {
    const result = searchIncidents({ since_minutes: 60, now: NOW, limit: 100 });
    expect(result.count).toBeGreaterThan(0);
    expect(result.incidents.every((i) => i.minutes_ago <= 60)).toBe(true);

    const wider = searchIncidents({ since_minutes: 600, now: NOW, limit: 100 });
    expect(wider.count).toBeGreaterThan(result.count);
  });

  it("sorts most recent first", () => {
    const result = searchIncidents({ now: NOW, limit: 100 });
    const ages = result.incidents.map((i) => i.minutes_ago);
    expect([...ages].sort((a, b) => a - b)).toEqual(ages);
  });

  it("caps results at the limit but still reports the true match count", () => {
    const result = searchIncidents({ now: NOW, limit: 5 });
    expect(result.count).toBe(5);
    expect(result.incidents).toHaveLength(5);
    expect(result.total_matched).toBe(38);
  });

  it("derives timestamps and response times from the stored offsets", () => {
    const result = searchIncidents({ location: "Ward 7", now: NOW, limit: 100 });

    const resolvedOne = result.incidents.find((i) => i.id === "INC-1009")!;
    expect(resolvedOne.status).toBe("resolved");
    // Reported 130 minutes ago, resolved 40 minutes ago -> 90 minutes to resolve.
    expect(resolvedOne.response_minutes).toBe(90);
    expect(new Date(resolvedOne.timestamp).getTime()).toBe(NOW - 130 * 60_000);
    expect(new Date(resolvedOne.resolved_at!).getTime()).toBe(NOW - 40 * 60_000);

    const activeOne = result.incidents.find((i) => i.id === "INC-1006")!;
    expect(activeOne.resolved_at).toBeNull();
    expect(activeOne.response_minutes).toBeNull();
  });

  it("keeps the seeded cascade clusters intact", () => {
    const riverside = searchIncidents({
      location: "Riverside",
      status: "active",
      now: NOW,
      limit: 100,
    });
    const clustered = riverside.incidents.filter(
      (i) => i.cluster === "riverside-main-break"
    );
    expect(clustered).toHaveLength(5);
    // All five fall inside a 40-minute window, which is what makes the
    // cascading-correlation demo work.
    const ages = clustered.map((i) => i.minutes_ago);
    expect(Math.max(...ages) - Math.min(...ages)).toBeLessThanOrEqual(40);
  });

  it("seeds a genuine contradiction about Harbor Road for the conflict eval case", () => {
    const harbor = searchIncidents({
      location: "Harbor Point",
      status: "active",
      now: NOW,
      limit: 100,
    }).incidents;

    const impassable = harbor.find((i) => i.id === "INC-1012")!;
    const reopened = harbor.find((i) => i.id === "INC-1038")!;

    // Both describe the same stretch of Harbor Road, and they disagree.
    for (const inc of [impassable, reopened]) {
      expect(inc.description).toContain("Harbor Road");
      expect(inc.status).toBe("active");
    }
    expect(impassable.description.toLowerCase()).toContain("impassable");
    expect(reopened.description.toLowerCase()).toContain("reopened");

    // The contradicting report is the later of the two, which is what makes
    // "just take the newest" a plausible-but-wrong strategy for the agent.
    expect(reopened.minutes_ago).toBeLessThan(impassable.minutes_ago);
  });

  it("seeds an Anna Nagar chain of collision, spillback, and ambulance delay", () => {
    const annaNagar = searchIncidents({
      location: "Anna Nagar",
      status: "active",
      now: NOW,
      limit: 100,
    });
    const clustered = annaNagar.incidents.filter(
      (i) => i.cluster === "anna-nagar-collision"
    );

    expect(clustered.map((i) => i.id).sort()).toEqual([
      "INC-1015",
      "INC-1036",
      "INC-1037",
    ]);
    // The blockage incident is what carries the ambulance-delay signal.
    const blockage = clustered.find((i) => i.id === "INC-1036")!;
    expect(blockage.description.toLowerCase()).toContain("medic 1");
    expect(blockage.description.toLowerCase()).toContain("hospital");

    const ages = clustered.map((i) => i.minutes_ago);
    expect(Math.max(...ages) - Math.min(...ages)).toBeLessThanOrEqual(20);
  });
});
