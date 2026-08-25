"use client";

import { useEffect, useRef, useState } from "react";
import Markdown from "./Markdown";
import ReasoningTrace from "./ReasoningTrace";
import GroundingBadge from "./GroundingBadge";

export interface ToolCallView {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  duration_ms: number;
  /** Which tool round produced this call. */
  round?: number;
  /** The planner’s one-line justification for making this call. */
  reason?: string;
  /** Set when the tool reported a failure, including one it caught itself. */
  error?: string | null;
}

/** One node of the graph, as it is executing. Streamed from the run itself. */
export interface LiveStep {
  node: string;
  label: string;
  done?: boolean;
  tools?: Array<{ tool: string; ok: boolean; duration_ms: number; error?: string | null }>;
}

export interface ChatMessage {
  role: "user" | "assistant" | "error";
  content: string;
  path?: string[];
  toolCalls?: ToolCallView[];
  citations?: string[];
  elapsed_ms?: number;
  rounds?: number;
  intent?: string | null;
  planReasoning?: string | null;
  coverageReasoning?: string | null;
  /** Technical detail for an error, shown collapsed under the message. */
  detail?: string;
}

const SUGGESTIONS = [
  "What's happening in Riverside right now?",
  "What are my top three priorities and why?",
  "A water main burst and the road is sinking — what does procedure say?",
  "Why are there so many incidents in Ward 7?",
  "Which units are free near Harbor Point?",
];

interface Props {
  messages: ChatMessage[];
  busy: boolean;
  liveSteps?: LiveStep[];
  onSend: (question: string) => void;
  disabled: boolean;
}

export default function ChatPanel({
  messages,
  busy,
  liveSteps = [],
  onSend,
  disabled,
}: Props) {
  const [draft, setDraft] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, busy]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const question = draft.trim();
    if (!question || busy || disabled) return;
    setDraft("");
    onSend(question);
  };

  return (
    <div className="panel" id="operator-chat">
      <header>
        <h2>Operator chat</h2>
        <span className="badge">LangGraph agent</span>
      </header>

      <div className="chat-log" ref={logRef}>
        {messages.length === 0 && !busy && (
          <div className="empty-state">
            <div className="empty-title">Ask the operations assistant</div>
            <div className="muted small">
            Ask about incidents, resources, traffic, weather, or what the city&apos;s
            standard operating procedures require. The agent reads the city data and
              cites the SOPs it used — it advises, it does not dispatch.
            </div>

            <div className="empty-label">Try one of these</div>
            <div className="empty-examples">
              {SUGGESTIONS.slice(0, 4).map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  disabled={disabled}
                  onClick={() => setDraft(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message, i) => (
          <div key={i} className={`msg ${message.role}`}>
            {message.role === "assistant" ? (
              <Markdown text={message.content} />
            ) : (
              message.content
            )}

            {message.role === "error" && message.detail && (
              <details className="trace-more" style={{ marginTop: 6 }}>
                <summary>technical detail</summary>
                <div className="trace-lines">{message.detail}</div>
              </details>
            )}

            {message.role === "assistant" && message.path && (
              <div className="trace">
                {/* The headline tag: which tools produced this answer. Kept
                    first and plain, because making the agent's reasoning
                    visible is the point of showing it at all. */}
                <div className="used">
                  used:{" "}
                  {message.toolCalls && message.toolCalls.length > 0 ? (
                    message.toolCalls.map((call, j) => (
                      <span
                        key={j}
                        className={`tool-tag${call.ok ? "" : " failed"}`}
                        title={JSON.stringify(call.args)}
                      >
                        {call.tool}
                      </span>
                    ))
                  ) : (
                    <span className="tool-tag none">no tools</span>
                  )}
                </div>

                <GroundingBadge
                  toolCalls={message.toolCalls}
                  citations={message.citations}
                />

                <ReasoningTrace
                  path={message.path}
                  rounds={message.rounds}
                  intent={message.intent}
                  planReasoning={message.planReasoning}
                  coverageReasoning={message.coverageReasoning}
                  toolCalls={message.toolCalls}
                  citations={message.citations}
                  elapsedMs={message.elapsed_ms}
                />
              </div>
            )}
          </div>
        ))}

        {busy && (
          <div className="msg assistant thinking">
            {liveSteps.length === 0 ? (
              <div className="think-row">
                <span className="spinner" />
                <span className="muted small">Starting the agent…</span>
              </div>
            ) : (
              liveSteps.map((step, i) => (
                <div key={i} className={`think-row ${step.done ? "done" : "active"}`}>
                  {step.done ? (
                    <span className="think-tick">✓</span>
                  ) : (
                    <span className="spinner" />
                  )}
                  <span className="think-body">
                    <span className="think-label">{step.label}</span>
                    {step.tools && step.tools.length > 0 && (
                      <span className="think-tools">
                        {step.tools.map((t, j) => (
                          <span
                            key={j}
                            className={`tool-tag${t.ok && !t.error ? "" : " failed"}`}
                          >
                            {t.tool} {t.duration_ms}ms
                          </span>
                        ))}
                      </span>
                    )}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>


      <form className="composer" onSubmit={submit}>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            disabled ? "Set OPENAI_API_KEY to enable the agent" : "Ask the operations assistant…"
          }
          disabled={busy || disabled}
          aria-label="Question for the operations assistant"
        />
        <button className="btn" type="submit" disabled={busy || disabled || !draft.trim()}>
          Send
        </button>
      </form>
    </div>
  );
}
