# Documentation

`Smart-City-Operations-Assistant.pdf` — 37-page technical document covering the
architecture, the agent design, and the engineering concept behind every
feature. Generated from `documentation.html`.

## Regenerating the PDF

The source is a single self-contained HTML file with print stylesheets. Any
browser can produce the PDF; headless Chrome does it without opening a window:

```bash
chrome --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf="docs/Smart-City-Operations-Assistant.pdf" \
  docs/documentation.html
```

On Windows the executable is usually at
`C:\Program Files\Google\Chrome\Application\chrome.exe`, and `--print-to-pdf`
needs an absolute path.

Page size and margins are set by the `@page` rules at the top of the HTML, so
edit those rather than passing print flags.
