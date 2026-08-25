"use client";

import { useState } from "react";
import type { DistrictRisk } from "@/lib/agent/risk";
import type { RiskForecast as Forecast } from "@/lib/agent/schemas";

/**
 * The flags themselves are computed in code and arrive as a server prop, so
 * this panel is fully populated on first paint with no model call and no
 * spinner. The button adds the model's phrasing on top of the same flags —
 * which is why the reasons are readable whether or not anyone presses it.
 */
interface Props {
  assessments: DistrictRisk[];
  disabled: boolean;
}

const RULE_LABEL: Record<string, string> = {
  surface_water: "Surface water",
  wind_power: "Wind vs. power network",
  wind_debris: "Wind debris on roads",
};

export default function RiskForecast({ assessments, disabled }: Props) {
  const [forecast, setForecast] = useState<Forecast | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const flagged = assessments
    .filter((a) => a.level !== "none")
    .sort((a, b) => {
      if (a.level !== b.level) return a.level === "high" ? -1 : 1;
      return b.signals.length - a.signals.length;
    });
  const clear = assessments.filter((a) => a.level === "none");

  async function explain() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/capabilities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "risk" }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Request failed");
      setForecast(data.forecast);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const narrative = (location: string) =>
    forecast?.areas.filter((area) => area.location === location) ?? [];

  return (
    <div className="panel">
      <header>
        <h2>Risk forecast</h2>
        <span className="badge">
          {flagged.length === 0 ? "nothing flagged" : `${flagged.length} flagged`}
        </span>
      </header>

      <div className="panel-body">
        <p className="muted small" style={{ marginTop: 0 }}>
          Rule-based, not statistical. A district is flagged only where a weather
          threshold <em>and</em> its own incident history line up — either alone is not a
          risk.
        </p>

        {flagged.length === 0 && (
          <p className="small">
            No district currently meets both halves of a rule.
          </p>
        )}

        {flagged.map((area) => (
          <div className={`risk-row risk-${area.level}`} key={area.location}>
            <div className="risk-head">
              <span className="risk-loc">{area.location}</span>
              <span className={`risk-level ${area.level}`}>{area.level}</span>
              <span className="muted small">
                rain {area.peak_rain_mm_h} mm/h · gusts {area.peak_gust_kph} km/h
                {area.active_incidents > 0 && ` · ${area.active_incidents} active`}
              </span>
            </div>

            {area.signals.map((signal) => (
              <div className="risk-signal" key={signal.rule}>
                <div className="risk-rule">{RULE_LABEL[signal.rule] ?? signal.rule}</div>
                {/* Both halves of the rule, so the flag can be checked rather than trusted. */}
                <div className="small">{signal.weather}</div>
                <div className="small muted">and {signal.history}</div>
              </div>
            ))}

            {narrative(area.location).map((area2, i) => (
              <div className="risk-narrative" key={i}>
                <div>
                  <b>Watch for:</b> {area2.watch_for}
                </div>
                <div>
                  <b>Do now:</b> {area2.recommended_action}
                </div>
              </div>
            ))}

            {area.alerts.length > 0 && (
              <div className="risk-alerts">{area.alerts.join(" · ")}</div>
            )}
          </div>
        ))}

        {clear.length > 0 && (
          <p className="muted small" style={{ marginTop: 10 }}>
            Not flagged: {clear.map((a) => a.location).join(", ")}.
          </p>
        )}

        {flagged.length > 0 && (
          <button
            className="btn ghost"
            style={{ marginTop: 10 }}
            disabled={busy || disabled}
            onClick={explain}
          >
            {busy ? <span className="spinner" /> : forecast ? "Refresh assessment" : "Assess these risks"}
          </button>
        )}

        {forecast && (
          <>
            <p style={{ marginTop: 12 }}>{forecast.summary}</p>
            <p className="muted small">{forecast.caveat}</p>
          </>
        )}

        {error && (
          <p className="small" style={{ color: "var(--high)" }}>
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
