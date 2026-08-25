/**
 * Unit tests for the deterministic halves of the two forecasting capabilities.
 *
 * The risk rules are the whole point of Feature 1, so they are tested directly
 * rather than through the model: a rule that fires on weather alone, or on
 * history alone, would be a false positive an operator would learn to ignore.
 */
import { assessRisk, flaggedAreas } from "@/lib/agent/risk";
import {
  IMPACT_MAP,
  departmentsInvolved,
  qualifiesForCoordination,
} from "@/lib/coordinationRules";
import { GUST_THRESHOLD_KPH, RAIN_THRESHOLD_MM_H } from "@/lib/tools/getWeather";
import { getDepartments, getIncidents } from "@/lib/city";
import { resetReportedIncidents, addReportedIncident } from "@/lib/incidentStore";
import type { Incident, IncidentType } from "@/lib/types";

const TYPES: IncidentType[] = [
  "traffic_accident",
  "road_blockage",
  "water_issue",
  "power_outage",
  "complaint",
  "waste",
  "weather",
];

const incident = (over: Partial<Incident> = {}): Incident => ({
  id: "INC-9001",
  type: "water_issue",
  severity: "high",
  location: "Riverside",
  status: "active",
  description: "Main break.",
  cluster: null,
  minutes_ago: 5,
  timestamp: new Date().toISOString(),
  resolved_at: null,
  response_minutes: null,
  ...over,
});

beforeEach(() => resetReportedIncidents());
afterAll(() => resetReportedIncidents());

describe("risk rules — both halves are required", () => {
  it("covers every district", () => {
    expect(assessRisk().map((a) => a.location).sort()).toEqual(
      ["Anna Nagar", "Harbor Point", "Old Town", "Riverside", "Ward 7"].sort()
    );
  });

  it("flags Riverside for surface water: rain over threshold AND water history", () => {
    const riverside = assessRisk().find((a) => a.location === "Riverside");

    expect(riverside?.peak_rain_mm_h).toBeGreaterThanOrEqual(RAIN_THRESHOLD_MM_H);
    expect(riverside?.history.water_issue ?? 0).toBeGreaterThanOrEqual(2);
    expect(riverside?.signals.some((s) => s.rule === "surface_water")).toBe(true);
    expect(riverside?.level).not.toBe("none");
  });

  it("does NOT flag Harbor Point for surface water despite heavier rain", () => {
    // The case that proves the rule needs both halves: Harbor Point has the
    // worst rainfall in the city and no water incident has ever been logged
    // there, so a weather-only rule would produce a false positive here.
    const harbor = assessRisk().find((a) => a.location === "Harbor Point");

    expect(harbor?.peak_rain_mm_h).toBeGreaterThan(RAIN_THRESHOLD_MM_H);
    expect(harbor?.history.water_issue ?? 0).toBeLessThan(2);
    expect(harbor?.signals.some((s) => s.rule === "surface_water")).toBe(false);
  });

  it("flags Harbor Point on the wind rules instead, where it does have history", () => {
    const harbor = assessRisk().find((a) => a.location === "Harbor Point");

    expect(harbor?.peak_gust_kph).toBeGreaterThanOrEqual(GUST_THRESHOLD_KPH);
    expect(harbor?.signals.map((s) => s.rule).sort()).toEqual([
      "wind_debris",
      "wind_power",
    ]);
  });

  it("does not flag Ward 7 at all — calm weather, so history is irrelevant", () => {
    const ward7 = assessRisk().find((a) => a.location === "Ward 7");

    expect(ward7?.peak_rain_mm_h).toBeLessThan(RAIN_THRESHOLD_MM_H);
    expect(ward7?.peak_gust_kph).toBeLessThan(GUST_THRESHOLD_KPH);
    // Ward 7 *does* have a power-outage history; only the weather half is missing.
    expect(ward7?.history.power_outage ?? 0).toBeGreaterThanOrEqual(2);
    expect(ward7?.signals).toHaveLength(0);
    expect(ward7?.level).toBe("none");
  });

  it("records both halves of every rule it fires, with numbers", () => {
    for (const area of assessRisk()) {
      for (const signal of area.signals) {
        expect(signal.weather).toMatch(/\d/);
        expect(signal.history).toMatch(/\d/);
        expect(signal.expects).toBeTruthy();
      }
    }
  });

  it("escalates to high on two signals, or one alongside a live alert", () => {
    for (const area of assessRisk()) {
      if (area.signals.length === 0) {
        expect(area.level).toBe("none");
      } else if (area.signals.length >= 2) {
        expect(area.level).toBe("high");
      } else {
        expect(area.level).toBe(area.alerts.length > 0 ? "high" : "elevated");
      }
    }
  });

  it("sorts flagged areas with high risk first", () => {
    const flagged = flaggedAreas(assessRisk());
    const levels = flagged.map((f) => f.level);
    expect(levels.indexOf("elevated") === -1 || levels.lastIndexOf("high") < levels.indexOf("elevated")).toBe(true);
  });

  it("counts incidents filed at runtime, not just the seed log", () => {
    const before = assessRisk().find((a) => a.location === "Ward 7");

    addReportedIncident({
      type: "water_issue",
      severity: "high",
      location: "Ward 7",
      description: "Runtime report.",
    });

    const after = assessRisk().find((a) => a.location === "Ward 7");
    expect((after?.history.water_issue ?? 0) - (before?.history.water_issue ?? 0)).toBe(1);
  });
});

describe("coordination eligibility", () => {
  it("requires high severity", () => {
    expect(qualifiesForCoordination(incident({ severity: "high" }))).toBe(true);
    expect(qualifiesForCoordination(incident({ severity: "medium" }))).toBe(false);
    expect(qualifiesForCoordination(incident({ severity: "low" }))).toBe(false);
  });

  it("requires the incident to still be active", () => {
    expect(qualifiesForCoordination(incident({ status: "resolved" }))).toBe(false);
  });

  it("excludes a type handled by a single department", () => {
    // A plan naming one department is just a task, so `complaint` is excluded.
    expect(IMPACT_MAP.complaint.secondary).toHaveLength(0);
    expect(qualifiesForCoordination(incident({ type: "complaint" }))).toBe(false);
  });

  it("qualifies at least one real active incident in the seed data", () => {
    const eligible = getIncidents().filter(qualifiesForCoordination);
    expect(eligible.length).toBeGreaterThan(0);
  });
});

describe("department impact map", () => {
  it("covers every incident type", () => {
    for (const type of TYPES) expect(IMPACT_MAP[type]).toBeDefined();
  });

  it("only names departments that exist in the city data", () => {
    // The way this table rots is a rename in departments.json leaving a plan
    // assigning work to a desk nobody staffs.
    const real = new Set(getDepartments().map((d) => d.name));
    for (const type of TYPES) {
      for (const name of departmentsInvolved(type, "high")) {
        expect({ type, name, exists: real.has(name) }).toEqual({
          type,
          name,
          exists: true,
        });
      }
    }
  });

  it("never lists a department twice", () => {
    for (const type of TYPES) {
      const involved = departmentsInvolved(type, "high");
      expect(involved).toHaveLength(new Set(involved).size);
    }
  });

  it("adds Emergency Services at high severity, not below", () => {
    expect(departmentsInvolved("water_issue", "high")).toContain("Emergency Services");
    expect(departmentsInvolved("water_issue", "medium")).not.toContain(
      "Emergency Services"
    );
  });

  it("does not duplicate Emergency Services where it already leads", () => {
    const involved = departmentsInvolved("traffic_accident", "high");
    expect(involved.filter((d) => d === "Emergency Services")).toHaveLength(1);
  });

  it("puts the lead department first", () => {
    for (const type of TYPES) {
      const involved = departmentsInvolved(type);
      if (involved.length > 0) expect(involved[0]).toBe(IMPACT_MAP[type].lead);
    }
  });
});
