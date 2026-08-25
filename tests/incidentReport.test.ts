/**
 * Unit tests for the deterministic half of multimodal reporting: the store, the
 * text the vision assessment is turned into, and the image guard.
 *
 * The model calls themselves are covered by `npm run smoke:vision`, which runs
 * real images through the real pipeline — mocking a vision model would only
 * prove the mock works.
 */
import {
  addReportedIncident,
  countReportedIncidents,
  getReportDetail,
  getReportedIncidents,
  resetReportedIncidents,
} from "@/lib/incidentStore";
import { getIncidents } from "@/lib/city";
import { searchIncidents } from "@/lib/tools/searchIncidents";
import { findCascadeCandidates } from "@/lib/agent/capabilities";
import { assertUsableImage, composeReportText } from "@/lib/agent/vision";
import type { ImageAssessment } from "@/lib/types";

const PIXEL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const assessment = (over: Partial<ImageAssessment> = {}): ImageAssessment => ({
  visible: "Water across both lanes of a road, two cars partly submerged.",
  identifiable: true,
  unclear_reason: null,
  type: "water_issue",
  severity: "high",
  location_hint: null,
  safety_concerns: [],
  confidence: 0.9,
  ...over,
});

// The store is module state shared by every test in this file.
beforeEach(() => resetReportedIncidents());
afterAll(() => resetReportedIncidents());

describe("reported incident store", () => {
  it("files an incident that looks like any other active incident", () => {
    const incident = addReportedIncident({
      type: "water_issue",
      severity: "high",
      location: "Riverside",
      description: "Water across Riverside Ave.",
    });

    expect(incident.id).toBe("INC-2001");
    expect(incident.status).toBe("active");
    expect(incident.response_minutes).toBeNull();
    expect(incident.resolved_at).toBeNull();
    expect(incident.cluster).toBeNull();
    expect(incident.source).toBe("operator_report");
    expect(Date.parse(incident.timestamp)).not.toBeNaN();
  });

  it("ages a report as the clock moves, like the seed data does", () => {
    const filedAt = Date.UTC(2026, 0, 1, 12, 0, 0);
    addReportedIncident(
      {
        type: "waste",
        severity: "low",
        location: "Old Town",
        description: "Bin overflowing.",
      },
      filedAt
    );

    const [now] = getReportedIncidents(filedAt);
    expect(now.minutes_ago).toBe(0);

    const [later] = getReportedIncidents(filedAt + 45 * 60_000);
    expect(later.minutes_ago).toBe(45);
  });

  it("never reports a negative age if the clock moves backwards", () => {
    const filedAt = Date.UTC(2026, 0, 1, 12, 0, 0);
    addReportedIncident(
      {
        type: "complaint",
        severity: "low",
        location: "Ward 7",
        description: "Noise.",
      },
      filedAt
    );

    const [incident] = getReportedIncidents(filedAt - 10 * 60_000);
    expect(incident.minutes_ago).toBe(0);
  });

  it("flags that a photo exists without carrying the image itself", () => {
    // This is the guard that keeps base64 out of model prompts: incidents go to
    // the agent as tool observations, so the image must not ride along.
    const incident = addReportedIncident({
      type: "road_blockage",
      severity: "medium",
      location: "Harbor Point",
      description: "Tree down.",
      photo: PIXEL,
      photo_assessment: assessment({ type: "road_blockage" }),
    });

    expect(incident.has_photo).toBe(true);
    expect(JSON.stringify(incident)).not.toContain("base64");

    const detail = getReportDetail(incident.id);
    expect(detail?.photo).toBe(PIXEL);
    expect(detail?.assessment?.type).toBe("road_blockage");
  });

  it("reports has_photo false when a report was text only", () => {
    const incident = addReportedIncident({
      type: "complaint",
      severity: "low",
      location: "Ward 7",
      description: "Streetlight flickering.",
    });

    expect(incident.has_photo).toBe(false);
    expect(getReportDetail(incident.id)?.photo).toBeNull();
  });

  it("is case-insensitive looking up a report, and null for an unknown id", () => {
    const incident = addReportedIncident({
      type: "waste",
      severity: "low",
      location: "Old Town",
      description: "Fly-tipping.",
      photo: PIXEL,
    });

    expect(getReportDetail(incident.id.toLowerCase())?.photo).toBe(PIXEL);
    expect(getReportDetail("INC-1001")).toBeNull();
  });

  it("bounds how many reports it holds, dropping the oldest", () => {
    for (let n = 0; n < 20; n++) {
      addReportedIncident({
        type: "waste",
        severity: "low",
        location: "Old Town",
        description: `Report ${n}`,
        photo: PIXEL,
      });
    }

    expect(countReportedIncidents()).toBe(12);
    // The first eight are gone; ids keep counting up rather than being reused.
    expect(getReportDetail("INC-2001")).toBeNull();
    expect(getReportDetail("INC-2020")).not.toBeNull();
  });
});

describe("a filed incident joins the rest of the system", () => {
  it("appears in the incident log alongside the seed data", () => {
    const before = getIncidents().length;

    addReportedIncident({
      type: "water_issue",
      severity: "high",
      location: "Riverside",
      description: "Water across Riverside Ave.",
    });

    const after = getIncidents();
    expect(after.length).toBe(before + 1);
    expect(after[0].id).toBe("INC-2001");
  });

  it("is found by the agent's own search_incidents tool, unmodified", () => {
    addReportedIncident({
      type: "power_outage",
      severity: "high",
      location: "Anna Nagar",
      description: "Lines down across the arterial.",
    });

    const byType = searchIncidents({ type: "power_outage", status: "active", limit: 100 });
    expect(byType.incidents.map((i) => i.id)).toContain("INC-2001");

    const byLocation = searchIncidents({ location: "Anna Nagar", limit: 100 });
    expect(byLocation.incidents.map((i) => i.id)).toContain("INC-2001");

    // And it respects filters like any other incident.
    const wrongDistrict = searchIncidents({ location: "Old Town", limit: 100 });
    expect(wrongDistrict.incidents.map((i) => i.id)).not.toContain("INC-2001");
  });

  it("is picked up by the cascade pre-filter when it lands near other incidents", () => {
    const before = findCascadeCandidates(180);
    const riversideBefore = before.find((c) => c.location === "Riverside");
    expect(riversideBefore).toBeDefined();

    addReportedIncident({
      type: "water_issue",
      severity: "high",
      location: "Riverside",
      description: "Water still rising on Riverside Ave.",
    });

    const after = findCascadeCandidates(180);
    const riversideAfter = after.find((c) => c.location === "Riverside");
    expect(riversideAfter?.incident_ids).toContain("INC-2001");
    expect(riversideAfter?.incident_ids.length).toBe(
      (riversideBefore?.incident_ids.length ?? 0) + 1
    );
  });

  it("leaves the seed data untouched when nothing has been reported", () => {
    // The whole eval suite depends on this: an empty store must be invisible.
    const incidents = getIncidents();
    expect(incidents.length).toBe(38);
    expect(incidents.every((i) => i.source === undefined)).toBe(true);
  });
});

describe("composeReportText", () => {
  it("passes the operator's note through on its own when there is no photo", () => {
    const text = composeReportText(null, "water main burst on riverside ave");
    expect(text).toContain("water main burst on riverside ave");
    expect(text).not.toContain("Photo");
  });

  it("labels the photo analysis as an analysis rather than as fact", () => {
    const text = composeReportText(assessment(), null);
    expect(text).toContain("Analysis of the photo");
    expect(text).toContain("appears to show a water issue");
  });

  it("carries a legible sign through so the classifier can resolve a district", () => {
    const text = composeReportText(
      assessment({ location_hint: "Riverside Ave" }),
      null
    );
    expect(text).toContain("Riverside Ave");
  });

  it("says the photo could not be classified rather than omitting it", () => {
    const text = composeReportText(
      assessment({
        identifiable: false,
        type: null,
        severity: null,
        unclear_reason: "The image is an indoor scene.",
      }),
      "something is wrong outside my building"
    );

    expect(text).toContain("could not be classified");
    expect(text).toContain("indoor scene");
    // The operator's own words must survive — they are all the classifier has.
    expect(text).toContain("something is wrong outside my building");
  });

  it("includes visible hazards", () => {
    const text = composeReportText(
      assessment({ safety_concerns: ["deep water", "live cable in the water"] }),
      null
    );
    expect(text).toContain("live cable in the water");
  });
});

describe("assertUsableImage", () => {
  it("accepts an inline PNG data URL", () => {
    expect(() => assertUsableImage(PIXEL)).not.toThrow();
  });

  it("rejects a remote URL, which would make the server fetch an arbitrary address", () => {
    expect(() => assertUsableImage("https://example.com/photo.jpg")).toThrow(
      /data URL/i
    );
  });

  it("rejects a non-image data URL", () => {
    expect(() => assertUsableImage("data:text/html;base64,PGgxPmhpPC9oMT4=")).toThrow(
      /data URL/i
    );
  });

  it("rejects an SVG data URL, which can carry script", () => {
    expect(() =>
      assertUsableImage("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")
    ).toThrow(/data URL/i);
  });

  it("rejects an image far over the size limit", () => {
    const huge = `data:image/png;base64,${"A".repeat(6_000_001)}`;
    expect(() => assertUsableImage(huge)).toThrow(/too large/i);
  });
});
