/**
 * Token and cost accounting for a run.
 *
 * Every ChatOpenAI instance created by `chatModel()` reports its usage here via
 * a callback, so cost is measured from what the API actually billed rather than
 * estimated from prompt lengths.
 *
 * Usage is split by "bucket" so the agent's own cost can be separated from the
 * cost of grading it — the eval judge is not part of the product, and folding
 * its tokens into the total would overstate what a real request costs.
 */

export type UsageBucket = "agent" | "judge";

export interface ModelUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

export interface UsageSnapshot {
  byBucket: Record<UsageBucket, Record<string, ModelUsage>>;
}

/** USD per 1M tokens. Update if OpenAI pricing changes. */
const PRICE_PER_MILLION: Record<string, { input: number; output: number }> = {
  "gpt-4o": { input: 2.5, output: 10 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "text-embedding-3-small": { input: 0.02, output: 0 },
};

function emptySnapshot(): UsageSnapshot {
  return { byBucket: { agent: {}, judge: {} } };
}

let snapshot: UsageSnapshot = emptySnapshot();
let currentBucket: UsageBucket = "agent";

export function resetUsage(): void {
  snapshot = emptySnapshot();
  currentBucket = "agent";
}

/** Everything recorded until the next call lands in this bucket. */
export function setUsageBucket(bucket: UsageBucket): void {
  currentBucket = bucket;
}

export function recordUsage(
  model: string,
  inputTokens: number,
  outputTokens: number
): void {
  const bucket = snapshot.byBucket[currentBucket];
  const entry = (bucket[model] ??= { calls: 0, inputTokens: 0, outputTokens: 0 });
  entry.calls += 1;
  entry.inputTokens += inputTokens;
  entry.outputTokens += outputTokens;
}

export function getUsage(): UsageSnapshot {
  return snapshot;
}

export function costOf(model: string, usage: ModelUsage): number {
  // An unknown model contributes nothing rather than a wrong number — a missing
  // price should look like a gap, not like free inference.
  const price = PRICE_PER_MILLION[model];
  if (!price) return 0;
  return (
    (usage.inputTokens / 1_000_000) * price.input +
    (usage.outputTokens / 1_000_000) * price.output
  );
}

export interface BucketTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  unpricedModels: string[];
}

export function totalsFor(bucket: UsageBucket): BucketTotals {
  const models = snapshot.byBucket[bucket];
  const totals: BucketTotals = {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    unpricedModels: [],
  };

  for (const [model, usage] of Object.entries(models)) {
    totals.calls += usage.calls;
    totals.inputTokens += usage.inputTokens;
    totals.outputTokens += usage.outputTokens;
    totals.costUsd += costOf(model, usage);
    if (!PRICE_PER_MILLION[model]) totals.unpricedModels.push(model);
  }

  return totals;
}
