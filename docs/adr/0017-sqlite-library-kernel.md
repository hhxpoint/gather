# ADR 0017: SQLite (`node:sqlite`) library kernel, optimistic concurrency, delta undo and safe file lifecycle

- Status: accepted (2026-12-23)
- Supersedes: ADR 0016 (only its JSON-file persistence and debounced whole-file overwrite write path; page-fraction coordinates and content-digest identity are retained and extended)
- Scope: packages/core/src/library (`@gather/core/library`), apps/desktop main process

## Context

Gather 0.2.0 stored the paper library in memory/JSON and annotations plus reading states in two whole-file JSON stores (`paper-annotations.json`, `paper-reading-state.json`) rewritten after a 600 ms debounce. Studying Zotero (single SQLite database, item data/relations separation, collection/tag membership deltas, local sync-safe locking), and reviewing 0.2.0's failure modes, showed structural limits that UI polish alone cannot fix:

1. **Lost updates under multi-window / concurrent writes**: two windows or two handles each rewrite the entire JSON object from their own stale snapshot; last writer wins and silently drops annotations added elsewhere. 0.2.0 `load()` even swallowed `JSON.parse` failures into `{ papers: {} }`, turning corruption into silent data loss on the next save.
2. **All-or-nothing deletes and JSON parse failures**: an invalid digest or single malformed record was dropped on load; orphan annotations (PDF moved or never indexed into a library DB) had no durable anchor.
3. **No full-text search with exact page hits and safe snippets**: FTS5 `snippet()` offsets are unreliable with the `trigram` tokenizer on mixed CJK/Latin text, and injecting HTML `<mark>` strings into React output expands XSS surface.
4. **Undo that clobbers later edits**: snapshot-based undo restores whole arrays/records and wipes out changes the user made after the operation being undone (tags added after a merge, annotations edited after creation, etc.).
5. **File safety**: user-linked PDFs must never be modified or deleted by the library; managed PDFs deleted from Trash need a reversible path before bytes are destroyed.
6. **Zero native rebuild**: Electron 38 ships Node 22 with built-in `node:sqlite` (SQLite 3.50, FTS5 `trigram`, JSON1 `json_each`, WAL, `VACUUM INTO`). Using it avoids `better-sqlite3` native ABI rebuilds and installer fragility. Node 24 dev and `ELECTRON_RUN_AS_NODE=1` on Electron 38 were both verified to support these features.

## Decision

### 1. Subpath isolation and single shared store per process

- All SQLite code lives under `packages/core/src/library/` and is exported **only** via the `@gather/core/library` subpath export. Root `@gather/core` never re-exports it, so renderer bundles cannot accidentally pull `node:sqlite` into browser code.
- Main process owns one `LibraryStore` instance per process; every window (main or extra) talks to it through IPC. Multiple `LibraryStore` handles on the same `libraryRoot` are also supported and tested (WAL + `busy_timeout = 5000`).
- Pragmas: `journal_mode = WAL`, `synchronous = NORMAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `temp_store = MEMORY`. Pragmas that cannot run inside a transaction (`journal_mode`, `foreign_keys`) are applied on open, outside `transaction()`.
- Cloud-sync directory guard: `checkLibraryRootSafety` rejects library roots inside OneDrive, Dropbox, Google Drive, iCloud Drive, Baidu Netdisk, Nutstore, Synology Drive, SeaDrive, Aliyun Drive (segment-aware, also matching `OneDrive - Personal`) with `LibraryError('CLOUD_PATH')` unless `allowCloudPath: true` is explicitly set.

### 2. Schema (v1, `PRAGMA user_version = 1`, additive `migrateSchema`)

- `papers` (44 columns, `version`, `metadata_manual`, `merged_into`, `deleted_at`, `note_path`, `note_version`, `note_plain_text`, `extra_json`, `citekey`, etc.). Partial unique index `idx_papers_active_digest` on `(digest) WHERE digest IS NOT NULL AND deleted_at IS NULL AND merged_into IS NULL` prevents duplicate active PDF-backed records while allowing soft-deleted rows and `storage = 'none'` records to coexist.
- `paper_pages` (`PRIMARY KEY(paper_id, page_index)`, `rowid` table) + `page_fts` (FTS5 `tokenize='trigram'`, contentless-free external mapping by `paper_pages.rowid`) and `paper_fts` (metadata/notes FTS). **FTS5 virtual tables do not enforce FK cascades**: every hard delete path explicitly calls `removePaperFts` and `removePaperPages` (deleting `page_fts` by `rowid IN (SELECT rowid FROM paper_pages WHERE paper_id = ?)` **before** deleting `paper_pages`) and never leaves orphan FTS rows.
- `paper_parse_cache` keyed by `digest` **without a foreign key to `papers`** so parsed page texts survive a hard delete; undoing a hard delete restores `paper_pages` and `page_fts` immediately from cache without re-parsing the PDF.
- `collections` (`parent_id` uses `''` for root to avoid SQLite `NULL` uniqueness pitfalls, `UNIQUE(parent_id, name COLLATE NOCASE)`, `version` optimistic lock) + `paper_collections` (delta memberships). Deleting a collection removes only the collection subtree and its memberships — never papers.
- `tags` (`UNIQUE(name COLLATE NOCASE)`, `color`) + `paper_tags`. Unused tags are cleaned up only when no `paper_tags` row references them.
- `annotations` (`page_index` 0-based, `kind` ∈ `highlight|underline|strikethrough|note|area`, `rects_json` page-fraction rectangles retained from ADR 0016, `positions_json` optional PDF-space anchors for re-anchoring, `text`, `note`, `tags_json`, `origin`, `pdf_ref_id`, `anchor_status`, `deleted_at` soft delete, `version` optimistic lock). Partial unique index on `(paper_id, pdf_ref_id)` for PDF-embedded annotation re-import idempotency. `upsertImportedPdfAnnotations` never resurrects user-deleted rows and never overwrites user-edited notes.
- `reading_state` (`page_index`, `offset_ratio`, `zoom`, `layout`, `scroll_top`, `updated_at`, `version`), independent of `papers.version`.
- `settings`, `metadata_cache`, `translation_cache`, `ai_messages`, `secrets` (ciphertext BLOB only — encryption via Electron `safeStorage` in main before calling `setSecret`), `change_log` (append-only undo log).

### 3. Transactions, event ordering and optimistic locking

- `transaction(fn)`: outermost uses `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK`; nested calls use `SAVEPOINT sp_<depth>` / `RELEASE` / `ROLLBACK TO` + `RELEASE`.
- Side effects queued inside a transaction (`afterCommitFns`, `pendingEvents` change notifications) record their array lengths on entry and are truncated on rollback, so rolled-back transactions never emit phantom `library:changed` events or move files for rolled-back rows.
- On root commit: run `afterCommitFns` (file moves/quarantine restores) first, then flush `LibraryChangeEvent` listeners (`sourceWindowId` carried so the originating window can ignore its own echo and other windows refresh from SQLite).
- `papers.version` is **strictly monotonic** (`version = version + 1`, never decremented even by undo) and is bumped only by explicit bibliographic edits, `readState` changes, `restoreFromTrash`, merge, `attachPdf`/placeholder upgrade. Tag/collection membership deltas, `starred`/`rating`, reading-state saves, note index sync, and background metadata autofill / page indexing **do not bump `papers.version`** — a background parse finishing must never reject the user's half-filled metadata form with a version conflict.
- `metadata_manual` flips to `1` on the first user bibliographic edit via `updatePaper`. While `0`, `saveParsedStructure` fills blank fields and replaces a `titleFromFileName` filename-derived title with a parsed title (clearing the flag), without touching `version`. Once `metadata_manual = 1`, automatic parsing never writes bibliographic fields.

### 4. Delta-only merge & undo (`change_log` batches)

- Every undoable user action gets one `batch_id` (`crypto.randomUUID()`); multi-row operations log one row per entity in that batch, recording exact `before` / `after` deltas (added tag IDs, added collection IDs, changed columns only).
- `undoBatch` runs in one transaction applying inverse operations in `ORDER BY id DESC`, marks rows `undone_at`, and appends an audit row (`entity_type = 'audit'`, `action = 'undo'`, `undone_at = now`) that is permanently excluded from the undoable stack (`entity_type != 'audit' AND undone_at IS NULL`).
- Inverses touch only rows still in the state produced by the original operation:
  - `merge` moves back only annotations still on target, removes only tags/collections added by that merge (tags the user added afterwards survive), restores only target fields changed by merge, restores `reading_state` if replaced, and un-merges source rows guarded by `merged_into = targetId`.
  - `tag.delete` undo restores the tag with its **original `id` and `color`** and re-attaches to existing papers.
  - `paper.import` undo soft-deletes the imported paper rather than hard-deleting it.
- Background indexing, reading-state autosave, caches, legacy JSON migration and PDF-annotation import never write user-undo rows.

### 5. Import four-branch reconciliation and merge/deep-link integrity

`importPdf` hashes bytes (SHA-256) outside the transaction, writes managed files content-addressably (`files/<2>/<digest>.pdf`) via tmp+rename, and resolves inside a transaction:

1. Active non-`'none'` row with same `digest` → `alreadyInLibrary: true`; only incrementally adds requested collections/tags (and backfills page index if `page_count = 0`).
2. Trashed row with same `digest` → `restoredFromTrash: true`; clears `deleted_at`, attaches file, fills blank metadata if `metadata_manual = 0`.
3. PDF-less `storage = 'none'` row with same `digest` → `upgradedPlaceholder: true`; upgrades **in place** (same `paper.id`) to `managed`/`linked`, preserving every historical annotation ID. (The active lookup explicitly excludes `storage = 'none'` so placeholders reach this branch.)
4. Otherwise creates a new paper (`extra_json.titleFromFileName` tracked so background parse can replace a filename title before manual edit).

`mergePapers(targetId, sourceIds)` moves annotations (clearing `pdf_ref_id` on the moved copy if `(paper_id, pdf_ref_id)` collides with target's live row, and recording `clearedPdfRef` for undo), keeps latest `reading_state`, fills only blank target bibliographic fields, records inherited note paths in `extra_json.merged_note_paths` (never rewrites user `.md` files on disk), and sets `merged_into = targetId, deleted_at = now` on sources.

Deep links `https://gather.internal/paper/<paperId>?page=<1based>&ann=<annotationId>` resolve via `getDeepLinkTarget(annotationId, requestedPaperId?)`: `paperId` follows `merged_into` chains (up to 16 hops, cycle-safe) to the surviving paper, `requestedPaperId` preserves the originally requested paper id. Soft-deleted annotations return `annotationDeleted: true` plus `snapshotText` and `rects` so quote context is still shown. `openExternalLink` / `setWindowOpenHandler` / `will-navigate` must never pass `gather.internal` to `shell.openExternal` (handled by in-app routing).

### 6. File safety and permanent deletion

- `softDeletePapers` only sets `deleted_at` + `version + 1`. Zero disk writes.
- `permanentlyDeletePapers(ids, { confirmed })` throws `LibraryError('VALIDATION')` unless `confirmed === true`, and processes only `deleted_at IS NOT NULL AND merged_into IS NULL` rows.
- Inside the transaction: snapshot full paper row, annotations, memberships, tag IDs/rows and reading state into `change_log.before`; explicitly delete `paper_fts`, `page_fts`, `paper_pages`, then `DELETE FROM papers` (FK cascade cleans memberships/tags/annotations; `paper_parse_cache` survives for undo).
- Linked (`storage = 'linked'`) original files are **never** moved or deleted under any circumstance. Managed files are moved (rename) after commit into `<libraryRoot>/.trash-files/<paperId>-<basename>` only if they reside directly inside `<libraryRoot>/files/` and are not still referenced by another `papers.file_path` row. `purgeTrashQuarantine(olderThanDays = 30)` is the only unlink step and touches only `.trash-files`.
- Undoing `paper.permanentlyDelete` restores rows in-transaction and moves quarantined files back via `scheduleAfterCommit` (guarded against overwrite).

### 7. Search, snippets and XSS safety

- Metadata scopes (`title-author-year`, `all-fields`, `notes`, `tags`) use parameterized `LIKE ? ESCAPE '\'` with `\ % _` escaped, plus collection/tree/tag filters built only from bound parameters. Sort columns and sort directions are whitelist-mapped (never interpolated from user input); undo column names pass through fixed `Set` whitelists.
- Fulltext scope uses `page_fts MATCH ?` (with double-quoted, `"`-escaped terms of ≥3 code points) to recall candidate `(paper_id, page_index, page_text)` rows (cap 8,000), then verifies exact case-insensitive substring presence of all terms in JS (`allTermsPresent`) so FTS tokenizer quirks never cause false positives. Short terms (1–2 code points, e.g. `AI`, `光`) use parameterized `LIKE` + the same JS verification.
- Snippets are `{ text, ranges: [[start, end), ...] }` with ranges computed relative to the returned `text` (accounting for collapsed whitespace and leading/trailing `…`, clamped strictly to the slice and excluding the ellipsis characters). React renders `<mark>` from ranges — **no HTML strings, no `dangerouslySetInnerHTML`**, so `<script>` or `<mark>` inside PDF text is inert text.

### 8. Corruption recovery, backups and legacy JSON migration

- On open: `quick_check(1)` + `sqlite_master` probe. Failure or `malformed`/`not a database` moves `gather.sqlite`/`-wal`/`-shm` into `<libraryRoot>/backups/corrupt-<ISO>/` (preserving `-wal`/`-shm` alongside the main file) and opens a fresh database with `recoveredFromCorruption = true` for UI surfacing. `close()` runs `PRAGMA optimize` best-effort.
- `backupTo(destDir)` uses `VACUUM INTO '<single-quote-escaped>'` (consistent online backup even in WAL mode; forbidden inside a transaction; collision-free filename). NSIS uninstall never deletes app data.
- `migrateLegacyJsonStores(store, userDataDir)` (`legacy_json_migration_v1` marker in `settings`):
  1. Checks marker for idempotency; if neither legacy JSON exists, writes `{ found: false }` marker without touching data.
  2. Copies raw `paper-annotations.json` / `paper-reading-state.json` bytes **before parsing** into `<userDataDir>/backups/pre-0.3.0/` with non-overwriting names (hash + numeric suffix). If SQLite is non-empty, also runs `VACUUM INTO` into the same directory. Malformed JSON produces a `warnings` entry and is never written to DB, but its raw bytes are already backed up.
  3. Inside one `store.transaction` (no user undo rows): validates 64-hex digests, 0-based integer `page` → `page_index`, kinds (`highlight`/`note` plus future underline/strikethrough), colors, rects, string caps, preserving original `id` (new `id` only on cross-paper collision) and `createdAt`/`updatedAt`. Composite-dedupes `(paper_id, page_index, kind, color, rects_json, text)` against both DB and batch.
  4. Digests with valid items but no paper row create `storage = 'none'` placeholder papers titled `未关联 PDF 的历史批注 (<8hex>…)` so **zero annotations are orphaned or lost**; later PDF import upgrades them in place (Decision 5).
  5. Reading states (`page` → `page_index`, `offset` → `offset_ratio`, validated `zoom` 0.25–6) insert with `INSERT OR IGNORE` so an existing newer SQLite reading state is never overwritten.

## Consequences

- Positive: one source of truth across windows; concurrent tag/annotation edits cannot silently overwrite each other; undo never clobbers unrelated edits; hard-delete is reversible within the quarantine policy without ever touching linked PDFs; fulltext CJK+English works without native dependencies; XSS-free snippets.
- Trade-offs: `node:sqlite` API is still marked stable-ish in Node 22 (available and tested in Electron 38); synchronous `DatabaseSync` calls run on main process so large batch operations must be chunked/bounded (page insert batches capped at 5,000 items per legacy digest, candidate recall capped at 8,000 rows, `IN` lists chunked/bounded); FTS virtual tables require disciplined explicit cleanup on hard delete (centralized in `fts.ts`).
- Verification: `packages/core/test/library.test.ts` (16 tests) covers optimistic conflicts, monotonic undo versions, two-handle WAL concurrency, CJK trigram/short-term/phrase/special-char search safety, snippet ranges, linked/managed delete + quarantine + undo restore + FTS non-orphan checks, legacy migration idempotency/placeholder upgrade/malformed JSON backup/non-overwrite of reading state, merge delta undo + `pdf_ref_id` collision + deep links across merge/soft-delete, collection cycle/delete undo, `CLOUD_PATH` guard, import dedup/restore, `metadata_manual` lock, `note_version` lock, corruption quarantine recovery and `VACUUM INTO` backup reopening.
