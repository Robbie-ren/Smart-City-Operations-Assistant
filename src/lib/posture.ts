/**
 * The headline numbers on the dashboard summary bar.
 *
 * These are derived statistics, not separate seed data — everything here is
 * computed from the incident log, the weather feed, and department status, so
 * the summary bar can never disagree with the panels underneath it.
 */
import { getDepartments, getIncidents, getWeatherData } from "@/lib/city";
import type { DepartmentStatus } from "@/lib/types";

/**
 * How much of a department's service counts as operational at each status.
 * "elevated" is deliberately not a full 1.0 — a department running hot is
 * coping, not unaffected.
 */
const OPERATIONAL_WEIGHT: Record<DepartmentStatus, number> = {
  normal: 1,
  elevated: 0.85,
  strained: 0.5,
  critical: 0,
};

export interface CityPosture {
  activeIncidents: number;
  resolvedIncidents: number;

  /** High-severity active incidents plus districts under a weather warning. */
  alerts: number;
  alertBreakdown: {
    highSeverityActive: number;
    weatherWarnings: number;
  };

  servicesOperationalPct: number;
  services: Array<{
    name: string;
    status: DepartmentStatus;
    weight: number;
  }>;
}

export function cityPosture(now: number = Date.now()): CityPosture {
  const incidents = getIncidents(now);
  const active = incidents.filter((i) => i.status === "active");

  const highSeverityActive = active.filter((i) => i.severity === "high").length;
  const weatherWarnings = getWeatherData().reduce(
    (total, district) => total + district.current.alerts.length,
    0
  );

  const departments = getDepartments();
  const services = departments.map((d) => ({
    name: d.name,
    status: d.status,
    weight: OPERATIONAL_WEIGHT[d.status],
  }));

  const operational =
    services.reduce((sum, s) => sum + s.weight, 0) / Math.max(services.length, 1);

  return {
    activeIncidents: active.length,
    resolvedIncidents: incidents.length - active.length,
    alerts: highSeverityActive + weatherWarnings,
    alertBreakdown: { highSeverityActive, weatherWarnings },
    servicesOperationalPct: Math.round(operational * 100),
    services,
  };
}

/**
 * Incidents that belong to the same seeded cascade as this one.
 *
 * The `cluster` label is used here purely for display. The agent is never shown
 * it — cascade detection has to infer the link from timing and description.
 */
export function relatedIncidents(incidentId: string, now: number = Date.now()) {
  const incidents = getIncidents(now);
  const target = incidents.find((i) => i.id === incidentId);
  if (!target?.cluster) return [];

  return incidents
    .filter((i) => i.cluster === target.cluster && i.id !== target.id)
    .sort((a, b) => b.minutes_ago - a.minutes_ago);
}
