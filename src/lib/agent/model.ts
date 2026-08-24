import { ChatOpenAI } from "@langchain/openai";

/**
 * Model selection.
 *
 * Everything runs on the fast model by default. Only the steps whose output the
 * operator reads verbatim — final synthesis, priority ranking, cascade
 * narration — are given the option of the higher-quality model.
 */
export const FAST_MODEL = process.env.OPENAI_MODEL ?? "gpt-4o-mini";
export const QUALITY_MODEL = process.env.OPENAI_MODEL_QUALITY ?? "gpt-4o";

export type ModelTier = "fast" | "quality";

export function chatModel(tier: ModelTier = "fast", temperature = 0): ChatOpenAI {
  return new ChatOpenAI({
    model: tier === "quality" ? QUALITY_MODEL : FAST_MODEL,
    temperature,
    // Keep a single serverless invocation well inside the function timeout.
    timeout: 45_000,
    maxRetries: 1,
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
