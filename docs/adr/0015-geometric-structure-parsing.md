# ADR 0015: Geometric paper structure parsing in pure TypeScript

- Status: accepted (2026-12-23)
- Scope: packages/paper-core

## Context

"Industrial-grade parsing" of academic PDFs has three mature reference
designs:

1. **GROBID** — machine learning (CRF + deep learning) over full-text
   documents; excellent accuracy; a Java service, which conflicts with
   Gather's single-exe, no-runtime design goal.
2. **CERMINE / SCIesium** — line-level classification with structural
   features; also JVM-based.
3. **pdftotext / Poppler** — geometric layout analysis (reading order,
   columns) without ML; fast, dependency-free, weaker on semantic roles.

Gather needs (a) zero runtime dependencies, (b) deterministic behaviour that
can be unit-tested offline, (c) good-enough accuracy on the dominant paper
formats: IEEE/ACM/Springer two-column layouts and arXiv preprints.

## Decision

Implement a **geometric-first parser** in pure TypeScript (`@gather/paper-core`),
following the pdftotext lineage with structural heuristics from CERMINE:

1. **Tokens → lines**: baseline clustering; a horizontal gap wider than 2×
   font size on the same baseline splits the line into column fragments.
   This is the single most important rule — without it, side-by-side
   columns merge into nonsense lines.
2. **Column detection**: whitespace projection around the page centre.
   Candidates are scored by gutter width, penalised by lines crossing the
   candidate split, and constrained by minimum population share per side.
3. **Reading order**: full-width lines (title, abstract, wide tables) act as
   separators; within each vertical run the left column is emitted fully
   before the right column.
4. **Blocks**: vertical-gap and font-size-change segmentation with
   hyphenation repair (lowercase continuation merges `transforma-` +
   `tion`; compounds keep the hyphen).
5. **Roles**: regex for numbered headings (`3.2 Experimental Setup`),
   keyword headings (`Related Work`), caption labels (`Figure N:`),
   reference markers (`[n]` with DOI/arXiv corroboration); font-size
   ratios against the character-weighted body median for title/heading
   fallbacks; top/bottom strips for headers/footers.

## Consequences

- Deterministic, offline, 32 unit tests run in ~1s. New heuristics land as
  pure functions with synthetic-geometry fixtures.
- Accuracy ceiling: purely geometric parsing misclassifies exotic layouts
  (three-column magazines, side captions). The model is versioned
  (`schemaVersion: 1`) so a future ML pass can replace stages without
  breaking persisted annotations (which anchor to page geometry, not text).
- Parsing runs after first paint with idle yielding; a 50-page paper parses
  in well under a second on 2020s hardware, so no worker thread is needed
  yet. The API is sync-pure, which makes moving it to a worker trivial.

## References

- GROBID: https://github.com/kermitt2/grobid
- CERMINE: https://github.com/CeON/CERMINE
- Poppler pdftotext layout heuristics (upstream documentation)
