/**
 * Measures end-to-end agent latency so the Vercel function timeout can be set
 * from evidence rather than guesswork.
 *
 *   npm run measure
 *
 * Reports the cold path (first call, which also has to build the SOP embedding
 * index) separately from warm calls, and separates one-round chains from the
 * two-round chains that go through the reflection hop.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { runOpsAgent } from "../src/lib/agent/graph";

const QUESTIONS = [
  // Deliberately picked to include the worst case: questions that need policy
  // retrieval AND a reflection hop back into the tools.
  "What's happening near Anna Nagar right now?",
  "A water main burst on Riverside Ave and the road is sinking. What does procedure say I should do?",
  "There's a major accident near Anna Nagar. What resources are available nearby?",
  "Gusts at Harbor Point are hitting 85 km/h. What restrictions kick in?",
  "We have a lot of active incidents right now — rank the top five by priority and explain why.",
  "Is the heavy rain expected to affect any current operations?",
];

interface Sample {
  question: string;
  ms: number;
  rounds: number;
  tools: number;
  cold: boolean;
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY is not set.");
    process.exit(1);
  }

  const samples: Sample[] = [];

  for (const [i, question] of QUESTIONS.entries()) {
    const started = Date.now();
    const result = await runOpsAgent(question);
    const ms = Date.now() - started;

    samples.push({
      question,
      ms,
      rounds: result.rounds,
      tools: result.observations.length,
      // Only the very first call pays for building the embedding index.
      cold: i === 0,
    });

    console.log(
      `${String(ms).padStart(6)}ms  ${result.rounds} round(s), ${result.observations.length} tool call(s)${i === 0 ? "  [cold — includes embedding index build]" : ""}`
    );
  }

  const warm = samples.filter((s) => !s.cold);
  const twoRound = warm.filter((s) => s.rounds >= 2);
  const max = Math.max(...samples.map((s) => s.ms));
  const warmMax = Math.max(...warm.map((s) => s.ms));

  const pct = (xs: number[], p: number) => {
    if (xs.length === 0) return 0;
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  };

  console.log("\n─────────────────────────────────────────────");
  console.log(`Cold call (index build)  : ${samples[0].ms}ms`);
  console.log(`Warm slowest             : ${warmMax}ms`);
  console.log(`Warm p50                 : ${pct(warm.map((s) => s.ms), 50)}ms`);
  console.log(
    `Two-round chains         : ${twoRound.length} of ${warm.length} warm calls, slowest ${
      twoRound.length ? Math.max(...twoRound.map((s) => s.ms)) : 0
    }ms`
  );
  console.log(`Absolute worst observed  : ${max}ms`);
  console.log("─────────────────────────────────────────────");

  const VERCEL_HOBBY_DEFAULT_MS = 10_000;
  if (max > VERCEL_HOBBY_DEFAULT_MS) {
    console.log(
      `\nWARNING: the worst call (${max}ms) exceeds Vercel's ${VERCEL_HOBBY_DEFAULT_MS}ms default.`
    );
    console.log(
      "The agent routes must export `maxDuration` — see src/app/api/chat/route.ts."
    );
  } else {
    console.log(`\nWorst call is within Vercel's ${VERCEL_HOBBY_DEFAULT_MS}ms default.`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
