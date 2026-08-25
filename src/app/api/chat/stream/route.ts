import { assertOpenAIKey, tracingStatus } from "@/lib/agent/model";
import { opsGraph, type ChatTurn, type OpsStateType } from "@/lib/agent/graph";
import type { ToolObservation } from "@/lib/agent/toolRegistry";

/**
 * Server-sent progress for one agent run.
 *
 * This exists purely so the UI can say what the agent is doing while it does
 * it. It adds nothing to the agent: it consumes the same compiled graph via
 * `.stream()` instead of `.invoke()`, so the nodes, tools, prompts and RAG are
 * byte-for-byte the ones /api/chat uses. That route is untouched and remains
 * the fallback if streaming is unavailable.
 *
 * Labels are derived from real state, never guessed. The planner's update
 * carries `pendingCalls`, which arrives *before* those tools execute — so
 * "Calling search_incidents" is announced while it is genuinely running.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

const TOOL_LABEL: Record<string, string> = {
  search_incidents: "the incident log",
  find_nearby_resources: "nearby units",
  get_traffic_status: "traffic",
  get_weather: "weather",
  search_city_policies: "the SOPs",
  get_department_status: "department load",
};

function readable(tools: string[]): string {
  const names = tools.map((t) => TOOL_LABEL[t] ?? t);
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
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
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const question = body.question?.trim();
  if (!question) {
    return Response.json({ error: "A question is required." }, { status: 400 });
  }
  const history = Array.isArray(body.history) ? body.history.slice(-8) : [];

  const encoder = new TextEncoder();
  const started = Date.now();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };

      try {
        assertOpenAIKey();

        // plan_response always runs first, so this label is safe to send up front.
        send({ type: "step", node: "plan_response", label: "Working out what to check" });

        const observations: ToolObservation[] = [];
        let plan: OpsStateType["plan"] = null;
        let coverage: OpsStateType["coverage"] = null;
        let rounds = 0;
        const path: string[] = [];

        const updates = await opsGraph().stream(
          { question, history },
          { streamMode: "updates", runName: "smart-city-ops-agent", recursionLimit: 12 }
        );

        for await (const chunk of updates) {
          for (const [node, raw] of Object.entries(
            chunk as Record<string, Partial<OpsStateType>>
          )) {
            const update = raw ?? {};
            if (update.path) path.push(...update.path);

            if (node === "plan_response") {
              plan = update.plan ?? null;
              const pending = update.pendingCalls ?? [];
              send({
                type: "step",
                node: "plan_response",
                label: plan?.intent ? `Read as: ${plan.intent}` : "Planned the approach",
                done: true,
              });

              // Announced before they run, because pendingCalls arrives first.
              if (pending.length > 0) {
                send({
                  type: "step",
                  node: "execute_tools",
                  label: `Checking ${readable(pending.map((c) => c.tool))}`,
                });
              } else {
                send({
                  type: "step",
                  node: "synthesize_answer",
                  label: "Writing the answer",
                });
              }
            }

            if (node === "execute_tools") {
              const fresh = update.observations ?? [];
              observations.push(...fresh);
              rounds = update.rounds ?? rounds;

              send({
                type: "tools",
                calls: fresh.map((o) => ({
                  tool: o.tool,
                  ok: o.ok,
                  duration_ms: o.duration_ms,
                  error: (o.result as { error?: string } | null)?.error ?? null,
                })),
              });
              send({
                type: "step",
                node: "assess_coverage",
                label: "Checking whether that is enough",
              });
            }

            if (node === "assess_coverage") {
              coverage = update.coverage ?? null;
              const followUps = update.pendingCalls ?? [];
              if (followUps.length > 0) {
                send({
                  type: "step",
                  node: "execute_tools",
                  label: `Gap found — checking ${readable(followUps.map((c) => c.tool))}`,
                });
              } else {
                send({
                  type: "step",
                  node: "synthesize_answer",
                  label: "Writing the answer",
                });
              }
            }

            if (node === "synthesize_answer") {
              send({
                type: "done",
                answer: update.answer ?? "",
                citations: update.citations ?? [],
                path,
                rounds,
                intent: plan?.intent ?? null,
                planReasoning: plan?.reasoning ?? null,
                coverageReasoning: coverage?.reasoning ?? null,
                toolCalls: observations.map((o) => ({
                  tool: o.tool,
                  args: o.args,
                  reason: o.reason,
                  ok: o.ok,
                  duration_ms: o.duration_ms,
                  round: o.round ?? 1,
                  error: (o.result as { error?: string } | null)?.error?.slice(0, 200) ?? null,
                })),
                elapsed_ms: Date.now() - started,
                tracing: tracingStatus(),
              });
            }
          }
        }
      } catch (err) {
        const message = (err as Error).message;
        console.error("[/api/chat/stream]", message);
        send({ type: "error", error: message, detail: message.slice(0, 300) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Stops proxies buffering the stream into a single response.
      "X-Accel-Buffering": "no",
    },
  });
}
