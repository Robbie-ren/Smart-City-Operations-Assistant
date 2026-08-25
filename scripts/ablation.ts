/**
 * Model and configuration ablation.
 *
 *   npm run ablation
 *
 * Runs the full eval suite once per configuration and reports quality, latency
 * and cost side by side, so the model choices in this project are measured
 * rather than asserted.
 *
 * Two things make the comparison honest:
 *
 *  - Each config runs in its own child process. The model names are read into
 *    module-level constants at import time, so changing env vars in-process
 *    would not take effect.
 *  - The eval judge is pinned to EVAL_JUDGE_MODEL and never varies. If the
 *    judge moved with the models under test, every run would be graded by a
 *    different grader and the scores would not be comparable.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";

interface ConfigSpec {
  id: string;
  label: string;
  note: string;
  env: Record<string, string>;
}

const CONFIGS: ConfigSpec[] = [
  {
    id: "all-mini",
    label: "all gpt-4o-mini",
    note: "Cheapest. Is the quality model earning its cost?",
    env: {
      OPENAI_MODEL: "gpt-4o-mini",
      OPENAI_MODEL_QUALITY: "gpt-4o-mini",
      MAX_TOOL_ROUNDS: "2",
    },
  },
  {
    id: "baseline",
    label: "mini plan + 4o synth  (shipped)",
    note: "What the project currently ships.",
    env: {
      OPENAI_MODEL: "gpt-4o-mini",
      OPENAI_MODEL_QUALITY: "gpt-4o",
      MAX_TOOL_ROUNDS: "2",
    },
  },
  {
    id: "all-4o",
    label: "all gpt-4o",
    note: "Most expensive. Does planning on 4o buy anything?",
    env: {
      OPENAI_MODEL: "gpt-4o",
      OPENAI_MODEL_QUALITY: "gpt-4o",
      MAX_TOOL_ROUNDS: "2",
    },
  },
  {
    id: "one-round",
    label: "shipped, 1 tool round",
    note: "Removes the reflection hop. What is it worth?",
    env: {
      OPENAI_MODEL: "gpt-4o-mini",
      OPENAI_MODEL_QUALITY: "gpt-4o",
      MAX_TOOL_ROUNDS: "1",
    },
  },
];

interface RunResult {
  config: {
    fastModel: string;
    qualityModel: string;
    judgeModel: string;
    maxToolRounds: number;
  };
  cases: number;
  checksPassed: number;
  checksTotal: number;
  casesFullyPassing: number;
  elapsedMs: number;
  msPerCase: number;
  agent: { calls: number; inputTokens: number; outputTokens: number; costUsd: number };
  judge: { calls: number; inputTokens: number; outputTokens: number; costUsd: number };
  failures: string[];
}

function runEval(spec: ConfigSpec): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        // Resolve tsx from node_modules so this works without a global install.
        require.resolve("tsx/cli"),
        "evals/run-eval.ts",
        "--local",
      ],
      {
        env: {
          ...process.env,
          ...spec.env,
          // Ablation runs are noise in the tracing project, and tracing adds
          // latency that would distort the timing comparison.
          LANGCHAIN_TRACING_V2: "false",
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      const text = d.toString();
      out += text;
      // Echo per-case progress so a long run does not look hung.
      for (const line of text.split("\n")) {
        if (/^\[\d+\/\d+\]/.test(line.trim())) process.stdout.write(`      ${line.trim()}\n`);
      }
    });
    child.stderr.on("data", (d) => {
      err += d.toString();
    });

    child.on("close", (code) => {
      const match = out.match(/RESULT_JSON (\{.*\})/);
      if (!match) {
        reject(
          new Error(
            `No RESULT_JSON from "${spec.id}" (exit ${code}).\n${err.slice(-800) || out.slice(-800)}`
          )
        );
        return;
      }
      resolve(JSON.parse(match[1]) as RunResult);
    });
  });
}

const usd = (n: number) => `$${n.toFixed(4)}`;
const pct = (a: number, b: number) => `${Math.round((a / Math.max(b, 1)) * 100)}%`;

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY is not set.");
    process.exit(1);
  }

  console.log(
    `Ablation: ${CONFIGS.length} configurations x full eval suite.\n` +
      `Judge pinned to ${process.env.EVAL_JUDGE_MODEL ?? "gpt-4o"} for every run.\n`
  );

  const results: Array<{ spec: ConfigSpec; result: RunResult }> = [];

  for (const [i, spec] of CONFIGS.entries()) {
    console.log(`[${i + 1}/${CONFIGS.length}] ${spec.label}`);
    try {
      const result = await runEval(spec);
      results.push({ spec, result });
      console.log(
        `      -> ${result.checksPassed}/${result.checksTotal} checks, ` +
          `${(result.elapsedMs / 1000).toFixed(0)}s, agent ${usd(result.agent.costUsd)}\n`
      );
    } catch (e) {
      console.error(`      FAILED: ${(e as Error).message}\n`);
    }
  }

  if (results.length === 0) {
    console.error("No configurations completed.");
    process.exit(1);
  }

  const line = "─".repeat(104);
  console.log(`\n${"═".repeat(104)}`);
  console.log("ABLATION RESULTS");
  console.log("═".repeat(104));
  console.log(
    "CONFIG".padEnd(30) +
      "CHECKS".padEnd(12) +
      "CLEAN".padEnd(9) +
      "s/CASE".padEnd(9) +
      "AGENT $".padEnd(11) +
      "$/CASE".padEnd(11) +
      "TOKENS(in/out)"
  );
  console.log(line);

  for (const { spec, result } of results) {
    const perCase = result.agent.costUsd / Math.max(result.cases, 1);
    console.log(
      spec.label.padEnd(30) +
        `${result.checksPassed}/${result.checksTotal}`.padEnd(12) +
        `${result.casesFullyPassing}/${result.cases}`.padEnd(9) +
        (result.msPerCase / 1000).toFixed(1).padEnd(9) +
        usd(result.agent.costUsd).padEnd(11) +
        usd(perCase).padEnd(11) +
        `${result.agent.inputTokens}/${result.agent.outputTokens}`
    );
  }
  console.log(line);

  const baseline = results.find((r) => r.spec.id === "baseline");
  if (baseline) {
    console.log("\nRelative to the shipped configuration:");
    for (const { spec, result } of results) {
      if (spec.id === "baseline") continue;
      const dQuality = result.checksPassed - baseline.result.checksPassed;
      const dCost = result.agent.costUsd - baseline.result.agent.costUsd;
      const dTime = (result.msPerCase - baseline.result.msPerCase) / 1000;
      const costRatio = result.agent.costUsd / Math.max(baseline.result.agent.costUsd, 1e-9);
      console.log(
        `  ${spec.label.padEnd(30)} quality ${dQuality >= 0 ? "+" : ""}${dQuality} checks   ` +
          `cost ${dCost >= 0 ? "+" : ""}${usd(dCost)} (${costRatio.toFixed(2)}x)   ` +
          `latency ${dTime >= 0 ? "+" : ""}${dTime.toFixed(1)}s/case`
      );
    }
  }

  console.log("\nFailing checks per configuration:");
  for (const { spec, result } of results) {
    console.log(
      `  ${spec.label.padEnd(30)} ${result.failures.length ? result.failures.join(", ") : "none"}`
    );
  }

  console.log("\nJudging cost (not part of product cost):");
  for (const { spec, result } of results) {
    console.log(`  ${spec.label.padEnd(30)} ${usd(result.judge.costUsd)}`);
  }

  const report = results.map(({ spec, result }) => ({
    id: spec.id,
    label: spec.label,
    note: spec.note,
    ...result,
    passRate: pct(result.checksPassed, result.checksTotal),
    costPerCaseUsd: result.agent.costUsd / Math.max(result.cases, 1),
  }));

  writeFileSync("evals/ablation-results.json", JSON.stringify(report, null, 2) + "\n");
  console.log("\nWrote evals/ablation-results.json");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
