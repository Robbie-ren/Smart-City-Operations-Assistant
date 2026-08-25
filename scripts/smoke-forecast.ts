/**
 * Smoke test for the two forecasting capabilities.
 *
 *   npm run smoke:forecast
 *
 * Feature 1 — risk forecasting. The rules pair a weather threshold with a
 * district's own incident history, so the interesting cases are the ones where
 * only half the rule is satisfied. The seed data gives all three:
 *
 *   Riverside     rain 16 mm/h + 3 past water incidents   -> SHOULD flag
 *   Harbor Point  rain 26 mm/h + 0 past water incidents   -> must NOT flag for water
 *   Ward 7        calm weather, nothing relevant          -> must NOT flag at all
 *
 * Feature 2 — coordination plans, on a high-severity incident that plainly
 * involves more than one department.
 */
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.local", override: true });

import { assessRisk, flaggedAreas, riskForecast } from "../src/lib/agent/risk";
import {
  generateCoordinationPlan,
  qualifiesForCoordination,
  departmentsInvolved,
} from "../src/lib/agent/coordination";
import { getIncidents } from "../src/lib/city";

const rule = (c = "─") => c.repeat(78);

async function riskSection() {
  console.log(rule("="));
  console.log("FEATURE 1 — PREDICTIVE RISK FORECASTING");
  console.log(rule("="));

  const all = assessRisk();

  console.log("\nDeterministic pass (no model call):\n");
  console.log("  DISTRICT       LEVEL     RAIN  GUST  ALERTS  RULES FIRED");
  for (const area of all) {
    console.log(
      "  " +
        area.location.padEnd(14) +
        area.level.padEnd(10) +
        String(area.peak_rain_mm_h).padStart(4) +
        String(area.peak_gust_kph).padStart(6) +
        String(area.alerts.length).padStart(7) +
        "   " +
        (area.signals.map((s) => s.rule).join(", ") || "—")
    );
  }

  // --- the three cases the rules exist to get right ----------------------
  const riverside = all.find((a) => a.location === "Riverside");
  const harbor = all.find((a) => a.location === "Harbor Point");
  const ward7 = all.find((a) => a.location === "Ward 7");

  const checks = [
    {
      name: "POSITIVE — Riverside flagged for surface water (bad rain AND water history)",
      pass: riverside?.signals.some((s) => s.rule === "surface_water") === true,
      detail: `level=${riverside?.level}, rain=${riverside?.peak_rain_mm_h}mm/h, water history=${riverside?.history.water_issue ?? 0}`,
    },
    {
      name: "NEGATIVE — Harbor Point NOT flagged for water despite heavier rain",
      pass: harbor?.signals.some((s) => s.rule === "surface_water") === false,
      detail: `rain=${harbor?.peak_rain_mm_h}mm/h (over threshold) but water history=${harbor?.history.water_issue ?? 0}`,
    },
    {
      name: "NEGATIVE — Ward 7 not flagged at all (calm weather)",
      pass: ward7?.level === "none",
      detail: `level=${ward7?.level}, rain=${ward7?.peak_rain_mm_h}mm/h, gust=${ward7?.peak_gust_kph}km/h`,
    },
  ];

  console.log("");
  for (const check of checks) {
    console.log(`  ${check.pass ? "PASS" : "FAIL"} — ${check.name}`);
    console.log(`         ${check.detail}`);
  }

  console.log("\n  Harbor Point rules that DID fire:");
  for (const signal of harbor?.signals ?? []) {
    console.log(`    ${signal.rule}: ${signal.weather}`);
    console.log(`      + ${signal.history}`);
  }

  // --- the model's phrasing over those rules ------------------------------
  console.log(`\n${rule("┄")}`);
  console.log("Model narrative over the same flags:\n");

  const { flagged, forecast } = await riskForecast();
  console.log(`  flagged: ${flagged.map((f) => `${f.location} (${f.level})`).join(", ")}`);

  if (forecast) {
    console.log(`\n  SUMMARY: ${forecast.summary}\n`);
    for (const area of forecast.areas) {
      console.log(`  ${area.location} — ${area.level}: ${area.expects}`);
      console.log(`    why:       ${area.why}`);
      console.log(`    watch for: ${area.watch_for}`);
      console.log(`    action:    ${area.recommended_action}`);
      console.log("");
    }
    console.log(`  CAVEAT: ${forecast.caveat}`);

    // The model must not introduce a district the rules did not flag.
    const flaggedNames = new Set(flagged.map((f) => f.location));
    const invented = forecast.areas.filter((a) => !flaggedNames.has(a.location));
    console.log(
      `\n  ${invented.length === 0 ? "PASS" : "FAIL"} — model named only flagged districts` +
        (invented.length ? ` (invented: ${invented.map((a) => a.location).join(", ")})` : "")
    );
  }

  return checks.every((c) => c.pass);
}

async function coordinationSection() {
  console.log(`\n${rule("=")}`);
  console.log("FEATURE 2 — CROSS-DEPARTMENT COORDINATION PLAN");
  console.log(rule("="));

  const active = getIncidents().filter((i) => i.status === "active");
  const eligible = active.filter(qualifiesForCoordination);
  const ineligible = active.filter((i) => !qualifiesForCoordination(i));

  console.log(
    `\n  ${eligible.length} of ${active.length} active incidents qualify (high severity + more than one department).`
  );
  console.log(
    `  Examples that do NOT qualify: ${ineligible
      .slice(0, 3)
      .map((i) => `${i.id} (${i.severity} ${i.type})`)
      .join(", ")}`
  );

  // Pick the most interesting: a high-severity water issue, where the traffic
  // and highway consequences are what make it a multi-department problem.
  // Prefer a *seeded* incident (INC-10xx) so this run is reproducible for
  // anyone, rather than picking up whatever was filed during testing.
  const seeded = eligible.filter((i) => /^INC-10/.test(i.id));
  const pool = seeded.length > 0 ? seeded : eligible;
  const target =
    pool.find((i) => i.type === "water_issue") ??
    pool.find((i) => i.type === "power_outage") ??
    pool[0];

  if (!target) {
    console.log("  No eligible incident in the current data.");
    return false;
  }

  console.log(`\n  Target: ${target.id} — ${target.severity} ${target.type} in ${target.location}`);
  console.log(`  "${target.description}"`);
  console.log(
    `  Departments involved: ${departmentsInvolved(target.type, target.severity).join(", ")}`
  );
  console.log(`\n${rule("┄")}`);

  const result = await generateCoordinationPlan(target.id);
  if ("error" in result) {
    console.log(`  ERROR: ${result.error}`);
    return false;
  }

  const { plan } = result;
  console.log(`\n  LEAD: ${plan.lead_department}`);
  console.log(`  ${plan.summary}\n`);
  for (const step of [...plan.steps].sort((a, b) => a.order - b.order)) {
    console.log(`  ${step.order}. ${step.department}`);
    console.log(`     ${step.action}`);
    if (step.depends_on) console.log(`     (after: ${step.depends_on})`);
  }
  if (plan.constraints.length > 0) {
    console.log(`\n  CONSTRAINTS:`);
    for (const constraint of plan.constraints) console.log(`    - ${constraint}`);
  }

  // Checks that matter: every step names a department that is genuinely
  // involved, and more than one department actually appears.
  const involved = new Set(departmentsInvolved(target.type, target.severity));
  const strays = plan.steps.filter((s) => !involved.has(s.department));
  const distinct = new Set(plan.steps.map((s) => s.department));

  console.log("");
  console.log(
    `  ${strays.length === 0 ? "PASS" : "FAIL"} — every step names an involved department` +
      (strays.length ? ` (stray: ${strays.map((s) => s.department).join(", ")})` : "")
  );
  console.log(
    `  ${distinct.size > 1 ? "PASS" : "FAIL"} — plan spans ${distinct.size} departments`
  );
  console.log(
    `  ${plan.steps.every((s) => s.action.length < 220) ? "PASS" : "FAIL"} — actions are one-liners, not essays`
  );

  return strays.length === 0 && distinct.size > 1;
}

async function main() {
  const riskOk = await riskSection();
  const coordOk = await coordinationSection();

  console.log(`\n${rule("=")}`);
  console.log(
    `RESULT: risk forecasting ${riskOk ? "PASS" : "FAIL"}, coordination ${coordOk ? "PASS" : "FAIL"}`
  );
  console.log(rule("="));

  if (!riskOk || !coordOk) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
