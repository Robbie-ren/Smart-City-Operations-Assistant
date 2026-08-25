"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import ChatPanel, { type ChatMessage } from "./ChatPanel";
import IncidentList from "./IncidentList";
import IncidentDetail from "./IncidentDetail";
import InsightsPanel from "./InsightsPanel";
import type { District, Incident, Resource } from "@/lib/types";
import type { CityPosture } from "@/lib/posture";

// Leaflet touches `window` at import time, so the map must never be part of the
// server render.
const CityMap = dynamic(() => import("./CityMap"), {
  ssr: false,
  loading: () => <div className="map-loading">Loading map…</div>,
});

type StatusFilter = "all" | "active" | "resolved";
type SeverityFilter = "all" | "high" | "medium" | "low";

interface Props {
  city: string;
  districts: District[];
  incidents: Incident[];
  resources: Resource[];
  posture: CityPosture;
  tracing: { enabled: boolean; project: string | null };
  models: { fast: string; quality: string };
  hasKey: boolean;
}

export default function Dashboard({
  city,
  districts,
  incidents,
  resources,
  posture,
  tracing,
  models,
  hasKey,
}: Props) {
  const [status, setStatus] = useState<StatusFilter>("active");
  const [severity, setSeverity] = useState<SeverityFilter>("all");
  const [district, setDistrict] = useState<string>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [busy, setBusy] = useState(false);

  const visible = useMemo(
    () =>
      incidents.filter(
        (i) =>
          (status === "all" || i.status === status) &&
          (severity === "all" || i.severity === severity) &&
          (district === "all" || i.location === district)
      ),
    [incidents, status, severity, district]
  );

  const selected = incidents.find((i) => i.id === selectedId) ?? null;

  // The node path from the latest answered question, so the graph diagram can
  // show the route that question actually took.
  const lastPath =
    [...messages].reverse().find((m) => m.role === "assistant" && m.path)?.path ?? [];

  async function ask(question: string) {
    if (busy || !hasKey) return;

    // Only completed exchanges go into history, so a failed turn never poisons
    // the next one.
    const history = messages
      .filter((m) => m.role !== "error")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    setMessages((prev) => [...prev, { role: "user", content: question }]);
    setBusy(true);

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, history }),
      });
      const data = await response.json();

      setMessages((prev) => [
        ...prev,
        response.ok
          ? {
              role: "assistant",
              content: data.answer,
              path: data.path,
              toolCalls: data.toolCalls,
              citations: data.citations,
              elapsed_ms: data.elapsed_ms,
            }
          : {
              role: "error",
              content: data.error ?? "The agent failed to answer.",
            },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: "error", content: (err as Error).message },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const severityCounts = useMemo(() => {
    const active = incidents.filter((i) => i.status === "active");
    return {
      high: active.filter((i) => i.severity === "high").length,
      medium: active.filter((i) => i.severity === "medium").length,
      low: active.filter((i) => i.severity === "low").length,
    };
  }, [incidents]);

  return (
    <div className="shell">
      <div className="masthead">
        <div>
          <h1>{city} — Operations Assistant</h1>
          <div className="sub">
            Simulated city data. The assistant advises the operator; it does not
            dispatch or act on its own.
          </div>
        </div>
        <div className="badges">
          <span className={`badge ${hasKey ? "on" : "off"}`}>
            {hasKey ? "agent ready" : "OPENAI_API_KEY missing"}
          </span>
          <span className={`badge ${tracing.enabled ? "on" : "off"}`}>
            {tracing.enabled ? `tracing → ${tracing.project}` : "tracing off"}
          </span>
          <span className="badge">
            {models.fast} / {models.quality}
          </span>
        </div>
      </div>

      {/* Summary bar */}
      <div className="summary">
        <div className="stat">
          <div className="stat-n">{posture.activeIncidents}</div>
          <div className="stat-k">Active incidents</div>
          <div className="stat-sub">
            {severityCounts.high} high · {severityCounts.medium} medium ·{" "}
            {severityCounts.low} low
          </div>
        </div>

        <div className="stat alert">
          <div className="stat-n">{posture.alerts}</div>
          <div className="stat-k">Alerts</div>
          <div className="stat-sub">
            {posture.alertBreakdown.highSeverityActive} high-severity ·{" "}
            {posture.alertBreakdown.weatherWarnings} weather
          </div>
        </div>

        <div className="stat">
          <div className="stat-n">{posture.servicesOperationalPct}%</div>
          <div className="stat-k">Services operational</div>
          <div className="stat-bar" aria-hidden>
            <span style={{ width: `${posture.servicesOperationalPct}%` }} />
          </div>
          <div className="stat-sub">
            {posture.services.filter((s) => s.status === "critical").length} critical ·{" "}
            {posture.services.filter((s) => s.status === "strained").length} strained
          </div>
        </div>

        <div className="stat">
          <div className="stat-n">{posture.resolvedIncidents}</div>
          <div className="stat-k">Resolved</div>
          <div className="stat-sub">in the reporting period</div>
        </div>
      </div>

      <div className="columns">
        <div className="stack">
          <div className="panel">
            <header>
              <h2>City map</h2>
              <span className="badge">{visible.length} shown</span>
            </header>
            <CityMap
              districts={districts}
              incidents={visible}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </div>

          <div className="panel">
            <header>
              <h2>Incidents ({visible.length})</h2>
              <div className="filters">
                {(["all", "active", "resolved"] as StatusFilter[]).map((value) => (
                  <button
                    key={value}
                    className="chip"
                    aria-pressed={status === value}
                    onClick={() => setStatus(value)}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </header>

            <div className="filter-row">
              {(["all", "high", "medium", "low"] as SeverityFilter[]).map((value) => (
                <button
                  key={value}
                  className="chip"
                  aria-pressed={severity === value}
                  onClick={() => setSeverity(value)}
                >
                  {value}
                </button>
              ))}
              <span className="filter-sep" />
              <button
                className="chip"
                aria-pressed={district === "all"}
                onClick={() => setDistrict("all")}
              >
                all districts
              </button>
              {districts.map((d) => (
                <button
                  key={d.name}
                  className="chip"
                  aria-pressed={district === d.name}
                  onClick={() => setDistrict(d.name)}
                >
                  {d.name}
                </button>
              ))}
            </div>

            <IncidentList
              incidents={visible}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </div>

          {selected && (
            <div className="panel">
              <header>
                <h2>Incident detail</h2>
                <button className="chip" onClick={() => setSelectedId(null)}>
                  close
                </button>
              </header>
              <IncidentDetail
                incident={selected}
                allIncidents={incidents}
                resources={resources}
                onSelect={setSelectedId}
                onAsk={ask}
                busy={busy || !hasKey}
              />
            </div>
          )}
        </div>

        <div className="stack">
          <ChatPanel messages={messages} busy={busy} onSend={ask} disabled={!hasKey} />
          <InsightsPanel disabled={!hasKey} lastPath={lastPath} />
        </div>
      </div>
    </div>
  );
}
