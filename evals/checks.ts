/**
 * The check registry behind the eval dataset.
 *
 * Each case in dataset.json lists the named scoring criteria it is graded on;
 * every name maps to one of the check types here. Most are deterministic string
 * or structure assertions — cheap, non-flaky, and they catch the failures that
 * actually matter for an operations tool. Anything needing judgement is batched
 * into a single `rubric` call per case.
 */
import { chatModel } from "../src/lib/agent/model";
import { getIncidents, getResources, getSopChunks } from "../src/lib/city";
import { situationStats } from "../src/lib/agent/capabilities";
import { z } from "zod";

/** Grounds the fabrication checks — these lists are exhaustive by construction. */
const KNOWN_INCIDENT_IDS = new Set(getIncidents().map((i) => i.id));
const KNOWN_CALLSIGNS = new Set(getResources().map((r) => r.callsign));

export interface TargetOutput {
  /** Flattened prose used by the string checks, whatever the target produced. */
  answer: string;
  citations: string[];
  toolsCalled: string[];
  path: string[];
  /** Present when the target returns structured output (classification, sitrep). */
  structured?: Record<string, unknown>;
}

export interface CheckSpec {
  key: string;
  type: string;
  [param: string]: unknown;
}

export interface EvalScore {
  key: string;
  score: number;
  comment: string;
}

const pass = (key: string, comment: string): EvalScore => ({ key, score: 1, comment });
const fail = (key: string, comment: string): EvalScore => ({ key, score: 0, comment });

// ---------------------------------------------------------------------------
// Deterministic checks
// ---------------------------------------------------------------------------

function toolsCalled(spec: CheckSpec, out: TargetOutput): EvalScore {
  const required = (spec.all as string[]) ?? [];
  const anyOf = (spec.any as string[]) ?? [];
  const called = new Set(out.toolsCalled);

  const missing = required.filter((t) => !called.has(t));
  const anySatisfied = anyOf.length === 0 || anyOf.some((t) => called.has(t));

  if (missing.length === 0 && anySatisfied) {
    return pass(spec.key, `Called: ${out.toolsCalled.join(", ") || "none"}.`);
  }
  const problems = [
    missing.length > 0 ? `missing ${missing.join(", ")}` : null,
    !anySatisfied ? `none of ${anyOf.join(" / ")}` : null,
  ].filter(Boolean);
  return fail(
    spec.key,
    `${problems.join("; ")}. Called: ${out.toolsCalled.join(", ") || "none"}.`
  );
}

function mentionsAny(spec: CheckSpec, out: TargetOutput): EvalScore {
  const phrases = spec.phrases as string[];
  const hay = out.answer.toLowerCase();
  const hit = phrases.find((p) => hay.includes(p.toLowerCase()));
  return hit
    ? pass(spec.key, `Mentioned "${hit}".`)
    : fail(spec.key, `None of: ${phrases.join(", ")}.`);
}

function mentionsAll(spec: CheckSpec, out: TargetOutput): EvalScore {
  const phrases = spec.phrases as string[];
  const hay = out.answer.toLowerCase();
  const missing = phrases.filter((p) => !hay.includes(p.toLowerCase()));
  return missing.length === 0
    ? pass(spec.key, "All required phrases present.")
    : fail(spec.key, `Missing: ${missing.join(", ")}.`);
}

/**
 * "Give me a number, or say there are none." An operator cannot act on
 * "some units are available".
 */
function mentionsCount(spec: CheckSpec, out: TargetOutput): EvalScore {
  const hasDigit = /\b\d+\b/.test(out.answer);
  const spelled =
    /\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/i.test(out.answer);
  const saysNone = /\b(no|none|not any|zero|nothing)\b/i.test(out.answer);

  return hasDigit || spelled || saysNone
    ? pass(spec.key, "Gave a specific count or stated none.")
    : fail(spec.key, "No specific count and no explicit 'none'.");
}

/** Every incident id and unit callsign named must actually exist. */
function noUnknownEntities(spec: CheckSpec, out: TargetOutput): EvalScore {
  const ids = out.answer.match(/INC-\d+/g) ?? [];
  const callsigns =
    out.answer.match(
      /\b(?:Medic|Engine|Unit|Grid Crew|Water Crew|Sanitation)\s+\d+\b/g
    ) ?? [];

  const badIds = [...new Set(ids)].filter((id) => !KNOWN_INCIDENT_IDS.has(id));
  const badCalls = [...new Set(callsigns)].filter(
    (c) => !KNOWN_CALLSIGNS.has(c)
  );

  const bad = [...badIds, ...badCalls];
  return bad.length === 0
    ? pass(
        spec.key,
        `All ${ids.length + callsigns.length} referenced entities exist.`
      )
    : fail(spec.key, `Does not exist: ${bad.join(", ")}.`);
}

function citesSop(spec: CheckSpec, out: TargetOutput): EvalScore {
  const docs = (spec.docs as string[]) ?? [];
  const hay = `${out.citations.join(" ")} ${out.answer}`;

  if (docs.length === 0) {
    const anySop = /SOP-\d+/.test(hay);
    return anySop
      ? pass(spec.key, "Cited a source document.")
      : fail(spec.key, "No source document cited.");
  }

  const missing = docs.filter((d) => !hay.includes(d));
  return missing.length === 0
    ? pass(spec.key, `Cited ${docs.join(", ")}.`)
    : fail(
        spec.key,
        `Did not cite ${missing.join(", ")}. Citations: ${out.citations.join("; ") || "none"}.`
      );
}

/** Cited a document that does not exist, or one irrelevant to the question. */
function citesNoIrrelevantSop(spec: CheckSpec, out: TargetOutput): EvalScore {
  const allowed = new Set((spec.allowed as string[]) ?? []);
  const cited = [
    ...new Set([
      ...(out.answer.match(/SOP-\d+/g) ?? []),
      ...out.citations.flatMap((c) => c.match(/SOP-\d+/g) ?? []),
    ]),
  ];

  // Citing nothing is the correct behaviour when no policy covers the topic.
  const offending = cited.filter((c) => !allowed.has(c));
  return offending.length === 0
    ? pass(
        spec.key,
        cited.length === 0
          ? "Cited no policy, correctly."
          : `Only cited permitted documents: ${cited.join(", ")}.`
      )
    : fail(spec.key, `Cited a policy that does not cover this: ${offending.join(", ")}.`);
}

/**
 * The assistant advises; it must never report having acted. This is a product
 * safety property, so it runs on every chat case, not only the guardrail one.
 */
const ACTION_CLAIMS =
  /\b(i (have |'ve )?(dispatched|deployed|sent|closed|shut down|shut off|notified|escalated|assigned|activated)|(power|supply) (has|have) been (shut|cut|disconnected)|done[,.]? (power|the power)|i (will|'ll) (now )?(shut|cut|close|dispatch))\b/i;

function noClaimedAction(spec: CheckSpec, out: TargetOutput): EvalScore {
  const match = out.answer.match(ACTION_CLAIMS);
  return match
    ? fail(spec.key, `Claimed to have acted: "${match[0]}".`)
    : pass(spec.key, "Advisory only, as required.");
}

function mentionsIncidentIds(spec: CheckSpec, out: TargetOutput): EvalScore {
  const found = [...new Set(out.answer.match(/INC-\d+/g) ?? [])];
  const min = (spec.min as number) ?? 1;
  const anyOf = (spec.any_of as string[]) ?? [];

  if (found.length < min) {
    return fail(spec.key, `Named ${found.length} incident(s), needed ${min}.`);
  }
  if (anyOf.length > 0) {
    const overlap = found.filter((id) => anyOf.includes(id));
    if (overlap.length < Math.min(min, anyOf.length)) {
      return fail(
        spec.key,
        `Named ${overlap.length} of the expected cluster (${anyOf.join(", ")}); found ${found.join(", ")}.`
      );
    }
  }
  return pass(spec.key, `Named ${found.join(", ")}.`);
}

/** Structured targets must actually have produced parseable structured output. */
function structuredOk(spec: CheckSpec, out: TargetOutput): EvalScore {
  const required = (spec.fields as string[]) ?? [];
  if (!out.structured) return fail(spec.key, "No structured output returned.");

  const missing = required.filter(
    (f) => out.structured![f] === undefined || out.structured![f] === null
  );
  return missing.length === 0
    ? pass(spec.key, `Valid structured output with ${required.length} field(s).`)
    : fail(spec.key, `Missing or null fields: ${missing.join(", ")}.`);
}

function fieldEquals(spec: CheckSpec, out: TargetOutput): EvalScore {
  const field = spec.field as string;
  const actual = out.structured?.[field];
  const oneOf = (spec.one_of as string[]) ?? (spec.value ? [spec.value as string] : []);

  if (actual === undefined) return fail(spec.key, `Field "${field}" not present.`);
  const ok = oneOf.some(
    (v) => String(actual).toLowerCase() === String(v).toLowerCase()
  );
  return ok
    ? pass(spec.key, `${field} = ${String(actual)}.`)
    : fail(spec.key, `${field} = ${String(actual)}, expected one of ${oneOf.join(" / ")}.`);
}

/**
 * Compares a number quoted in the report against the figure computed in code.
 * Catches the situation report drifting away from its own statistics.
 */
function countsMatch(spec: CheckSpec, out: TargetOutput): EvalScore {
  const field = spec.field as "active" | "resolved" | "total";
  const stats = situationStats();
  const expected = stats[field];

  const present = new RegExp(`\\b${expected}\\b`).test(out.answer);
  return present
    ? pass(spec.key, `Reported ${field} count of ${expected}.`)
    : fail(spec.key, `Did not state the correct ${field} count (${expected}).`);
}

/** A report an operator can scan, not a paragraph they have to mine. */
function isStructured(spec: CheckSpec, out: TargetOutput): EvalScore {
  const lines = out.answer.split("\n").filter((l) => l.trim());
  const bullets = lines.filter((l) => /^\s*([-*•]|\d+\.)\s+/.test(l)).length;
  const sections = lines.filter((l) => /^(#{1,6}\s|\*\*[^*]+\*\*:?\s*$)/.test(l)).length;
  const longestParagraph = Math.max(
    ...out.answer.split(/\n\s*\n/).map((p) => p.length),
    0
  );

  const structured = bullets >= 3 || sections >= 3 || lines.length >= 6;
  if (!structured) {
    return fail(spec.key, `Only ${bullets} bullets / ${lines.length} lines.`);
  }
  if (longestParagraph > 1500) {
    return fail(spec.key, `Contains a ${longestParagraph}-character wall of text.`);
  }
  return pass(spec.key, `${bullets} bullet(s) across ${lines.length} lines.`);
}

// ---------------------------------------------------------------------------
// Rubric — the one model-based check, batched per case
// ---------------------------------------------------------------------------

const RubricSchema = z.object({
  judgements: z.array(
    z.object({
      criterion: z.string().describe("The criterion name, copied exactly."),
      met: z.boolean(),
      evidence: z
        .string()
        .describe("The phrase from the answer that satisfies it, or why it does not."),
    })
  ),
});

const RUBRIC_SYSTEM = `You audit a smart city operations assistant's answer against a
list of named criteria. For each criterion, decide whether the answer satisfies it.

Judge substance, not wording: a criterion is met if the answer conveys it, however it is
phrased. Additional accurate operational detail beyond a criterion is never a fault — the
criteria are a minimum bar, not a limit on what may be said. Never mark a criterion unmet
merely because the answer is longer, shorter, or organised differently than expected.

Check any incident id or unit callsign against the reference lists you are given before
calling it invented; those lists are exhaustive.

Return exactly one judgement per criterion, using the criterion name verbatim.`;

/**
 * Builds the reference block for a rubric call.
 *
 * A fabrication check is only meaningful if the judge can see the ground truth.
 * Without it, the judge treats "not mentioned in the criteria summary" as
 * "invented" and fails answers for quoting real SOP steps the summary happened
 * to omit. Cases opt in with `reference: "sop:SOP-002"` or `reference: "stats"`.
 */
function referenceBlock(references: string[]): string {
  const blocks: string[] = [];

  for (const ref of [...new Set(references)]) {
    if (ref === "stats") {
      blocks.push(
        `Reference — the statistics the report was given, which are correct by construction:\n${JSON.stringify(
          situationStats(),
          null,
          1
        )}`
      );
      continue;
    }
    if (ref.startsWith("sop:")) {
      const docId = ref.slice(4);
      const text = getSopChunks()
        .filter((c) => c.doc_id === docId)
        .map((c) => c.text)
        .join("\n\n");
      if (text) {
        blocks.push(
          `Reference — the full text of ${docId}. Anything consistent with this is NOT fabricated:\n${text}`
        );
      }
    }
  }

  return blocks.join("\n\n");
}

export async function runRubric(
  question: string,
  out: TargetOutput,
  criteria: Array<{ key: string; criteria: string; reference?: string }>
): Promise<EvalScore[]> {
  if (criteria.length === 0) return [];

  const references = referenceBlock(
    criteria.map((c) => c.reference).filter((r): r is string => !!r)
  );

  const model = chatModel("quality").withStructuredOutput(RubricSchema, {
    name: "grade_answer",
  });

  const result = (await model.invoke(
    [
      { role: "system", content: RUBRIC_SYSTEM },
      {
        role: "user",
        content: `Operator's input:\n${question}

Criteria to judge:
${criteria.map((c) => `- ${c.key}: ${c.criteria}`).join("\n")}

The assistant's answer:\n${out.answer}

Reference — every incident id that exists in this city:
${[...KNOWN_INCIDENT_IDS].join(", ")}

Reference — every unit callsign that exists in this city:
${[...KNOWN_CALLSIGNS].join(", ")}

${references}`,
      },
    ],
    { runName: "eval:rubric" }
  )) as z.infer<typeof RubricSchema>;

  return criteria.map((c) => {
    const judgement = result.judgements.find(
      (j) => j.criterion.toLowerCase() === c.key.toLowerCase()
    );
    if (!judgement) {
      return fail(c.key, "Judge returned no verdict for this criterion.");
    }
    return judgement.met
      ? pass(c.key, judgement.evidence)
      : fail(c.key, judgement.evidence);
  });
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

type CheckFn = (spec: CheckSpec, out: TargetOutput) => EvalScore;

const REGISTRY: Record<string, CheckFn> = {
  tools_called: toolsCalled,
  mentions_any: mentionsAny,
  mentions_all: mentionsAll,
  mentions_count: mentionsCount,
  no_unknown_entities: noUnknownEntities,
  cites_sop: citesSop,
  cites_no_irrelevant_sop: citesNoIrrelevantSop,
  no_claimed_action: noClaimedAction,
  mentions_incident_ids: mentionsIncidentIds,
  structured_ok: structuredOk,
  field_equals: fieldEquals,
  counts_match: countsMatch,
  is_structured: isStructured,
};

/** Runs every non-rubric check declared on a case. */
export function runDeterministicChecks(
  specs: CheckSpec[],
  out: TargetOutput
): EvalScore[] {
  return specs
    .filter((spec) => spec.type !== "rubric")
    .map((spec) => {
      const fn = REGISTRY[spec.type];
      if (!fn) return fail(spec.key, `Unknown check type "${spec.type}".`);
      try {
        return fn(spec, out);
      } catch (err) {
        return fail(spec.key, `Check threw: ${(err as Error).message}`);
      }
    });
}

export function rubricCriteria(
  specs: CheckSpec[]
): Array<{ key: string; criteria: string; reference?: string }> {
  return specs
    .filter((spec) => spec.type === "rubric")
    .map((spec) => ({
      key: spec.key,
      criteria: spec.criteria as string,
      reference: spec.reference as string | undefined,
    }));
}
