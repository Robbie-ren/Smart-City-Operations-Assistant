/**
 * Pre-authored road-closure scenarios.
 *
 * There is no routing engine here, and there is not meant to be. Each scenario
 * is a fixed alternate-route name, a fixed impact estimate and a fixed
 * polyline, written by hand against the existing traffic segments. Nothing is
 * computed from geometry — the line on the map is a drawing, not a path.
 *
 * The honest-negative case is the reason this module exists at all rather than
 * the data being read inline: a road with no scenario must produce an explicit
 * "no predefined alternate route data" rather than silence, because silence is
 * what a model fills in with an invented diversion.
 */
import detoursRaw from "@/data/detours.json";

export interface DetourScenario {
  id: string;
  /** Matches an id in traffic.json. */
  segment_id: string;
  closed_segment: string;
  location: string;
  /** Extra spellings an operator might type. Matched case-insensitively. */
  aliases: string[];
  alternate_route: string;
  estimated_impact: string;
  caveats: string;
  /** Fixed [lat, lng] points. A drawn line, not a computed route. */
  path: Array<[number, number]>;
}

/** What a caller gets when there is no scenario, phrased so it can be quoted verbatim. */
export const NO_DETOUR_DATA =
  "No predefined alternate route data for this segment.";

export function getDetours(): DetourScenario[] {
  return (detoursRaw.scenarios ?? []) as DetourScenario[];
}

export function detourForSegment(segmentId: string): DetourScenario | null {
  const needle = segmentId.trim().toLowerCase();
  return (
    getDetours().find((d) => d.segment_id.toLowerCase() === needle) ?? null
  );
}

/**
 * Resolves free text — a road name an operator typed, or an incident
 * description — to a scenario.
 *
 * Matching is deliberately narrow: the segment id, the full segment name, or an
 * explicit alias. It does not fall back to matching on district, because
 * "somewhere in Harbor Point" is not the same road, and returning a diversion
 * for the wrong road is worse than returning none.
 */
export function findDetour(text: string): DetourScenario | null {
  if (!text) return null;
  const haystack = text.toLowerCase();

  for (const scenario of getDetours()) {
    if (haystack.includes(scenario.segment_id.toLowerCase())) return scenario;
    if (haystack.includes(scenario.closed_segment.toLowerCase())) return scenario;

    // Aliases are checked as whole words so "market" does not match
    // "supermarket", and a two-letter alias cannot match half of another word.
    for (const alias of scenario.aliases) {
      const pattern = new RegExp(
        `\\b${alias.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`
      );
      if (pattern.test(haystack)) return scenario;
    }
  }

  return null;
}

/**
 * The compact form attached to a traffic segment in tool results.
 *
 * Every segment gets this field, present or absent — that is what makes the
 * "no data" answer available to the model as data rather than as an omission it
 * has to notice.
 */
export function detourSummary(segmentId: string):
  | {
      alternate_route: string;
      estimated_impact: string;
      caveats: string;
    }
  | string {
  const scenario = detourForSegment(segmentId);
  if (!scenario) return NO_DETOUR_DATA;

  return {
    alternate_route: scenario.alternate_route,
    estimated_impact: scenario.estimated_impact,
    caveats: scenario.caveats,
  };
}
