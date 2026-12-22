# ADR 0014: Paper reader on pdf.js with virtualized canvas rendering

- Status: accepted (2026-12-23)
- Scope: apps/desktop

## Context

Gather 0.1.0 is a Markdown workspace. The 0.2 line turns it into a paper
reader: opening arXiv-style PDFs, high-fidelity rendering, structural parsing
and annotations. The first decision is which PDF engine to build on and how
to render pages without melting the renderer process on 50-page documents.

Options considered:

1. **pdf.js (Mozilla)** — battle-tested, full text extraction API, active
   maintenance, powers Firefox's PDF viewer. Ships worker + canvas rendering.
2. **pdfium (via Node binding)** — faster on some scanned documents, but the
   Node binding is a native module: packaging friction on three platforms and
   no DOM text layer, so selection/search would need re-implementation.
3. **MuPDF.js** — excellent fidelity, WASM-based; text extraction API less
   ergonomic for layout analysis; licensing requires attention for
   distribution.

## Decision

Build on **pdfjs-dist 6.x** in the renderer with:

- Worker loaded from a Vite `?url` asset and injected via
  `GlobalWorkerOptions.workerPort`, keeping the production CSP
  (`script-src 'self'`) intact — no `eval`, no remote worker.
- Canvas rendering with `devicePixelRatio` scaling; `TextLayer` overlay for
  selection so annotations anchor to real text geometry.
- Virtualization: only pages within viewport ±1 overscan keep canvases and
  text layers mounted; far pages are released (`renderTask.cancel()`,
  canvas removed). A 500-page PDF costs the same memory as a 3-page one.
- Reading position (page + zoom) persisted per content digest with a 700 ms
  debounce; restore scrolls to the saved page after first layout.

## Consequences

- The renderer bundle grows by ~1.3 MB (worker) + pdf.js core; acceptable
  for a desktop app, and the worker stays a separate cached asset.
- pdf.js text extraction is the foundation of the structure parser
  (ADR 0015): tokens carry transform matrices, font names and widths.
- Canvas-only rendering means no reflow mode in 0.2; that is a deliberate
  non-goal, recorded in the roadmap.

## References

- ADR 0013 distribution constraints still apply (unsigned installers).
- pdf.js upstream: https://github.com/mozilla/pdf.js
