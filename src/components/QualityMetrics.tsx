"use client";

import { useMemo } from "react";
import type { ChatMessage } from "./ChatPanel";

/**
 * Agent quality for the current session.
 *
 * Computed client-side from what /api/chat already returns, deliberately — not
 * from the LangSmith API. Querying LangSmith from the browser would need the
 * LangSmith key in the client bundle, which is exactly the leak the rest of
 * this project is careful to avoid, and proxying it would mean a new backend
 * route. Everything below is already in the response the browser holds.
 *
 * The trade is honest and worth stating: these numbers cover this browser
 * session only, and reset on reload. LangSmith remains the durable record.
 */

const POLICY_TOOL = "search_city_policies";

interface Props {
  messages: ChatMessage[];
  tracing: { enabled: boolean; project: string | null };
}

export default function QualityMetrics({ messages, tracing }: Props) {
  const stats = useMemo(() => {
    const answers = messages.filter((m) => m.role === "assistant");
    const failures = messages.filter((m) => m.role === "error");

    const times = answers
      .map((a) => a.elapsed_ms)
      .filter((n): n is number => typeof n === "number");

    const calls = answers.flatMap((a) => a.toolCalls ?? []);
    // A tool that catches its own error still reports ok:true, so both signals
    // count here — the same rule the grounding badge uses.
    const callsOk = calls.filter((c) => c.ok && !c.error).length;

    // Only answers that actually looked for a procedure can be graded on
    // grounding. Counting a "which ambulances are free" answer as ungrounded
    // would make the number meaningless.
    const policyAnswers = answers.filter((a) =>
      (a.toolCalls ?? []).some((c) => c.tool === POLICY_TOOL)
    );
    const grounded = policyAnswers.filter((a) => (a.citations?.length ?? 0) > 0).length;

    return {
      answers: answers.length,
      failures: failures.length,
      avgMs: times.length ? times.reduce((a, b) => a + b, 0) / times.length : 0,
      slowestMs: times.length ? Math.max(...times) : 0,
      calls: calls.length,
      callsOk,
      policyAnswers: policyAnswers.length,
      grounded,
      dataOnly: answers.length - policyAnswers.length,
    };
  }, [messages]);

  if (stats.answers === 0) return null;

  const pct = (a: number, b: number) => (b === 0 ? "—" : `${Math.round((a / b) * 100)}%`);

  return (
    <div className="panel">
      <header>
        <h2>Agent quality</h2>
        <span className="badge">this session</span>
      </header>

      <div className="qm">
        <div className="qm-stat">
          <div className="qm-n">{(stats.avgMs / 1000).toFixed(1)}s</div>
          <div className="qm-k">Avg response</div>
          <div className="qm-sub">
            slowest {(stats.slowestMs / 1000).toFixed(1)}s · {stats.answers} answered
            {stats.failures > 0 && ` · ${stats.failures} failed`}
          </div>
        </div>

        <div className="qm-stat">
          <div className={`qm-n ${stats.callsOk < stats.calls ? "warn" : ""}`}>
            {pct(stats.callsOk, stats.calls)}
          </div>
          <div className="qm-k">Tool success</div>
          <div className="qm-sub">
            {stats.callsOk} of {stats.calls} calls
          </div>
        </div>

        <div className="qm-stat">
          <div className={`qm-n ${stats.grounded < stats.policyAnswers ? "warn" : ""}`}>
            {pct(stats.grounded, stats.policyAnswers)}
          </div>
          <div className="qm-k">Grounded</div>
          <div className="qm-sub">
            {stats.grounded} of {stats.policyAnswers} policy question
            {stats.policyAnswers === 1 ? "" : "s"} · {stats.dataOnly} data-only
          </div>
        </div>
      </div>

      <p className="qm-note">
        Computed in the browser from this session&apos;s responses; resets on reload.
        Grounding is measured only over answers that searched the SOPs — a question
        about unit availability has no procedure to be grounded in.
        {tracing.enabled && (
          <> Durable per-node traces are in LangSmith under <code>{tracing.project}</code>.</>
        )}
      </p>
    </div>
  );
}
