/**
 * In-memory RAG over the bundled SOP documents.
 *
 * No vector database: there are only ~33 chunks, so we embed them once per
 * process (cached in a module-level promise, which survives across requests on
 * a warm serverless instance) and do a plain cosine scan at query time.
 */
import { OpenAIEmbeddings } from "@langchain/openai";
import { getSopChunks } from "@/lib/city";
import type { PolicySearchHit, SopChunk } from "@/lib/types";

const EMBEDDING_MODEL =
  process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small";

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(
      `cosineSimilarity: dimension mismatch (${a.length} vs ${b.length})`
    );
  }
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

function embedder(): OpenAIEmbeddings {
  return new OpenAIEmbeddings({ model: EMBEDDING_MODEL });
}

/** The text we actually embed — heading context helps short sections match. */
function chunkText(chunk: SopChunk): string {
  return `${chunk.source}\nSection: ${chunk.section}\n\n${chunk.text}`;
}

export interface IndexedChunk {
  chunk: SopChunk;
  vector: number[];
}

let indexPromise: Promise<IndexedChunk[]> | null = null;

export function getPolicyIndex(): Promise<IndexedChunk[]> {
  if (!indexPromise) {
    indexPromise = (async () => {
      const chunks = getSopChunks();
      const vectors = await embedder().embedDocuments(chunks.map(chunkText));
      return chunks.map((chunk, i) => ({ chunk, vector: vectors[i] }));
    })().catch((err) => {
      // Don't cache a failed build — a missing key on one request shouldn't
      // poison every later request on the same warm instance.
      indexPromise = null;
      throw err;
    });
  }
  return indexPromise;
}

export interface PolicySearchOptions {
  department?: string;
  topK?: number;
  minScore?: number;
}

export async function searchPolicyChunks(
  query: string,
  options: PolicySearchOptions = {}
): Promise<PolicySearchHit[]> {
  // Relevance floor. Measured against this corpus, a genuine match scores 0.50
  // or better while an unrelated query tops out around 0.34 — a query like
  // "citywide internet outage", which no SOP covers, otherwise returns the
  // power-outage procedure and invites the agent to cite it as if it applied.
  // The floor is what makes "there is no procedure for this" an honest answer.
  const { department, topK = 3, minScore = 0.42 } = options;

  const index = await getPolicyIndex();
  const scope = department
    ? index.filter((entry) => {
        const dept = entry.chunk.department?.toLowerCase() ?? "";
        const needle = department.toLowerCase();
        return dept.includes(needle) || needle.includes(dept);
      })
    : index;

  // A department filter that matches nothing would silently return no policy at
  // all, which reads to the operator as "there is no such procedure". Fall back
  // to the full index instead.
  const searchSpace = scope.length > 0 ? scope : index;

  const [queryVector] = await embedder().embedDocuments([query]);

  return searchSpace
    .map(({ chunk, vector }) => ({
      source: chunk.source,
      doc_id: chunk.doc_id,
      section: chunk.section,
      department: chunk.department,
      passage: chunk.text,
      score: Math.round(cosineSimilarity(queryVector, vector) * 1000) / 1000,
    }))
    .filter((hit) => hit.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
}
