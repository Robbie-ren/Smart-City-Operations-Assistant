import { searchPolicyChunks } from "@/lib/rag/embeddings";
import type { PolicySearchHit } from "@/lib/types";

export interface SearchCityPoliciesParams {
  query: string;
  department?: string;
  top_k?: number;
}

export interface SearchCityPoliciesResult {
  query: string;
  department: string | null;
  count: number;
  /** Distinct SOP documents the passages came from, for citation. */
  sources: string[];
  results: PolicySearchHit[];
  /** Set when nothing cleared the relevance floor, so the agent says so plainly. */
  note?: string;
  error?: string;
}

/**
 * Semantic search over the city's standard operating procedures.
 * The only LLM-dependent tool — everything else is pure data filtering.
 */
export async function searchCityPolicies(
  params: SearchCityPoliciesParams
): Promise<SearchCityPoliciesResult> {
  const { query, department, top_k = 5 } = params;

  if (!query || !query.trim()) {
    return {
      query: query ?? "",
      department: department ?? null,
      count: 0,
      sources: [],
      results: [],
      error: "No query supplied.",
    };
  }

  try {
    const hits = await searchPolicyChunks(query, { department, topK: top_k });
    return {
      query,
      department: department ?? null,
      count: hits.length,
      sources: [...new Set(hits.map((h) => h.source))],
      results: hits,
      // Said explicitly so the agent reports "no procedure covers this" rather
      // than reaching for the nearest loosely-related document.
      note:
        hits.length === 0
          ? "No passage in the city's standard operating procedures met the relevance threshold for this query. The city has procedures for major traffic accidents (SOP-001), water pipeline failure (SOP-002), power outage escalation (SOP-003), and severe weather (SOP-004) only. Tell the operator plainly that no SOP covers this topic; do not substitute a different procedure."
          : undefined,
    };
  } catch (err) {
    // Surface the failure to the agent rather than throwing: a missing API key
    // should degrade the answer, not crash the whole graph run.
    return {
      query,
      department: department ?? null,
      count: 0,
      sources: [],
      results: [],
      error: `Policy search failed: ${(err as Error).message}`,
    };
  }
}
