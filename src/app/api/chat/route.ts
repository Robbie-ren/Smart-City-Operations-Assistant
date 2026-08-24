import { NextResponse } from "next/server";
import { runOpsAgent, type ChatTurn } from "@/lib/agent/graph";
import { tracingStatus } from "@/lib/agent/model";

// LangGraph and the OpenAI SDK need the Node runtime, not Edge.
export const runtime = "nodejs";
// A two-round tool chain plus synthesis takes ~6-12s; 60s leaves headroom for
// a cold start that also has to build the SOP embedding index.
export const maxDuration = 60;

interface ChatRequest {
  question?: string;
  history?: ChatTurn[];
}

export async function POST(request: Request) {
  let body: ChatRequest;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const question = body.question?.trim();
  if (!question) {
    return NextResponse.json({ error: "A question is required." }, { status: 400 });
  }

  const history = Array.isArray(body.history) ? body.history.slice(-8) : [];

  try {
    const started = Date.now();
    const result = await runOpsAgent(question, history);

    return NextResponse.json({
      answer: result.answer,
      citations: result.citations,
      path: result.path,
      rounds: result.rounds,
      intent: result.plan?.intent ?? null,
      planReasoning: result.plan?.reasoning ?? null,
      coverageReasoning: result.coverage?.reasoning ?? null,
      // Tool output itself is omitted — the UI only needs to show what ran.
      toolCalls: result.observations.map((o) => ({
        tool: o.tool,
        args: o.args,
        reason: o.reason,
        ok: o.ok,
        duration_ms: o.duration_ms,
      })),
      elapsed_ms: Date.now() - started,
      tracing: tracingStatus(),
    });
  } catch (err) {
    const message = (err as Error).message;
    console.error("[/api/chat]", message);
    return NextResponse.json(
      { error: `The agent failed to answer: ${message}` },
      { status: 500 }
    );
  }
}
