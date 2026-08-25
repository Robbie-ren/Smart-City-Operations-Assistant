/**
 * Runs the eval dataset against the agent and scores it.
 *
 *   npm run eval                      # full suite, records a LangSmith experiment
 *   npm run eval:local                # score locally, push nothing
 *   npm run eval -- --only rag-sop-citation
 *
 * Cases target three different surfaces — the chat graph, the classification
 * capability, and the daily situation report — so the runner dispatches on
 * `target` and flattens whatever comes back into a common shape for scoring.
 *
 * The dataset is created in LangSmith on first run and kept in sync afterwards,
 * so there is nothing to set up in the LangSmith UI by hand.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { Client } from "langsmith";
import { evaluate, type EvaluatorT } from "langsmith/evaluation";

import { runOpsAgent } from "../src/lib/agent/graph";
import { tracingStatus } from "../src/lib/agent/model";
import { classifyIncident, dailySituationReport } from "../src/lib/agent/capabilities";
import { FAST_MODEL, QUALITY_MODEL, JUDGE_MODEL } from "../src/lib/agent/model";
import { MAX_TOOL_ROUNDS } from "../src/lib/agent/routing";
import { resetUsage, setUsageBucket, totalsFor } from "../src/lib/agent/usage";
import datasetFile from "./dataset.json";
import {
  runDeterministicChecks,
  rubricCriteria,
  runRubric,
  type CheckSpec,
  type EvalScore,
  type TargetOutput,
} from "./checks";

type Target = "chat" | "classify" | "sitrep";

interface EvalCase {
  id: string;
  title: string;
  target: Target;
  input: string;
  checks: CheckSpec[];
}

const CASES = datasetFile.cases as EvalCase[];
const DATASET_NAME = datasetFile.name;

const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv[argv.indexOf("--only") + 1] : null;
const localOnly = argv.includes("--local");
const selected = only ? CASES.filter((c) => c.id === only) : CASES;

const rule = (c = "─", n = 96) => c.repeat(n);

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

/** Flattens the situation report into prose so the string checks can read it. */
function sitrepToText(
  report: Awaited<ReturnType<typeof dailySituationReport>>["report"]
): string {
  return [
    report.headline,
    "",
    `Active: ${report.active_summary}`,
    `Resolved: ${report.resolved_summary}`,
    `Response times: ${report.response_time_commentary}`,
    "",
    "Recurring issues:",
    ...report.recurring_issues.map(
      (i) => `- ${i.issue} — evidence: ${i.evidence} — recommended: ${i.recommendation}`
    ),
    "",
    "Watch items:",
    ...report.watch_items.map((w) => `- ${w}`),
  ].join("\n");
}

async function runCaseTarget(evalCase: EvalCase): Promise<TargetOutput> {
  switch (evalCase.target) {
    case "chat": {
      const result = await runOpsAgent(evalCase.input);
      return {
        answer: result.answer,
        citations: result.citations,
        toolsCalled: result.observations.map((o) => o.tool),
        path: result.path,
      };
    }

    case "classify": {
      const classification = await classifyIncident(evalCase.input);
      return {
        // Both shapes are kept: the structured object for the field checks, and
        // a JSON rendering so the prose checks have something to read.
        answer: JSON.stringify(classification, null, 2),
        citations: [],
        toolsCalled: [],
        path: ["classify_incident"],
        structured: classification as unknown as Record<string, unknown>,
      };
    }

    case "sitrep": {
      const { report, stats } = await dailySituationReport();
      return {
        answer: sitrepToText(report),
        citations: [],
        toolsCalled: [],
        path: ["daily_situation_report"],
        structured: { ...report, stats } as unknown as Record<string, unknown>,
      };
    }
  }
}

async function scoreCase(evalCase: EvalCase, out: TargetOutput): Promise<EvalScore[]> {
  const deterministic = runDeterministicChecks(evalCase.checks, out);
  // Every rubric criterion for a case is judged in a single model call. Its
  // tokens are bucketed separately: grading is not part of the product cost.
  setUsageBucket("judge");
  const judged = await runRubric(evalCase.input, out, rubricCriteria(evalCase.checks));
  setUsageBucket("agent");

  // Re-order to match the dataset, so the terminal output reads in spec order.
  const byKey = new Map([...deterministic, ...judged].map((s) => [s.key, s]));
  return evalCase.checks.map(
    (c) => byKey.get(c.key) ?? { key: c.key, score: 0, comment: "Not evaluated." }
  );
}

// ---------------------------------------------------------------------------
// LangSmith dataset sync
// ---------------------------------------------------------------------------

async function syncDataset(client: Client): Promise<void> {
  let dataset;
  if (await client.hasDataset({ datasetName: DATASET_NAME })) {
    dataset = await client.readDataset({ datasetName: DATASET_NAME });
  } else {
    dataset = await client.createDataset(DATASET_NAME, {
      description: datasetFile.description,
    });
    console.log(`Created LangSmith dataset "${DATASET_NAME}".`);
  }

  const existing = new Map<string, string>();
  for await (const example of client.listExamples({ datasetId: dataset.id })) {
    const id = (example.metadata as { case_id?: string } | undefined)?.case_id;
    if (id) existing.set(id, example.id);
  }

  const missing = CASES.filter((c) => !existing.has(c.id));
  const present = CASES.filter((c) => existing.has(c.id));

  if (missing.length > 0) {
    await client.createExamples(
      missing.map((c) => ({
        dataset_id: dataset.id,
        inputs: { input: c.input, target: c.target },
        outputs: { checks: c.checks },
        metadata: { case_id: c.id, title: c.title },
      }))
    );
    console.log(`Added ${missing.length} example(s) to "${DATASET_NAME}".`);
  }

  // Keep existing examples current. The inputs and checks change as the spec
  // evolves, and a stale example would silently score the wrong thing.
  for (const c of present) {
    await client.updateExample(existing.get(c.id)!, {
      inputs: { input: c.input, target: c.target },
      outputs: { checks: c.checks },
      metadata: { case_id: c.id, title: c.title },
    });
  }
  if (present.length > 0) {
    console.log(`Refreshed ${present.length} existing example(s).`);
  }
}

interface Scored {
  evalCase: EvalCase;
  out: TargetOutput;
  scores: EvalScore[];
}

/**
 * Replays the already-computed results into a LangSmith Experiment. Both the
 * target and the evaluator read from this cache, so recording the experiment
 * never costs a second round of model calls.
 */
async function pushExperiment(client: Client, scored: Scored[]): Promise<string> {
  const byInput = new Map(scored.map((s) => [s.evalCase.input, s]));

  const experiment = await evaluate(
    (inputs: { input: string }) =>
      (byInput.get(inputs.input)?.out ?? {
        answer: "",
        citations: [],
        toolsCalled: [],
        path: [],
      }) as unknown as Record<string, unknown>,
    {
      data: DATASET_NAME,
      experimentPrefix: "smart-city-ops",
      maxConcurrency: 4,
      client,
      evaluators: [
        ((args: { inputs: Record<string, any> }) => ({
          results: byInput.get(args.inputs.input as string)?.scores ?? [
            { key: "run", score: 0, comment: "No local result for this example." },
          ],
        })) as EvaluatorT,
      ],
    }
  );

  return experiment.experimentName;
}

// ---------------------------------------------------------------------------

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY is not set.");
    process.exit(1);
  }

  const tracing = tracingStatus();
  console.log(
    tracing.enabled
      ? `LangSmith: ON (project "${tracing.project}")`
      : "LangSmith: OFF — scoring locally only."
  );
  console.log(`Evaluating ${selected.length} case(s).\n`);

  resetUsage();
  const runStarted = Date.now();
  const scored: Scored[] = [];

  for (const [i, evalCase] of selected.entries()) {
    process.stdout.write(
      `[${i + 1}/${selected.length}] ${evalCase.id} (${evalCase.target}) … `
    );
    try {
      const out = await runCaseTarget(evalCase);
      const scores = await scoreCase(evalCase, out);
      console.log(`${scores.filter((s) => s.score >= 1).length}/${scores.length}`);
      scored.push({ evalCase, out, scores });
    } catch (err) {
      console.log(`ERROR — ${(err as Error).message}`);
      scored.push({
        evalCase,
        out: { answer: "", citations: [], toolsCalled: [], path: [] },
        scores: evalCase.checks.map((c) => ({
          key: c.key,
          score: 0,
          comment: `Run failed: ${(err as Error).message}`,
        })),
      });
    }
  }

  let experimentName: string | null = null;
  if (tracing.enabled && !localOnly && !only) {
    const client = new Client();
    await syncDataset(client);
    experimentName = await pushExperiment(client, scored);
  }

  console.log(`\n${rule("═")}`);
  console.log("RESULTS BY CASE");
  console.log(rule("═"));

  for (const { evalCase, scores } of scored) {
    const passed = scores.filter((s) => s.score >= 1).length;
    console.log(`\n${evalCase.title}  [${evalCase.target}]  ${passed}/${scores.length}`);
    for (const score of scores) {
      console.log(
        `  ${score.score >= 1 ? "PASS" : "FAIL"}  ${score.key.padEnd(38)} ${score.comment}`
      );
    }
  }

  const all = scored.flatMap((s) => s.scores);
  const passedAll = all.filter((s) => s.score >= 1).length;
  const fullyPassing = scored.filter((s) => s.scores.every((x) => x.score >= 1)).length;

  console.log(`\n${rule("═")}`);
  console.log(
    `TOTAL  ${passedAll}/${all.length} checks passed (${Math.round(
      (passedAll / Math.max(all.length, 1)) * 100
    )}%) across ${scored.length} cases.`
  );
  console.log(`Cases with every check passing: ${fullyPassing}/${scored.length}`);

  if (passedAll < all.length) {
    console.log(`\nFailing checks:`);
    for (const { evalCase, scores } of scored) {
      for (const score of scores.filter((s) => s.score < 1)) {
        console.log(`  ${evalCase.id} · ${score.key} — ${score.comment}`);
      }
    }
  }

  // Machine-readable summary, consumed by scripts/ablation.ts. Kept on one
  // line and clearly delimited so parsing never depends on the pretty output.
  const agent = totalsFor("agent");
  const judge = totalsFor("judge");
  const elapsedMs = Date.now() - runStarted;

  console.log(
    "\nRESULT_JSON " +
      JSON.stringify({
        config: {
          fastModel: FAST_MODEL,
          qualityModel: QUALITY_MODEL,
          judgeModel: JUDGE_MODEL,
          maxToolRounds: MAX_TOOL_ROUNDS,
        },
        cases: scored.length,
        checksPassed: passedAll,
        checksTotal: all.length,
        casesFullyPassing: fullyPassing,
        elapsedMs,
        msPerCase: Math.round(elapsedMs / Math.max(scored.length, 1)),
        agent,
        judge,
        failures: all.filter((s) => s.score < 1).map((s) => s.key),
      })
  );

  if (experimentName) {
    console.log(
      `\nLangSmith experiment "${experimentName}" recorded against dataset "${DATASET_NAME}".`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
