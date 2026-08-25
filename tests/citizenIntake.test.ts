/**
 * Unit tests for the deterministic half of citizen intake: the duplicate
 * matching rules, the department lookup, and how linked complaints surface on
 * incidents.
 *
 * The classification itself is a model call and is covered end to end by
 * `npm run smoke:citizen`.
 */
import {
  DEPARTMENT_BY_TYPE,
  departmentFor,
  findMatchingIncident,
  MERGE_WINDOW_MINUTES,
} from "@/lib/citizenIntake";
import {
  addCitizenReport,
  addReportedIncident,
  citizenReportCounts,
  countCitizenReportsFor,
  getCitizenReportsFor,
  resetReportedIncidents,
} from "@/lib/incidentStore";
import { getIncidents, getDepartments } from "@/lib/city";
import { searchIncidents } from "@/lib/tools/searchIncidents";
import { findCascadeCandidates, situationStats } from "@/lib/agent/capabilities";
import type { IncidentType } from "@/lib/types";

const TYPES: IncidentType[] = [
  "traffic_accident",
  "road_blockage",
  "water_issue",
  "power_outage",
  "complaint",
  "waste",
  "weather",
];

beforeEach(() => resetReportedIncidents());
afterAll(() => resetReportedIncidents());

describe("department lookup", () => {
  it("covers every incident type", () => {
    for (const type of TYPES) {
      expect(departmentFor(type)).toBeTruthy();
    }
  });

  it("only routes to departments that actually exist in the city data", () => {
    // Guards the one way this table can rot: a rename in departments.json that
    // leaves citizen intake pointing at a desk nobody staffs.
    const real = new Set(getDepartments().map((d) => d.name));
    for (const [type, department] of Object.entries(DEPARTMENT_BY_TYPE)) {
      expect({ type, department, exists: real.has(department) }).toEqual({
        type,
        department,
        exists: true,
      });
    }
  });

  it("routes each type to a department that covers it, where one does", () => {
    const departments = getDepartments();
    for (const type of TYPES) {
      const owner = departments.find((d) => d.name === departmentFor(type));
      // `weather` is routed to Emergency Services, which covers it; every other
      // type must likewise be routed to a department listing it under `covers`.
      expect({ type, covers: owner?.covers.includes(type) }).toEqual({
        type,
        covers: true,
      });
    }
  });
});

describe("findMatchingIncident", () => {
  // Riverside has active seeded water incidents; INC-1001 is the oldest at 95m.
  it("matches an active incident of the same type in the same district", () => {
    const match = findMatchingIncident("water_issue", "Riverside");
    expect(match).not.toBeNull();
    expect(match?.type).toBe("water_issue");
    expect(match?.location).toBe("Riverside");
    expect(match?.status).toBe("active");
  });

  it("picks the oldest candidate, as the original report of the problem", () => {
    const match = findMatchingIncident("water_issue", "Riverside");
    const all = getIncidents().filter(
      (i) =>
        i.status === "active" &&
        i.type === "water_issue" &&
        i.location === "Riverside" &&
        i.minutes_ago <= MERGE_WINDOW_MINUTES
    );
    const oldest = Math.max(...all.map((i) => i.minutes_ago));
    expect(match?.minutes_ago).toBe(oldest);
  });

  it("does not match a different type in the same district", () => {
    // Nothing of this type is active in Riverside, so it must create new.
    expect(findMatchingIncident("waste", "Riverside")).toBeNull();
  });

  it("does not match the same type in a different district", () => {
    const match = findMatchingIncident("water_issue", "Old Town");
    expect(match?.location).not.toBe("Riverside");
  });

  it("never matches on an unresolved location", () => {
    // "Unknown" is not a place. Merging on it would attach a complaint to an
    // incident somewhere else entirely.
    expect(findMatchingIncident("water_issue", "Unknown")).toBeNull();
    expect(findMatchingIncident("water_issue", "")).toBeNull();
  });

  it("respects the time window", () => {
    const match = findMatchingIncident("water_issue", "Riverside", Date.now(), 1);
    expect(match).toBeNull();
  });

  it("does not match a resolved incident", () => {
    const resolved = getIncidents().filter((i) => i.status === "resolved");
    expect(resolved.length).toBeGreaterThan(0);

    for (const incident of resolved) {
      const match = findMatchingIncident(
        incident.type,
        incident.location,
        Date.now(),
        100_000
      );
      expect(match?.id).not.toBe(incident.id);
    }
  });

  it("matches an incident that was itself filed at runtime", () => {
    const filed = addReportedIncident({
      type: "waste",
      severity: "low",
      location: "Old Town",
      description: "Bins overflowing on the square.",
      origin: "citizen_report",
      department: departmentFor("waste"),
    });

    expect(findMatchingIncident("waste", "Old Town")?.id).toBe(filed.id);
  });
});

describe("linked complaints", () => {
  it("counts complaints against a seeded incident without mutating it", () => {
    addCitizenReport({
      incident_id: "INC-1001",
      reported_by: "R. Mehta",
      description: "Water is up to the kerb outside the library.",
      location_text: "Riverside Ave",
      merged: true,
    });

    expect(countCitizenReportsFor("INC-1001")).toBe(1);

    const incident = getIncidents().find((i) => i.id === "INC-1001");
    expect(incident?.citizen_report_count).toBe(1);
    // The seeded record itself is untouched: it is still a seed incident.
    expect(incident?.source).toBeUndefined();
  });

  it("accumulates several complaints on one incident rather than duplicating it", () => {
    const before = getIncidents().length;

    for (const name of ["A. Silva", "J. Okafor", "M. Bright"]) {
      addCitizenReport({
        incident_id: "INC-1001",
        reported_by: name,
        description: "Flooding on Riverside Ave.",
        location_text: null,
        merged: true,
      });
    }

    expect(getIncidents().length).toBe(before);
    expect(countCitizenReportsFor("INC-1001")).toBe(3);
    expect(citizenReportCounts().get("INC-1001")).toBe(3);
  });

  it("returns linked complaints newest first", () => {
    const base = Date.UTC(2026, 0, 1, 12, 0, 0);
    addCitizenReport(
      { incident_id: "INC-1001", reported_by: "First", description: "a", location_text: null, merged: true },
      base
    );
    addCitizenReport(
      { incident_id: "INC-1001", reported_by: "Second", description: "b", location_text: null, merged: true },
      base + 60_000
    );

    const reports = getCitizenReportsFor("INC-1001", base + 120_000);
    expect(reports.map((r) => r.reported_by)).toEqual(["Second", "First"]);
    expect(reports[0].minutes_ago).toBe(1);
  });

  it("leaves unrelated incidents at zero", () => {
    addCitizenReport({
      incident_id: "INC-1001",
      reported_by: "A",
      description: "a",
      location_text: null,
      merged: true,
    });

    const other = getIncidents().find((i) => i.id === "INC-1002");
    expect(other?.citizen_report_count).toBeUndefined();
  });

  it("does not carry the complaint photo on the incident object", () => {
    // Same rule as operator photo reports: incidents reach the agent as tool
    // observations, so a base64 image must never ride along.
    addCitizenReport({
      incident_id: "INC-1001",
      reported_by: "A",
      description: "a",
      location_text: null,
      merged: true,
      photo: "data:image/png;base64,AAAA",
    });

    const incident = getIncidents().find((i) => i.id === "INC-1001");
    expect(JSON.stringify(incident)).not.toContain("base64");
  });
});

describe("a citizen-created incident behaves like any other", () => {
  it("is found by search_incidents, cascade grouping and the situation stats", () => {
    const statsBefore = situationStats();

    const incident = addReportedIncident({
      type: "power_outage",
      severity: "high",
      location: "Anna Nagar",
      description: "Citizen report from A. Silva. Whole street is dark.",
      origin: "citizen_report",
      department: departmentFor("power_outage"),
    });

    expect(incident.source).toBe("citizen_report");
    expect(incident.department).toBe("Power Grid Operations");

    const found = searchIncidents({ type: "power_outage", status: "active", limit: 100 });
    expect(found.incidents.map((i) => i.id)).toContain(incident.id);

    const candidates = findCascadeCandidates(180);
    const annaNagar = candidates.find((c) => c.location === "Anna Nagar");
    expect(annaNagar?.incident_ids).toContain(incident.id);

    const statsAfter = situationStats();
    expect(statsAfter.total).toBe(statsBefore.total + 1);
    expect(statsAfter.active).toBe(statsBefore.active + 1);
    expect(statsAfter.by_location["Anna Nagar"]).toBe(
      (statsBefore.by_location["Anna Nagar"] ?? 0) + 1
    );
  });

  it("leaves the seed data untouched when nothing has been submitted", () => {
    const incidents = getIncidents();
    expect(incidents.length).toBe(38);
    expect(incidents.every((i) => i.citizen_report_count === undefined)).toBe(true);
  });
});
