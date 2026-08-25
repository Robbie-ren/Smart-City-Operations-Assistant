import { ChatOpenAI } from "@langchain/openai";
import { recordUsage } from "./usage";

/**
 * Model selection.
 *
 * Everything runs on the fast model by default. Only the steps whose output the
 * operator reads verbatim — final synthesis, priority ranking, cascade
 * narration — are given the option of the higher-quality model.
 */
export const FAST_MODEL = process.env.OPENAI_MODEL ?? "gpt-4o-mini";
export const QUALITY_MODEL = process.env.OPENAI_MODEL_QUALITY ?? "gpt-4o";

/**
 * The model the eval judge runs on, pinned separately on purpose.
 *
 * If the judge moved with the models under test, an ablation would be comparing
 * two things at once and the scores would not be comparable across configs.
 * The judge is held fixed so only the agent changes between runs.
 */
export const JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL ?? "gpt-4o";

export type ModelTier = "fast" | "quality" | "judge";

function modelFor(tier: ModelTier): string {
  if (tier === "judge") return JUDGE_MODEL;
  return tier === "quality" ? QUALITY_MODEL : FAST_MODEL;
}

export function chatModel(tier: ModelTier = "fast", temperature = 0): ChatOpenAI {
  const model = modelFor(tier);

  return new ChatOpenAI({
    model,
    temperature,
    // Keep a single serverless invocation well inside the function timeout.
    timeout: 45_000,
    maxRetries: 1,
    callbacks: [
      {
        // Token counts come from what the API reported, not from an estimate.
        handleLLMEnd(output) {
          const usage = (
            output.llmOutput as
              | { tokenUsage?: { promptTokens?: number; completionTokens?: number } }
              | undefined
          )?.tokenUsage;
          if (!usage) return;
          recordUsage(model, usage.promptTokens ?? 0, usage.completionTokens ?? 0);
        },
      },
    ],
  });
}

export function assertOpenAIKey(): void {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error(
      "OPENAI_API_KEY is not set. Copy .env.local.example to .env.local and add your key."
    );
  }
}

/**
 * LangSmith tracing is switched on purely by environment variables, which
 * LangChain reads on its own. This just reports whether it is actually live so
 * the UI and the eval script can say so out loud.
 */
export function tracingStatus(): { enabled: boolean; project: string | null } {
  const enabled =
    process.env.LANGCHAIN_TRACING_V2 === "true" && !!process.env.LANGCHAIN_API_KEY;
  return {
    enabled,
    project: enabled ? process.env.LANGCHAIN_PROJECT ?? "default" : null,
  };
}
