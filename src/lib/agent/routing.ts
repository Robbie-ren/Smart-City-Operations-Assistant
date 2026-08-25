/**
 * The graph's routing predicates, kept free of any LangGraph or model import so
 * they can be unit-tested directly. graph.ts wires these into the conditional
 * edges; nothing else should duplicate the logic.
 */
import type { PlannedToolCall } from "./schemas";

/**
 * How many rounds of tool execution a single question may trigger.
 * Overridable so the ablation can measure what the reflection hop is worth;
 * the default of 2 is what ships.
 */
export const MAX_TOOL_ROUNDS = Number(process.env.MAX_TOOL_ROUNDS ?? 2);

export interface RoutingState {
  pendingCalls: PlannedToolCall[];
  rounds: number;
}

export function afterPlan(state: RoutingState): "execute_tools" | "synthesize_answer" {
  return state.pendingCalls.length > 0 ? "execute_tools" : "synthesize_answer";
}

export function afterTools(
  state: RoutingState
): "assess_coverage" | "synthesize_answer" {
  // A hard stop on hops, independent of what the model asks for, so a single
  // request can never run away on latency inside a serverless function.
  return state.rounds >= MAX_TOOL_ROUNDS ? "synthesize_answer" : "assess_coverage";
}

export function afterAssess(
  state: RoutingState
): "execute_tools" | "synthesize_answer" {
  return state.pendingCalls.length > 0 ? "execute_tools" : "synthesize_answer";
}
