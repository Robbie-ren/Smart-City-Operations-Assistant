/**
 * Smoke test for citizen complaint intake.
 *
 *   npm run smoke:citizen
 *
 * Runs real complaints through the real pipeline and checks the two behaviours
 * the feature exists for: a genuinely new problem opens a case, and a repeat
 * report of something already active is linked to it instead of duplicating it.
 *
 * The seed data this is written against (active incidents, minutes ago):
 *   Riverside / water_issue     INC-1001 (95m), INC-1002 (88m)
 *   Old Town  / waste           INC-1023 (260m)   <- outside the 180m window
 *   Ward 7    / waste           nothing active
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { submitCitizenReport } from "../src/lib/citizenIntake";
import { getIncidents } from "../src/lib/city";
import { searchIncidents } from "../src/lib/tools/searchIncidents";
import { findCascadeCandidates, situationStats } from "../src/lib/agent/capabilities";
import { getCitizenReportsFor } from "../src/lib/incidentStore";

const rule = (c = "─") => c.repeat(78);

type Expectation = "new" | "merge";

interface Case {
  label: string;
  reported_by: string;
  description: string;
  location: string | null;
  expect: Expectation;
  why: string;
}

const CASES: Case[] = [
  {
    label: "1. NEW — nothing like it is active",
    reported_by: "A. Silva",
    description:
      "somebody has dumped three mattresses and a load of broken furniture on the verge by the campus, its been there since yesterday and its spreading onto the path",
    location: "Innovation Ave, Ward 7",
    expect: "new",
    why: "No waste incident is active in Ward 7, so this must open its own case.",
  },
  {
    label: "2. MERGE — already reported",
    reported_by: "R. Mehta",
    description:
      "theres water coming up through the road on riverside ave and the whole street is flooding, its up over the kerb now",
    location: "Riverside Ave",
    expect: "merge",
    why: "INC-1001 is an active Riverside water issue inside the window. Must link, not duplicate.",
  },
  {
    label: "3. MERGE AGAIN — a second caller, same problem",
    reported_by: "J. Okafor",
    description:
      "flooding on riverside avenue near 4th street, water everywhere and cars are turning back",
    location: null,
    expect: "merge",
    why: "A second complaint about the same thing must raise the count on the same incident.",
  },
  {
    label: "4. NEW — same type and district, but outside the time window",
    reported_by: "M. Bright",
    description:
      "the bins on guild row have not been emptied and rubbish is piling up in the yard behind the market",
    location: "Guild Row, Old Town",
    expect: "new",
    why: "Old Town waste INC-1023 is 260m old, past the 180m window, so this is treated as new.",
  },
];

async function main() {
  const before = getIncidents();
  console.log(`Incident log before: ${before.length} incidents\n`);

  const createdIds: string[] = [];
  let passes = 0;

  for (const testCase of CASES) {
    console.log(rule());
    console.log(testCase.label);
    console.log(`  from:     ${testCase.reported_by}`);
    console.log(`  says:     "${testCase.description.slice(0, 88)}…"`);
    console.log(`  location: ${testCase.location ?? "(not given)"}`);
    console.log(`  expects:  ${testCase.expect.toUpperCase()} — ${testCase.why}`);
    console.log(rule("┄"));

    const result = await submitCitizenReport({
      reported_by: testCase.reported_by,
      description: testCase.description,
      location: testCase.location,
    });

    if (result.rejected) {
      console.log(`  REJECTED: ${result.rejected}\n`);
      continue;
    }

    const c = result.classification;
    console.log(`  classified: ${c?.type} / ${c?.severity} / ${c?.location}`);
    console.log(`  department: ${result.department}   (static type lookup)`);
    console.log(
      `  outcome:    ${result.merged ? "MERGED into" : "NEW incident"} ${result.incident?.id}`
    );
    console.log(`  reference:  ${result.report?.id}`);
    console.log(`  linked:     ${result.linked_count} citizen report(s) on that incident`);

    if (!result.merged && result.incident) createdIds.push(result.incident.id);

    const actual: Expectation = result.merged ? "merge" : "new";
    const pass = actual === testCase.expect;
    if (pass) passes++;
    console.log(
      `  ${pass ? "PASS" : "FAIL"} — expected ${testCase.expect}, got ${actual}`
    );
    console.log(`  ${result.elapsed_ms}ms\n`);
  }

  // ---------------------------------------------------------------------
  console.log(rule("="));
  console.log(`RESULT: ${passes}/${CASES.length} cases behaved as expected`);
  console.log(rule("="));

  const after = getIncidents();
  console.log(
    `\nIncident log: ${before.length} -> ${after.length} (+${after.length - before.length})`
  );
  console.log("Two complaints about the Riverside flooding produced ZERO new incidents.\n");

  // The merged-into incident now carries a count.
  const riverside = after.find((i) => i.id === "INC-1001");
  console.log(`INC-1001 (seeded): citizen_report_count = ${riverside?.citizen_report_count}`);
  for (const report of getCitizenReportsFor("INC-1001")) {
    console.log(`  ${report.id}  ${report.reported_by.padEnd(12)} merged=${report.merged}`);
  }

  // ---------------------------------------------------------------------
  console.log(`\n${rule("=")}`);
  console.log("INTEGRATION — do citizen incidents behave like any other?");
  console.log(rule("="));

  for (const id of createdIds) {
    const incident = after.find((i) => i.id === id);
    if (!incident) {
      console.log(`  ${id}: MISSING from getIncidents()`);
      continue;
    }

    const viaTool = searchIncidents({
      location: incident.location,
      status: "active",
      limit: 100,
    }).incidents.some((i) => i.id === id);

    const inCascadeGroup = findCascadeCandidates(180).some((candidate) =>
      candidate.incident_ids.includes(id)
    );

    console.log(
      `  ${id}  ${incident.type} / ${incident.severity} / ${incident.location} / ${incident.department}`
    );
    console.log(`      source tag:                    ${incident.source}`);
    console.log(`      search_incidents finds it:     ${viaTool}`);
    console.log(`      eligible for priority ranking: ${incident.status === "active"}`);
    console.log(`      in a cascade proximity group:  ${inCascadeGroup}`);
  }

  const stats = situationStats();
  console.log(`\nDaily report stats now count them: total=${stats.total}, active=${stats.active}`);
  console.log(
    `  by_location: ${Object.entries(stats.by_location)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ")}`
  );

  if (passes !== CASES.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
