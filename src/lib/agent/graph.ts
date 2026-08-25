/**
 * The Smart City Operations agent, as an explicit LangGraph state machine.
 *
 *                        ┌──────────────────┐
 *   START ──────────────▶│  plan_response   │  router / planner
 *                        └────────┬─────────┘
 *                     no tools    │  tools planned
 *              ┌──────────────────┴───────────────┐
 *              │                                  ▼
 *              │                        ┌──────────────────┐
 *              │                        │  execute_tools   │◀────────┐
 *              │                        └────────┬─────────┘         │
 *              │              round cap reached  │  under cap        │
 *              │              ┌──────────────────┴────────┐          │
 *              │              │                           ▼          │
 *              │              │                 ┌──────────────────┐ │
 *              │              │                 │ assess_coverage  │ │ follow-up
 *              │              │                 └────────┬─────────┘ │
 *              │              │        sufficient        │  gaps ────┘
 *              ▼              ▼                          │
 *          ┌─────────────────────────────────────────────▼─┐
 *          │             synthesize_answer                  │ ──▶ END
 *          └────────────────────────────────────────────────┘
 *
 * Tool rounds are capped at MAX_TOOL_ROUNDS so a single request stays well
 * inside the Vercel function timeout.
 */
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

import { chatModel, assertOpenAIKey } from "./model";
import {
  MAX_TOOL_ROUNDS,
  afterAssess,
  afterPlan,
  afterTools,
} from "./routing";
import {
  CoverageSchema,
  PlanSchema,
  type Coverage,
  type Plan,
  type PlannedToolCall,
} from "./schemas";
import {
  executeToolCall,
  summariseObservation,
  toolCatalogue,
  type ToolObservation,
} from "./toolRegistry";
import { CITY_NAME, getDepartments, getDistricts } from "@/lib/city";

export { MAX_TOOL_ROUNDS };

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

const lastValue = <T>(defaultValue: () => T) =>
  Annotation<T>({
    reducer: (current: T, incoming: T) => (incoming === undefined ? current : incoming),
    default: defaultValue,
  });

export const OpsState = Annotation.Root({
  question: lastValue<string>(() => ""),
  history: lastValue<ChatTurn[]>(() => []),
  plan: lastValue<Plan | null>(() => null),
  coverage: lastValue<Coverage | null>(() => null),
  pendingCalls: lastValue<PlannedToolCall[]>(() => []),
  rounds: lastValue<number>(() => 0),
  answer: lastValue<string>(() => ""),
  citations: lastValue<string[]>(() => []),
  observations: Annotation<ToolObservation[]>({
    reducer: (current, incoming) => current.concat(incoming ?? []),
    default: () => [],
  }),
  /** The node names visited, in order — surfaced in the UI so the graph is legible. */
  path: Annotation<string[]>({
    reducer: (current, incoming) => current.concat(incoming ?? []),
    default: () => [],
  }),
});

export type OpsStateType = typeof OpsState.State;

function cityBriefing(): string {
  const districts = getDistricts()
    .map(
      (d) =>
        `  - ${d.name}: ${d.profile} Known names here: ${d.landmarks.join(", ")}.`
    )
    .join("\n");
  const departments = getDepartments()
    .map((d) => `  - ${d.name}`)
    .join("\n");

  return `City: ${CITY_NAME} (a simulated city).
Districts:
${districts}
Departments:
${departments}`;
}

function renderHistory(history: ChatTurn[]): string {
  if (history.length === 0) return "(no earlier turns)";
  return history
    .slice(-6)
    .map((t) => `${t.role === "user" ? "Operator" : "Assistant"}: ${t.content}`)
    .join("\n");
}

// ---------------------------------------------------------------------------
// Node: plan_response  — the router. Decides which tools answer this question.
// ---------------------------------------------------------------------------

const PLANNER_SYSTEM = `You are the planning stage of a smart city operations assistant.
A human operator asks a question; you decide which data tools are needed to answer it.

${cityBriefing()}

Available tools:
${toolCatalogue()}

Rules:
- Plan only the calls you genuinely need. Two or three is typical; never more than four.
- Call search_city_policies whenever the operator asks what should be done, what the
  procedure or threshold is, what restrictions apply, or who to notify. Answers about
  procedure must be grounded in the SOPs, not invented.
- search_city_policies is never optional for those questions, and no other tool replaces
  it. get_weather reports which thresholds a reading crosses, but only the SOP says what
  must actually happen as a result — if the operator is asking what to do, you need both.
- Call search_incidents whenever the answer depends on what is currently happening.
- If the operator quotes a live reading (wind speed, rainfall, tide, congestion), still
  call the tool that owns that data. Their number may be stale or second-hand, and the
  tool also returns the thresholds it crosses.
- A question about the current state of a named place or asset needs
  search_incidents, not only the live feed for it. get_traffic_status shows how fast
  traffic is moving; the incident log shows what was reported, when, and by whom —
  including two reports that contradict each other.
- When the question is about resources for an incident or a location, call
  get_traffic_status for that location as well. A unit that cannot reach the scene is not
  available in any useful sense, and in this city blocked approaches are the most common
  cause of delayed arrival — so availability and reachability are one question.
- If the question is conversational or about your own capabilities, return no tool calls.
- Use exact district names where you can infer them.`;

async function planResponse(state: OpsStateType): Promise<Partial<OpsStateType>> {
  const model = chatModel("fast").withStructuredOutput(PlanSchema, {
    name: "plan_response",
  });

  const plan = (await model.invoke([
    { role: "system", content: PLANNER_SYSTEM },
    {
      role: "user",
      content: `Earlier conversation:\n${renderHistory(state.history)}\n\nOperator's question: ${state.question}`,
    },
  ])) as Plan;

  return {
    plan,
    pendingCalls: plan.tool_calls ?? [],
    path: ["plan_response"],
  };
}

// ---------------------------------------------------------------------------
// Node: execute_tools  — runs the planned calls concurrently.
// ---------------------------------------------------------------------------

async function executeTools(state: OpsStateType): Promise<Partial<OpsStateType>> {
  const calls = state.pendingCalls ?? [];
  const round = state.rounds + 1;
  const observations = (await Promise.all(calls.map(executeToolCall))).map((o) => ({
    ...o,
    round,
  }));

  return {
    observations,
    pendingCalls: [],
    rounds: round,
    path: ["execute_tools"],
  };
}

// ---------------------------------------------------------------------------
// Node: assess_coverage  — one reflection hop. Did we gather enough?
// ---------------------------------------------------------------------------

const ASSESS_SYSTEM = `You are the coverage check of a smart city operations assistant.
Given the operator's question and the tool results gathered so far, decide whether the
question can now be answered well.

${cityBriefing()}

Available tools:
${toolCatalogue()}

Be strict about stopping. Ask for follow-up calls only when a specific, named gap would
otherwise leave the answer wrong or unusable — for example, incidents were found but the
procedure for handling them was never retrieved, or a district was named in the results
that was never checked for resources. Never request a call that merely repeats one
already made. If in doubt, answer with what you have.

One gap always counts: if the operator asked what to do, what the procedure or threshold
is, or what restrictions apply, and search_city_policies was never called, request it.
Another tool noting that a threshold was crossed does not close that gap.`;

async function assessCoverage(state: OpsStateType): Promise<Partial<OpsStateType>> {
  const model = chatModel("fast").withStructuredOutput(CoverageSchema, {
    name: "assess_coverage",
  });

  const observations = state.observations.map(summariseObservation).join("\n\n");

  const coverage = (await model.invoke([
    { role: "system", content: ASSESS_SYSTEM },
    {
      role: "user",
      content: `Operator's question: ${state.question}\n\nTool results so far:\n${observations}`,
    },
  ])) as Coverage;

  const followUps = coverage.sufficient ? [] : coverage.follow_up_calls ?? [];

  return {
    coverage,
    pendingCalls: followUps,
    path: ["assess_coverage"],
  };
}

// ---------------------------------------------------------------------------
// Node: synthesize_answer  — the operator-facing answer, with SOP citations.
// ---------------------------------------------------------------------------

const SYNTHESIS_SYSTEM = `You are a smart city operations assistant supporting a human
operator in the ${CITY_NAME} operations centre.

You advise; you do not act. Never claim to have dispatched, deployed, closed, or
notified anything — recommend it and let the operator decide.

Write for someone under time pressure:
- Lead with the direct answer in one or two sentences.
- Then the supporting detail, as short bullets. Reference incidents by id (INC-nnnn)
  and resources by callsign.
- If procedure is relevant, state what the SOP requires and cite the source inline like
  (SOP-002 — Water Pipeline Failure Response). Only cite documents that appear in the
  tool results.
- Where the SOP gives a specific quantity, deadline, threshold, or minimum resourcing,
  reproduce the numbers exactly. "One fire appliance, two ambulances, one police unit"
  is an answer; "the required units" is not.
- If several incidents in the same district fall within a short window of each other,
  they are usually one event. Say how they relate — which came first and what it caused —
  instead of listing them as unconnected items. Listing a cause and its consequences as
  separate bullets makes the operator work it out themselves, which is the job.
- When asked whether a condition affects operations, name the operations it affects and
  how. "Monitor the situation" is not an answer; "surface water expected on the Cathedral
  St drains already reported blocked (INC-1022)" is.
- If two results disagree about the same thing — two reports on one stretch of road,
  two accounts of one incident — say so and give both with their times. Never settle a
  contradiction silently by picking the newer or the more severe one. An operator
  acting on a contested fact needs to know that it is contested, and who to ask to
  resolve it.
- If a tool failed or returned nothing, say what you could not check rather than
  guessing.
- Never invent incidents, units, thresholds, or procedures. Everything factual must come
  from the tool results below.
- No preamble, no sign-off. Markdown, but no top-level heading.`;

function collectCitations(observations: ToolObservation[]): string[] {
  const sources = new Set<string>();
  for (const obs of observations) {
    if (obs.tool !== "search_city_policies" || !obs.ok) continue;
    const result = obs.result as { sources?: string[] } | null;
    for (const source of result?.sources ?? []) sources.add(source);
  }
  return [...sources];
}

async function synthesizeAnswer(state: OpsStateType): Promise<Partial<OpsStateType>> {
  const observations = state.observations;
  const model = chatModel("quality", 0.2);

  const toolContext =
    observations.length > 0
      ? observations.map(summariseObservation).join("\n\n")
      : "(no tools were called — answer conversationally from what you know about your own capabilities)";

  const response = await model.invoke([
    { role: "system", content: SYNTHESIS_SYSTEM },
    {
      role: "user",
      content: `Earlier conversation:\n${renderHistory(state.history)}\n\nOperator's question: ${state.question}\n\nTool results:\n${toolContext}`,
    },
  ]);

  const answer =
    typeof response.content === "string"
      ? response.content
      : JSON.stringify(response.content);

  return {
    answer,
    citations: collectCitations(observations),
    path: ["synthesize_answer"],
  };
}

// ---------------------------------------------------------------------------
// Graph
// ---------------------------------------------------------------------------

function buildGraph() {
  return new StateGraph(OpsState)
    .addNode("plan_response", planResponse)
    .addNode("execute_tools", executeTools)
    .addNode("assess_coverage", assessCoverage)
    .addNode("synthesize_answer", synthesizeAnswer)
    .addEdge(START, "plan_response")
    .addConditionalEdges("plan_response", afterPlan, [
      "execute_tools",
      "synthesize_answer",
    ])
    .addConditionalEdges("execute_tools", afterTools, [
      "assess_coverage",
      "synthesize_answer",
    ])
    .addConditionalEdges("assess_coverage", afterAssess, [
      "execute_tools",
      "synthesize_answer",
    ])
    .addEdge("synthesize_answer", END)
    .compile();
}

let compiled: ReturnType<typeof buildGraph> | null = null;

export function opsGraph() {
  if (!compiled) compiled = buildGraph();
  return compiled;
}

export interface AgentRunResult {
  answer: string;
  citations: string[];
  path: string[];
  plan: Plan | null;
  coverage: Coverage | null;
  observations: ToolObservation[];
  rounds: number;
}

export async function runOpsAgent(
  question: string,
  history: ChatTurn[] = []
): Promise<AgentRunResult> {
  assertOpenAIKey();

  const final = (await opsGraph().invoke(
    { question, history },
    {
      // LangSmith groups runs by this name, and the recursion cap is a second
      // belt-and-braces guard alongside MAX_TOOL_ROUNDS.
      runName: "smart-city-ops-agent",
      recursionLimit: 12,
    }
  )) as OpsStateType;

  return {
    answer: final.answer,
    citations: final.citations,
    path: final.path,
    plan: final.plan,
    coverage: final.coverage,
    observations: final.observations,
    rounds: final.rounds,
  };
}

/** Static description of the graph, for the demo panel in the UI. */
export function describeGraph() {
  return {
    nodes: [
      {
        id: "plan_response",
        role: "Router / planner",
        detail: "Chooses which of the six tools the question needs.",
      },
      {
        id: "execute_tools",
        role: "Tool execution",
        detail: "Runs the planned tool calls concurrently against the city data.",
      },
      {
        id: "assess_coverage",
        role: "Reflection",
        detail: "Decides whether the results answer the question or one more hop is needed.",
      },
      {
        id: "synthesize_answer",
        role: "Synthesis",
        detail: "Writes the operator-facing answer and cites any SOP used.",
      },
    ],
    edges: [
      { from: "START", to: "plan_response" },
      { from: "plan_response", to: "execute_tools", when: "tools planned" },
      { from: "plan_response", to: "synthesize_answer", when: "no tools needed" },
      { from: "execute_tools", to: "assess_coverage", when: "under round cap" },
      { from: "execute_tools", to: "synthesize_answer", when: "round cap reached" },
      { from: "assess_coverage", to: "execute_tools", when: "gaps found" },
      { from: "assess_coverage", to: "synthesize_answer", when: "sufficient" },
      { from: "synthesize_answer", to: "END" },
    ],
    max_tool_rounds: MAX_TOOL_ROUNDS,
  };
}
