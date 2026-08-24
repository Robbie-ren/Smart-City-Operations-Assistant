/**
 * Chunks the SOP markdown files in src/data/sops/ into src/data/sops.json.
 *
 * Why a build step: Vercel's serverless bundler does not reliably ship loose
 * .md files, but it always bundles an imported .json. So the markdown files are
 * the human-readable source of truth and this script flattens them into the
 * chunk list the RAG tool actually embeds.
 *
 * Run with: npm run build:sops
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sopDir = join(here, "..", "src", "data", "sops");
const outFile = join(here, "..", "src", "data", "sops.json");

/** Sections longer than this are split further, on paragraph boundaries. */
const MAX_CHUNK_CHARS = 1100;

/**
 * Sections that carry no operational content. They are excluded from the index
 * because they are the *best* semantic match for broad queries — "what is the
 * procedure for X" scores highly against a Purpose paragraph that contains the
 * word "procedure" — which pushes the actual numbered steps out of the top
 * results. An operator asking what to do never wants the cover page.
 */
const NON_OPERATIONAL_TITLES = new Set(["header", "purpose", "scope"]);

function isNonOperational(section) {
  // Strip any leading section number ("1. Purpose" -> "purpose") before testing.
  const title = section.trim().toLowerCase().replace(/^[0-9]+[.)]\s*/, "");
  return NON_OPERATIONAL_TITLES.has(title);
}

function parseFrontMatterish(body) {
  // The SOPs carry their metadata as bold key/value lines under the H1.
  const grab = (label) => {
    const m = body.match(new RegExp(`\\*\\*${label}:\\*\\*\\s*(.+)`));
    return m ? m[1].trim() : null;
  };
  return {
    department: grab("Owning department"),
    supporting: (grab("Supporting departments") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    appliesTo: (grab("Applies to") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    version: grab("Version"),
  };
}

function splitLongSection(text) {
  if (text.length <= MAX_CHUNK_CHARS) return [text];
  const paras = text.split(/\n\n+/);
  const out = [];
  let buf = "";
  for (const p of paras) {
    if (buf && (buf + "\n\n" + p).length > MAX_CHUNK_CHARS) {
      out.push(buf);
      buf = p;
    } else {
      buf = buf ? buf + "\n\n" + p : p;
    }
  }
  if (buf) out.push(buf);
  return out;
}

const documents = [];
const chunks = [];
const skipped = [];

const files = readdirSync(sopDir)
  .filter((f) => f.endsWith(".md"))
  .sort();

for (const file of files) {
  const raw = readFileSync(join(sopDir, file), "utf8");

  const titleLine = raw.match(/^#\s+(.+)$/m);
  if (!titleLine) throw new Error(`${file}: no H1 title found`);
  const fullTitle = titleLine[1].trim();
  const idMatch = fullTitle.match(/^(SOP-\d+)/);
  if (!idMatch) throw new Error(`${file}: title must start with an SOP-nnn id`);

  const docId = idMatch[1];
  const title = fullTitle.replace(/^SOP-\d+\s*[—-]\s*/, "").trim();
  const meta = parseFrontMatterish(raw);

  documents.push({
    id: docId,
    title,
    file,
    source: `${docId} — ${title}`,
    department: meta.department,
    supporting_departments: meta.supporting,
    applies_to: meta.appliesTo,
    version: meta.version,
  });

  // Split on H2 headings; everything before the first H2 is the header block.
  const parts = raw.split(/\n(?=##\s)/);
  let sectionIndex = 0;

  for (const part of parts) {
    const headingMatch = part.match(/^##\s+(.+)$/m);
    const section = headingMatch ? headingMatch[1].trim() : "Header";
    const text = part.trim();
    if (text.length < 40) continue;
    if (isNonOperational(section)) {
      skipped.push(`${docId} · ${section}`);
      continue;
    }

    for (const [i, piece] of splitLongSection(text).entries()) {
      chunks.push({
        id: `${docId}#${sectionIndex}${i > 0 ? `.${i}` : ""}`,
        doc_id: docId,
        doc_title: title,
        source: `${docId} — ${title}`,
        department: meta.department,
        applies_to: meta.appliesTo,
        section,
        text: piece,
      });
    }
    sectionIndex += 1;
  }
}

writeFileSync(
  outFile,
  JSON.stringify({ documents, chunks }, null, 2) + "\n",
  "utf8"
);

console.log(
  `Wrote ${outFile}: ${documents.length} documents, ${chunks.length} chunks.`
);
for (const d of documents) {
  const n = chunks.filter((c) => c.doc_id === d.id).length;
  console.log(`  ${d.id}  ${n} chunks  ${d.title}`);
}
if (skipped.length > 0) {
  console.log(`Excluded ${skipped.length} non-operational section(s): ${skipped.join(", ")}`);
}
