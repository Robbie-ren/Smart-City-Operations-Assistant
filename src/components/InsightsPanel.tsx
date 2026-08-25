"use client";

import { useState } from "react";
import GraphDiagram from "./GraphDiagram";
import ReportIncident from "./ReportIncident";
import type { Incident } from "@/lib/types";
import type {
  CascadeAnalysis,
  IncidentClassification,
  PriorityRanking,
  SituationReport,
} from "@/lib/agent/schemas";
import type { CascadeCandidate } from "@/lib/agent/capabilities";

type Tab = "priorities" | "cascades" | "sitrep" | "classify" | "report" | "graph";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "priorities", label: "Priorities" },
  { id: "cascades", label: "Cascades" },
  { id: "sitrep", label: "Situation report" },
  { id: "classify", label: "Classify" },
  { id: "report", label: "Report incident" },
  { id: "graph", label: "How this works" },
];

interface GraphInfo {
  nodes: Array<{ id: string; role: string; detail: string }>;
  edges: Array<{ from: string; to: string; when?: string }>;
  tools: Array<{ name: string; description: string }>;
  models: { fast: string; quality: string };
  max_tool_rounds: number;
}

const SAMPLE_REPORT =
  "caller says theres water shooting up out of the road on riverside ave near 4th, whole streets flooding and a cars stuck in it";

interface InsightsPanelProps {
  disabled: boolean;
  /** Node path taken by the most recent chat answer, highlighted in the diagram. */
  lastPath?: string[];
  /** Bubbles a newly filed incident up to the dashboard's incident list. */
  onIncidentFiled: (incident: Incident) => void;
}

export default function InsightsPanel({
  disabled,
  lastPath = [],
  onIncidentFiled,
}: InsightsPanelProps) {
  const [tab, setTab] = useState<Tab>("priorities");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [priorities, setPriorities] = useState<PriorityRanking | null>(null);
  const [cascades, setCascades] = useState<{
    analysis: CascadeAnalysis;
    candidates: CascadeCandidate[];
  } | null>(null);
  const [sitrep, setSitrep] = useState<SituationReport | null>(null);
  const [sitrepStats, setSitrepStats] = useState<unknown>(null);
  const [emailState, setEmailState] = useState<string | null>(null);
  const [emailing, setEmailing] = useState(false);
  const [classification, setClassification] = useState<IncidentClassification | null>(
    null
  );
  const [graph, setGraph] = useState<GraphInfo | null>(null);
  const [rawText, setRawText] = useState(SAMPLE_REPORT);

  async function run(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/capabilities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Request failed");

      if (action === "priorities") setPriorities(data.ranking);
      if (action === "cascades")
        setCascades({ analysis: data.analysis, candidates: data.candidates });
      if (action === "sitrep") {
        setSitrep(data.report);
        setSitrepStats(data.stats);
        // A freshly generated report has not been emailed yet.
        setEmailState(null);
      }
      if (action === "classify") setClassification(data.classification);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  /**
   * Emails the report currently on screen.
   *
   * It posts the generated report rather than asking the server to regenerate:
   * the operator is sending the words they just read, and regenerating would
   * cost another model call and could produce different ones.
   */
  async function emailSitrep() {
    if (!sitrep || emailing) return;
    setEmailing(true);
    setEmailState(null);

    try {
      const response = await fetch("/api/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sitrep", report: sitrep, stats: sitrepStats }),
      });
      const data = await response.json();

      if (data.sent) setEmailState("Sent.");
      else if (data.skipped) setEmailState(`Not sent — ${data.reason}.`);
      else setEmailState(data.error ?? "The email could not be sent.");
    } catch (err) {
      setEmailState((err as Error).message);
    } finally {
      setEmailing(false);
    }
  }

  async function loadGraph() {
    if (graph) return;
    setBusy(true);
    try {
      const response = await fetch("/api/graph");
      setGraph(await response.json());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const selectTab = (next: Tab) => {
    setTab(next);
    if (next === "graph") void loadGraph();
  };

  return (
    <div className="panel">
      <header>
        <h2>Agent insights</h2>
        <div className="tabs">
          {TABS.map((t) => (
            <button
              key={t.id}
              className="tab"
              aria-selected={tab === t.id}
              onClick={() => selectTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      <div className="insight-body">
        {error && (
          <p style={{ color: "var(--high)" }} className="small">
            {error}
          </p>
        )}

        {tab === "priorities" && (
          <>
            <p className="muted small">
              Ranks every active incident by severity, cascading effect, and impact on the
              city&apos;s ability to respond to the next incident.
            </p>
            <button
              className="btn"
              disabled={busy || disabled}
              onClick={() => run("priorities")}
            >
              {busy ? <span className="spinner" /> : "Rank active incidents"}
            </button>

            {priorities && (
              <div style={{ marginTop: 14 }}>
                <p>{priorities.summary}</p>
                {priorities.ranking.map((item) => (
                  <div className="rank-row" key={item.incident_id}>
                    <div className="rank-n">{item.rank}</div>
                    <div>
                      <div style={{ fontFamily: "var(--mono)", fontSize: 12 }}>
                        {item.incident_id}{" "}
                        <span className="muted">score {item.priority_score}</span>
                      </div>
                      <div className="factor">
                        <b>Severity:</b> {item.severity_factor}
                      </div>
                      <div className="factor">
                        <b>Cascade:</b> {item.cascade_factor}
                      </div>
                      <div className="factor">
                        <b>Response impact:</b> {item.response_impact}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {tab === "cascades" && (
          <>
            <p className="muted small">
              Incidents close in time and place are grouped in code; the model then decides
              which groups are genuinely causal and narrates the chain. It is not shown the
              seed data&apos;s cluster labels.
            </p>
            <button
              className="btn"
              disabled={busy || disabled}
              onClick={() => run("cascades", { window_minutes: 180 })}
            >
              {busy ? <span className="spinner" /> : "Detect cascades"}
            </button>

            {cascades && (
              <div style={{ marginTop: 14 }}>
                <p className="muted small">
                  Pre-filter found {cascades.candidates.length} proximity groups:{" "}
                  {cascades.candidates
                    .map((c) => `${c.location} (${c.incident_ids.length})`)
                    .join(", ")}
                </p>
                {cascades.analysis.chains.map((chain) => (
                  <div className="chain" key={chain.chain_id}>
                    <strong>{chain.title}</strong>{" "}
                    <span className="muted small">
                      · {chain.location} · confidence {chain.confidence}
                    </span>
                    <div className="chain-flow">{chain.incident_ids.join("  →  ")}</div>
                    <p style={{ margin: "6px 0" }}>{chain.narrative}</p>
                    <p className="factor">
                      <b>Operationally:</b> {chain.operational_implication}
                    </p>
                  </div>
                ))}
                {cascades.analysis.unlinked_incident_ids.length > 0 && (
                  <p className="muted small">
                    Unlinked: {cascades.analysis.unlinked_incident_ids.join(", ")}
                  </p>
                )}
              </div>
            )}
          </>
        )}

        {tab === "sitrep" && (
          <>
            <p className="muted small">
              Counts and response times are computed in code and quoted by the model;
              response times are simulated for this exercise.
            </p>
            <button
              className="btn"
              disabled={busy || disabled}
              onClick={() => run("sitrep")}
            >
              {busy ? <span className="spinner" /> : "Generate situation report"}
            </button>

            {sitrep && (
              <div style={{ marginTop: 14 }}>
                <p>
                  <strong>{sitrep.headline}</strong>
                </p>
                <p>
                  <b>Active.</b> {sitrep.active_summary}
                </p>
                <p>
                  <b>Resolved.</b> {sitrep.resolved_summary}
                </p>
                <p>
                  <b>Response times.</b> {sitrep.response_time_commentary}
                </p>

                <p>
                  <b>Recurring issues</b>
                </p>
                <ul>
                  {sitrep.recurring_issues.map((issue, i) => (
                    <li key={i} style={{ marginBottom: 6 }}>
                      {issue.issue}
                      <div className="factor">
                        <b>Evidence:</b> {issue.evidence}
                      </div>
                      <div className="factor">
                        <b>Recommended:</b> {issue.recommendation}
                      </div>
                    </li>
                  ))}
                </ul>

                <p>
                  <b>Watch items</b>
                </p>
                <ul>
                  {sitrep.watch_items.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>

                <div className="email-row">
                  <button
                    className="btn ghost"
                    disabled={emailing}
                    onClick={emailSitrep}
                  >
                    {emailing ? <span className="spinner" /> : "Email me this report"}
                  </button>
                  {emailState && <span className="muted small">{emailState}</span>}
                </div>
              </div>
            )}
          </>
        )}

        {tab === "classify" && (
          <>
            <p className="muted small">
              Turns a raw, informal report into structured JSON: type, severity, district,
              and the department that should own it.
            </p>
            <textarea
              className="free"
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Paste a raw incident report…"
            />
            <button
              className="btn"
              style={{ marginTop: 8 }}
              disabled={busy || disabled || !rawText.trim()}
              onClick={() => run("classify", { text: rawText })}
            >
              {busy ? <span className="spinner" /> : "Classify report"}
            </button>

            {classification && (
              <div style={{ marginTop: 14 }}>
                <dl className="kv">
                  <dt>Type</dt>
                  <dd>{classification.type.replace(/_/g, " ")}</dd>
                  <dt>Severity</dt>
                  <dd
                    style={{
                      color: `var(--${classification.severity})`,
                      fontWeight: 600,
                    }}
                  >
                    {classification.severity}
                  </dd>
                  <dt>Location</dt>
                  <dd>{classification.location}</dd>
                  <dt>Confidence</dt>
                  <dd>{(classification.confidence * 100).toFixed(0)}%</dd>
                  <dt>Owner</dt>
                  <dd>{classification.suggested_department}</dd>
                </dl>
                <p className="factor" style={{ marginTop: 8 }}>
                  {classification.reasoning}
                </p>
              </div>
            )}
          </>
        )}

        {tab === "report" && (
          <ReportIncident disabled={disabled} onFiled={onIncidentFiled} />
        )}

        {tab === "graph" && (
          <>
            {!graph && <p className="muted small">Loading graph…</p>}
            {graph && (
              <>
                <GraphDiagram
                  nodes={graph.nodes}
                  activePath={lastPath}
                  maxToolRounds={graph.max_tool_rounds}
                />

                <p className="muted small" style={{ marginTop: 14 }}>
                  Every operator question runs through these four nodes.
                </p>
                {graph.nodes.map((node) => (
                  <div className="graph-node" key={node.id}>
                    <div className="n">{node.id}</div>
                    <div className="r">{node.role}</div>
                    <div className="small muted">{node.detail}</div>
                  </div>
                ))}

                <p style={{ marginTop: 12 }}>
                  <b>Edges</b>
                </p>
                <ul className="small muted">
                  {graph.edges.map((edge, i) => (
                    <li key={i}>
                      <code>{edge.from}</code> → <code>{edge.to}</code>
                      {edge.when ? ` (${edge.when})` : ""}
                    </li>
                  ))}
                </ul>

                <p style={{ marginTop: 12 }}>
                  <b>Tools</b>
                </p>
                <ul className="small muted">
                  {graph.tools.map((tool) => (
                    <li key={tool.name}>
                      <code>{tool.name}</code>
                    </li>
                  ))}
                </ul>

                <p className="small muted" style={{ marginTop: 12 }}>
                  Models: <code>{graph.models.fast}</code> for planning and reflection,{" "}
                  <code>{graph.models.quality}</code> for synthesis and analysis.
                </p>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
