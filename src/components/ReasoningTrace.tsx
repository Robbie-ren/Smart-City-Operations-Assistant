"use client";

import type { ToolCallView } from "./ChatPanel";

/**
 * The step-by-step record of one agent run, reconstructed entirely from data
 * the graph already returns — the planner's intent and reasoning, the tool
 * calls grouped by round, the coverage check's verdict, and the citations
 * synthesis ended up with.
 *
 * Nothing here is inferred or re-derived: every line corresponds to something
 * a node actually produced, which is the point of showing it at all.
 */

interface Props {
  path: string[];
  rounds?: number;
  intent?: string | null;
  planReasoning?: string | null;
  coverageReasoning?: string | null;
  toolCalls?: ToolCallView[];
  citations?: string[];
  elapsedMs?: number;
}

const NODE_LABEL: Record<string, string> = {
  plan_response: "Router / planner",
  execute_tools: "Tool execution",
  assess_coverage: "Reflection",
  synthesize_answer: "Synthesis",
};

export default function ReasoningTrace({
  path,
  rounds,
  intent,
  planReasoning,
  coverageReasoning,
  toolCalls = [],
  citations = [],
  elapsedMs,
}: Props) {
  // Group calls by the round that produced them, so a two-hop run reads as two
  // distinct execution steps rather than one flat list.
  const byRound = new Map<number, ToolCallView[]>();
  for (const call of toolCalls) {
    const r = call.round ?? 1;
    byRound.set(r, [...(byRound.get(r) ?? []), call]);
  }
  const roundNumbers = [...byRound.keys()].sort((a, b) => a - b);

  const steps: Array<{ node: string; body: React.ReactNode }> = [];

  if (path.includes("plan_response")) {
    steps.push({
      node: "plan_response",
      body: (
        <>
          {intent && (
            <div className="rt-line">
              <span className="rt-key">read as</span> {intent}
            </div>
          )}
          {planReasoning && <div className="rt-quote">{planReasoning}</div>}
          <div className="rt-line">
            <span className="rt-key">planned</span>{" "}
            {toolCalls.length === 0
              ? "no tool calls — answering conversationally"
              : `${byRound.get(1)?.length ?? 0} tool call(s)`}
          </div>
        </>
      ),
    });
  }

  for (const r of roundNumbers) {
    const calls = byRound.get(r) ?? [];
    steps.push({
      node: "execute_tools",
      body: (
        <>
          <div className="rt-line">
            <span className="rt-key">round {r}</span> {calls.length} call(s) run concurrently
          </div>
          {calls.map((call, i) => (
            <div className="rt-call" key={i}>
              <span className={`rt-status ${call.ok && !call.error ? "ok" : "err"}`}>
                {call.ok && !call.error ? "✓" : "✕"}
              </span>
              <div>
                <div className="rt-call-name">
                  {call.tool}
                  <span className="rt-args">({JSON.stringify(call.args)})</span>
                  <span className="rt-ms">{call.duration_ms}ms</span>
                </div>
                {call.reason && <div className="rt-why">{call.reason}</div>}
                {call.error && <div className="rt-error">{call.error}</div>}
              </div>
            </div>
          ))}
        </>
      ),
    });

    // The reflection step sits between rounds, and again before synthesis.
    const isLastRound = r === roundNumbers[roundNumbers.length - 1];
    if (path.includes("assess_coverage") && (!isLastRound || coverageReasoning)) {
      steps.push({
        node: "assess_coverage",
        body: isLastRound ? (
          <>
            {coverageReasoning && <div className="rt-quote">{coverageReasoning}</div>}
            <div className="rt-line">
              <span className="rt-key">verdict</span> enough gathered — write the answer
            </div>
          </>
        ) : (
          <div className="rt-line">
            <span className="rt-key">verdict</span> gap found — another tool round
            requested
          </div>
        ),
      });
    }
  }

  steps.push({
    node: "synthesize_answer",
    body: (
      <>
        <div className="rt-line">
          <span className="rt-key">cited</span>{" "}
          {citations.length > 0 ? citations.join("; ") : "no SOP used"}
        </div>
        {elapsedMs !== undefined && (
          <div className="rt-line">
            <span className="rt-key">total</span> {(elapsedMs / 1000).toFixed(1)}s
            {rounds ? ` across ${rounds} tool round(s)` : ""}
          </div>
        )}
      </>
    ),
  });

  return (
    <details className="rt">
      <summary>
        Reasoning trace
        <span className="rt-summary-hint">
          {steps.length} steps · {path.join(" → ")}
        </span>
      </summary>

      <ol className="rt-steps">
        {steps.map((step, i) => (
          <li key={i}>
            <div className="rt-node">
              <span className="rt-node-id">{step.node}</span>
              <span className="rt-node-role">{NODE_LABEL[step.node] ?? ""}</span>
            </div>
            <div className="rt-body">{step.body}</div>
          </li>
        ))}
      </ol>
    </details>
  );
}
