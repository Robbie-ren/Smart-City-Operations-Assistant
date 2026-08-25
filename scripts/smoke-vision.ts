/**
 * Smoke test for multimodal incident reporting.
 *
 *   npm run smoke:vision
 *
 * Runs each test image through the real pipeline — vision assessment, then the
 * existing text classifier, then the incident store — and then checks that the
 * filed incidents actually reached the rest of the system: the incident log,
 * the agent's own search tool, priority ranking and cascade detection.
 *
 * The control image is the point of this script as much as the three incidents.
 * A system that labels an office desk as a road blockage is worse than one that
 * refuses, so `office-desk` is expected to come back rejected.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { fileIncidentReport } from "../src/lib/agent/vision";
import { getIncidents } from "../src/lib/city";
import { searchIncidents } from "../src/lib/tools/searchIncidents";
import { findCascadeCandidates } from "../src/lib/agent/capabilities";
import type { IncidentType } from "../src/lib/types";

const rule = (c = "─") => c.repeat(78);

interface Case {
  file: string;
  note: string | null;
  /** What a correct system should conclude. Null means "should refuse". */
  expectType: IncidentType | null;
  why: string;
}

const CASES: Case[] = [
  {
    file: "flood.png",
    note: null,
    expectType: "water_issue",
    why: "Photo only, no text. Street name is legible in the image, so location should resolve to Riverside without the operator typing it.",
  },
  {
    file: "fallen-tree.png",
    note: "blocking both lanes on dock street, cars turning around",
    expectType: "road_blockage",
    why: "Photo plus an operator note that supplies the location.",
  },
  {
    file: "crash.png",
    note: "two vehicles, anna nagar arterial by exit 4",
    expectType: "traffic_accident",
    why: "Photo plus note. Debris and fluid on the road should push severity up.",
  },
  {
    file: "office-desk.png",
    note: null,
    expectType: null,
    why: "Control: nothing here is a city incident. Must be refused, not forced into a category.",
  },
];

function dataUrl(file: string): string {
  const bytes = readFileSync(join(__dirname, "test-images", file));
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

async function main() {
  const before = getIncidents().length;
  console.log(`Seed incident log: ${before} incidents\n`);

  const filed: string[] = [];

  for (const testCase of CASES) {
    console.log(rule());
    console.log(`${testCase.file}`);
    console.log(`  note:     ${testCase.note ?? "(none)"}`);
    console.log(`  expects:  ${testCase.expectType ?? "REFUSAL"} — ${testCase.why}`);
    console.log(rule("┄"));

    const result = await fileIncidentReport({
      text: testCase.note,
      image: dataUrl(testCase.file),
    });

    const a = result.assessment;
    if (a) {
      console.log(`  VISION`);
      console.log(`    visible:      ${a.visible}`);
      console.log(`    identifiable: ${a.identifiable}`);
      if (a.unclear_reason) console.log(`    unclear:      ${a.unclear_reason}`);
      console.log(`    type/sev:     ${a.type ?? "—"} / ${a.severity ?? "—"}`);
      console.log(`    location:     ${a.location_hint ?? "(none legible)"}`);
      console.log(`    hazards:      ${a.safety_concerns.join("; ") || "(none)"}`);
      console.log(`    confidence:   ${a.confidence}`);
    }

    if (result.rejected) {
      console.log(`  REJECTED: ${result.rejected}`);
    }

    if (result.classification && result.incident) {
      const c = result.classification;
      console.log(`  CLASSIFIED`);
      console.log(`    type:       ${c.type}`);
      console.log(`    severity:   ${c.severity}`);
      console.log(`    location:   ${c.location} -> filed as ${result.incident.location}`);
      console.log(`    department: ${c.suggested_department}`);
      console.log(`    confidence: ${c.confidence}`);
      console.log(`  FILED as ${result.incident.id} (has_photo=${result.incident.has_photo})`);
      filed.push(result.incident.id);
    }

    // The verdict this script exists to print.
    const actual = result.incident?.type ?? null;
    const pass = actual === testCase.expectType;
    console.log(
      `  ${pass ? "PASS" : "FAIL"} — expected ${testCase.expectType ?? "refusal"}, got ${actual ?? "refusal"}`
    );
    console.log(`  ${result.elapsed_ms}ms\n`);
  }

  // ---------------------------------------------------------------------
  // Integration: did the filed incidents actually join the rest of the app?
  // ---------------------------------------------------------------------
  console.log(rule("="));
  console.log("INTEGRATION");
  console.log(rule("="));

  const after = getIncidents();
  console.log(`Incident log: ${before} -> ${after.length} (+${after.length - before})`);

  for (const id of filed) {
    const incident = after.find((i) => i.id === id);
    if (!incident) {
      console.log(`  ${id}: MISSING from getIncidents()`);
      continue;
    }

    // The agent's own tool, unmodified, must find it like any other incident.
    const viaTool = searchIncidents({
      location: incident.location,
      status: "active",
      limit: 100,
    }).incidents.some((i) => i.id === id);

    console.log(
      `  ${id}  ${incident.type} / ${incident.severity} / ${incident.location} / ${incident.minutes_ago}m ago`
    );
    console.log(`      search_incidents finds it: ${viaTool}`);
    console.log(`      eligible for priority ranking: ${incident.status === "active"}`);
  }

  const candidates = findCascadeCandidates(180);
  const withReported = candidates.filter((c) =>
    c.incident_ids.some((id) => filed.includes(id))
  );
  console.log(
    `\nCascade pre-filter: ${candidates.length} proximity groups, ${withReported.length} now include a photo-reported incident`
  );
  for (const c of withReported) {
    console.log(`  ${c.location}: ${c.incident_ids.join(", ")}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
