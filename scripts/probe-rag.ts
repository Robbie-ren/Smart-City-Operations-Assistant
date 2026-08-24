/**
 * Prints what the SOP index returns for a given query — the quickest way to
 * tell a retrieval problem apart from a synthesis problem.
 *
 *   npm run probe:rag -- "standard procedure for a major water pipeline failure"
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { searchCityPolicies } from "../src/lib/tools/searchCityPolicies";

const DEFAULT_QUERIES = [
  "standard procedure for a major water pipeline failure",
  "minimum resourcing for a major traffic accident with entrapment",
  "how long before manual point control at dark signals",
  "citywide internet outage",
];

async function main() {
  const custom = process.argv.slice(2).filter((a) => !a.startsWith("-"));
  const queries = custom.length > 0 ? custom : DEFAULT_QUERIES;

  for (const query of queries) {
    const result = await searchCityPolicies({ query, top_k: 5 });
    console.log(`\n"${query}"`);
    if (result.error) {
      console.log(`  ERROR: ${result.error}`);
      continue;
    }
    if (result.results.length === 0) {
      console.log("  (no passage above the relevance floor)");
      continue;
    }
    for (const hit of result.results) {
      console.log(`  [${hit.score.toFixed(3)}] ${hit.doc_id} · ${hit.section}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
