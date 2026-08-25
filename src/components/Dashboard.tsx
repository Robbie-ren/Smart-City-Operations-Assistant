"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import ChatPanel, { type ChatMessage, type LiveStep } from "./ChatPanel";
import IncidentList from "./IncidentList";
import IncidentDetail from "./IncidentDetail";
import InsightsPanel from "./InsightsPanel";
import ActivityTimeline from "./ActivityTimeline";
import QualityMetrics from "./QualityMetrics";
import RiskForecast from "./RiskForecast";
import type { DistrictRisk } from "@/lib/agent/risk";
import type { District, Incident, Resource } from "@/lib/types";
import type { CityPosture } from "@/lib/posture";

// Leaflet touches `window` at import time, so the map must never be part of the
// server render.
const CityMap = dynamic(() => import("./CityMap"), {
  ssr: false,
  loading: () => <div className="map-loading">Loading map…</div>,
});

/** Just past the server maxDuration of 60s, so the server error wins when there is one. */
const CLIENT_TIMEOUT_MS = 65_000;

type StatusFilter = "all" | "active" | "resolved";
type SeverityFilter = "all" | "high" | "medium" | "low";

interface Props {
  city: string;
  districts: District[];
  incidents: Incident[];
  resources: Resource[];
  posture: CityPosture;
  risk: DistrictRisk[];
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
  risk,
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
  /** What the agent is doing right now, streamed from the graph as it runs. */
  const [liveSteps, setLiveSteps] = useState<LiveStep[]>([]);

  /**
   * Incidents filed through the report form during this page's lifetime.
   *
   * The server already holds them, so a refresh would pick them up anyway; this
   * only avoids making the operator reload to see what they just filed. The
   * dedupe by id is what keeps the two paths from double-counting after a
   * refresh.
   */
  const [filed, setFiled] = useState<Incident[]>([]);

  const allIncidents = useMemo(() => {
    const seen = new Set(incidents.map((i) => i.id));
    return [...filed.filter((i) => !seen.has(i.id)), ...incidents];
  }, [incidents, filed]);

  const visible = useMemo(
    () =>
      allIncidents.filter(
        (i) =>
          (status === "all" || i.status === status) &&
          (severity === "all" || i.severity === severity) &&
          (district === "all" || i.location === district)
      ),
    [allIncidents, status, severity, district]
  );

  const selected = allIncidents.find((i) => i.id === selectedId) ?? null;

  /**
   * A freshly filed incident is selected straight away, and the filters are
   * relaxed if they would have hidden it — filing a report and seeing nothing
   * happen would read as a failure.
   */
  function onIncidentFiled(incident: Incident) {
    setFiled((prev) => [incident, ...prev]);
    setSelectedId(incident.id);
    if (status === "resolved") setStatus("active");
    if (severity !== "all" && severity !== incident.severity) setSeverity("all");
    if (district !== "all" && district !== incident.location) setDistrict("all");
  }

  // The node path from the latest answered question, so the graph diagram can
  // show the route that question actually took.
  const lastPath =
    [...messages].reverse().find((m) => m.role === "assistant" && m.path)?.path ?? [];

  /**
   * Reads a response body that is supposed to be JSON but might not be.
   *
   * A gateway timeout or a platform error returns an HTML page, and calling
   * .json() on that throws a parse error like "Unexpected token '<'", which
   * tells the operator nothing. This turns it into a usable sentence.
   */
  async function readResponse(
    response: Response
  ): Promise<{ ok: boolean; data: Record<string, unknown> }> {
    try {
      return { ok: response.ok, data: await response.json() };
    } catch {
      return {
        ok: false,
        data: {
          error:
            response.status === 504 || response.status === 502
              ? "The agent did not respond in time and the request was cut off upstream. Try a narrower question."
              : `The server returned an unexpected response (HTTP ${response.status}).`,
        },
      };
    }
  }

  async function ask(question: string, opts?: { focusChat?: boolean }) {
    if (busy || !hasKey) return;

    // A click from the incident card is otherwise invisible: on a narrow
    // viewport the chat sits below the fold, so the question appears somewhere
    // the operator cannot see. Only scroll when the panel is actually offscreen.
    if (opts?.focusChat && typeof window !== "undefined") {
      const panel = document.getElementById("operator-chat");
      const box = panel?.getBoundingClientRect();
      if (box && (box.top < 0 || box.top > window.innerHeight - 120)) {
        panel?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }

    // Only completed exchanges go into history, so a failed turn never poisons
    // the next one.
    const history = messages
      .filter((m) => m.role !== "error")
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

    setMessages((prev) => [...prev, { role: "user", content: question }]);
    setBusy(true);

    // The server caps itself at 60s (maxDuration). This sits just past that so
    // the server's own error message wins when there is one, and the spinner
    // can still never hang forever if the connection simply dies.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);

    const asAnswer = (data: Record<string, unknown>): ChatMessage => ({
      role: "assistant",
      content: data.answer as string,
      path: data.path as string[],
      toolCalls: data.toolCalls as ChatMessage["toolCalls"],
      citations: data.citations as string[],
      elapsed_ms: data.elapsed_ms as number,
      rounds: data.rounds as number,
      intent: data.intent as string | null,
      planReasoning: data.planReasoning as string | null,
      coverageReasoning: data.coverageReasoning as string | null,
    });

    try {
      setLiveSteps([]);

      const streamed = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, history }),
        signal: controller.signal,
      });

      if (streamed.ok && streamed.body) {
        const reader = streamed.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let settled = false;

        // Server-sent events are delimited by a blank line; anything after the
        // last delimiter is a partial frame and must be kept for the next read.
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";

          for (const frame of frames) {
            const line = frame.replace(/^data: /, "").trim();
            if (!line) continue;

            let event: Record<string, unknown>;
            try {
              event = JSON.parse(line);
            } catch {
              continue;
            }

            if (event.type === "step") {
              setLiveSteps((prev) => [
                ...prev.map((s) => ({ ...s, done: true })),
                { node: event.node as string, label: event.label as string },
              ]);
            }

            if (event.type === "tools") {
              setLiveSteps((prev) =>
                prev.map((s, i) =>
                  i === prev.length - 1
                    ? { ...s, tools: event.calls as LiveStep["tools"] }
                    : s
                )
              );
            }

            if (event.type === "done") {
              settled = true;
              setMessages((prev) => [...prev, asAnswer(event)]);
            }

            if (event.type === "error") {
              settled = true;
              setMessages((prev) => [
                ...prev,
                {
                  role: "error",
                  content: (event.error as string) ?? "The agent failed to answer.",
                  detail: event.detail as string | undefined,
                },
              ]);
            }
          }
        }

        // The stream ended without a verdict — treat it as a failure rather
        // than leaving the operator with a question and no reply.
        if (!settled) {
          setMessages((prev) => [
            ...prev,
            {
              role: "error",
              content:
                "The agent's response ended unexpectedly. Nothing was lost — try the question again.",
            },
          ]);
        }
      } else {
        // Streaming unavailable: fall back to the plain request/response route,
        // which is unchanged and always works.
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question, history }),
          signal: controller.signal,
        });
        const { ok, data } = await readResponse(response);

        setMessages((prev) => [
          ...prev,
          ok
            ? asAnswer(data)
            : {
                role: "error",
                content: (data.error as string) ?? "The agent failed to answer.",
                detail: data.detail as string | undefined,
              },
        ]);
      }
    } catch (err) {
      const aborted = (err as Error).name === "AbortError";
      setMessages((prev) => [
        ...prev,
        {
          role: "error",
          content: aborted
            ? `The agent did not respond within ${CLIENT_TIMEOUT_MS / 1000}s, so the request was cancelled. The dashboard data below is unaffected.`
            : `Could not reach the agent: ${(err as Error).message}. Check your connection and try again.`,
        },
      ]);
    } finally {
      clearTimeout(timer);
      setBusy(false);
      setLiveSteps([]);
    }
  }

  // Counted from the merged list, not the server-rendered posture, so the
  // headline figure and its severity breakdown cannot disagree with each other
  // the moment an incident is filed from the report form.
  const activeCounts = useMemo(() => {
    const active = allIncidents.filter((i) => i.status === "active");
    return {
      total: active.length,
      high: active.filter((i) => i.severity === "high").length,
      medium: active.filter((i) => i.severity === "medium").length,
      low: active.filter((i) => i.severity === "low").length,
    };
  }, [allIncidents]);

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
          {/* The public intake page. Same tab, as an operator switching to it is
              changing task rather than opening a reference. */}
          <Link href="/report" className="portal-link">
            Citizen Report Portal →
          </Link>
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
          <div className="stat-n">{activeCounts.total}</div>
          <div className="stat-k">Active incidents</div>
          <div className="stat-sub">
            {activeCounts.high} high · {activeCounts.medium} medium ·{" "}
            {activeCounts.low} low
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
                allIncidents={allIncidents}
                resources={resources}
                onSelect={setSelectedId}
                onAsk={ask}
                busy={busy || !hasKey}
              />
            </div>
          )}

          <ActivityTimeline
            incidents={allIncidents}
            selectedId={selectedId}
            onSelect={setSelectedId}
          />
        </div>

        <div className="stack">
          <ChatPanel
            messages={messages}
            busy={busy}
            liveSteps={liveSteps}
            onSend={ask}
            disabled={!hasKey}
          />
          <RiskForecast assessments={risk} disabled={!hasKey} />
          <QualityMetrics messages={messages} tracing={tracing} />
          <InsightsPanel
            disabled={!hasKey}
            lastPath={lastPath}
            onIncidentFiled={onIncidentFiled}
          />
        </div>
      </div>
    </div>
  );
}
