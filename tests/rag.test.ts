import { cosineSimilarity } from "@/lib/rag/embeddings";
import { getSopChunks, getSopDocuments } from "@/lib/city";

// These cover the deterministic half of the RAG path — the maths and the chunk
// index. Retrieval quality itself is LLM-dependent and is measured by the
// LangSmith eval suite instead.

describe("cosineSimilarity", () => {
  it("is 1 for identical vectors", () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 10);
  });

  it("is 0 for orthogonal vectors", () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
  });

  it("is -1 for opposed vectors", () => {
    expect(cosineSimilarity([1, 2], [-1, -2])).toBeCloseTo(-1, 10);
  });

  it("ignores magnitude", () => {
    expect(cosineSimilarity([1, 1], [10, 10])).toBeCloseTo(1, 10);
  });

  it("returns 0 rather than NaN for a zero vector", () => {
    expect(cosineSimilarity([0, 0], [1, 2])).toBe(0);
  });

  it("throws on a dimension mismatch", () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow(/dimension mismatch/);
  });
});

describe("SOP index", () => {
  it("indexes all four procedures", () => {
    const docs = getSopDocuments();
    expect(docs).toHaveLength(4);
    expect(docs.map((d) => d.id).sort()).toEqual([
      "SOP-001",
      "SOP-002",
      "SOP-003",
      "SOP-004",
    ]);
  });

  it("gives every chunk a citable source and non-trivial text", () => {
    const chunks = getSopChunks();
    expect(chunks.length).toBeGreaterThan(20);
    for (const chunk of chunks) {
      expect(chunk.source).toMatch(/^SOP-\d+ — /);
      expect(chunk.text.length).toBeGreaterThan(39);
      expect(chunk.doc_id).toMatch(/^SOP-\d+$/);
    }
  });

  it("keeps chunks small enough to stay citable", () => {
    // The builder splits on paragraph boundaries, so a chunk can run slightly
    // over the target; what matters is that none is a whole document.
    for (const chunk of getSopChunks()) {
      expect(chunk.text.length).toBeLessThan(2000);
    }
  });

  it("tags each document with the incident types it applies to", () => {
    const byId = Object.fromEntries(getSopDocuments().map((d) => [d.id, d]));
    expect(byId["SOP-001"].applies_to).toContain("traffic_accident");
    expect(byId["SOP-002"].applies_to).toContain("water_issue");
    expect(byId["SOP-003"].applies_to).toContain("power_outage");
    expect(byId["SOP-004"].applies_to).toContain("weather");
  });
});
