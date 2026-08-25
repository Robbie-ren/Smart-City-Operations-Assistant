"use client";

import type { ToolCallView } from "./ChatPanel";

/**
 * Says, at a glance, whether an answer rests on a retrieved procedure or on the
 * model's own reasoning.
 *
 * Four states rather than two, because collapsing them would mislead:
 *
 *  - grounded   — the SOP search ran and returned passages that were cited.
 *  - no-match   — the search ran and nothing cleared the relevance floor. The
 *                 answer is general reasoning, and the operator should know.
 *  - failed     — the search errored. That is NOT the same as "no procedure
 *                 exists", and showing it as such would be a lie by omission.
 *  - not-needed — no policy lookup was planned. A question about which
 *                 ambulances are free has no SOP to be grounded in, so warning
 *                 about it would be noise.
 */

const POLICY_TOOL = "search_city_policies";

interface Props {
  toolCalls?: ToolCallView[];
  citations?: string[];
}

export default function GroundingBadge({ toolCalls = [], citations = [] }: Props) {
  const policyCalls = toolCalls.filter((c) => c.tool === POLICY_TOOL);

  if (policyCalls.length === 0) {
    return (
      <div className="grounding neutral" title="No procedure lookup was needed for this question.">
        <span className="grounding-icon">◦</span>
        City data only — no procedure consulted
      </div>
    );
  }

  // A tool that catches its own error still reports ok:true, so both signals
  // matter here. Treating a broken search as "no procedure exists" would be a
  // lie by omission.
  const failed = (c: ToolCallView) => !c.ok || !!c.error;

  if (policyCalls.every(failed)) {
    return (
      <div
        className="grounding failed"
        title="The policy search could not be completed, so this answer is not grounded in an SOP."
      >
        <span className="grounding-icon">⚠</span>
        SOP lookup failed — answer is general reasoning
      </div>
    );
  }

  if (citations.length === 0) {
    return (
      <div
        className="grounding warn"
        title="The SOPs were searched and nothing was relevant enough to cite."
      >
        <span className="grounding-icon">⚠</span>
        No matching SOP — general reasoning
      </div>
    );
  }

  // Lead with the document ids, which are what an operator looks up, and keep
  // the full titles in the tooltip so the badge stays one line.
  const ids = citations.map((c) => c.split("—")[0].trim());

  return (
    <div className="grounding ok" title={citations.join("\n")}>
      <span className="grounding-icon">✓</span>
      {citations.length === 1 ? (
        <>Grounded in SOP: {citations[0]}</>
      ) : (
        <>
          Grounded in {citations.length} SOPs: {ids.join(", ")}
        </>
      )}
    </div>
  );
}
