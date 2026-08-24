/**
 * Smoke test for the Step 4 capabilities: classification, priority ranking,
 * cascade detection, and the daily situation report.
 *
 *   npm run smoke:capabilities
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import {
  classifyIncident,
  dailySituationReport,
  detectCascades,
  findCascadeCandidates,
  rankPriorities,
} from "../src/lib/agent/capabilities";

const rule = (c = "─") => c.repeat(78);

const RAW_REPORTS = [
  "caller says theres water shooting up out of the road on riverside ave near 4th, whole streets flooding and a cars stuck in it",
  "bin lorry missed our street again on guild row, third week running",
  "big smash on the anna nagar arterial by exit 4, three cars, someone's trapped in the middle one and theres fuel on the road",
];

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY is not set.");
    process.exit(1);
  }

  console.log(`\n${rule("═")}\n4a. INCIDENT CLASSIFICATION\n${rule("═")}`);
  for (const text of RAW_REPORTS) {
    const result = await classifyIncident(text);
    console.log(`\n"${text.slice(0, 70)}..."`);
    console.log(
      `  -> ${result.type} / ${result.severity} / ${result.location}  (confidence ${result.confidence})`
    );
    console.log(`     owner: ${result.suggested_department}`);
    console.log(`     why:   ${result.reasoning}`);
  }

  console.log(`\n${rule("═")}\n4b. PRIORITY RANKING\n${rule("═")}`);
  const priorities = await rankPriorities();
  for (const item of priorities.ranking.slice(0, 6)) {
    console.log(
      `\n#${item.rank}  ${item.incident_id}  score ${item.priority_score}`
    );
    console.log(`   severity : ${item.severity_factor}`);
    console.log(`   cascade  : ${item.cascade_factor}`);
    console.log(`   response : ${item.response_impact}`);
  }
  console.log(`\nRanked ${priorities.ranking.length} incidents.`);
  console.log(`\nSummary: ${priorities.summary}`);

  console.log(`\n${rule("═")}\n4c. CASCADE DETECTION\n${rule("═")}`);
  const candidates = findCascadeCandidates(180);
  console.log(
    `Deterministic pre-filter found ${candidates.length} proximity groups: ${candidates
      .map((c) => `${c.location}(${c.incident_ids.length})`)
      .join(", ")}\n`
  );
  const cascades = await detectCascades(180);
  for (const chain of cascades.chains) {
    console.log(`\n${chain.title}  [${chain.location}, confidence ${chain.confidence}]`);
    console.log(`  root cause : ${chain.root_cause_incident_id}`);
    console.log(`  chain      : ${chain.incident_ids.join(" -> ")}`);
    console.log(`  narrative  : ${chain.narrative}`);
    console.log(`  implication: ${chain.operational_implication}`);
  }
  console.log(`\nUnlinked: ${cascades.unlinked_incident_ids.join(", ") || "(none)"}`);

  console.log(`\n${rule("═")}\n4d. DAILY SITUATION REPORT\n${rule("═")}`);
  const { stats, report } = await dailySituationReport();
  console.log(`\nHEADLINE: ${report.headline}\n`);
  console.log(`Active   : ${report.active_summary}\n`);
  console.log(`Resolved : ${report.resolved_summary}\n`);
  console.log(`Response : ${report.response_time_commentary}\n`);
  console.log("Recurring issues:");
  for (const issue of report.recurring_issues) {
    console.log(`  - ${issue.issue}`);
    console.log(`    evidence: ${issue.evidence}`);
    console.log(`    action  : ${issue.recommendation}`);
  }
  console.log("\nWatch items:");
  for (const item of report.watch_items) console.log(`  - ${item}`);
  console.log(
    `\n(computed stats: ${stats.active} active / ${stats.resolved} resolved, median response ${stats.response_minutes.median} min)`
  );
}

main().catch((err) => {
  console.error(`FAILED: ${err.message}`);
  process.exit(1);
});
