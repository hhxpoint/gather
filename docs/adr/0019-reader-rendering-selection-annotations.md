# ADR 0019: PDF Reader Rendering, Selection Geometry and Annotation Layering

- Status: Accepted (2026-12-23, Gather 0.3.0)
- Supersedes: the "synchronous parse is <1s so no worker is needed" assumption of ADR 0015 and the fixed two-size page-join heuristics of ADR 0014

## Context

0.2.0 rendered PDFs with IntersectionObserver-driven whole-document IPC buffers, merged text-selection rectangles across two-column gutters and line breaks, terminated the shared pdf.js worker when closing a document, and parsed structure on the main renderer thread. Users reading 50–300 page two-column papers expect Zotero-grade immediate scrolling, cross-page selection without gutter merging, non-destructive area highlights, and instant reopen of previously parsed papers.

## Decision

### One pdf.js worker for the lifetime of the renderer

- `pdfjs-dist` is pinned to **5.4.530**, not 6.x. pdfjs-dist 6.5 (and 5.7) call `Math.sumPrecise` and `Map.prototype.getOrInsertComputed` directly; Electron 38 ships Chromium 140, which implements neither, so the worker fails at runtime while `tsc` and bundling stay green. 5.4.530 ships its own `Math.sumPrecise` polyfill and never uses `getOrInsertComputed`. Any future bump must be validated by a real render E2E on the target Electron, not by type checks (DEBUG_LOG P3-1).
- `GlobalWorkerOptions.workerPort` is initialised once with `new Worker(workerUrl, { type: 'module' })` (`?url` import resolved by Vite). Closing a tab or switching papers calls `loadingTask.destroy()` and cancels outstanding `RenderTask` instances, never `worker.terminate()`.
- Documents load from `gather-pdf://paper/<digest>` (ADR 0018), letting pdf.js issue HTTP `Range` requests instead of transferring whole files over IPC. Embedded PDF JavaScript is not executed (pdf.js 5.x no longer exposes `isEvalSupported`; evaluation is disabled by default).
- `page.render` passes both `canvas` and `canvasContext` so the call is valid for 5.x (needs the context at runtime) and 6.x (types require the canvas). Link rectangles are computed with `viewport.convertToViewportPoint` on two corners because `convertToViewportRectangle` is absent from the 5.4/5.7 type declarations.
- The render scheduler keys jobs by `(paper, page, zoom)`, allows at most 2 in flight, and remembers a re-request that arrives while a job is running; after the job settles it is restarted with the latest `start` closure (DEBUG_LOG P3-6). Visibility is recomputed whenever the pane becomes `active`, because a tab mounted inside a `display:none` host has `clientHeight = 0` and receives no scroll event when shown (P3-4).
- Password-protected PDFs use `loadingTask.onPassword` to prompt inside the page; passwords live only in renderer memory and are never persisted or logged. `PasswordResponses.INCORRECT_PASSWORD` re-prompts inline without destroying the task.

### Layout, viewport-anchored zoom and bounded rendering

- Page placeholders derive from `page.getViewport({ scale })` before painting; layout (`continuous` | `single` | `two-page`) and zoom (`0.25`–`5`) only change geometry, never discard the document.
- Zoom anchors to the cursor position for `Ctrl+Wheel` (non-passive listener with `preventDefault`) and to the viewport centre for toolbar/button zoom.
- A FIFO render scheduler allows at most **2 concurrent page renders** and prioritises pages near the viewport. Painted pages are held in an LRU bitmap/canvas cache sized by memory budget; off-screen canvases outside the window are blanked while their layout boxes remain stable.
- Hidden paper tabs release heavy resources (`PDFDocumentProxy`, page proxies, canvas bitmaps) after **60 seconds** hidden; returning restores position from in-memory state or `reading:get` (`pageIndex`, `offsetRatio`, `scrollTop`, `zoom`, `layout`).
- Current page is computed deterministically from the scroll offset against the sorted page-box layout array (binary search), not from the first intersecting entry of an `IntersectionObserver` (which caused 0.2.0 to stick at pages 1–2).

### TextLayer, links and selection geometry

- pdf.js v6 removed `renderTextLayer`; text is rendered with `new pdfjsLib.TextLayer({ textContentSource, container, viewport })`. The container sets `--scale-factor` and `--total-scale-factor` (`scale`) as required by `pdf_viewer.css` rules; `TextLayer` spans are transparent with selectable text and a subtle accent selection background.
- PDF link annotations are drawn in a thin self-owned layer from `page.getAnnotations()` (`annotationType === 2`, `viewport.convertToViewportRectangle(annot.rect)`). `annot.dest` is resolved via `doc.getDestination` + `doc.getPageIndex` to internal page jumps; `gather.internal` URLs route internally; external URLs go through `safeExternalUrl` → `window.gather.shell.openExternal`. No `linkService` or `AnnotationLayer` dependency is introduced.
- `mouseup` converts `Selection` client rects into per-page `RectFraction` values (`0..1` relative to that page's box). Each page's rectangles belong to that page's `pageIndex` (`AnnotationInput.pageIndex` is single-page); a cross-page selection creates one annotation per page sharing a `groupId` in `positions`, and undo deletes/restores the whole group.
- `mergeLineRects` merges fragments only when they share `pageIndex`, overlap vertically by **>50%**, and have horizontal gap `≤ max(6px_equiv, 1.2 × lineHeight)`; wider gaps break the run. Double-column gutters are therefore never bridged.
- Selection never auto-highlights. A floating popover anchors 8px below the lowest rect (flipping above when space is short so it never covers the selection) offering 7 low-saturation colours, highlight (`Alt+1`), underline (`Alt+2`), strikethrough, note (`Alt+3`), area box (`Alt+4`), comment, add-to-note (`buildNoteCitationMarkdown` format with internal deep link), copy-with-citation, translate (`T`) and AI explain. Area mode drags a page-fraction rectangle on an overlay and also extracts intersecting text lines in reading order for translation/re-anchoring.

### Structure parsing off-thread with two-level caching

- `getTextContent()` items are mapped to `RawTextItem` (`str`, `transform`, `width`, `height`, `fontName`, `hasEOL`) and posted to a dedicated **Web Worker** running `parsePaper(pages)`.
- Results are persisted twice:
  1. Compact `ParsedStructureCache` per content `digest` via `pdf.saveStructure` (instant sidebar/outline/captions on reopen when `parserRevision === PARSER_REVISION` matches; otherwise re-parsed).
  2. `pageTexts` + page count + seed metadata via `library.saveParsedStructure` into SQLite FTS for cross-paper full-text search.
- Background idle indexing queues PDFs whose `parserRevision` is stale/missing at low concurrency, is cancellable, and reports progress to the 24px status bar.

### Annotation sync, pulse focus and deletion safety

- Annotation colours render as flat fills with alpha (no glow/box-shadow); underline/strikethrough/note/area use distinct non-colour-only affordances so highlights are legible for colour-blind readers.
- Deep links (`https://gather.internal/paper/<id>?page=<1based>&ann=<id>`) resolve through `annotations.deepLinkTarget` (handles `merged_into` and deleted annotations via `snapshotText`). The target page scrolls into view and target rects pulse opacity for ~1.6s; if the annotation was deleted, its `snapshotText` is shown in a non-blocking banner.
- Annotation deletion is soft-delete IPC (`annotations.remove`) with a 6s undo toast calling `annotations.restore`; editing passes `expectedVersion` and reconciles `VERSION_CONFLICT` by reloading and informing the user. `library:changed` broadcasts refresh open readers idempotently.

## Consequences

- Long two-column PDFs open progressively, scroll at 60fps, survive tab switching without worker restarts, and never bridge column gutters on selection.
- Reopening a previously parsed paper shows outline/captions/structure immediately while SQLite FTS makes full-text library search available without re-reading PDFs.
- Notes, annotations and backlinks remain coherent across merges, deletions and multiple windows.
