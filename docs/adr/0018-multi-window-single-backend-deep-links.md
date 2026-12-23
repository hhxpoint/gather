# ADR 0018: Multi-Window Single Backend, Streaming PDF Protocol and Deep-Link Boundaries

- Status: Accepted (2026-12-23, Gather 0.3.0)
- Supersedes: 0.2.x single-window `mainWindow` routing assumptions

## Context

0.2.0 tracked a single global `mainWindow`, held annotations and reading state in JSON files, and read whole PDF files through main-process IPC. Users expect Zotero-style multi-window workflows (double-clicking the executable or pressing `Ctrl+N` / `Ctrl+Shift+N` opens another independent window sharing the same library, `Ctrl+T` opens a library tab, closing the primary window parks it in the tray while `Ctrl+Q`/menu Exit quits completely), safe internal citation backlinks, and non-destructive opening of large or truncated PDFs. Windows must never fight over edits, and sandboxed renderer processes must never gain filesystem access or arbitrary URL opening.

## Decision

### Single instance, many windows

- `app.requestSingleInstanceLock()` keeps one backend process owning one `LibraryStore` (SQLite WAL + `version` optimistic locks). `second-instance` **always creates a new `BrowserWindow`**, importing any `.pdf` argv paths into the shared library first; it never merely focuses an existing window. `Ctrl+N` / `Ctrl+Shift+N` are native menu accelerators handled directly by `main` (`createAppWindow()`), never forwarded to the renderer.
- Windows are keyed by `webContents.id` in a `Map`. `primaryWindowId` is assigned to the first window; closing or hiding it parks it in the system tray when `!isQuitting`. Additional windows close normally. `window-all-closed` only quits when `isQuitting` is true. Tray menu offers Show main window / New window / Import PDF / Quit completely.
- Window session tabs persist to `app-settings.json` for the primary window and in-memory per-window for extra windows. Initial-open payloads (`paperIds`, `deepLink`, `splitPaperId`) are delivered once via `app:bootstrap` keyed by `webContents.id` and removed on read.
- All mutating IPC handlers derive `sourceWindowId` from `event.sender.id`, never trusting a renderer-supplied value. `LibraryStore.onChange` broadcasts `library:changed` to every live window so each window refreshes list/detail state idempotently. `saveReadingState` and `settings:set` follow separate rules: reading state is not broadcast (prevents two windows reading the same paper from stealing each other's scroll), while settings changes broadcast `settings:changed`.

### `gather-pdf://` streaming protocol (no path input, no whole-file IPC)

- Privileged scheme: `standard`, `secure`, `supportFetchAPI`, `stream`. Renderer loads `gather-pdf://paper/<sha256>?s=<size>-<mtime>` through pdf.js HTTP Range requests; raw file bytes are never sent over IPC.
- URL path may **only** carry a 64-char hex SHA-256 digest. Resolution order: in-memory `servedSources` entry (verified still on disk) → `store.getPaperByDigest(digest)` with `resolveManagedFile(currentLibraryRoot, filePath)` for managed files (blocks path traversal) or verified absolute path for linked files. Query strings never influence file resolution and exist only for cache-busting after repair or external edits.
- `peekPreparedCache` only serves a repaired copy when its sidecar matches the source's current `size` and `mtimeMs` (within 2 ms). `preparePdfSource` reads only head (4 MiB) and tail (4 MiB) windows for trailer checks and `/Info` metadata; full bytes are materialised solely when xref repair (`rebuildPdfXref`) is required. Original PDFs are never modified; repaired bytes live in `<userData>/repaired-cache`.
- `Content-Length` and `Content-Range` are computed from the **served** file size (repaired bytes differ from source size). Responses are `Readable.toWeb(createReadStream(...))` streams, supporting `200`, `206`, `416` (`bytes */size`), `HEAD` and CORS `OPTIONS`.

### Deep links never reach the OS browser

- Internal citation links use `https://gather.internal/paper/<paperId>?page=<1-based>&ann=<annotationId>` (validated by `parseGatherDeepLink`, which rejects lookalike hosts, credentials, ports and non-HTTPS).
- Three independent guards prevent OS handoff:
  1. `webContents.setWindowOpenHandler` denies all new windows; `gather.internal` links are routed to that window via `app:deep-link`, other URLs pass `safeExternalUrl` (which rejects `gather.internal` and non-http(s)) before `shell.openExternal`.
  2. `will-navigate` cancels navigation away from the renderer document and applies the same internal-vs-external routing. `will-attach-webview` is prevented.
  3. `shell:openExternal` IPC re-validates via `safeExternalUrl`.
- PDF opening inside a tab resolves `paperId` through `store.resolveActivePaperId` (following `merged_into`) and `annotations.deepLinkTarget` (preserving `snapshotText` and page position even if the annotation was deleted).

### Menu vs renderer shortcut partition (zero double-firing)

- Native `Menu` only registers accelerators for `Ctrl+N`, `Ctrl+Shift+N` (handled wholly in main) and `Ctrl+T`, `Ctrl+Shift+T`, `Ctrl+W` (sent as `menu-action` commands `tab.new`, `tab.reopen`, `tab.close`). Those five IDs are flagged `menuOwned: true` in `SHORTCUT_DEFS`, so renderer `keydown` resolution skips them unless `fromMenu: true`.
- All other menu items have **no accelerator and no `role` for undo/zoom** (`minimize` excepted). Clicking them sends `menu-action` with the matching `ShortcutDef.id` (or a named file/library command), which the renderer routes through the same command dispatcher as keyboard shortcuts. There is no `resetZoom`/`zoomIn` webContents role and no Phase-1 placeholder menu text.

### Security, secrets and streams

- `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `spellcheck: false`; preload exposes only the typed `GatherApi` over `contextBridge` and uses `webUtils.getPathForFile` for dropped `File` objects. Production `file://` responses receive a strict CSP (`script-src 'self'`, `worker-src 'self' blob:`, `connect-src 'self' gather-pdf:`, `object-src 'none'`).
- IPC envelopes use `{ ok: true, data } | { ok: false, error: { code, message, current? } }` via `okEnvelope`. `LibraryError`/`ServiceError` codes propagate so renderers can handle `VERSION_CONFLICT` and `CLOUD_PATH` explicitly. Inputs are validated with `ipc-helpers.ts` (`reqId` rejects path-like strings).
- API keys are only stored via `saveEncryptedApiKey` using Electron `safeStorage` into the `secrets` table. `ai:saveConfig` never returns plaintext keys; `settings:set` rejects key names matching `secret`/`api_key` patterns; `shell.openExternal` rejects `file:` and embedded credentials.
- AI streaming (`ai:ask`) sends `ai:chunk` and `ai:done` **only to the owning `webContents`** (guarded against `isDestroyed()`), and `ai:stop` verifies `ownerId === event.sender.id`. Pressing Stop aborts the fetch and persists the non-empty partial answer with `aborted: true` instead of throwing an unhandled error. Note external-change watching (`fs.watch` on `<libraryRoot>/notes`, 400 ms debounce) is global to the active library root, tracks `noteVersionsSeen` from main-process reads/writes to prevent self-echo loops, and is rebuilt (never leaked) when switching library roots via `setLibraryRoot` (which constructs the new `LibraryStore` before closing the old one so failures roll back cleanly).

## Consequences

- Multiple windows share one consistent SQLite truth with optimistic-concurrency conflict surfaces instead of last-write-wins overwrites.
- Large PDFs stream progressively via HTTP ranges; broken xref PDFs open from a verified cache copy without touching source files.
- Internal backlinks, merge redirection and deleted-annotation snapshots all work offline without ever escaping to an external browser.
