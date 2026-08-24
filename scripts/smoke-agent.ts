/**
 * End-to-end smoke test for the LangGraph agent.
 *
 * Runs a handful of representative operator questions through the real graph
 * and prints, for each: the path taken through the nodes, the tools the planner
 * chose, and the answer. This is the "is it actually working" check, separate
 * from the LangSmith eval suite which scores answer quality.
 *
 *   npm run smoke
 *   npm run smoke -- "your own question here"
 */
import "dotenv/config";
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { runOpsAgent } from "../src/lib/agent/graph";
import { tracingStatus } from "../src/lib/agent/model";

const DEFAULT_QUESTIONS = [
  "What's happening in Riverside right now?",
  "A water main just burst in Riverside and the road is sinking. What does procedure say I should do?",
  "Which ambulance is closest to the Anna Nagar accident, and can it get there?",
  "Why are there suddenly so many incidents in Ward 7?",
];

function rule(char = "─"): string {
  return char.repeat(78);
}

async function main() {
  const custom = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  const questions = custom.length > 0 ? custom : DEFAULT_QUESTIONS;

  if (!process.env.OPENAI_API_KEY) {
    console.error(
      "OPENAI_API_KEY is not set. Copy .env.local.example to .env.local and add your key."
    );
    process.exit(1);
  }

  const tracing = tracingStatus();
  console.log(
    tracing.enabled
      ? `LangSmith tracing: ON (project "${tracing.project}")`
      : "LangSmith tracing: OFF (set LANGCHAIN_TRACING_V2=true and LANGCHAIN_API_KEY to enable)"
  );

  let failures = 0;

  for (const [i, question] of questions.entries()) {
    console.log(`\n${rule("═")}`);
    console.log(`[${i + 1}/${questions.length}] ${question}`);
    console.log(rule("═"));

    const started = Date.now();
    try {
      const result = await runOpsAgent(question);
      const elapsed = ((Date.now() - started) / 1000).toFixed(1);

      console.log(`\nPath      : ${result.path.join(" -> ")}`);
      console.log(`Rounds    : ${result.rounds}`);
      console.log(`Intent    : ${result.plan?.intent ?? "(none)"}`);
      console.log("Tools     :");
      if (result.observations.length === 0) {
        console.log("  (none)");
      }
      for (const obs of result.observations) {
        console.log(
          `  ${obs.ok ? "ok " : "ERR"} ${obs.tool}(${JSON.stringify(obs.args)}) ${obs.duration_ms}ms`
        );
      }
      console.log(
        `Citations : ${result.citations.length > 0 ? result.citations.join("; ") : "(none)"}`
      );
      console.log(`\n${rule()}\n${result.answer}\n${rule()}`);
      console.log(`Elapsed   : ${elapsed}s`);
    } catch (err) {
      failures += 1;
      console.error(`\nFAILED: ${(err as Error).message}`);
    }
  }

  console.log(
    `\n${rule("═")}\n${questions.length - failures}/${questions.length} questions answered.`
  );
  process.exit(failures > 0 ? 1 : 0);
}

main();
