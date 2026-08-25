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

## Regenerating either PDF

Both are generated from self-contained HTML files with print stylesheets, in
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
