# Documentation

Two documents, for two different jobs.

## Understanding-the-Project.pdf — start here

**42 pages. A learning guide.** Explains how every part of the system works,
built up from first principles: what a language model actually does, why it
hallucinates, what tool calling really is mechanically, what an embedding is,
how cosine similarity works, and then every feature with the reasoning behind
its design.

Assumes you can read code but have not built an AI agent before. Every term is
defined the first time it appears. Four kinds of box run throughout:

- **In plain terms** — the same idea in everyday language
- **Analogy** — a comparison, and where that comparison stops being accurate
- **Why it was built this way** — usually a real failure that forced the change
- **The trap** — mistakes that produce confident, plausible, wrong output

Ends with a glossary and a set of likely questions with answers.

## Smart-City-Operations-Assistant.pdf — the reference

**37 pages.** The same system described as technical documentation: architecture,
component responsibilities, API surface, file map, environment variables. Terser,
organised for looking things up rather than reading through.

## Demo-Script.pdf — what to say

**24 pages.** A speaking script for the Gamma presentation, one page per slide.
Written the way you would actually talk, not the way documentation reads: short
sentences, plain words, marked pauses, and the words to stress.

Each slide has what is on screen, the script itself, a delivery tip, and the
questions likely to come up on that slide. Per-slide timings are measured from
word counts rather than estimated — the full talk runs about 20 minutes. A
3-minute cut-down version and a set of likely questions with spoken answers are
at the end.

## Regenerating any of these PDFs

All three are generated from self-contained HTML files with print stylesheets, in
this folder. Any browser can produce the PDF; headless Chrome does it without
opening a window:

```bash
chrome --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf="docs/Understanding-the-Project.pdf" \
  docs/understanding.html
```

On Windows the executable is usually at
`C:\Program Files\Google\Chrome\Application\chrome.exe`, and `--print-to-pdf`
needs an absolute path.

Page size and margins come from the `@page` rules at the top of each HTML file,
so edit those rather than passing print flags.
