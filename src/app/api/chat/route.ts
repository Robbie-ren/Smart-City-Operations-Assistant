import { NextResponse } from "next/server";
import { runOpsAgent, type ChatTurn } from "@/lib/agent/graph";
import { tracingStatus } from "@/lib/agent/model";

// LangGraph and the OpenAI SDK need the Node runtime, not Edge.
export const runtime = "nodejs";
// A two-round tool chain plus synthesis takes ~6-12s; 60s leaves headroom for
// a cold start that also has to build the SOP embedding index.
export const maxDuration = 60;

/**
 * Turns an upstream failure into something an operator can act on.
 * The raw message still goes to the server log; what reaches the browser is a
 * sentence that says what to do, not a stack trace with a masked key in it.
 */
function operatorMessage(raw: string): string {
  if (/api key|401|authentication|unauthor/i.test(raw)) {
    return "The agent could not authenticate with OpenAI. Check that OPENAI_API_KEY is set correctly in this environment.";
  }
  if (/429|rate limit|quota|insufficient_quota/i.test(raw)) {
    return "OpenAI rejected the request for rate limiting or quota. Wait a moment and try again.";
  }
  if (/timeout|timed out|ETIMEDOUT|abort/i.test(raw)) {
    return "The agent took too long and was stopped. Try a narrower question, or ask about one district at a time.";
  }
  if (/ENOTFOUND|ECONNREFUSED|fetch failed|network/i.test(raw)) {
    return "The agent could not reach OpenAI. This usually means a network problem rather than anything wrong with your question.";
  }
  return "The agent could not complete this question. The dashboard data below is unaffected.";
}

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
        round: o.round ?? 1,
        error:
          (o.result as { error?: string } | null)?.error?.slice(0, 200) ?? null,
      })),
      elapsed_ms: Date.now() - started,
      tracing: tracingStatus(),
    });
  } catch (err) {
    const message = (err as Error).message;
    // Full detail stays in the server log. The browser gets a sentence an
    // operator can act on, plus a short detail line for debugging.
    console.error("[/api/chat]", message);
    return NextResponse.json(
      { error: operatorMessage(message), detail: message.slice(0, 300) },
      { status: 500 }
    );
  }
}
