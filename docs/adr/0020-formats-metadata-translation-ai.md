# ADR 0020: Citation/format interchange, multi-source metadata, translation and grounded AI services

- Status: accepted (2026-12-23)
- Scope: `packages/core/src/{identifiers,biblio,cite}.ts`, `packages/core/src/formats/*`, `packages/core/src/services/*`, `@gather/core` and `@gather/core/services` package exports

## Context

Gather 0.2.0 could import PDFs by dropping files only. Real researchers arrive with BibTeX from Google Scholar / arXiv, RIS from Web of Science / EndNote, CSL JSON from Zotero / Better BibTeX, and need copy-ready GB/T 7714 (numeric and author-year, required by Chinese universities), APA 7 and IEEE citations. They also expect DOI/arXiv metadata autofill with open-access PDF discovery, terminology-aware paragraph translation that survives offline failures, and AI assistance that either cites exact pages or honestly labels local extractive summaries.

Security and packaging constraints rule out naive implementations:

1. **Renderer boundary**: renderer runs with `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`. Pure formatting/parsing must be usable in the renderer without bundling `node:crypto`, `node:sqlite`, `node:dns` or `node:net`.
2. **SSRF & malicious URLs**: URL imports, Crossref/OpenAlex/S2 PDF links and DOI redirects can point to `127.0.0.1`, RFC1918 ranges, link-local metadata endpoints (`169.254.169.254`), IPv4-mapped IPv6, integer/hex IP literals, or redirect chains into private networks.
3. **API key confidentiality**: LLM API keys must never sit in `localStorage`, plaintext JSON settings, or error strings echoed back from upstream 401/403 responses. Only ciphertext produced by Electron `safeStorage` may be persisted.
4. **Upstream fragility**: arXiv asks for ≤1 request per 3 seconds; Semantic Scholar rate-limits with 429; SSE streams split multi-byte UTF-8 characters across TCP chunks and may continue sending events after `[DONE]`; LLMs routinely rewrite or drop inline formulas and technical terms during translation.

## Decision

### 1. Pure-TS root vs Node services subpath (enforced by test)

- Root `@gather/core` exports only pure TypeScript: `markdown`, `text-format`, `identifiers`, `biblio`, `cite`, `formats/bibtex`, `formats/ris`, `formats/csl-json`. None of them import `node:*`.
- Node-only network/crypto services live in `packages/core/src/services/` and are exported **only** through `@gather/core/services` (`errors`, `ssrf`, `metadata`, `translate`, `llm`). Main process imports them; renderer never does.
- An automated test (`formats-cite.test.ts`) statically walks the ES import graph reachable from `packages/core/src/index.ts` and fails on any `node:` specifier, `/src/library/` or `/src/services/` path.

### 2. Bibliographic model and format parsers

- Canonical `BibliographicItem` mirrors `PaperMetadataInput` field names (`itemType, title, authors, year, dateText, venue, publisher, volume, issue, pageRange, doi, arxivId, url, isbn, language, abstract, keywords, citekey`) plus pure-citation `issn`. `normalizeBibliographicItem` validates DOI syntax (`10.\d{4,9}/\S+`, lowercased, stripped of `https://doi.org/` / `doi:` / trailing punctuation) and arXiv IDs (new `YYMM.NNNNN` and old `cs.AI/0301001` with category case preserved).
- **BibTeX**: hand-written brace/paren lexer supporting `@string` (stored in a `Map`, looked up with `.has()`), `#` concatenation, month macros (abbreviated, full month names, numeric), nested `{}` and quoted `"..."` with `\"` escapes, `@comment` and `@preamble`.
  - Author splitting walks top-level `and` only outside braces, so `{Research and Development Lab}` stays intact. `Last, First` converts to `First Last` via `toDisplayAuthor`; LaTeX accents normalize to NFC Unicode and `\textbf`/`\emph` markup is stripped.
  - **`crossref` whitelist**: only `year, month, date, publisher, address, location, organization, institution, school, isbn, issn` are inherited, plus parent `title` mapped to `booktitle` for `inproceedings`/`conference`/`incollection`/`inbook` when the child lacks a venue field. Parent `author`, `doi`, `pages`, `volume`, `number` are **never** inherited. Max recursion depth 5.
- **RIS**: multi-record `TY`…`ER` with continuation lines and missing trailing `ER`; `SP`/`EP` merged into page ranges; CJK author names without spaces are never comma-inserted on round-trip; `SN` disambiguated into ISBN vs ISSN.
- **CSL JSON**: accepts an array, `{ items: [...] }`, or a single object; supports `literal` authors, CJK `family`+`given` concatenation, `Citation Key:` in `extra`, `keyword` array/string, and `posted-content` arXiv detection from `call-number` or URL.

### 3. Citation styles and safe clipboard HTML

- Styles: `gbt7714` (顺序编码, `[n]` prefix in bibliography, `[J]`/`[C]//`/`[M]`/`[D]`/`[R]`/`[EB/OL]` type codes, ≤3 authors then `等`/`et al.`, uppercase Latin family names with space-separated initials), `gbt7714-ay` (著者-出版年), `apa7` (`Family, G.`, `&` before last, italicised journal + volume or book title only, >20 authors → first 19 + `…` + last), `ieee` (`G. Family`, >6 authors → `First et al.`, `vol.`/`no.`/`pp.`).
- In-text citations: `formatInTextCitation` supports parenthetical vs narrative (`(Vaswani et al., 2017)` vs `Vaswani et al. (2017)`), CJK `等`, two-author `&`/`and` (narrative CJK uses `和`), and numeric range compaction (`[1, 2, 3, 5]` → `[1–3, 5]`).
- `formatCitationForClipboard` returns `{ text, html }` rendered from shared segments: plain text strips all `<...>` tags; HTML escapes `& < > "` and places leading/trailing whitespace **outside** `<i>` tags so `<i>Nature</i>` is exact and XSS payloads render inert. Main writes both MIME types via Electron `clipboard.write({ text, html })`.

### 4. SSRF defence in depth (`services/ssrf.ts`)

- `assertSafeRemoteUrl` accepts only `http:`/`https:`. WHATWG URL parsing normalizes decimal (`2130706433`), hex (`0x7f000001`) and shorthand (`127.1`) hosts before hostname checks. IPv6 checks reject loopback, link-local, ULA, and embedded-IPv4 forms (`::ffff:`, 6to4 `2002:`, Teredo `2001:0000::`, NAT64 `64:ff9b::`).
- Even with an injected `fetchFn` (used by tests), DNS lookup (`lookupFn`, defaulting to `node:dns/promises` `lookup(..., { all: true, verbatim: true })`) is resolved and every returned address must be public (`isPrivateOrReservedIp`).
- `safeFetchBytes` uses `redirect: 'manual'` and re-validates **every redirect hop** (up to 5 hops) against SSRF rules; enforces a timeout via `AbortSignal.any` and a streaming byte cap via `readBodyCapped` so `Content-Length` lies cannot exhaust memory. PDF downloads additionally verify `%PDF-` within the first 1024 bytes (`expectedPdf: true`) and allow up to 120 MB / 120 s.
- User-configured LLM endpoints are the **only** exception (`allowLocalEndpoint` defaults to `true` in LLM code) so local Ollama at `http://127.0.0.1:11434/v1` works; non-http(s) schemes and embedded URL credentials are still rejected.

### 5. Multi-source metadata, title-match verification and SWR cache (`services/metadata.ts`)

- **DOI routing**: DataCite prefix `10.48550/` and Zenodo `10.5281/zenodo.` query DataCite first; `10.48550/arxiv.*` additionally queries the arXiv Atom API concurrently. Standard DOIs query Crossref, enriched concurrently from OpenAlex and Semantic Scholar (OA PDF links prefer OpenAlex `best_oa_location.pdf_url` over S2 `openAccessPdf.url`). Crossref PDF links are used only when an open CC license is declared.
- **Rate limits**: arXiv requests share a module-level scheduler guaranteeing ≥3 s between requests, batched 20 IDs per call (`lookupArxivBatch` for library backfill). S2 `429` honours `retry-after` with bounded 0.8–4 s backoff and retries once.
- **Title search (`searchMetadataForPaper`)**: bigram Dice similarity on normalized titles. `≥0.95` is `high` confidence and accepted directly; `0.90–0.95` is `medium` and accepted only with corroboration (matching first-author family name or publication year within ±1), or explicit `allowMediumTitleMatch: true`. Prevents attaching wrong-DOI metadata to a vaguely similar title.
- **Stale-while-revalidate (`lookupMetadataCached`)**: reads `metadata_cache` through a minimal adapter (`getCachedMetadata`/`putCachedMetadata`, implemented by `LibraryStore`); fresh hits return immediately, stale hits return immediately with `stale: true` and kick off an in-flight background refresh.
- **Manual-edit respect (`mergeMetadataIntoPaper`)**: never overwrites fields when `metadataManual` is set, and respects `titleFromFileName` semantics consistent with `LibraryStore`.

### 6. Translation with term/markup protection and graceful fallback (`services/translate.ts`)

- Protection runs in two passes: (1) placeholders protect LaTeX math (`$...$`, `$$...$$`, `\(...\)`), URLs, DOIs and numeric citation brackets `[12]`; (2) terminology protection matches fixed glossary (`FIXED_GLOSSARY`, e.g. `self-attention` → `自注意力`) plus user terms (longest-first, case-insensitive word boundaries for Latin terms). User terms with target `''` keep the English original verbatim; fixed-glossary terms restore to the canonical Chinese target.
- Restoration tolerates common MT mutilations (lowercased tokens, spaces inserted between every character). `missingTerms` checks only terminology placeholders (`idx >= termTokenStart`), never flagging protected formulas or URLs.
- Engines: `edge` (Microsoft Edge translate endpoint, batches ≤20 strings, proper `Origin`/`Referer`), `mymemory` (HTML entity decoding, `zh-CHS` mapped to `zh-CN`), and `auto` (Edge with automatic fallback to MyMemory on non-2xx/network failure).
- Cache key is SHA-256 over `{ engine, sourceLang, targetLang, sourceText, relevantTerms }` stored in `translation_cache`. Chinese source text skips translation to Chinese (`skipTargetLanguage`).

### 7. Encrypted keys, LLM streaming and grounded QA (`services/llm.ts`)

- **Key storage**: `saveEncryptedApiKey`/`loadEncryptedApiKey`/`clearStoredApiKey` take a `SecretCrypto` interface (backed by Electron `safeStorage` in main) and store ciphertext blobs in `secrets` under `llm_api_key:<profileId>`. If OS encryption is unavailable (`isEncryptionAvailable() === false`), saving throws `NOT_CONFIGURED` rather than falling back to plaintext. Presets cover OpenAI-compatible providers plus custom Ollama base URLs; base URLs strip trailing `/` and `/chat/completions`.
- **Key redaction**: non-2xx upstream error bodies and error messages replace every occurrence of the request's API key with `***` before surfacing to UI/logs.
- **SSE correctness**: `createSseChatParser` uses `TextDecoder.decode(..., { stream: true })` plus a persistent `lineBuf` across chunk boundaries, handles `\r\n` and multi-line `data:` events, and on `[DONE]` sets `doneSeen = true` and clears `lineBuf` so `push`, `handleDataLine` and `drainLines` stop processing immediately. `streamOpenAiChat` also handles non-streaming `application/json` responses as a fallback and accepts `AbortSignal` for user-cancelled generation.
- **Grounded prompts**: `selectRelevantPassages` scores pages/sections by query term overlap and returns `pageIndex` (0-based), `pageNumber` (1-based) and `tag: "[p.X]"`. `buildPaperQaMessages`, `buildSelectionExplainMessages` and `buildSummaryPrompt` instruct the model to cite `[p.X]` only from provided excerpts. `splitCitationSegments` parses both `[p.X]` and `【p.X】` into clickable `{ type: 'cite', pageNumber, pageIndex }` segments in the UI.
- **Honest offline/local overview**: without a configured API key (or local model), `buildLocalPaperOverview` produces extractive structure overviews flagged `isLocalRuleBased: true` with explicit notice text containing “本地规则提取” so users never mistake heuristic extraction for LLM output.

## Consequences

- Renderer can format citations and preview BibTeX/RIS/CSL imports locally with zero Node polyfills; network and key operations stay exclusively in main.
- All 32 new unit tests (14 format/citation + 18 service tests, fully offline with injected `fetchFn`/`lookupFn`/`nowFn`/`sleepFn`) pass alongside the existing 176 tests (208 passed, 2 skipped total).
- Main process IPC (ADR 0018 / task #12) is responsible for bridging these services to windows: `clipboard.write` for rich citations, `webContents.send` targeted by `webContents.id` for streaming AI chunks, `store.getSetting`/`setSetting` for glossary and citation style preferences, and `store.addAiMessage`/`listAiMessages` for persisted grounded conversations.
