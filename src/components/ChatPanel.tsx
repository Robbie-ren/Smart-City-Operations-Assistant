"use client";

import { useEffect, useRef, useState } from "react";
import Markdown from "./Markdown";

export interface ToolCallView {
  tool: string;
  args: Record<string, unknown>;
  ok: boolean;
  duration_ms: number;
}

export interface ChatMessage {
  role: "user" | "assistant" | "error";
  content: string;
  path?: string[];
  toolCalls?: ToolCallView[];
  citations?: string[];
  elapsed_ms?: number;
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
  onSend: (question: string) => void;
  disabled: boolean;
}

export default function ChatPanel({ messages, busy, onSend, disabled }: Props) {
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
    <div className="panel">
      <header>
        <h2>Operator chat</h2>
        <span className="badge">LangGraph agent</span>
      </header>

      <div className="chat-log" ref={logRef}>
        {messages.length === 0 && (
          <div className="muted small">
            Ask about incidents, resources, traffic, weather, or what the city&apos;s
            standard operating procedures require. The agent reads the city data and
            cites the SOPs it used — it advises, it does not dispatch.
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

                <details className="trace-more">
                  <summary>graph trace</summary>
                  <div className="trace-lines">
                    <span>
                      <span className="hop">path</span> {message.path.join(" → ")}
                    </span>
                    {message.toolCalls?.map((call, j) => (
                      <span key={j}>
                        <span className="hop">call</span>
                        {call.ok ? " " : " FAILED "}
                        {call.tool}({JSON.stringify(call.args)}) {call.duration_ms}ms
                      </span>
                    ))}
                    {message.citations && message.citations.length > 0 && (
                      <span>
                        <span className="hop">cited</span>{" "}
                        {message.citations.join("; ")}
                      </span>
                    )}
                    {message.elapsed_ms !== undefined && (
                      <span>
                        <span className="hop">took</span>{" "}
                        {(message.elapsed_ms / 1000).toFixed(1)}s
                      </span>
                    )}
                  </div>
                </details>
              </div>
            )}
          </div>
        ))}

        {busy && (
          <div className="msg assistant muted small">
            <span className="spinner" /> Planning, calling tools, and synthesising…
          </div>
        )}
      </div>

      {messages.length === 0 && (
        <div className="suggestions">
          {SUGGESTIONS.map((suggestion) => (
            <button
              key={suggestion}
              disabled={busy || disabled}
              onClick={() => onSend(suggestion)}
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}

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
