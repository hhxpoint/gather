import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  net,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import {
  biblioFromPaper,
  CITATION_STYLE_OPTIONS,
  formatBibliography,
  formatCitationForClipboard,
  formatInTextCitation,
  normalizeDoi,
  parseBibtex,
  parseCslJson,
  parseRis,
  serializeBibtex,
  serializeCslJson,
  serializeRis,
  type BibliographicItem,
  type CitationStyleId,
  extractIdentifiersFromText,
} from '@gather/core';
import {
  checkLibraryRootSafety,
  LibraryError,
  LibraryStore,
  migrateLegacyJsonStores,
  normalizeTitleKey,
  resolveManagedFile,
  type LibraryChangeEvent,
  type PaperMetadataInput,
  type PaperUpdateInput,
  type SearchPapersOptions,
  type PaperRecord,
  type TagSelectorFilter,
} from '@gather/core/library';
import {
  acquireOpenAccessPdf,
  buildLocalPaperOverview,
  buildPaperQaMessages,
  buildSelectionExplainMessages,
  buildSummaryPrompt,
  downloadOpenAccessPdf,
  LLM_PRESETS,
  loadEncryptedApiKey,
  lookupMetadataByArxiv,
  lookupMetadataByDoi,
  lookupMetadataCached,
  mergeMetadataIntoPaper,
  saveEncryptedApiKey,
  searchMetadataByTitle,
  searchMetadataForPaper,
  selectRelevantPassages,
  ServiceError,
  setDefaultFetch,
  streamOpenAiChat,
  testLlmConnection,
  translateText,
  translateBlocksBatch,
  type AcquirePdfHints,
  type FetchLike,
  type MetadataCandidate,
  type TranslateEngine,
} from '@gather/core/services';
import { PARSER_REVISION } from '@gather/paper-core';
import { parseGatherDeepLink } from '../shared/deep-link';
import { safeExternalUrl } from '../shared/external-links';
import {
  IPC_CHANNELS,
  type AiAskRequest,
  type AiAskResult,
  type AiChunkEvent,
  type AiConfigInfo,
  type AiDoneEvent,
  type CitationCopyOptions,
  type ImportMode,
  type ImportOptions,
  type ImportSummary,
  type ImportTextSummary,
  type InitialOpenPayload,
  type TranslateBlockDelta,
  type TranslateBlockDone,
  type MetaDownloadProgress,
  type TranslateBlockRequestItem,
  type LlmSettingsPublic,
  type ParsedStructureCache,
  type PdfSourceInfo,
  type SavedSessionTabs,
  type TranslateSettings,
} from '../shared/ipc';
import { replaceFileAtomically, replaceFileAtomicallySync } from './atomic-write';
import {
  loadBootstrapConfig,
  saveBootstrapConfig,
  type BootstrapConfig,
  type SavedTabDescriptor,
} from './bootstrap-settings';
import {
  asRecord,
  optBool,
  optEnum,
  optId,
  optInt,
  optRecord,
  optString,
  optStringArray,
  okEnvelope,
  collectPdfFilesInDir,
  extractPdfPathsFromArgv,
  rawString,
  reqId,
  reqString,
  reqStringArray,
  safeExportFileName,
} from './ipc-helpers';
import { readPaperNote, writePaperNote, noteAbsPath } from './note-files';
import { extractPdfInfoMetadata } from './pdf-info';
import { peekPreparedCache, preparePdfSource } from './pdf-prepare';
import { contentRangeHeader, parseByteRange } from './pdf-range';
import { normalizeWindowState, WindowStateStore, type SavedWindowState } from './session';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'gather-pdf',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
  },
]);

app.setName('Gather');
// Testing affordance: isolate smoke tests from the user's real data.
const userDataOverride = process.argv.find(a => a.startsWith('--gather-user-data='));
if (userDataOverride) {
  const dir = userDataOverride.slice('--gather-user-data='.length);
  if (dir) app.setPath('userData', dir);
}

const isDev = Boolean(process.env['ELECTRON_RENDERER_URL']);
const windows = new Map<number, BrowserWindow>();
const windowInitialOpen = new Map<number, InitialOpenPayload>();
const windowSessionTabs = new Map<number, SavedSessionTabs>();
const windowBoundsMemory = new Map<number, SavedWindowState>();
let primaryWindowId: number | null = null;
let isQuitting = false;
let tray: Tray | null = null;
let store: LibraryStore;
let currentLibraryRoot = '';
let defaultLibraryRoot = '';
let userDataDir = '';
let bootstrapConfig: BootstrapConfig;
let lastMigration: Awaited<ReturnType<typeof migrateLegacyJsonStores>> | null = null;
let windowStateStore: WindowStateStore;
let notesWatcher: FSWatcher | null = null;
const noteWatcherTimers = new Map<string, NodeJS.Timeout>();
const noteVersionsSeen = new Map<string, number>();

interface ServedSourceEntry {
  paperId: string;
  sourcePath: string;
  servedPath: string;
  size: number;
}
const servedSources = new Map<string, ServedSourceEntry>();

const translateAborts = new Map<string, { controller: AbortController; ownerId: number }>();
const blockTranslateAborts = new Map<string, { controller: AbortController; ownerId: number }>();
const aiAborts = new Map<string, { controller: AbortController; ownerId: number }>();

const secretCrypto = {
  isEncryptionAvailable: (): boolean => safeStorage.isEncryptionAvailable(),
  encryptString: (plain: string): Uint8Array => new Uint8Array(safeStorage.encryptString(plain)),
  decryptString: (blob: Uint8Array): string => safeStorage.decryptString(Buffer.from(blob)),
};

const LEGAL_STYLE_IDS = new Set<string>(CITATION_STYLE_OPTIONS.map(s => s.id));

function broadcast(channel: string, payload: unknown, exceptSenderId?: number): void {
  for (const win of windows.values()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    if (exceptSenderId !== undefined && win.webContents.id === exceptSenderId) continue;
    win.webContents.send(channel, payload);
  }
}

function iconPath(): string {
  const p = app.isPackaged
    ? join(process.resourcesPath, 'icon.png')
    : join(__dirname, '../../build/icon.png');
  return existsSync(p) ? p : '';
}

function handle<T>(
  channel: string,
  fn: (event: IpcMainInvokeEvent, raw: Record<string, unknown>) => T | Promise<T>,
): void {
  ipcMain.handle(channel, (event, raw: unknown) =>
    okEnvelope(async () => fn(event, optRecord(raw))),
  );
}

function readUiTheme(): string {
  try {
    const prefs = store?.getSetting<{ theme?: string }>('uiPreferences');
    return prefs?.theme === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function defaultLlmSettings(): LlmSettingsPublic {
  const preset = LLM_PRESETS[0];
  return { profileId: preset.id, baseUrl: preset.baseUrl, model: preset.defaultModel };
}

function getLlmSettings(): LlmSettingsPublic {
  const raw = store.getSetting<Partial<LlmSettingsPublic>>('llmSettings');
  const fallback = defaultLlmSettings();
  if (!raw || typeof raw !== 'object') return fallback;
  return {
    profileId: typeof raw.profileId === 'string' && raw.profileId.trim() ? raw.profileId : fallback.profileId,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : fallback.baseUrl,
    model: typeof raw.model === 'string' ? raw.model : fallback.model,
  };
}

function buildAiConfigInfo(): AiConfigInfo {
  const settings = getLlmSettings();
  return {
    settings,
    hasApiKey: Boolean(loadEncryptedApiKey(settings.profileId, secretCrypto, store)),
    safeStorageAvailable: safeStorage.isEncryptionAvailable(),
    presets: LLM_PRESETS,
  };
}

function sanitizeMetadataInput(raw: unknown): PaperMetadataInput {
  const r = asRecord(raw, '元数据');
  const out: PaperMetadataInput = {};
  const strFields: Array<keyof PaperMetadataInput> = [
    'title', 'dateText', 'venue', 'publisher', 'volume', 'issue', 'pageRange',
    'doi', 'arxivId', 'url', 'isbn', 'language', 'abstract', 'citekey',
  ];
  for (const f of strFields) {
    if (r[f] === undefined) continue;
    if (r[f] === null && f !== 'title') {
      (out as Record<string, unknown>)[f] = null;
      continue;
    }
    const s = optString(r[f], String(f), f === 'abstract' ? 20000 : 1000);
    if (s !== undefined) (out as Record<string, unknown>)[f] = s;
  }
  if (r['itemType'] !== undefined) {
    const it = optEnum(r['itemType'], ['preprint', 'journal', 'conference', 'book', 'thesis', 'report', 'misc'] as const, '文献类型');
    if (it) out.itemType = it;
  }
  if (r['year'] !== undefined) out.year = r['year'] === null ? null : optInt(r['year'], '年份', 1000, 3000) ?? null;
  const authors = optStringArray(r['authors'], '作者列表', 200, 200);
  if (authors) out.authors = authors;
  const keywords = optStringArray(r['keywords'], '关键词列表', 60, 120);
  if (keywords) out.keywords = keywords;
  return out;
}

function biblioToMetadataInput(item: BibliographicItem): PaperMetadataInput {
  return sanitizeMetadataInput(item as unknown as Record<string, unknown>);
}

function fullBiblioItems(paperIds: string[]): BibliographicItem[] {
  const items: BibliographicItem[] = [];
  for (const id of paperIds.slice(0, 5000)) {
    const p = store.getPaper(id);
    if (p && !p.deletedAt) items.push(biblioFromPaper(p));
  }
  return items;
}

function absPathForPaper(paper: { storage: string; filePath: string | null }): string | null {
  if (!paper.filePath || paper.storage === 'none') return null;
  if (paper.storage === 'managed') return resolveManagedFile(currentLibraryRoot, paper.filePath);
  return resolve(paper.filePath);
}

function pdfSourceToDto(p: ReturnType<typeof preparePdfSource>, urlSuffix = ''): PdfSourceInfo {
  servedSources.set(p.digest, {
    paperId: p.paperId ?? '',
    sourcePath: p.sourcePath,
    servedPath: p.servedPath,
    size: p.size,
  });
  return {
    paperId: p.paperId ?? '',
    url: `gather-pdf://paper/${p.digest}${urlSuffix}`,
    digest: p.digest,
    filePath: p.sourcePath,
    fileName: basename(p.sourcePath),
    repaired: p.repaired,
    missingContentPages: p.missingContentPages,
    recoveredObjects: p.recoveredObjects,
    size: p.size,
    info: p.info,
  };
}

async function resolvePdfSource(rawPaperId: string, forceRepair: boolean): Promise<PdfSourceInfo> {
  const resolvedId = store.resolveActivePaperId(rawPaperId);
  if (!resolvedId) throw new LibraryError('NOT_FOUND', '未找到该文献条目（可能已被合并）。');
  const paper = store.getPaper(resolvedId);
  if (!paper || paper.deletedAt) throw new LibraryError('NOT_FOUND', '该文献位于回收站或不存在。');
  const sourcePath = absPathForPaper(paper);
  if (!sourcePath || !existsSync(sourcePath)) {
    throw new LibraryError('NOT_FOUND', '未找到 PDF 文件。可能尚未关联 PDF，或原文件已被移动，请重新关联 PDF。');
  }
  const st = statSync(sourcePath);
  const unchanged = paper.fileSize === st.size && paper.fileMtimeMs !== null && Math.abs(paper.fileMtimeMs - st.mtimeMs) < 2000;
  const digest = paper.digest && unchanged
    ? paper.digest
    : createHash('sha256').update(readFileSync(sourcePath)).digest('hex');

  const cacheDir = join(userDataDir, 'repaired-cache');
  const prepared = preparePdfSource({
    cacheDir,
    sourcePath,
    digest,
    paperId: paper.id,
    forceRepair,
  });
  return pdfSourceToDto(prepared, forceRepair ? `?r=${Date.now()}` : '');
}

/**
 * Node's fetch ignores the OS proxy settings while Chromium's net.fetch honours them
 * (including PAC). For a URL the system routes through a proxy we fetch via Chromium;
 * otherwise we keep Node's fetch so the SSRF checks stay in control of the socket.
 */
function createSystemProxyFetch(): FetchLike {
  return async (url, init) => {
    try {
      const resolved = await session.defaultSession.resolveProxy(url);
      const first = (resolved || '').split(';')[0]?.trim().toUpperCase() ?? '';
      if (first.startsWith('PROXY') || first.startsWith('HTTPS') || first.startsWith('SOCKS')) {
        return net.fetch(url, init as Parameters<typeof net.fetch>[1]);
      }
    } catch { /* resolveProxy unavailable: fall back to Node fetch */ }
    return fetch(url, init);
  };
}

function findFileForDigest(digest: string): { sourcePath: string; servedPath: string; size: number } | null {
  const inMem = servedSources.get(digest);
  let sourcePath: string | null = null;
  if (inMem && existsSync(inMem.sourcePath)) {
    sourcePath = inMem.sourcePath;
  } else {
    const paper = store.getPaperByDigest(digest, { includeTrashed: true });
    if (paper?.filePath) {
      const candidate = absPathForPaper(paper);
      if (candidate && existsSync(candidate)) sourcePath = candidate;
    }
  }
  if (!sourcePath) return null;
  try {
    const srcStat = statSync(sourcePath);
    if (!srcStat.isFile()) return null;
    const peek = peekPreparedCache(join(userDataDir, 'repaired-cache'), digest, {
      size: srcStat.size,
      mtimeMs: srcStat.mtimeMs,
    });
    const servedPath = peek && existsSync(peek.servedPath) ? peek.servedPath : sourcePath;
    const size = statSync(servedPath).size;
    return { sourcePath, servedPath, size };
  } catch {
    return null;
  }
}

async function handlePdfProtocol(request: Request): Promise<Response> {
  const corsHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
  };
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: corsHeaders });
  }
  let parsed: URL;
  try {
    parsed = new URL(request.url);
  } catch {
    return new Response('Bad Request', { status: 400, headers: corsHeaders });
  }
  const digest = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).split('/')[0] ?? '';
  if (parsed.protocol !== 'gather-pdf:' || parsed.hostname !== 'paper' || !/^[a-f0-9]{64}$/.test(digest)) {
    return new Response('Not Found', { status: 404, headers: corsHeaders });
  }
  const located = findFileForDigest(digest);
  if (!located) return new Response('PDF not found in library', { status: 404, headers: corsHeaders });

  const { servedPath, size } = located;
  const rangeResult = parseByteRange(request.headers.get('range'), size);
  const baseHeaders: Record<string, string> = {
    ...corsHeaders,
    'Content-Type': 'application/pdf',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'Content-Disposition': 'inline',
  };

  if (size === 0) {
    const hasRange = Boolean(request.headers.get('range'));
    return new Response(null, {
      status: hasRange ? 416 : 200,
      headers: hasRange ? { ...baseHeaders, 'Content-Range': 'bytes */0' } : { ...baseHeaders, 'Content-Length': '0' },
    });
  }
  if (rangeResult === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...baseHeaders, 'Content-Range': `bytes */${size}` },
    });
  }

  const start = rangeResult ? rangeResult.start : 0;
  const end = rangeResult ? rangeResult.end : size - 1;
  const status = rangeResult ? 206 : 200;
  const headers: Record<string, string> = {
    ...baseHeaders,
    'Content-Length': String(size === 0 ? 0 : end - start + 1),
  };
  if (status === 206) headers['Content-Range'] = contentRangeHeader(start, end, size);

  if (request.method === 'HEAD' || size === 0) {
    return new Response(null, { status, headers });
  }
  try {
    const nodeStream = createReadStream(servedPath, { start, end });
    const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
    return new Response(webStream, { status, headers });
  } catch {
    return new Response('Failed to read PDF stream', { status: 500, headers: corsHeaders });
  }
}

function sendMenuAction(win: BrowserWindow | null | undefined, action: string): void {
  const target = win && !win.isDestroyed()
    ? win
    : BrowserWindow.getFocusedWindow() ?? (primaryWindowId !== null ? windows.get(primaryWindowId) : undefined);
  if (target && !target.isDestroyed()) {
    if (target.isMinimized()) target.restore();
    if (!target.isVisible()) target.show();
    target.focus();
    if (target.webContents.isLoading()) {
      target.webContents.once('did-finish-load', () => {
        if (!target.isDestroyed()) target.webContents.send(IPC_CHANNELS.menuAction, action);
      });
    } else {
      target.webContents.send(IPC_CHANNELS.menuAction, action);
    }
  } else {
    const created = createAppWindow();
    created.webContents.once('did-finish-load', () => {
      created.webContents.send(IPC_CHANNELS.menuAction, action);
    });
  }
}

function hardenWindow(win: BrowserWindow): void {
  const contents = win.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    const deep = parseGatherDeepLink(url);
    if (deep) {
      if (!contents.isDestroyed()) contents.send(IPC_CHANNELS.deepLink, deep);
      return { action: 'deny' };
    }
    try {
      const safe = safeExternalUrl(url);
      void shell.openExternal(safe).catch(() => undefined);
    } catch {
      // Disallowed URLs are silently dropped.
    }
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    const current = contents.getURL();
    if (url === current) return;
    event.preventDefault();
    const deep = parseGatherDeepLink(url);
    if (deep) {
      if (!contents.isDestroyed()) contents.send(IPC_CHANNELS.deepLink, deep);
      return;
    }
    try {
      const safe = safeExternalUrl(url);
      void shell.openExternal(safe).catch(() => undefined);
    } catch {
      // ignore disallowed navigation
    }
  });

  contents.on('will-attach-webview', event => {
    event.preventDefault();
  });
}

function collectCurrentWindowState(win: BrowserWindow): SavedWindowState {
  const maximized = win.isMaximized();
  const bounds = maximized ? (windowBoundsMemory.get(win.webContents.id) ?? win.getNormalBounds()) : win.getBounds();
  return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, maximized };
}

function createAppWindow(init: InitialOpenPayload = { paperIds: [] }, opts: { initial?: boolean } = {}): BrowserWindow {
  const workAreas = screen.getAllDisplays().map(d => d.workArea);
  const primaryArea = screen.getPrimaryDisplay().workArea;
  let bounds: SavedWindowState | null = null;
  if (opts.initial) {
    const saved = windowBoundsMemory.get(-1);
    bounds = saved
      ? normalizeWindowState(saved, workAreas, primaryArea)
      : {
          x: primaryArea.x + Math.max(0, Math.round((primaryArea.width - 1440) / 2)),
          y: primaryArea.y + Math.max(0, Math.round((primaryArea.height - 900) / 2)),
          width: Math.min(1440, primaryArea.width),
          height: Math.min(900, primaryArea.height),
          maximized: false,
        };
  } else {
    const anchor = BrowserWindow.getFocusedWindow() ?? (primaryWindowId !== null ? windows.get(primaryWindowId) : undefined);
    const ab = anchor && !anchor.isDestroyed() ? anchor.getBounds() : null;
    const n = windows.size;
    const width = Math.min(1440, primaryArea.width);
    const height = Math.min(900, primaryArea.height);
    bounds = {
      width,
      height,
      x: ab ? Math.min(primaryArea.x + primaryArea.width - 200, Math.max(primaryArea.x, ab.x + 28 * (n % 6))) : primaryArea.x + 80,
      y: ab ? Math.min(primaryArea.y + primaryArea.height - 200, Math.max(primaryArea.y, ab.y + 28 * (n % 6))) : primaryArea.y + 60,
      maximized: false,
    };
  }

  const win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    title: 'Gather',
    backgroundColor: readUiTheme() === 'dark' ? '#1B1A18' : '#FAF8F4',
    icon: iconPath() || undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.webContents.setVisualZoomLevelLimits(1, 1);
  const wcId = win.webContents.id;
  windows.set(wcId, win);
  if (opts.initial || primaryWindowId === null) {
    if (primaryWindowId === null && !windowsHasVisiblePrimaryCandidate()) {
      primaryWindowId = wcId;
    } else if (opts.initial) {
      primaryWindowId = wcId;
    }
  }
  const isPrimary = wcId === primaryWindowId;
  if (isPrimary && bounds.maximized) win.maximize();

  windowInitialOpen.set(wcId, init);
  hardenWindow(win);

  let moveTimer: NodeJS.Timeout | null = null;
  const persistBounds = () => {
    if (!win.isDestroyed() && isPrimary) {
      const b = collectCurrentWindowState(win);
      windowBoundsMemory.set(-1, b);
      if (!b.maximized) windowBoundsMemory.set(wcId, b);
      windowStateStore.writeSync(b);
    } else if (!win.isDestroyed()) {
      windowBoundsMemory.set(wcId, collectCurrentWindowState(win));
    }
  };
  win.on('resize', () => {
    if (moveTimer) clearTimeout(moveTimer);
    moveTimer = setTimeout(persistBounds, 400);
  });
  win.on('move', () => {
    if (moveTimer) clearTimeout(moveTimer);
    moveTimer = setTimeout(persistBounds, 400);
  });

  win.on('close', (event) => {
    if (moveTimer) clearTimeout(moveTimer);
    persistBounds();
    if (!isQuitting && wcId === primaryWindowId) {
      event.preventDefault();
      win.hide();
    }
  });

  win.on('closed', () => {
    if (moveTimer) clearTimeout(moveTimer);
    windows.delete(wcId);
    windowInitialOpen.delete(wcId);
    windowBoundsMemory.delete(wcId);
    if (primaryWindowId === wcId) primaryWindowId = null;
  });

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });

  win.webContents.on('console-message', (_e, level, message) => {
    if (isDev && level >= 3) process.stderr.write(`[renderer:${wcId}] ${message}\n`);
  });

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']);
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }
  return win;
}

function windowsHasVisiblePrimaryCandidate(): boolean {
  return primaryWindowId !== null && windows.has(primaryWindowId);
}

async function restorePrimaryWindow(): Promise<void> {
  if (primaryWindowId !== null) {
    const win = windows.get(primaryWindowId);
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      return;
    }
  }
  createAppWindow();
}

function ensureTray(): void {
  if (tray) return;
  const ip = iconPath();
  if (!ip) return;
  const img = nativeImage.createFromPath(ip).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Gather 文献阅读');
  const menu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => { void restorePrimaryWindow(); } },
    { label: '新建窗口', click: () => { createAppWindow(); } },
    { type: 'separator' },
    { label: '导入 PDF…', click: () => { sendMenuAction(null, 'file.importPdf'); } },
    { type: 'separator' },
    { label: '完全退出 Gather', click: () => { isQuitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => { void restorePrimaryWindow(); });
}

function buildAppMenu(): void {
  const targetFrom = (bw: unknown): BrowserWindow | null => {
    if (bw instanceof BrowserWindow && !bw.isDestroyed()) return bw;
    const focused = BrowserWindow.getFocusedWindow();
    if (focused && !focused.isDestroyed()) return focused;
    return primaryWindowId !== null ? windows.get(primaryWindowId) ?? null : null;
  };

  const template: MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        {
          label: '新建窗口',
          accelerator: 'CmdOrCtrl+N',
          click: () => { createAppWindow(); },
        },
        {
          label: '新建标签页（文库）',
          accelerator: 'CmdOrCtrl+T',
          click: (item, bw) => sendMenuAction(targetFrom(bw), 'tab.new'),
        },
        {
          label: '新建窗口并打开文献…',
          accelerator: 'CmdOrCtrl+Shift+N',
          click: () => { createAppWindow(); },
        },
        { type: 'separator' },
        { label: '导入 PDF 文件…', click: (item, bw) => sendMenuAction(targetFrom(bw), 'file.importPdf') },
        { label: '导入 PDF 文件夹…', click: (item, bw) => sendMenuAction(targetFrom(bw), 'file.importFolder') },
        { label: '通过 DOI / arXiv / 标题添加…', click: (item, bw) => sendMenuAction(targetFrom(bw), 'file.importIdentifier') },
        { label: '导入 BibTeX / RIS / CSL JSON…', click: (item, bw) => sendMenuAction(targetFrom(bw), 'file.importText') },
        { type: 'separator' },
        { label: '导出所选（BibTeX / RIS）…', click: (item, bw) => sendMenuAction(targetFrom(bw), 'file.exportSelected') },
        { label: '复制书目引用', click: (item, bw) => sendMenuAction(targetFrom(bw), 'cite.copyBib') },
        { label: '复制文内引用', click: (item, bw) => sendMenuAction(targetFrom(bw), 'cite.copyInText') },
        { type: 'separator' },
        { label: '设置…', click: (item, bw) => sendMenuAction(targetFrom(bw), 'app.settings') },
        { label: '隐藏主窗口到托盘', click: () => { const w = primaryWindowId !== null ? windows.get(primaryWindowId) : undefined; if (w && !w.isDestroyed()) w.hide(); } },
        { label: '完全退出 Gather', click: () => { isQuitting = true; app.quit(); } },
      ],
    },
    {
      label: '阅读与视图',
      submenu: [
        { label: '命令面板', click: (item, bw) => sendMenuAction(targetFrom(bw), 'palette.open') },
        { label: '页内查找', click: (item, bw) => sendMenuAction(targetFrom(bw), 'reader.find') },
        { type: 'separator' },
        { label: '折叠/展开左侧栏', click: (item, bw) => sendMenuAction(targetFrom(bw), 'left.toggle') },
        { label: '阅读器左侧目录栏', click: (item, bw) => sendMenuAction(targetFrom(bw), 'reader.leftSidebar') },
        { label: '阅读器右侧笔记栏', click: (item, bw) => sendMenuAction(targetFrom(bw), 'reader.rightSidebar') },
        { type: 'separator' },
        { label: '向右分屏阅读所选文献', click: (item, bw) => sendMenuAction(targetFrom(bw), 'library.openSplit') },
        { label: '在新窗口中打开所选文献', click: (item, bw) => sendMenuAction(targetFrom(bw), 'library.openNewWindow') },
        { type: 'separator' },
        { label: '切换深色/浅色主题', click: (item, bw) => sendMenuAction(targetFrom(bw), 'view.toggleTheme') },
        { label: '切换紧凑/舒适行距', click: (item, bw) => sendMenuAction(targetFrom(bw), 'view.toggleDensity') },
        { type: 'separator' },
        { label: '撤销上一步文献库操作', click: (item, bw) => sendMenuAction(targetFrom(bw), 'app.undo') },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { label: '新建窗口', click: () => { createAppWindow(); } },
        { label: '新建文库标签页', click: (item, bw) => sendMenuAction(targetFrom(bw), 'tab.new') },
        { label: '重新打开刚关闭的标签页', accelerator: 'CmdOrCtrl+Shift+T', click: (item, bw) => sendMenuAction(targetFrom(bw), 'tab.reopen') },
        { label: '关闭当前标签页', accelerator: 'CmdOrCtrl+W', click: (item, bw) => sendMenuAction(targetFrom(bw), 'tab.close') },
        { type: 'separator' },
        { label: '下一个标签页', click: (item, bw) => sendMenuAction(targetFrom(bw), 'tab.next') },
        { label: '上一个标签页', click: (item, bw) => sendMenuAction(targetFrom(bw), 'tab.prev') },
        { type: 'separator' },
        { role: 'minimize', label: '最小化' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '快捷键速查', click: (item, bw) => sendMenuAction(targetFrom(bw), 'app.help') },
        {
          label: '打开文献库所在文件夹',
          click: () => { void shell.openPath(currentLibraryRoot); },
        },
        { type: 'separator' },
        {
          label: '关于 Gather',
          click: (item, bw) => {
            const win = targetFrom(bw);
            const opts = {
              type: 'info' as const,
              title: '关于 Gather',
              message: `Gather ${app.getVersion()}`,
              detail: `本地优先的论文阅读与文献库。\n文献库位置：${currentLibraryRoot}\n\n批注与笔记保存在本地 SQLite 与标准 Markdown 文件中。`,
            };
            void (win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)).catch(() => undefined);
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function startNotesWatcher(): void {
  stopNotesWatcher();
  const notesDir = join(currentLibraryRoot, 'notes');
  mkdirSync(notesDir, { recursive: true });
  try {
    notesWatcher = watch(notesDir, { persistent: false }, (_event, filename) => {
      if (!filename || typeof filename !== 'string') return;
      const m = /^([A-Za-z0-9_-]{1,96})\.md$/.exec(filename);
      if (!m) return;
      const paperId = m[1];
      const prev = noteWatcherTimers.get(paperId);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        noteWatcherTimers.delete(paperId);
        try {
          const payload = readPaperNote(store, currentLibraryRoot, paperId);
          if (noteVersionsSeen.get(payload.paperId) !== payload.noteVersion) {
            noteVersionsSeen.set(payload.paperId, payload.noteVersion);
            broadcast(IPC_CHANNELS.noteExternalChange, {
              paperId: payload.paperId,
              mtimeMs: payload.mtimeMs,
              noteVersion: payload.noteVersion,
            });
          }
        } catch {
          // Transient write-in-progress by external editor; next debounce handles it.
        }
      }, 400);
      noteWatcherTimers.set(paperId, timer);
    });
  } catch {
    notesWatcher = null;
  }
}

function stopNotesWatcher(): void {
  if (notesWatcher) {
    try { notesWatcher.close(); } catch { /* ignore */ }
    notesWatcher = null;
  }
  for (const t of noteWatcherTimers.values()) clearTimeout(t);
  noteWatcherTimers.clear();
}

async function importPdfFiles(
  paths: string[],
  opts: ImportOptions,
  sourceWindowId?: number,
): Promise<ImportSummary> {
  const mode: ImportMode = opts.mode ?? bootstrapConfig.importMode;
  const collectionIds = opts.collectionIds ?? [];
  const tags = opts.tags ?? [];
  const summary: ImportSummary = { imported: [], already: 0, restored: 0, errors: [] };
  const autoLookup = store.getSetting<{ autoLookupMetadata?: boolean }>('uiPreferences')?.autoLookupMetadata !== false;

  for (const rawPath of paths.slice(0, 2000)) {
    try {
      const p = reqString(rawPath, 'PDF 路径', 2000);
      if (!/\.pdf$/i.test(p)) throw new Error('仅支持导入 .pdf 文件。');
      const abs = resolve(p);
      const st = statSync(abs);
      if (!st.isFile()) throw new Error('文件不存在或不是普通文件。');
      const result = await store.importPdf({
        sourcePath: abs,
        mode,
        collectionIds,
        tags,
        sourceWindowId,
      });
      if (result.alreadyInLibrary) summary.already += 1;
      else if (result.restoredFromTrash) summary.restored += 1;
      summary.imported.push(result.paper);
      seedLocalMetadataFast(result.paper.id, abs);
      if (autoLookup) enqueueBackgroundMetadataLookup(result.paper.id);
    } catch (err) {
      summary.errors.push({ path: String(rawPath), error: err instanceof Error ? err.message : String(err) });
    }
  }
  return summary;
}

function seedLocalMetadataFast(paperId: string, filePath: string): void {
  try {
    const paper = store.getPaper(paperId);
    if (!paper) return;
    const fileSize = statSync(filePath).size;
    const fd = openSync(filePath, 'r');
    let sample: Uint8Array;
    try {
      const len = Math.min(fileSize, 2 * 1024 * 1024);
      sample = new Uint8Array(len);
      readSync(fd, sample, 0, len, 0);
    } finally {
      closeSync(fd);
    }
    const info = extractPdfInfoMetadata(sample);
    seedPdfInfoFallback(paperId, info, sample);
  } catch {
    // Metadata seeding is best-effort; never fail import.
  }
}

function seedPdfInfoFallback(
  paperId: string,
  info: { title: string | null; authors: string[]; subject: string | null; keywords: string[]; doi: string | null; arxivId: string | null },
  sample: Uint8Array,
): void {
  try {
    const patch: PaperMetadataInput = {};
    if (info.title && info.title.trim().length >= 4 && !/^microsoft word|^untitled/i.test(info.title)) patch.title = info.title;
    if (info.authors.length) patch.authors = info.authors;
    if (info.keywords.length) patch.keywords = info.keywords;
    if (info.subject) patch.abstract = info.subject.length > 80 ? info.subject : patch.abstract;
    const ids = extractIdentifiersFromText(latin1Text(sample.subarray(0, 512 * 1024)));
    const doi = info.doi ?? ids.doi;
    const arxivId = info.arxivId ?? ids.arxivId;
    if (doi) patch.doi = doi;
    if (arxivId) patch.arxivId = arxivId;
    if (Object.keys(patch).length > 0) store.saveParsedStructure(paperId, { metadata: patch });
  } catch {
    // ignore best-effort seed
  }
}

function latin1Text(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
  }
  return s;
}

const metadataQueue: string[] = [];
const metadataQueuedSet = new Set<string>();
let metadataActive = 0;

function enqueueBackgroundMetadataLookup(paperId: string): void {
  if (metadataQueuedSet.has(paperId)) return;
  metadataQueuedSet.add(paperId);
  metadataQueue.push(paperId);
  drainMetadataQueue();
}

function drainMetadataQueue(): void {
  while (metadataActive < 2 && metadataQueue.length > 0) {
    const id = metadataQueue.shift()!;
    metadataQueuedSet.delete(id);
    metadataActive += 1;
    void runBackgroundMetadataLookup(id)
      .catch(() => undefined)
      .finally(() => {
        metadataActive -= 1;
        drainMetadataQueue();
      });
  }
}

async function runBackgroundMetadataLookup(paperId: string): Promise<void> {
  const paper = store.getPaper(paperId);
  if (!paper || paper.deletedAt) return;
  if (paper.metadataManual && paper.doi && paper.abstract) return;

  const runCached = async (cacheKey: string, loader: () => Promise<MetadataCandidate[]>): Promise<MetadataCandidate[]> => {
    const res = await lookupMetadataCached(store, cacheKey, loader);
    return res.candidates;
  };

  let candidates: MetadataCandidate[] = [];
  if (paper.doi) {
    candidates = await runCached(`doi:${paper.doi}`, () => lookupMetadataByDoi(paper.doi!));
  } else if (paper.arxivId) {
    candidates = await runCached(`arxiv:${paper.arxivId}`, () => lookupMetadataByArxiv(paper.arxivId!));
  } else if (!paper.metadataManual && paper.title.length >= 12 && !/^[\d_\s-]+$/.test(paper.title)) {
    candidates = await runCached(`title-high:${normalizeTitleKey(paper.title)}`, () =>
      searchMetadataForPaper({ title: paper.title, firstAuthor: paper.authors[0] ?? null, year: paper.year, allowMedium: false }),
    );
  }
  const best = candidates.find(c => c.confidence === 'high') ?? (paper.doi || paper.arxivId ? candidates[0] : undefined);
  if (!best) return;
  const current = store.getPaper(paperId);
  if (!current || current.deletedAt) return;
  const merged = mergeMetadataIntoPaper(biblioFromPaper(current), best.item, { metadataManual: current.metadataManual });
  store.saveParsedStructure(paperId, { metadata: biblioToMetadataInput(merged as BibliographicItem) });
}

async function lookupCandidatesForQuery(query: string, type: 'auto' | 'doi' | 'arxiv' | 'title' = 'auto'): Promise<MetadataCandidate[]> {
  const q = reqString(query, '检索词', 600);
  const doi = type === 'arxiv' ? null : normalizeDoi(q);
  const arxivMatch = type === 'doi' || type === 'title' ? null : /(?:arxiv\.org\/abs\/|arxiv[:\s]*)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+\/\d{7})/i.exec(q);
  if (type === 'doi' || (type === 'auto' && doi)) {
    if (!doi) throw new ServiceError('INVALID_INPUT', '请输入有效的 DOI（形如 10.xxxx/xxxxx）。');
    return (await lookupMetadataCached(store, `doi:${doi}`, () => lookupMetadataByDoi(doi))).candidates;
  }
  if (type === 'arxiv' || (type === 'auto' && arxivMatch)) {
    const arxivId = arxivMatch ? arxivMatch[1] : q;
    return (await lookupMetadataCached(store, `arxiv:${arxivId}`, () => lookupMetadataByArxiv(arxivId))).candidates;
  }
  if (type === 'title') {
    return (await lookupMetadataCached(store, `title:search:${normalizeTitleKey(q)}`, () => searchMetadataByTitle(q))).candidates;
  }
  return (await lookupMetadataCached(store, `title:paper:${normalizeTitleKey(q)}`, () => searchMetadataForPaper({ title: q, allowMedium: false }))).candidates;
}

function acquireHintsForPaper(paper: PaperRecord): AcquirePdfHints {
  return {
    title: paper.title,
    doi: paper.doi,
    arxivId: paper.arxivId,
    year: paper.year,
    firstAuthor: paper.authors[0] ?? null,
    openAccessPdfUrl: paper.url && /\.pdf($|\?)/i.test(paper.url) ? paper.url : null,
  };
}

/** Download (direct link or discovered open-access copy) and attach to an existing entry. */
async function downloadAndAttachPdf(paperId: string, url: string | undefined, swid?: number, sender?: WebContents) {
  const onProgress = (loadedBytes: number, totalBytes: number | null): void => {
    if (sender && !sender.isDestroyed()) sender.send(IPC_CHANNELS.metaDownloadProgress, { paperId, loadedBytes, totalBytes } satisfies MetaDownloadProgress);
  };
  let bytes: Uint8Array;
  if (url) {
    bytes = (await downloadOpenAccessPdf(url, { onProgress })).bytes;
  } else {
    const paper = store.getPaper(paperId);
    if (!paper) throw new LibraryError('NOT_FOUND', '文献不存在。');
    bytes = (await acquireOpenAccessPdf(acquireHintsForPaper(paper), { onProgress })).bytes;
  }
  return store.attachPdfToPaper(paperId, { bytes, mode: bootstrapConfig.importMode, sourceWindowId: swid });
}

async function importBibliographicItems(
  items: BibliographicItem[],
  opts: ImportOptions,
  swid?: number,
): Promise<ImportTextSummary> {
  const created = [];
  let duplicates = 0;
  const seenDois = new Set<string>();
  const seenTitles = new Set<string>();
  for (const item of items.slice(0, 2000)) {
    if (!item.title || !item.title.trim()) continue;
    let isDup = false;
    const doi = normalizeDoi(item.doi);
    if (doi) {
      if (seenDois.has(doi)) isDup = true;
      else {
        seenDois.add(doi);
        const existing = store.searchPapers({ query: doi, scope: 'all-fields', limit: 10 });
        if (existing.items.some(p => p.doi?.toLowerCase() === doi)) isDup = true;
      }
    } else {
      const tk = normalizeTitleKey(item.title);
      if (seenTitles.has(tk)) isDup = true;
      else {
        seenTitles.add(tk);
        const existing = store.searchPapers({ query: item.title.slice(0, 60), scope: 'title-author-year', limit: 20 });
        if (existing.items.some(p => normalizeTitleKey(p.title) === tk)) isDup = true;
      }
    }
    if (isDup) {
      duplicates += 1;
      continue;
    }
    const paper = store.createPaper({
      ...biblioToMetadataInput(item),
      doi: doi ?? item.doi ?? undefined,
      collectionIds: opts.collectionIds ?? [],
      tags: opts.tags ?? [],
      sourceWindowId: swid,
    });
    created.push(paper);
  }
  return { created, duplicates, total: items.length };
}

function registerIpcHandlers(): void {
  handle(IPC_CHANNELS.bootstrap, (event) => {
    const wcId = event.sender.id;
    const initialOpen = windowInitialOpen.get(wcId) ?? { paperIds: [] };
    windowInitialOpen.delete(wcId);
    const isPrimary = wcId === primaryWindowId;
    const sessionTabs = isPrimary
      ? (windowSessionTabs.get(wcId) ?? bootstrapConfig.sessionTabs)
      : (windowSessionTabs.get(wcId) ?? null);
    return {
      appVersion: app.getVersion(),
      platform: process.platform,
      windowId: wcId,
      isPrimaryWindow: isPrimary,
      libraryRoot: currentLibraryRoot,
      defaultLibraryRoot,
      userDataDir,
      importMode: bootstrapConfig.importMode,
      migration: lastMigration,
      safeStorageAvailable: safeStorage.isEncryptionAvailable(),
      sessionTabs,
      initialOpen,
    };
  });

  handle(IPC_CHANNELS.newWindow, (_event, raw) => {
    const paperId = optId(raw['paperId'], 'paperId');
    const pageIndex = optInt(raw['pageIndex'], '页码', 0, 100000);
    const annotationId = optString(raw['annotationId'], '批注 ID', 128) ?? null;
    const splitPaperId = optId(raw['splitPaperId'], 'splitPaperId');
    const init: InitialOpenPayload = {
      paperIds: paperId ? [paperId] : [],
      deepLink: paperId && (pageIndex !== undefined || annotationId)
        ? { paperId, pageIndex: pageIndex ?? null, annotationId }
        : undefined,
      splitPaperId: splitPaperId ?? null,
    };
    const win = createAppWindow(init);
    return { windowId: win.webContents.id };
  });

  handle(IPC_CHANNELS.closeWindow, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.close();
  });

  handle(IPC_CHANNELS.setImportMode, (_event, raw) => {
    const mode = optEnum(raw['mode'], ['managed', 'linked'] as const, '导入方式');
    if (!mode) throw new LibraryError('VALIDATION', '导入方式无效。');
    bootstrapConfig.importMode = mode;
    persistBootstrapConfig();
    return { mode };
  });

  handle(IPC_CHANNELS.saveSessionTabs, (event, raw) => {
    const s = asRecord(raw['session'], '会话标签');
    const rawTabs = Array.isArray(s['tabs']) ? s['tabs'] : [];
    const tabs: SavedTabDescriptor[] = [];
    for (const t of rawTabs.slice(0, 200)) {
      const tr = optRecord(t);
      const kind = optEnum(tr['kind'], ['library', 'paper', 'settings'] as const, '标签类型');
      const id = typeof tr['id'] === 'string' ? tr['id'].slice(0, 80) : '';
      if (!kind || !id) continue;
      tabs.push({
        id,
        kind,
        paperId: optString(tr['paperId'], 'paperId', 128),
        title: optString(tr['title'], '标签标题', 200),
        pinned: Boolean(tr['pinned']),
      });
    }
    let activeIndex = optInt(s['activeIndex'], 'activeIndex', 0, Math.max(0, tabs.length - 1)) ?? 0;
    if (activeIndex >= tabs.length) activeIndex = Math.max(0, tabs.length - 1);
    const session: SavedSessionTabs = { tabs, activeIndex, updatedAt: new Date().toISOString() };
    const wcId = event.sender.id;
    windowSessionTabs.set(wcId, session);
    if (wcId === primaryWindowId) {
      bootstrapConfig.sessionTabs = session;
      persistBootstrapConfig();
    }
    return true;
  });

  handle(IPC_CHANNELS.search, (_event, raw) => {
    const r = asRecord(raw['opts'] ?? raw, '检索参数');
    const opts: SearchPapersOptions = {
      query: optString(r['query'], '关键词', 500) ?? '',
      scope: optEnum(r['scope'], ['title-author-year', 'all-fields', 'fulltext', 'notes', 'tags'] as const, '检索范围'),
      smartView: optEnum(r['smartView'], ['all', 'starred', 'unread', 'recent', 'trash', 'unfiled'] as const, '智能视图'),
      collectionId: r['collectionId'] === null ? null : optId(r['collectionId'], '文件夹 ID'),
      includeSubcollections: optBool(r['includeSubcollections']),
      tagIds: optStringArray(r['tagIds'], '标签 ID', 200, 128),
      tagMode: optEnum(r['tagMode'], ['and', 'or'] as const, '标签模式'),
      yearFrom: optInt(r['yearFrom'], '起始年份', 1000, 3000),
      yearTo: optInt(r['yearTo'], '结束年份', 1000, 3000),
      itemType: optEnum(r['itemType'], ['preprint', 'journal', 'conference', 'book', 'thesis', 'report', 'misc'] as const, '文献类型'),
      readState: optEnum(r['readState'], ['unread', 'reading', 'read'] as const, '阅读状态'),
      hasPdf: optBool(r['hasPdf']),
      sortBy: optEnum(r['sortBy'], ['title', 'author', 'year', 'dateAdded', 'dateModified', 'lastRead', 'relevance'] as const, '排序字段'),
      sortDir: optEnum(r['sortDir'], ['asc', 'desc'] as const, '排序方向'),
      limit: Math.min(optInt(r['limit'], 'limit', 1, 1000) ?? 200, 1000),
      offset: optInt(r['offset'], 'offset', 0, 10_000_000) ?? 0,
    };
    return store.searchPapers(opts);
  });

  handle(IPC_CHANNELS.getPaper, (_event, raw) => {
    const id = reqId(raw['id'], '文献 ID');
    return store.getPaper(id);
  });

  handle(IPC_CHANNELS.listPapersByIds, (_event, raw) => {
    const ids = reqStringArray(raw['ids'], '文献 ID 列表', 5000, 128);
    return store.listPapersByIds(ids);
  });

  handle(IPC_CHANNELS.createPaper, (_event, raw) => {
    const input = sanitizeMetadataInput(raw['input']);
    return store.createPaper({
      ...input,
      digest: optString(raw['digest'], 'digest', 128),
      collectionIds: optStringArray(raw['collectionIds'], '文件夹', 200, 128) ?? [],
      tags: optStringArray(raw['tags'], '标签', 100, 100) ?? [],
      starred: Boolean(raw['starred']),
      sourceWindowId: eventSenderId(raw),
    });
  });

  handle(IPC_CHANNELS.updatePaper, (event, raw) => {
    const id = reqId(raw['id'], '文献 ID');
    const patch = { ...sanitizeMetadataInput(raw['patch']) } as PaperUpdateInput;
    const pr = optRecord(raw['patch']);
    if (pr['starred'] !== undefined) patch.starred = Boolean(pr['starred']);
    if (pr['readState'] !== undefined) patch.readState = optEnum(pr['readState'], ['unread', 'reading', 'read'] as const, '阅读状态');
    if (pr['rating'] !== undefined) patch.rating = pr['rating'] === null ? null : optInt(pr['rating'], '评分', 0, 5);
    return store.updatePaper(id, {
      ...patch,
      expectedVersion: optInt(raw['expectedVersion'], '版本号', 0, 100000000),
      sourceWindowId: event.sender.id,
    });
  });

  handle(IPC_CHANNELS.softDelete, (event, raw) => {
    const ids = reqStringArray(raw['ids'], '文献 ID 列表', 5000, 128);
    return store.softDeletePapers(ids, { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.restoreTrash, (event, raw) => {
    const ids = reqStringArray(raw['ids'], '文献 ID 列表', 5000, 128);
    return store.restoreFromTrash(ids, { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.permanentDelete, (event, raw) => {
    const ids = reqStringArray(raw['ids'], '文献 ID 列表', 5000, 128);
    return store.permanentlyDeletePapers(ids, {
      confirmed: raw['confirmed'] === true,
      sourceWindowId: event.sender.id,
    });
  });

  handle(IPC_CHANNELS.undo, (event, raw) => {
    const batchId = optString(raw['batchId'], 'batchId', 128);
    return batchId
      ? store.undoBatch(batchId, { sourceWindowId: event.sender.id })
      : store.undoLastBatch({ sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.undoState, () => ({ canUndo: store.canUndo(), summary: store.getUndoSummary() }));
  handle(IPC_CHANNELS.stats, () => store.stats());
  handle(IPC_CHANNELS.resolvePaperId, (_event, raw) => store.resolveActivePaperId(reqId(raw['id'], '文献 ID')));

  handle(IPC_CHANNELS.importPaths, (event, raw) => {
    const paths = reqStringArray(raw['paths'], 'PDF 路径', 2000, 2000);
    return importPdfFiles(paths, readImportOptions(raw), event.sender.id);
  });

  handle(IPC_CHANNELS.importDialog, async (event, raw) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win!, {
      title: '导入 PDF 文献',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { imported: [], already: 0, restored: 0, errors: [] } satisfies ImportSummary;
    }
    return importPdfFiles(res.filePaths, readImportOptions(raw), event.sender.id);
  });

  handle(IPC_CHANNELS.importFolderDialog, async (event, raw) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win!, {
      title: '选择包含 PDF 的文件夹',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) {
      return { imported: [], already: 0, restored: 0, errors: [] } satisfies ImportSummary;
    }
    const paths = collectPdfFilesInDir(res.filePaths[0], 6, 1000);
    return importPdfFiles(paths, readImportOptions(raw), event.sender.id);
  });

  handle(IPC_CHANNELS.importText, (event, raw) => {
    const text = rawString(raw['text'], '导入文本', 20_000_000);
    const format = optEnum(raw['format'], ['bibtex', 'ris', 'csl-json'] as const, '格式') ?? 'bibtex';
    const items = parseBibliographicText(text, format);
    return importBibliographicItems(items, readImportOptions(raw), event.sender.id);
  });

  handle(IPC_CHANNELS.importTextDialog, async (event, raw) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win!, {
      title: '导入题录文件',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '题录文件 (BibTeX / RIS / CSL JSON)', extensions: ['bib', 'ris', 'json', 'txt'] }],
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { created: [], duplicates: 0, total: 0, cancelled: true };
    }
    const allCreated = [] as Awaited<ReturnType<typeof importBibliographicItems>>['created'];
    let duplicates = 0;
    let total = 0;
    for (const file of res.filePaths.slice(0, 50)) {
      const text = readFileSync(file, 'utf8');
      const ext = file.toLowerCase().split('.').pop();
      const fmt = ext === 'ris' ? 'ris' : ext === 'json' ? 'csl-json' : 'bibtex';
      const summary = await importBibliographicItems(parseBibliographicText(text, fmt), readImportOptions(raw), event.sender.id);
      allCreated.push(...summary.created);
      duplicates += summary.duplicates;
      total += summary.total;
    }
    return { created: allCreated, duplicates, total, cancelled: false };
  });

  handle(IPC_CHANNELS.importCandidate, async (event, raw) => {
    const c = raw['candidate'] as MetadataCandidate;
    if (!c || typeof c !== 'object' || !c.item || typeof c.item.title !== 'string') {
      throw new LibraryError('VALIDATION', '元数据候选格式无效。');
    }
    const opts = readImportOptions(raw);
    const downloadPdf = raw['downloadPdf'] === true;
    if (downloadPdf) {
      try {
        const dl = await acquireOpenAccessPdf({
          title: c.item.title,
          doi: c.item.doi,
          arxivId: c.item.arxivId,
          year: c.item.year,
          firstAuthor: c.item.authors[0] ?? null,
          openAccessPdfUrl: c.openAccessPdfUrl,
        });
        const res = await store.importPdf({
          bytes: dl.bytes,
          fileName: safeExportFileName(c.item.title, 'pdf'),
          mode: opts.mode ?? bootstrapConfig.importMode,
          collectionIds: opts.collectionIds ?? [],
          tags: opts.tags ?? [],
          metadata: biblioToMetadataInput(c.item),
          sourceWindowId: event.sender.id,
        });
        return { paper: res.paper, pdfDownloaded: true, pdfError: null };
      } catch (err) {
        const paper = store.createPaper({
          ...biblioToMetadataInput(c.item),
          collectionIds: opts.collectionIds ?? [],
          tags: opts.tags ?? [],
          sourceWindowId: event.sender.id,
        });
        return { paper, pdfDownloaded: false, pdfError: err instanceof Error ? err.message : 'PDF 下载失败' };
      }
    }
    const paper = store.createPaper({
      ...biblioToMetadataInput(c.item),
      collectionIds: opts.collectionIds ?? [],
      tags: opts.tags ?? [],
      sourceWindowId: event.sender.id,
    });
    return { paper, pdfDownloaded: false, pdfError: null };
  });

  handle(IPC_CHANNELS.exportFormats, (_event, raw) => {
    const paperIds = reqStringArray(raw['paperIds'], '文献 ID 列表', 5000, 128);
    const format = optEnum(raw['format'], ['bibtex', 'ris', 'csl-json'] as const, '导出格式') ?? 'bibtex';
    const items = fullBiblioItems(paperIds);
    if (items.length === 0) throw new LibraryError('VALIDATION', '没有可导出的有效文献。');
    const content = format === 'bibtex' ? serializeBibtex(items) : format === 'ris' ? serializeRis(items) : serializeCslJson(items);
    const suggestedName = items.length === 1
      ? safeExportFileName(items[0].citekey || items[0].title, format === 'bibtex' ? 'bib' : format === 'ris' ? 'ris' : 'json')
      : `Gather-export-${items.length}.${format === 'bibtex' ? 'bib' : format === 'ris' ? 'ris' : 'json'}`;
    return { content, suggestedName };
  });

  handle(IPC_CHANNELS.saveTextFile, async (event, raw) => {
    const content = rawString(raw['content'], '文件内容', 50_000_000);
    const defaultName = safeExportFileName(basename(String(raw['defaultName'] ?? 'export.txt'), String(raw['defaultName'] ?? '').split('.').pop()), 'txt');
    const win = BrowserWindow.fromWebContents(event.sender);
    const filters = Array.isArray(raw['filters']) && raw['filters'].length
      ? raw['filters'] as Array<{ name: string; extensions: string[] }>
      : [{ name: '所有文件', extensions: ['*'] }];
    const res = await dialog.showSaveDialog(win!, {
      defaultPath: join(app.getPath('documents'), defaultName),
      filters,
    });
    if (res.canceled || !res.filePath) return { saved: false };
    mkdirSync(dirname(res.filePath), { recursive: true });
    await replaceFileAtomically(res.filePath, content);
    return { saved: true, path: res.filePath };
  });

  handle(IPC_CHANNELS.saveParsedStructure, (_event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    return store.saveParsedStructure(paperId, {
      pageTexts: Array.isArray(raw['pageTexts']) ? raw['pageTexts'].filter((s): s is string => typeof s === 'string').slice(0, 5000) : undefined,
      pageCount: optInt(raw['pageCount'], '页数', 0, 100000),
      metadata: raw['metadata'] ? sanitizeMetadataInput(raw['metadata']) : undefined,
      parserRevision: optString(raw['parserRevision'], 'parserRevision', 64),
      pageCountOnly: optBool(raw['pageCountOnly']),
    });
  });

  handle(IPC_CHANNELS.pdfSource, (_event, raw) => resolvePdfSource(reqId(raw['paperId'], '文献 ID'), false));
  handle(IPC_CHANNELS.pdfRepair, (_event, raw) => resolvePdfSource(reqId(raw['paperId'], '文献 ID'), true));

  handle(IPC_CHANNELS.pdfLoadStructure, (_event, raw) => {
    const digest = reqString(raw['digest'], 'digest', 64).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(digest)) return null;
    const file = join(userDataDir, 'parse-cache', `${digest}.json`);
    if (!existsSync(file)) return null;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as ParsedStructureCache;
      if (!data || data.parserRevision !== PARSER_REVISION || !Array.isArray(data.outline)) return null;
      return data;
    } catch {
      return null;
    }
  });

  handle(IPC_CHANNELS.pdfSaveStructure, (_event, raw) => {
    const digest = reqString(raw['digest'], 'digest', 64).toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new LibraryError('VALIDATION', 'digest 无效。');
    const s = asRecord(raw['structure'], '解析结构');
    const compact: ParsedStructureCache = {
      parserRevision: PARSER_REVISION,
      sourceSize: optInt(raw['sourceSize'], 'sourceSize', 0, 1_000_000_000) ?? null,
      titleGuess: optString(s['titleGuess'], 'titleGuess', 1000) ?? null,
      authorsGuess: optStringArray(s['authorsGuess'], 'authorsGuess', 80, 200) ?? [],
      abstract: optString(s['abstract'], 'abstract', 30000) ?? null,
      keywords: optStringArray(s['keywords'], 'keywords', 50, 150) ?? [],
      outline: (Array.isArray(s['outline']) ? s['outline'] : []).slice(0, 2000).map(o => {
        const or = optRecord(o);
        return {
          title: String(or['title'] ?? '').slice(0, 500),
          page: Math.max(0, Number(or['page']) || 0),
          level: Math.min(6, Math.max(1, Number(or['level']) || 1)),
          label: String(or['label'] ?? '').slice(0, 60),
        };
      }),
      references: (Array.isArray(s['references']) ? s['references'] : []).slice(0, 2000).map(r => {
        const rr = optRecord(r);
        return {
          index: Number(rr['index']) || 0,
          raw: String(rr['raw'] ?? '').slice(0, 2000),
          doi: rr['doi'] ? String(rr['doi']).slice(0, 200) : null,
          arxiv: rr['arxiv'] ? String(rr['arxiv']).slice(0, 100) : null,
          year: rr['year'] ? Number(rr['year']) || null : null,
          title: rr['title'] ? String(rr['title']).slice(0, 500) : null,
        };
      }),
      captions: (Array.isArray(s['captions']) ? s['captions'] : []).slice(0, 1000).filter(x => x && typeof x === 'object') as ParsedStructureCache['captions'],
      sections: (Array.isArray(s['sections']) ? s['sections'] : []).slice(0, 1000).map(x => ({
        ...(x as Record<string, unknown>),
        text: String((x as { text?: unknown }).text ?? '').slice(0, 20000),
      })) as unknown as ParsedStructureCache['sections'],
      keySentences: (Array.isArray(s['keySentences']) ? s['keySentences'] : []).slice(0, 500).filter(x => x && typeof x === 'object') as ParsedStructureCache['keySentences'],
      bodyFontSize: Number(s['bodyFontSize']) || 10,
    };
    const dir = join(userDataDir, 'parse-cache');
    mkdirSync(dir, { recursive: true });
    replaceFileAtomicallySync(join(dir, `${digest}.json`), JSON.stringify(compact));
  });

  handle(IPC_CHANNELS.annList, (_event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    return store.listAnnotations(paperId);
  });

  handle(IPC_CHANNELS.annCreate, (event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const input = asRecord(raw['input'], '批注数据');
    return store.createAnnotation(paperId, {
      id: optString(input['id'], '批注 ID', 128),
      pageIndex: Math.max(0, Number(input['pageIndex']) || 0),
      kind: optEnum(input['kind'], ['highlight', 'underline', 'strikethrough', 'note', 'area'] as const, '批注类型') ?? 'highlight',
      color: reqString(input['color'], '颜色', 32),
      rects: sanitizeRects(input['rects']),
      positions: input['positions'] && typeof input['positions'] === 'object' && !Array.isArray(input['positions']) ? input['positions'] as Record<string, unknown> : null,
      text: typeof input['text'] === 'string' ? input['text'].slice(0, 20000) : '',
      note: typeof input['note'] === 'string' ? input['note'].slice(0, 20000) : '',
      tags: optStringArray(input['tags'], '批注标签', 30, 80) ?? [],
      origin: optEnum(input['origin'], ['user', 'import', 'pdf', 'ai'] as const, '来源') ?? 'user',
    }, { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.annUpdate, (event, raw) => {
    const id = reqId(raw['id'], '批注 ID');
    const pr = optRecord(raw['patch']);
    const patch: Record<string, unknown> = {};
    if (pr['color'] !== undefined) patch['color'] = reqString(pr['color'], '颜色', 32);
    if (pr['note'] !== undefined) patch['note'] = rawString(pr['note'], '评论', 20000);
    if (pr['text'] !== undefined) patch['text'] = rawString(pr['text'], '文本', 20000);
    if (pr['tags'] !== undefined) patch['tags'] = optStringArray(pr['tags'], '批注标签', 30, 80) ?? [];
    if (pr['rects'] !== undefined) patch['rects'] = sanitizeRects(pr['rects']);
    if (pr['positions'] !== undefined) patch['positions'] = pr['positions'];
    return store.updateAnnotation(id, {
      ...(patch as Parameters<typeof store.updateAnnotation>[1]),
      expectedVersion: optInt(raw['expectedVersion'], '版本号', 0, 100000000),
      sourceWindowId: event.sender.id,
    });
  });

  handle(IPC_CHANNELS.annDelete, (event, raw) => {
    const ids = reqStringArray(raw['ids'], '批注 ID 列表', 5000, 128);
    return store.deleteAnnotations(ids, { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.annRestore, (event, raw) => {
    const ids = reqStringArray(raw['ids'], '批注 ID 列表', 5000, 128);
    return store.restoreAnnotations(ids, { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.annDeepLinkTarget, (_event, raw) => {
    const annotationId = reqId(raw['annotationId'], '批注 ID');
    return store.getDeepLinkTarget(annotationId, optId(raw['requestedPaperId'], '文献 ID') ?? null);
  });

  handle(IPC_CHANNELS.noteRead, (_event, raw) => {
    const res = readPaperNote(store, currentLibraryRoot, reqId(raw['paperId'], '文献 ID'));
    noteVersionsSeen.set(res.paperId, res.noteVersion);
    return res;
  });

  handle(IPC_CHANNELS.noteWrite, (_event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const content = rawString(raw['content'], '笔记内容', 10_000_000);
    const res = writePaperNote(store, currentLibraryRoot, paperId, {
      content,
      expectedNoteVersion: optInt(raw['expectedNoteVersion'], '笔记版本号', 0, 100000000),
    });
    noteVersionsSeen.set(res.paperId, res.noteVersion);
    return res;
  });

  handle(IPC_CHANNELS.noteExportMarkdown, async (event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const content = rawString(raw['content'], '笔记内容', 10_000_000);
    const paper = store.getPaper(paperId);
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showSaveDialog(win!, {
      defaultPath: join(app.getPath('documents'), safeExportFileName(paper?.title ?? '笔记', 'md')),
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return { saved: false };
    mkdirSync(dirname(res.filePath), { recursive: true });
    await replaceFileAtomically(res.filePath, content);
    return { saved: true, path: res.filePath };
  });

  handle(IPC_CHANNELS.noteReveal, (_event, raw) => {
    const paperId = store.resolveActivePaperId(reqId(raw['paperId'], '文献 ID')) ?? reqId(raw['paperId'], '文献 ID');
    const path = noteAbsPath(currentLibraryRoot, paperId);
    if (existsSync(path)) shell.showItemInFolder(path);
    else {
      const dir = join(currentLibraryRoot, 'notes');
      mkdirSync(dir, { recursive: true });
      void shell.openPath(dir);
    }
  });

  handle(IPC_CHANNELS.readingGet, (_event, raw) => store.getReadingState(reqId(raw['paperId'], '文献 ID')));
  handle(IPC_CHANNELS.readingSave, (_event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const s = optRecord(raw['state']);
    return store.saveReadingState(paperId, {
      pageIndex: optInt(s['pageIndex'], '页码', 0, 100000),
      offsetRatio: s['offsetRatio'] === undefined ? undefined : Math.max(0, Math.min(1, Number(s['offsetRatio']) || 0)),
      zoom: s['zoom'] === undefined ? undefined : Math.max(0.25, Math.min(5, Number(s['zoom']) || 1)),
      layout: optEnum(s['layout'], ['continuous', 'single', 'two-page'] as const, '阅读布局'),
      scrollTop: s['scrollTop'] === undefined ? undefined : Math.max(0, Number(s['scrollTop']) || 0),
    });
  });

  handle(IPC_CHANNELS.listCollections, (_event, raw) => store.listCollections(raw['withCounts'] === true));
  handle(IPC_CHANNELS.createCollection, (event, raw) => {
    const name = reqString(raw['name'], '文件夹名称', 200);
    return store.createCollection({
      name,
      parentId: raw['parentId'] === undefined || raw['parentId'] === null ? '' : String(raw['parentId']),
      color: raw['color'] === undefined || raw['color'] === null ? null : String(raw['color']),
      sourceWindowId: event.sender.id,
    });
  });
  handle(IPC_CHANNELS.updateCollection, (event, raw) => {
    const id = reqId(raw['id'], '文件夹 ID');
    const p = optRecord(raw['patch']);
    return store.updateCollection(id, {
      name: p['name'] !== undefined ? reqString(p['name'], '名称', 200) : undefined,
      parentId: p['parentId'] !== undefined ? String(p['parentId']) : undefined,
      color: p['color'] !== undefined ? (p['color'] === null ? null : String(p['color'])) : undefined,
      sortIndex: optInt(p['sortIndex'], '排序', -1000000, 1000000),
      expectedVersion: optInt(p['expectedVersion'], '版本号', 0, 100000000),
      sourceWindowId: event.sender.id,
    });
  });
  handle(IPC_CHANNELS.deleteCollection, (event, raw) => {
    store.deleteCollection(reqId(raw['id'], '文件夹 ID'), { sourceWindowId: event.sender.id });
  });
  handle(IPC_CHANNELS.addToCollections, (event, raw) => {
    const paperIds = reqStringArray(raw['paperIds'], '文献 ID', 5000, 128);
    const collectionIds = reqStringArray(raw['collectionIds'], '文件夹 ID', 200, 128);
    return store.addPapersToCollections(paperIds, collectionIds, { sourceWindowId: event.sender.id });
  });
  handle(IPC_CHANNELS.removeFromCollections, (event, raw) => {
    const paperIds = reqStringArray(raw['paperIds'], '文献 ID', 5000, 128);
    const collectionIds = reqStringArray(raw['collectionIds'], '文件夹 ID', 200, 128);
    return store.removePapersFromCollections(paperIds, collectionIds, { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.listTags, () => store.listTags());
  handle(IPC_CHANNELS.tagSelector, (_event, raw) => {
    const f = optRecord(raw['filter']);
    const filter: TagSelectorFilter = {
      collectionId: f['collectionId'] === null ? null : optString(f['collectionId'], 'collectionId', 128) ?? null,
      includeSubcollections: optBool(f['includeSubcollections']),
      smartView: optEnum(f['smartView'], ['all', 'starred', 'unread', 'recent', 'trash', 'unfiled'] as const, '智能视图'),
      query: optString(f['query'], 'query', 500),
      scope: optEnum(f['scope'], ['title-author-year', 'all-fields', 'fulltext', 'notes', 'tags'] as const, '检索范围'),
    };
    return store.listTagSelector(filter);
  });
  handle(IPC_CHANNELS.addTags, (event, raw) => {
    const paperIds = reqStringArray(raw['paperIds'], '文献 ID', 5000, 128);
    const tagNames = reqStringArray(raw['tagNames'], '标签名', 100, 100);
    return store.addTagsToPapers(paperIds, tagNames, { sourceWindowId: event.sender.id });
  });
  handle(IPC_CHANNELS.removeTags, (event, raw) => {
    const paperIds = reqStringArray(raw['paperIds'], '文献 ID', 5000, 128);
    const tagIds = reqStringArray(raw['tagIds'], '标签 ID', 500, 128);
    return store.removeTagsFromPapers(paperIds, tagIds, { sourceWindowId: event.sender.id });
  });
  handle(IPC_CHANNELS.setTagColor, (event, raw) => {
    const tagId = reqId(raw['tagId'], '标签 ID');
    const color = raw['color'] === null || raw['color'] === undefined || raw['color'] === '' ? null : String(raw['color']);
    return store.setTagColor(tagId, color, { sourceWindowId: event.sender.id });
  });
  handle(IPC_CHANNELS.renameTag, (event, raw) => {
    const tagId = reqId(raw['tagId'], '标签 ID');
    return store.renameTag(tagId, reqString(raw['name'], '标签名称', 100), { sourceWindowId: event.sender.id });
  });
  handle(IPC_CHANNELS.deleteTag, (event, raw) => {
    store.deleteTag(reqId(raw['tagId'], '标签 ID'), { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.findDuplicates, () => store.findDuplicates());
  handle(IPC_CHANNELS.mergePapers, (event, raw) => {
    const targetId = reqId(raw['targetId'], '目标文献 ID');
    const sourceIds = reqStringArray(raw['sourceIds'], '源文献 ID 列表', 500, 128);
    return store.mergePapers(targetId, sourceIds, { sourceWindowId: event.sender.id });
  });

  handle(IPC_CHANNELS.citePreview, (_event, raw) => {
    const paperIds = reqStringArray(raw['paperIds'], '文献 ID 列表', 2000, 128);
    const style = (optEnum(raw['style'], [...LEGAL_STYLE_IDS] as string[], '引用样式') ?? 'gbt7714') as CitationStyleId;
    const valid = CITATION_STYLE_OPTIONS.some(o => o.id === style);
    if (!valid) throw new LibraryError('VALIDATION', '不支持的引用样式。');
    return formatBibliography(fullBiblioItems(paperIds), style);
  });

  handle(IPC_CHANNELS.citeCopy, (_event, raw) => {
    const opts: CitationCopyOptions = {
      paperIds: reqStringArray(raw['paperIds'], '文献 ID 列表', 2000, 128),
      style: raw['style'] ? optEnum(raw['style'], [...LEGAL_STYLE_IDS] as string[], '引用样式') as CitationStyleId : undefined,
      inText: raw['inText'] === true,
      narrative: raw['narrative'] === true,
    };
    const style = opts.style ?? store.getSetting<{ citationStyle?: CitationStyleId }>('uiPreferences')?.citationStyle ?? store.getSetting<CitationStyleId>('citationStyle') ?? 'gbt7714';
    const bib = fullBiblioItems(opts.paperIds);
    if (bib.length === 0) throw new LibraryError('VALIDATION', '未选择文献。');
    let text = '';
    let html = '';
    if (opts.inText) {
      if (style === 'gbt7714' || style === 'ieee') {
        text = formatInTextCitation(bib[0], style, { numbers: bib.map((_, i) => i + 1) });
        html = escapeHtmlSimple(text);
      } else if (opts.narrative) {
        const parts = bib.map(b => formatInTextCitation(b, style, { narrative: true }));
        text = parts.join('; ');
        html = parts.map(escapeHtmlSimple).join('; ');
      } else {
        const parts = bib.map(b => formatInTextCitation(b, style, { narrative: false }).replace(/^\(|\)$/g, ''));
        text = `(${parts.join('; ')})`;
        html = `(${parts.map(escapeHtmlSimple).join('; ')})`;
      }
    } else {
      const entries = bib.map((b, i) => formatCitationForClipboard(b, style, i + 1));
      text = entries.map(e => e.text).join('\n');
      html = entries.map(e => `<div>${e.html}</div>`).join('');
    }
    clipboard.write({ text, html });
    return { text };
  });

  handle(IPC_CHANNELS.metaLookup, async (_event, raw) => {
    const query = reqString(raw['query'], '检索词', 600);
    const type = optEnum(raw['type'], ['auto', 'doi', 'arxiv', 'title'] as const, '检索类型') ?? 'auto';
    const key = type === 'auto'
      ? (normalizeDoi(query) ? `doi:${normalizeDoi(query)}` : `lookup:${normalizeTitleKey(query)}`)
      : `${type}:${type === 'title' ? normalizeTitleKey(query) : query.trim().toLowerCase()}`;
    const res = await lookupMetadataCached(store, key, () => lookupCandidatesForQuery(query, type));
    return { candidates: res.candidates, fromCache: res.fromCache, stale: res.stale };
  });

  handle(IPC_CHANNELS.metaLookupForPaper, async (_event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const paper = store.getPaper(paperId);
    if (!paper) throw new LibraryError('NOT_FOUND', '文献不存在。');
    const key = `paper:${paper.doi || paper.arxivId || normalizeTitleKey(paper.title)}`;
    const res = await lookupMetadataCached(store, key, () => {
      if (paper.doi) return lookupMetadataByDoi(paper.doi);
      if (paper.arxivId) return lookupMetadataByArxiv(paper.arxivId);
      return searchMetadataForPaper({ title: paper.title, firstAuthor: paper.authors[0] ?? null, year: paper.year, allowMedium: false });
    });
    return { candidates: res.candidates, fromCache: res.fromCache, stale: res.stale };
  });

  handle(IPC_CHANNELS.metaApplyCandidate, async (event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const c = raw['candidate'] as MetadataCandidate;
    if (!c || !c.item) throw new LibraryError('VALIDATION', '候选数据无效。');
    let paper = store.getPaper(paperId);
    if (!paper) throw new LibraryError('NOT_FOUND', '文献不存在。');
    const merged = mergeMetadataIntoPaper(biblioFromPaper(paper), c.item, { metadataManual: false });
    const chosen = sanitizeMetadataInput({
      ...(merged as unknown as Record<string, unknown>),
      title: c.item.title || paper.title,
      authors: c.item.authors.length ? c.item.authors : paper.authors,
      year: c.item.year ?? paper.year,
      venue: c.item.venue || paper.venue,
      doi: c.item.doi || paper.doi,
      arxivId: c.item.arxivId || paper.arxivId,
      url: c.item.url || paper.url,
      abstract: c.item.abstract || paper.abstract,
      keywords: c.item.keywords?.length ? c.item.keywords : paper.keywords,
      itemType: c.item.itemType || paper.itemType,
    });
    paper = store.updatePaper(paperId, {
      ...chosen,
      expectedVersion: optInt(raw['expectedVersion'], '版本号', 0, 100000000),
      sourceWindowId: event.sender.id,
    });
    if (raw['downloadPdf'] === true && !paper.digest && c.openAccessPdfUrl) {
      paper = await downloadAndAttachPdf(paper.id, c.openAccessPdfUrl, event.sender.id, event.sender);
    }
    return paper;
  });

  handle(IPC_CHANNELS.metaDownloadPdf, async (event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const paper = store.getPaper(paperId);
    if (!paper) throw new LibraryError('NOT_FOUND', '文献不存在。');
    if (paper.storage !== 'none' && paper.filePath && existsSync(absPathForPaper(paper) ?? '')) {
      throw new LibraryError('VALIDATION', '这篇文献已经有 PDF 了。');
    }
    const url = optString(raw['url'], 'PDF URL', 2000);
    return downloadAndAttachPdf(paper.id, url, event.sender.id, event.sender);
  });

  handle(IPC_CHANNELS.metaAttachPdfDialog, async (event, raw) => {
    const paperId = reqId(raw['paperId'], '文献 ID');
    const paper = store.getPaper(paperId);
    if (!paper) throw new LibraryError('NOT_FOUND', '文献不存在。');
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win!, {
      title: `为《${paper.title.slice(0, 40)}》选择 PDF`,
      properties: ['openFile'],
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { paper: null, canceled: true };
    const attached = store.attachPdfToPaper(paper.id, {
      sourcePath: res.filePaths[0],
      mode: bootstrapConfig.importMode,
      sourceWindowId: event.sender.id,
    });
    return { paper: attached, canceled: false };
  });

  handle(IPC_CHANNELS.trTranslate, async (event, raw) => {
    const text = rawString(raw['text'], '待翻译文本', 200_000).trim();
    if (!text) throw new ServiceError('INVALID_INPUT', '待翻译文本为空。');
    const settings = getTranslateSettings();
    const engine = optEnum(raw['engine'], ['auto', 'edge', 'mymemory', 'openai'] as const, '翻译引擎') ?? settings.engine;
    const targetLang = optString(raw['targetLang'], '目标语言', 32) ?? settings.targetLang;
    const sourceLang = optString(raw['sourceLang'], '源语言', 32) ?? settings.sourceLang;
    let customModel: { baseUrl: string; model: string; apiKey?: string } | undefined;
    if (engine === 'openai') {
      const llm = getLlmSettings();
      const apiKey = loadEncryptedApiKey(llm.profileId, secretCrypto, store) ?? undefined;
      customModel = {
        baseUrl: settings.customBaseUrl || llm.baseUrl,
        model: settings.customModel || llm.model,
        apiKey,
      };
    }
    const requestId = optString(raw['requestId'], 'requestId', 100) ?? `tr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    translateAborts.set(requestId, { controller, ownerId: event.sender.id });
    try {
      return await translateText(text, {
        engine,
        targetLang,
        sourceLang,
        terms: settings.glossary,
        keepOriginalTerms: settings.keepOriginalTerms,
        customModel,
        cache: store,
        signal: controller.signal,
        skipTargetLanguage: optBool(raw['skipTargetLanguage']),
      });
    } finally {
      translateAborts.delete(requestId);
    }
  });

  handle(IPC_CHANNELS.trCancel, (event, raw) => {
    const requestId = reqString(raw['requestId'], 'requestId', 100);
    const entry = translateAborts.get(requestId);
    if (!entry || entry.ownerId !== event.sender.id) return false;
    entry.controller.abort();
    return true;
  });

  handle(IPC_CHANNELS.trBlocks, (event, raw) => {
    const requestId = reqString(raw['requestId'], 'requestId', 120);
    if (!/^[A-Za-z0-9:_-]{1,120}$/.test(requestId)) throw new ServiceError('INVALID_INPUT', 'requestId 不合法。');
    const arr = raw['blocks'];
    if (!Array.isArray(arr) || arr.length === 0 || arr.length > 120) {
      throw new ServiceError('INVALID_INPUT', '翻译块列表为空或超出单次限制（120 块）。');
    }
    const blocks: TranslateBlockRequestItem[] = [];
    let totalChars = 0;
    for (const item of arr) {
      const rec = optRecord(item);
      const key = reqString(rec['key'], '块标识', 64);
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) throw new ServiceError('INVALID_INPUT', '块标识不合法。');
      const text = rawString(rec['text'], '块文本', 8000);
      totalChars += text.length;
      blocks.push({ key, text });
    }
    if (totalChars > 400_000) throw new ServiceError('INVALID_INPUT', '单次翻译文本总量超出限制。');
    const settings = getTranslateSettings();
    const engine = optEnum(raw['engine'], ['auto', 'edge', 'mymemory', 'openai'] as const, '翻译引擎') ?? settings.engine;
    const targetLang = optString(raw['targetLang'], '目标语言', 32) ?? settings.targetLang;
    let customModel: { baseUrl: string; model: string; apiKey?: string } | undefined;
    if (engine === 'openai') {
      const llm = getLlmSettings();
      const apiKey = loadEncryptedApiKey(llm.profileId, secretCrypto, store) ?? undefined;
      customModel = {
        baseUrl: settings.customBaseUrl || llm.baseUrl,
        model: settings.customModel || llm.model,
        apiKey,
      };
    }
    blockTranslateAborts.get(requestId)?.controller.abort();
    const controller = new AbortController();
    blockTranslateAborts.set(requestId, { controller, ownerId: event.sender.id });
    const stopIfGone = (): void => {
      if (event.sender.isDestroyed() && !controller.signal.aborted) controller.abort();
    };
    void (async () => {
      try {
        const { results, failed } = await translateBlocksBatch(blocks, {
          engine,
          targetLang,
          sourceLang: settings.sourceLang,
          terms: settings.glossary,
          keepOriginalTerms: settings.keepOriginalTerms,
          customModel,
          cache: store,
          signal: controller.signal,
          concurrency: 2,
          skipTargetLanguage: true,
          onBlockResult: r => {
            stopIfGone();
            if (event.sender.isDestroyed()) return;
            event.sender.send(IPC_CHANNELS.trBlocksDelta, { requestId, key: r.key, text: r.text, engine: r.engine } satisfies TranslateBlockDelta);
          },
          onBlockError: (key, message) => {
            stopIfGone();
            if (event.sender.isDestroyed()) return;
            event.sender.send(IPC_CHANNELS.trBlocksDelta, { requestId, key, error: message } satisfies TranslateBlockDelta);
          },
        });
        if (!event.sender.isDestroyed()) {
          event.sender.send(IPC_CHANNELS.trBlocksDone, { requestId, ok: results.length, failed: failed.length, aborted: controller.signal.aborted || undefined } satisfies TranslateBlockDone);
        }
      } catch {
        if (!event.sender.isDestroyed()) {
          event.sender.send(IPC_CHANNELS.trBlocksDone, { requestId, ok: 0, failed: blocks.length } satisfies TranslateBlockDone);
        }
      } finally {
        blockTranslateAborts.delete(requestId);
      }
    })();
    return { accepted: blocks.length };
  });

  handle(IPC_CHANNELS.trBlocksCancel, (event, raw) => {
    const requestId = reqString(raw['requestId'], 'requestId', 120);
    const entry = blockTranslateAborts.get(requestId);
    if (!entry || entry.ownerId !== event.sender.id) return false;
    entry.controller.abort();
    return true;
  });

  handle(IPC_CHANNELS.aiConfig, () => buildAiConfigInfo());

  handle(IPC_CHANNELS.aiSaveConfig, (_event, raw) => {
    const profileId = reqString(raw['profileId'], '配置 ID', 60).replace(/[^a-zA-Z0-9_-]/g, '_');
    const baseUrl = reqString(raw['baseUrl'], '接口地址', 500);
    const model = reqString(raw['model'], '模型名称', 200);
    store.setSetting('llmSettings', { profileId, baseUrl, model } satisfies LlmSettingsPublic);
    if (raw['clearKey'] === true) {
      saveEncryptedApiKey(profileId, '', secretCrypto, store);
    }
    if (raw['apiKey'] !== undefined) {
      if (typeof raw['apiKey'] !== 'string' || raw['apiKey'].length > 500) throw new ServiceError('INVALID_INPUT', 'API Key 格式无效。');
      saveEncryptedApiKey(profileId, raw['apiKey'], secretCrypto, store);
    }
    broadcast(IPC_CHANNELS.settingsChanged, { keys: ['llmSettings'], sourceWindowId: -1 });
    return buildAiConfigInfo();
  });

  handle(IPC_CHANNELS.aiTestConnection, async (_event, raw) => {
    const saved = getLlmSettings();
    const profileId = optString(raw['profileId'], 'profileId', 60) ?? saved.profileId;
    const baseUrl = optString(raw['baseUrl'], 'baseUrl', 500) ?? saved.baseUrl;
    const model = optString(raw['model'], 'model', 200) ?? saved.model;
    const apiKey = raw['apiKey'] !== undefined && typeof raw['apiKey'] === 'string' && raw['apiKey'].trim()
      ? raw['apiKey']
      : loadEncryptedApiKey(profileId, secretCrypto, store);
    return testLlmConnection({
      baseUrl,
      model,
      apiKey,
      messages: [{ role: 'user', content: 'Reply OK' }],
      allowLocalEndpoint: true,
    });
  });

  handle(IPC_CHANNELS.aiLocalOverview, (_event, raw) => {
    return buildLocalPaperOverview({
      title: reqString(raw['title'], '标题', 1000),
      abstract: optString(raw['abstract'], '摘要', 30000) ?? null,
      keywords: optStringArray(raw['keywords'], '关键词', 50, 100) ?? [],
      sections: Array.isArray(raw['sections']) ? raw['sections'] as never[] : [],
      keySentences: Array.isArray(raw['keySentences']) ? raw['keySentences'] as never[] : [],
      captions: Array.isArray(raw['captions']) ? raw['captions'] as never[] : [],
      pageCount: optInt(raw['pageCount'], '页数', 0, 100000),
      pageBase: 0,
    });
  });

  handle(IPC_CHANNELS.aiAsk, async (event, raw) => {
    const req = raw as unknown as AiAskRequest;
    const requestId = reqString(req.requestId, 'requestId', 100);
    const question = req.mode === 'summary' ? '生成论文速览' : reqString(req.question, '问题', 10000);
    const conversationId = reqString(req.conversationId, '会话 ID', 128);
    const mode = req.mode ?? 'qa';
    const paperId = req.paperId ? (store.resolveActivePaperId(req.paperId) ?? req.paperId) : undefined;
    const paper = paperId ? store.getPaper(paperId) : null;

    const llm = getLlmSettings();
    const preset = LLM_PRESETS.find(p => p.id === llm.profileId);
    const apiKey = loadEncryptedApiKey(llm.profileId, secretCrypto, store);
    const needsKey = preset ? preset.needsApiKey : true;
    if (needsKey && !apiKey) {
      throw new ServiceError('NOT_CONFIGURED', '尚未配置 AI 模型 API Key。请在「设置 → AI 伴读」中填写 Key，或将提供方切换为 Ollama 本地模型。');
    }

    let messages;
    if (mode === 'explain') {
      const text = req.selectedText?.trim() || question;
      messages = buildSelectionExplainMessages(text, paper?.title ?? '当前文献', req.contextSnippet);
    } else if (mode === 'summary') {
      const abs = paper?.abstract ?? (paper?.digest ? extractAbstractFromPages(store.getCachedParse(paper.digest)?.pageTexts ?? []) : null);
      messages = buildSummaryPrompt(paper?.title ?? '未命名文献', abs);
    } else {
      const pages = paper?.digest ? (store.getCachedParse(paper.digest)?.pageTexts ?? []) : [];
      if (pages.length === 0 && !req.selectedText) {
        throw new ServiceError('NOT_CONFIGURED', '正文索引尚未就绪，请等待底部状态栏索引完成后再提问，或先用「速览」查看本地规则提取结果。');
      }
      const passages = pages.length > 0
        ? selectRelevantPassages(question, pages.map((text, pageIndex) => ({ pageIndex, text })), { focusPageIndex: req.focusPageIndex })
        : [];
      if (req.selectedText && req.selectedText.trim()) {
        passages.unshift({
          pageIndex: req.focusPageIndex ?? 0,
          pageNumber: (req.focusPageIndex ?? 0) + 1,
          text: req.selectedText.trim().slice(0, 2000),
          score: 999,
          tag: `[选中段落 · p.${(req.focusPageIndex ?? 0) + 1}]`,
        });
      }
      messages = buildPaperQaMessages({
        question,
        paperTitle: paper?.title ?? '当前文献',
        paperAbstract: paper?.abstract ?? null,
        passages,
        history: Array.isArray(req.history) ? req.history.slice(-8) : [],
        selectedText: req.selectedText,
        outputLanguage: 'zh',
      });
    }

    const shouldPersist = req.persist !== false;
    if (shouldPersist) {
      store.addAiMessage({ paperId: paperId ?? null, conversationId, role: 'user', content: question, model: llm.model, engine: llm.profileId });
    }

    const controller = new AbortController();
    const wc = event.sender;
    aiAborts.set(requestId, { controller, ownerId: wc.id });
    let partial = '';
    const finishPersist = (text: string, aborted: boolean): AiAskResult => {
      const citations = extractCitationsFromAnswer(text);
      if (shouldPersist && text.trim()) {
        store.addAiMessage({ paperId: paperId ?? null, conversationId, role: 'assistant', content: text, citations, model: llm.model, engine: llm.profileId });
      }
      const done: AiDoneEvent = { requestId, text, aborted };
      if (!wc.isDestroyed()) wc.send(IPC_CHANNELS.aiDone, done);
      return { text, aborted, citations };
    };

    try {
      const { text } = await streamOpenAiChat(
        {
          baseUrl: llm.baseUrl,
          model: llm.model,
          apiKey,
          messages,
          signal: controller.signal,
          allowLocalEndpoint: true,
          timeoutMs: 120_000,
        },
        {
          onDelta: (delta) => {
            partial += delta;
            if (!wc.isDestroyed()) {
              const ev: AiChunkEvent = { requestId, delta };
              wc.send(IPC_CHANNELS.aiChunk, ev);
            }
          },
        },
      );
      const finalText = text || partial;
      return finishPersist(finalText, false);
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return finishPersist(partial, true);
      }
      finishPersist(partial, false);
      throw err;
    } finally {
      aiAborts.delete(requestId);
    }
  });

  handle(IPC_CHANNELS.aiStop, (event, raw) => {
    const requestId = reqString(raw['requestId'], 'requestId', 100);
    const entry = aiAborts.get(requestId);
    if (!entry || entry.ownerId !== event.sender.id) return false;
    entry.controller.abort();
    return true;
  });

  handle(IPC_CHANNELS.aiConversations, (_event, raw) => {
    const paperId = optId(raw['paperId'], 'paperId');
    return store.listAiConversations(paperId);
  });
  handle(IPC_CHANNELS.aiMessages, (_event, raw) => {
    return store.listAiMessages(reqString(raw['conversationId'], 'conversationId', 128));
  });
  handle(IPC_CHANNELS.aiDeleteConversation, (_event, raw) => {
    store.deleteAiConversation(reqString(raw['conversationId'], 'conversationId', 128));
  });

  handle(IPC_CHANNELS.settingsGet, (_event, raw) => {
    const key = reqString(raw['key'], '设置键', 120);
    assertSafeSettingKey(key);
    return store.getSetting(key) ?? null;
  });
  handle(IPC_CHANNELS.settingsGetMany, (_event, raw) => {
    const keys = reqStringArray(raw['keys'], '设置键列表', 50, 120);
    const out: Record<string, unknown> = {};
    for (const k of keys) {
      assertSafeSettingKey(k);
      out[k] = store.getSetting(k) ?? null;
    }
    return out;
  });
  handle(IPC_CHANNELS.settingsSet, (event, raw) => {
    const key = reqString(raw['key'], '设置键', 120);
    assertSafeSettingKey(key);
    const value = raw['value'];
    if (value === undefined) throw new LibraryError('VALIDATION', '设置值不能为 undefined。');
    if (JSON.stringify(value).length > 500_000) throw new LibraryError('VALIDATION', '设置值过大。');
    store.setSetting(key, value);
    if (key === 'uiPreferences') {
      for (const w of windows.values()) {
        if (!w.isDestroyed()) w.setBackgroundColor(readUiTheme() === 'dark' ? '#1B1A18' : '#FAF8F4');
      }
    }
    broadcast(IPC_CHANNELS.settingsChanged, { keys: [key], sourceWindowId: event.sender.id });
    return true;
  });
  handle(IPC_CHANNELS.settingsDelete, (event, raw) => {
    const key = reqString(raw['key'], '设置键', 120);
    assertSafeSettingKey(key);
    store.deleteSetting(key);
    broadcast(IPC_CHANNELS.settingsChanged, { keys: [key], sourceWindowId: event.sender.id });
    return true;
  });

  handle(IPC_CHANNELS.pickLibraryRoot, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? undefined;
    const res = await dialog.showOpenDialog(win!, {
      title: '选择文献库文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    return { path: res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0] };
  });

  handle(IPC_CHANNELS.setLibraryRoot, (_event, raw) => {
    const target = resolve(reqString(raw['newPath'], '文献库路径', 2000));
    const allowCloud = raw['allowCloudLibrary'] === true;
    if (target.toLowerCase() === currentLibraryRoot.toLowerCase()) {
      return { libraryRoot: currentLibraryRoot };
    }
    checkLibraryRootSafety(target, allowCloud);
    const nextStore = new LibraryStore({
      libraryRoot: target,
      allowCloudPath: allowCloud,
      onChange: (ev: LibraryChangeEvent) => broadcast(IPC_CHANNELS.libraryChanged, ev),
    });
    stopNotesWatcher();
    for (const t of translateAborts.values()) t.controller.abort();
    translateAborts.clear();
    for (const t of aiAborts.values()) t.controller.abort();
    aiAborts.clear();
    servedSources.clear();
    noteVersionsSeen.clear();
    try {
      store.close();
    } catch {
      // old handle may already be closed
    }
    store = nextStore;
    currentLibraryRoot = target;
    bootstrapConfig.libraryRootOverride = target;
    bootstrapConfig.allowCloudLibrary = allowCloud;
    persistBootstrapConfig();
    startNotesWatcher();
    lastMigration = migrateLegacyJsonStores(store, userDataDir);
    broadcast(IPC_CHANNELS.libraryRootChanged, currentLibraryRoot);
    return { libraryRoot: currentLibraryRoot };
  });

  handle(IPC_CHANNELS.openExternal, async (_event, raw) => {
    const url = safeExternalUrl(raw['url']);
    await shell.openExternal(url);
  });
}

function eventSenderId(_raw: Record<string, unknown>): number | undefined {
  return undefined;
}

function sanitizeRects(value: unknown): Array<{ x: number; y: number; w: number; h: number }> {
  if (!Array.isArray(value) || value.length === 0) throw new LibraryError('VALIDATION', '批注缺少矩形区域。');
  if (value.length > 2000) throw new LibraryError('VALIDATION', '批注矩形数量过多。');
  return value.slice(0, 2000).map(r => {
    const rr = optRecord(r);
    const x = Number(rr['x']);
    const y = Number(rr['y']);
    const w = Number(rr['w']);
    const h = Number(rr['h']);
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new LibraryError('VALIDATION', '批注矩形坐标无效。');
    return {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      w: Math.max(0.0001, Math.min(1 - x, w)),
      h: Math.max(0.0001, Math.min(1 - y, h)),
    };
  });
}

function parseBibliographicText(text: string, format: 'bibtex' | 'ris' | 'csl-json'): BibliographicItem[] {
  try {
    if (format === 'bibtex') {
      const t = text.trim();
      if (t.startsWith('{') || t.startsWith('[')) {
        try { return parseCslJson(t); } catch { /* fall back to bibtex */ }
      }
      return parseBibtex(text);
    }
    if (format === 'ris') return parseRis(text);
    return parseCslJson(text);
  } catch (err) {
    throw new ServiceError('PARSE_ERROR', `题录解析失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

function readImportOptions(raw: Record<string, unknown>): ImportOptions {
  const r = optRecord(raw['opts'] ?? raw);
  return {
    mode: optEnum(r['mode'], ['managed', 'linked'] as const, '导入方式'),
    collectionIds: optStringArray(r['collectionIds'], '文件夹 ID', 100, 128),
    tags: optStringArray(r['tags'], '标签', 100, 100),
  };
}

function assertSafeSettingKey(key: string): void {
  if (/^(secret|secrets|llm_api_key|ai_api_key|apiKey)/i.test(key)) {
    throw new LibraryError('VALIDATION', '密钥请通过 AI 设置接口加密保存，不能写入普通设置。');
  }
}

function escapeHtmlSimple(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function getTranslateSettings(): TranslateSettings {
  const raw = store.getSetting<Partial<TranslateSettings>>('translateSettings');
  return {
    engine: raw?.engine ?? 'auto',
    targetLang: raw?.targetLang || 'zh-CHS',
    sourceLang: raw?.sourceLang || 'auto',
    glossary: raw?.glossary && typeof raw.glossary === 'object' ? raw.glossary : {},
    keepOriginalTerms: Array.isArray(raw?.keepOriginalTerms) ? raw.keepOriginalTerms : [],
    customBaseUrl: raw?.customBaseUrl ?? '',
    customModel: raw?.customModel ?? '',
  };
}

function extractAbstractFromPages(pageTexts: string[]): string | null {
  for (const t of pageTexts.slice(0, 2)) {
    const m = /abstract[—:\s]+([\s\S]{200,4000}?)(?:\n\s*(?:1\.?\s*introduction|index terms|keywords|关键词))/i.exec(t);
    if (m) return m[1].replace(/\s+/g, ' ').trim();
  }
  return null;
}

function extractCitationsFromAnswer(text: string): Array<{ pageNumber: number; pageIndex: number }> {
  const out: Array<{ pageNumber: number; pageIndex: number }> = [];
  const seen = new Set<number>();
  const re = /\[(?:p\.?|P\.?)\s*(\d{1,4})\]|【\s*p\.?\s*(\d{1,4})\s*】/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const n = Number(m[1] ?? m[2]);
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push({ pageNumber: n, pageIndex: n - 1 });
  }
  return out;
}

function persistBootstrapConfig(): void {
  saveBootstrapConfig(userDataDir, bootstrapConfig);
}

async function loadInitialWindowBounds(): Promise<void> {
  windowStateStore = new WindowStateStore(join(userDataDir, 'window-bounds-v2.json'));
  const saved = await windowStateStore.read();
  if (saved) windowBoundsMemory.set(-1, saved);
}

function setupCsp(): void {
  session.defaultSession.webRequest.onHeadersReceived({ urls: ['file://*/*'] }, (details, callback) => {
    const csp = isDev
      ? "default-src 'self' 'unsafe-inline' data: blob:; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: http: gather-pdf:; worker-src 'self' blob:"
      : "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' gather-pdf:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'";
    const responseHeaders = { ...(details.responseHeaders ?? {}) };
    for (const key of Object.keys(responseHeaders)) {
      if (key.toLowerCase() === 'content-security-policy') delete responseHeaders[key];
    }
    responseHeaders['Content-Security-Policy'] = [csp];
    callback({ responseHeaders });
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv, workingDirectory) => {
    const pdfPaths = extractPdfPathsFromArgv(argv, workingDirectory || process.cwd(), app.isPackaged);
    void (async () => {
      let paperIds: string[] = [];
      if (pdfPaths.length > 0) {
        const summary = await importPdfFiles(pdfPaths, {});
        paperIds = summary.imported.map(p => p.id);
      }
      createAppWindow({ paperIds });
    })();
  });

  const pendingMacFiles: string[] = [];  app.on('open-file', (event, path) => {
    event.preventDefault();
    pendingMacFiles.push(path);
    if (userDataDir && store) {
      void (async () => {
        const summary = await importPdfFiles([path], {});
        createAppWindow({ paperIds: summary.imported.map(p => p.id) });
      })();
    }
  });

  void app.whenReady().then(async () => {
    userDataDir = app.getPath('userData');
    defaultLibraryRoot = join(userDataDir, 'library');
    bootstrapConfig = loadBootstrapConfig(userDataDir);
    await loadInitialWindowBounds();

    const initialRoot = bootstrapConfig.libraryRootOverride || defaultLibraryRoot;
    try {
      store = new LibraryStore({
        libraryRoot: initialRoot,
        allowCloudPath: bootstrapConfig.allowCloudLibrary,
        onChange: (ev: LibraryChangeEvent) => broadcast(IPC_CHANNELS.libraryChanged, ev),
      });
      currentLibraryRoot = initialRoot;
    } catch (err) {
      if (bootstrapConfig.libraryRootOverride) {
        store = new LibraryStore({
          libraryRoot: defaultLibraryRoot,
          onChange: (ev: LibraryChangeEvent) => broadcast(IPC_CHANNELS.libraryChanged, ev),
        });
        currentLibraryRoot = defaultLibraryRoot;
      } else {
        throw err;
      }
    }

    lastMigration = migrateLegacyJsonStores(store, userDataDir);
    startNotesWatcher();
    await protocol.handle('gather-pdf', handlePdfProtocol);
    setDefaultFetch(createSystemProxyFetch());
    setupCsp();
    registerIpcHandlers();
    buildAppMenu();
    ensureTray();

    const cliPdfs = [
      ...extractPdfPathsFromArgv(process.argv, process.cwd(), app.isPackaged),
      ...pendingMacFiles,
    ];
    let initialPaperIds: string[] = [];
    if (cliPdfs.length > 0) {
      const summary = await importPdfFiles([...new Set(cliPdfs)], {});
      initialPaperIds = summary.imported.map(p => p.id);
    }
    createAppWindow({ paperIds: initialPaperIds }, { initial: true });

    app.on('activate', () => {
      if (windows.size === 0) createAppWindow();
      else void restorePrimaryWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopNotesWatcher();
    for (const t of aiAborts.values()) t.controller.abort();
    for (const t of translateAborts.values()) t.controller.abort();
    try {
      store?.close();
    } catch {
      // best effort on shutdown
    }
  });

  app.on('window-all-closed', () => {
    if (isQuitting) app.quit();
  });
}
