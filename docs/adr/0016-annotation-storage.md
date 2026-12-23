# ADR 0016: Content-digest-keyed annotation and reading-state stores

- Status: superseded by ADR 0017 (2026-12-23) — page-fraction coordinates and digest identity retained; JSON file persistence and whole-file debounced overwrites replaced by SQLite row-level storage
- Scope: apps/desktop (main process), shared contract

## Context

Paper annotations must survive restarts and must not be tied to a file path
(papers move, get renamed, live in synced folders). They must also survive
zoom changes while staying precisely anchored to the page.

## Decision

1. **Keying**: annotations and reading state are keyed by the SHA-256 of the
   exact PDF bytes (`OpenedPaper.digest`, computed in the main process at
   open time). The same paper opened from any path shares its annotations;
   an edited PDF (new digest) starts clean, which is honest behaviour rather
   than silently misanchoring marks.
2. **Coordinates**: page-fraction space (0..1 of page width/height),
   computed from DOM `Range.getClientRects()` relative to the page element
   at capture time, merged into one rect per text line. Zoom-independent by
   construction.
3. **Persistence**: one JSON file per store under `userData`
   (`paper-annotations.json`, `paper-reading-state.json`), written with the
   existing temp-file + fsync + rename atomic writer. Every record is
   re-validated on load (digest format, rect bounds, colour enum, string
   length caps); corrupt entries are dropped rather than failing the whole
   store. Both files carry `version: 1` for explicit future migrations.
4. **Write path**: the renderer debounces annotation saves (600 ms) and
   reading-state saves (700 ms); the main process re-validates every save.

## Consequences

- 5,000 annotations per paper and 20,000-character text/note caps bound the
  file size; oversized saves are rejected with a user-facing error.
- Deleting a PDF does not delete its annotations (orphaned digests are
   kept; a future GC can prune them).
- Copy-protected PDFs that require a password still annotate normally —
  the digest is of the encrypted bytes, which is stable.

## References

- ADR 0003 file safety (atomic writer reuse)
- ADR 0014 rendering pipeline (fraction-space contract)
