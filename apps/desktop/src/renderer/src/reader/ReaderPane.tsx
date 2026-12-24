import {
  forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  ChevronLeft, ChevronRight, Columns2, Download, FileWarning, FolderOpen, Highlighter, Languages, List, MessageSquareText, Minus,
  Plus, RefreshCw, RectangleHorizontal, Search, Sparkles, Wrench, ZoomIn,
} from 'lucide-react';
import { selectMirrorBlocks, type PageInput, type ParsedPaper, type RawTextItem } from '@gather/paper-core';
import type {
  AnnotationKind, AnnotationRecord, PaperLayout, PaperRecord, PdfSourceInfo, RectFraction,
} from '../../../shared/ipc';
import type { ParsedStructureCache } from '../../../shared/ipc';
import { parseGatherDeepLink } from '../../../shared/deep-link';
import { safeExternalUrl } from '../../../shared/external-links';
import { EmptyState, Segmented, Spinner, useContextMenuApi, useDebouncedCallback } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { ANNOTATION_COLORS, clientRectToFraction, mergeLineRects } from '../lib/rects';
import { buildNoteCitationMarkdown } from '../lib/note-cite';
import { useWorkspace, type PaperFocusRequest } from '../store/workspace';
import { ensurePdfJs } from './pdfjs';
import { parseBridge } from './parse-bridge';
import { RenderScheduler } from './render-queue';
import { PdfPageView, type LinkTarget } from './PdfPageView';
import type { MirrorPageInfo } from './MirrorLayer';
import { SelectionBubble, type SelectionDraft } from './SelectionBubble';
import { ReaderLeftPanel } from './ReaderLeftPanel';
import { ReaderRightPanel, type ReaderRightTab } from './ReaderRightPanel';
import type { SelectionHandoff } from './TranslatePanel';

const PAD = 20;
const GAP = 16;
const SCROLL_SAVE_MS = 700;
/* Mirror page batches: one page at a time per pane, hard cap so a stalled IPC can never wedge the queue. */
const MIRROR_REQUEST_TIMEOUT_MS = 240_000;
const MIRROR_CHUNK_BLOCKS = 100;
const MIRROR_CHUNK_CHARS = 300_000;
let mirrorPaneSeq = 0;

interface MirrorRequestEntry {
  requestId: string;
  done: Promise<void>;
  resolve: () => void;
}

export interface ReaderPaneHandle {
  getScrollRatio(): number;
  applyScrollRatio(ratio: number): void;
  getZoom(): number;
  applyZoom(zoom: number): void;
}

interface ReaderPaneProps {
  paperId: string;
  active: boolean;
  registerFocus?: boolean;
  registerScope?: boolean;
  compactSide?: boolean;
  /** Show the bilingual mirror (对照翻译) toggle in the toolbar. */
  enableMirror?: boolean;
  /** Incremented when full-text mirror translation is requested from outside; turns mirror on. */
  autoMirrorToken?: number;
  mirrorSplitActive?: boolean;
  onToggleMirrorSplit?(): void;
  paperTitle: string;
  onSyncScroll?(ratio: number): void;
  onSyncZoom?(zoom: number): void;
}

interface PageBox {
  pageIndex: number;
  top: number;
  left: number;
  width: number;
  height: number;
}

interface PasswordPrompt {
  error: boolean;
  submit(password: string): void;
}

interface ReaderActionToast {
  message: string;
  undo?: () => Promise<void>;
}

export const ReaderPane = forwardRef<ReaderPaneHandle, ReaderPaneProps>(function ReaderPane(props, ref) {
  const ws = useWorkspace();
  const { toast, markReaderParsed, registerPaperFocus, registerCommandScope } = ws;
  const menu = useContextMenuApi();
  const { paperId, active } = props;

  const [source, setSource] = useState<PdfSourceInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /* Set when the load failed because the entry has no PDF at all (metadata-only import). */
  const [noPdfPaper, setNoPdfPaper] = useState<PaperRecord | null>(null);
  const [pdfBusy, setPdfBusy] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageSizes, setPageSizes] = useState<Array<{ w: number; h: number }> | null>(null);
  const [structure, setStructure] = useState<ParsedStructureCache | null>(null);
  const [annotations, setAnnotations] = useState<AnnotationRecord[]>([]);
  const [zoom, setZoomState] = useState(1);
  const [layout, setLayout] = useState<PaperLayout>('continuous');
  const [pageIndex, setPageIndex] = useState(0);
  const [containerWidth, setContainerWidth] = useState(900);
  const [activePages, setActivePages] = useState<Set<number>>(new Set());
  const [selectionDraft, setSelectionDraft] = useState<SelectionDraft | null>(null);
  const [bubbleColor, setBubbleColor] = useState<string>(() => localStorage.getItem('gather.annColor') ?? ANNOTATION_COLORS[0]);
  const [areaMode, setAreaMode] = useState(false);
  const [pulse, setPulse] = useState<{ pageIndex: number; rects: RectFraction[] } | null>(null);
  const [password, setPassword] = useState<PasswordPrompt | null>(null);
  const [pwdValue, setPwdValue] = useState('');
  const [actionToast, setActionToast] = useState<ReaderActionToast | null>(null);
  const [leftOpen, setLeftOpen] = useState(() => localStorage.getItem('gather.readerLeft') === '1');
  const [rightOpen, setRightOpen] = useState(() => localStorage.getItem('gather.readerRight') === '1');
  const [leftTab, setLeftTab] = useState<'outline' | 'thumbs' | 'figures' | 'refs'>('outline');
  const [rightTab, setRightTab] = useState<ReaderRightTab>('annotations');
  const [paperTheme, setPaperTheme] = useState<'default' | 'sepia' | 'parchment' | 'night'>(
    () => (localStorage.getItem('gather.paperTheme') as 'default' | null) ?? 'default',
  );
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [findMatches, setFindMatches] = useState<Array<{ pageIndex: number; rect: RectFraction }>>([]);
  const [findCurrent, setFindCurrent] = useState(0);
  const [findBusy, setFindBusy] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [sideHandoff, setSideHandoff] = useState<SelectionHandoff | null>(null);
  const [mirrorOn, setMirrorOn] = useState(() => localStorage.getItem('gather.mirrorTranslate') === '1');
  const [mirrorPages, setMirrorPages] = useState<Map<number, MirrorPageInfo>>(new Map());
  const mirrorActive = mirrorOn && props.enableMirror === true;

  const docRef = useRef<PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<{ destroy(): Promise<void> } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const schedulerRef = useRef(new RenderScheduler(2));
  const fullParsedRef = useRef<ParsedPaper | null>(null);
  const pageItemsRef = useRef<Map<number, PageInput>>(new Map());
  const pendingScrollRef = useRef<{ pageIndex: number; offsetRatio: number; scrollTop: number | null } | null>(null);
  const anchorRef = useRef<{ pageIndex: number; offsetRatio: number } | null>(null);
  const passwordCallbackRef = useRef<((password: string) => void) | null>(null);
  const hiddenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectionRef = useRef<SelectionDraft | null>(null);
  const findSeqRef = useRef(0);
  const parseSeqRef = useRef(0);
  const mirrorPagesRef = useRef<Map<number, MirrorPageInfo>>(new Map());
  const mirrorRequestsRef = useRef<Map<number, MirrorRequestEntry>>(new Map());
  const mirrorRequestPageRef = useRef<Map<string, number>>(new Map());
  const mirrorSeqRef = useRef(0);
  const mirrorParseRef = useRef<Promise<ParsedPaper | null> | null>(null);
  const mirrorQueueRef = useRef<{ queued: Set<number>; force: Set<number>; running: boolean; blockedUntil: number }>({ queued: new Set(), force: new Set(), running: false, blockedUntil: 0 });
  const mirrorTokenRef = useRef(++mirrorPaneSeq);
  const mirrorActiveRef = useRef(false);
  const mirrorMinRef = useRef(0);
  const mirrorMaxRef = useRef(0);
  const mirrorPumpRef = useRef<() => void>(() => undefined);
  selectionRef.current = selectionDraft;
  mirrorActiveRef.current = mirrorActive;
  mirrorMinRef.current = activePages.size > 0 ? Math.min(...activePages) : 0;
  mirrorMaxRef.current = activePages.size > 0 ? Math.max(...activePages) : 0;

  const refreshAnnotations = useCallback(async () => {
    try {
      setAnnotations(await window.gather.annotations.list(paperId));
    } catch { /* keep old */ }
  }, [paperId]);

  /* ================= document loading ================= */

  const loadDocument = useCallback(async (isReload: boolean) => {
    setLoading(true);
    setLoadError(null);
    setNoPdfPaper(null);
    setPdfError(null);
    pageItemsRef.current.clear();
    parseSeqRef.current += 1;
    try {
      const src = await window.gather.pdf.source(paperId);
      setSource(src);
      const pdfjs = ensurePdfJs();
      const task = pdfjs.getDocument({ url: src.url });
      passwordCallbackRef.current = null;
      task.onPassword = async (callback: (pwd: string) => void, reason: number) => {
        passwordCallbackRef.current = (pwd: string) => callback(pwd);
        setPassword({
          error: reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD,
          submit: pwd => passwordCallbackRef.current?.(pwd),
        });
      };
      const doc = await task.promise;
      docRef.current = doc;
      loadingTaskRef.current = task;
      setNumPages(doc.numPages);
      const sizes: Array<{ w: number; h: number }> = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const p = await doc.getPage(i);
        const vp = p.getViewport({ scale: 1 });
        sizes.push({ w: vp.width, h: vp.height });
        p.cleanup();
      }
      setPageSizes(sizes);
      if (!isReload) {
        const cached = await window.gather.pdf.loadStructure(src.digest);
        void (async () => {
          const { PARSER_REVISION: REV } = await import('@gather/paper-core');
          if (cached && cached.parserRevision === REV) {
            setStructure(cached);
          } else {
            setStructure(null);
            void backgroundParse(src, doc);
          }
        })();
        try {
          const rs = await window.gather.reading.get(paperId);
          const initial = rs ?? { pageIndex: 0, offsetRatio: 0, scrollTop: null as number | null, zoom: 1, layout: 'continuous' as PaperLayout };
          setZoomState(Math.min(5, Math.max(0.25, initial.zoom || 1)));
          setLayout(initial.layout ?? 'continuous');
          pendingScrollRef.current = {
            pageIndex: Math.min(Math.max(0, initial.pageIndex ?? 0), Math.max(0, doc.numPages - 1)),
            offsetRatio: initial.offsetRatio ?? 0,
            scrollTop: initial.scrollTop ?? null,
          };
        } catch { /* defaults */ }
      } else {
        void backgroundParse(src, doc);
      }
      markReaderParsed(paperId, src.digest);
    } catch (err) {
      if (!passwordCallbackRef.current) {
        setLoadError(errorMessage(err));
        /* Distinguish "no PDF attached" from a broken/missing file so the pane can offer a download. */
        void window.gather.library.getPaper(paperId)
          .then(p => { if (p && p.storage === 'none' && !p.digest) setNoPdfPaper(p); })
          .catch(() => undefined);
      }
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperId, markReaderParsed]);

  const acquireOpenPdf = useCallback(async (): Promise<void> => {
    setPdfBusy('正在搜索并下载开放获取 PDF…');
    setPdfError(null);
    const offProgress = window.gather.meta.onDownloadProgress(p => {
      if (p.paperId !== paperId || p.loadedBytes < 200_000) return;
      const mb = (n: number): string => (n / 1024 / 1024).toFixed(1);
      setPdfBusy(p.totalBytes ? `下载中 ${mb(p.loadedBytes)} / ${mb(p.totalBytes)} MB` : `下载中 ${mb(p.loadedBytes)} MB`);
    });
    try {
      const paper = await window.gather.meta.downloadPdf(paperId);
      toast(`已下载并关联 PDF（${((paper.fileSize ?? 0) / 1024 / 1024).toFixed(1)} MB）`);
      setNoPdfPaper(null);
      setLoadError(null);
      setReloadToken(t => t + 1);
    } catch (err) {
      setPdfError(errorMessage(err));
    } finally {
      offProgress();
      setPdfBusy(null);
    }
  }, [paperId, toast]);

  const attachLocalPdf = useCallback(async (): Promise<void> => {
    setPdfBusy('请选择 PDF 文件…');
    setPdfError(null);
    try {
      const res = await window.gather.meta.attachPdfDialog(paperId);
      if (res.paper) {
        setNoPdfPaper(null);
        setLoadError(null);
        setReloadToken(t => t + 1);
      }
    } catch (err) {
      setPdfError(errorMessage(err));
    } finally {
      setPdfBusy(null);
    }
  }, [paperId]);

  const collectPageInputs = useCallback(async (doc: PDFDocumentProxy, shouldContinue?: () => boolean): Promise<PageInput[]> => {
    const pages: PageInput[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      if (shouldContinue && !shouldContinue()) return pages;
      const p = await doc.getPage(i);
      const vp = p.getViewport({ scale: 1 });
      const tc = await p.getTextContent();
      const items: RawTextItem[] = [];
      for (const raw of tc.items) {
        if (!('str' in raw)) continue;
        items.push({ str: raw.str, transform: Array.from(raw.transform), width: raw.width, height: raw.height, fontName: raw.fontName, hasEOL: raw.hasEOL });
      }
      const input: PageInput = { index: i - 1, width: vp.width, height: vp.height, items };
      pageItemsRef.current.set(i - 1, input);
      pages.push(input);
      p.cleanup();
    }
    return pages;
  }, []);

  const backgroundParse = useCallback(async (src: PdfSourceInfo, doc: PDFDocumentProxy): Promise<void> => {
    const seq = ++parseSeqRef.current;
    try {
      const { PARSER_REVISION: REV } = await import('@gather/paper-core');
      const pages = await collectPageInputs(doc, () => seq === parseSeqRef.current);
      if (seq !== parseSeqRef.current || pages.length !== doc.numPages) return;
      const parsed = await parseBridge.parse(pages);
      if (seq !== parseSeqRef.current) return;
      fullParsedRef.current = parsed;
      const compact: ParsedStructureCache = {
        parserRevision: REV,
        sourceSize: src.size,
        titleGuess: parsed.titleGuess,
        authorsGuess: parsed.authorsGuess,
        abstract: parsed.abstract,
        keywords: parsed.keywords,
        outline: parsed.outline,
        references: parsed.references,
        captions: parsed.captions,
        sections: parsed.sections,
        keySentences: parsed.keySentences,
        bodyFontSize: parsed.bodyFontSize,
      };
      setStructure(compact);
      void window.gather.pdf.saveStructure(src.digest, compact, src.size).catch(() => undefined);
      void window.gather.library.saveParsedStructure(paperId, {
        pageTexts: parsed.pageTexts,
        pageCount: doc.numPages,
        parserRevision: REV,
        metadata: { abstract: parsed.abstract ?? undefined, keywords: parsed.keywords },
      }).catch(() => undefined);
    } catch { /* best effort */ }
  }, [paperId, collectPageInputs]);

  /* ================= bilingual mirror (对照翻译) ================= */

  const setMirrorPage = useCallback((pageIndex: number, info: MirrorPageInfo): void => {
    mirrorPagesRef.current.set(pageIndex, info);
    setMirrorPages(new Map(mirrorPagesRef.current));
  }, []);

  const patchMirrorPage = useCallback((pageIndex: number, patch: (prev: MirrorPageInfo) => MirrorPageInfo): void => {
    const prev = mirrorPagesRef.current.get(pageIndex);
    if (!prev) return;
    mirrorPagesRef.current.set(pageIndex, patch(prev));
    setMirrorPages(new Map(mirrorPagesRef.current));
  }, []);

  /** Forget one page request. Its untranslated blocks become eligible again (pending cleared, failures reset). */
  const releaseMirrorRequest = useCallback((pageIndex: number, entry: MirrorRequestEntry, abort: boolean): void => {
    mirrorRequestsRef.current.delete(pageIndex);
    mirrorRequestPageRef.current.delete(entry.requestId);
    entry.resolve();
    if (abort) void window.gather.translate.cancelBlocks(entry.requestId).catch(() => undefined);
    patchMirrorPage(pageIndex, prev => (prev.pending.size === 0 && prev.failed === 0 ? prev : { ...prev, pending: new Set<string>(), failed: 0 }));
  }, [patchMirrorPage]);

  /** Mark every still-pending block of a request as failed (used when the IPC call itself is rejected). */
  const failMirrorRequest = useCallback((pageIndex: number, entry: MirrorRequestEntry, message: string): void => {
    mirrorRequestsRef.current.delete(pageIndex);
    mirrorRequestPageRef.current.delete(entry.requestId);
    entry.resolve();
    patchMirrorPage(pageIndex, prev => ({ ...prev, pending: new Set<string>(), failed: Math.max(0, prev.total - prev.texts.size), lastError: message }));
  }, [patchMirrorPage]);

  const clearMirror = useCallback((): void => {
    for (const [pi, entry] of Array.from(mirrorRequestsRef.current)) releaseMirrorRequest(pi, entry, true);
    mirrorQueueRef.current.queued.clear();
    mirrorQueueRef.current.force.clear();
    mirrorPagesRef.current.clear();
    setMirrorPages(new Map());
  }, [releaseMirrorRequest]);

  const ensureMirrorParsed = useCallback((): Promise<ParsedPaper | null> => {
    if (fullParsedRef.current) return Promise.resolve(fullParsedRef.current);
    if (mirrorParseRef.current) return mirrorParseRef.current;
    const doc = docRef.current;
    if (!doc) return Promise.resolve(null);
    const task = (async (): Promise<ParsedPaper | null> => {
      try {
        const pages = await collectPageInputs(doc);
        if (docRef.current !== doc) return null;
        const parsed = await parseBridge.parse(pages);
        fullParsedRef.current = parsed;
        return parsed;
      } catch {
        return null;
      } finally {
        mirrorParseRef.current = null;
      }
    })();
    mirrorParseRef.current = task;
    return task;
  }, [collectPageInputs]);

  const toggleMirror = useCallback((): void => {
    const next = !mirrorActiveRef.current;
    localStorage.setItem('gather.mirrorTranslate', next ? '1' : '0');
    if (!next) clearMirror();
    setMirrorOn(next);
  }, [clearMirror]);

  useEffect(() => {
    if (!props.autoMirrorToken) return;
    localStorage.setItem('gather.mirrorTranslate', '1');
    setMirrorOn(true);
  }, [props.autoMirrorToken]);

  useEffect(() => {
    clearMirror();
    mirrorParseRef.current = null;
  }, [paperId, reloadToken, clearMirror]);

  /* Progressive per-block results for the mirror pages of this pane. */
  useEffect(() => {
    if (!mirrorActive) return;
    const offDelta = window.gather.translate.onBlockDelta(delta => {
      const pi = mirrorRequestPageRef.current.get(delta.requestId);
      if (pi === undefined) return;
      const entry = mirrorRequestsRef.current.get(pi);
      let settled = false;
      patchMirrorPage(pi, prev => {
        const texts = new Map(prev.texts);
        const pending = new Set(prev.pending);
        let failed = prev.failed;
        let lastError = prev.lastError;
        if (typeof delta.text === 'string' && delta.text) {
          texts.set(delta.key, delta.text);
          pending.delete(delta.key);
        } else if (pending.delete(delta.key)) {
          failed += 1;
          lastError = delta.error || '翻译失败';
        }
        settled = pending.size === 0;
        return { ...prev, texts, pending, failed, lastError };
      });
      if (settled) entry?.resolve();
    });
    const offDone = window.gather.translate.onBlockDone(done => {
      const pi = mirrorRequestPageRef.current.get(done.requestId);
      if (pi === undefined) return;
      const entry = mirrorRequestsRef.current.get(pi);
      if (!entry || entry.requestId !== done.requestId) return;
      mirrorRequestsRef.current.delete(pi);
      mirrorRequestPageRef.current.delete(done.requestId);
      // Leftovers only exist when the request was aborted in main; they stay retryable, not "failed".
      patchMirrorPage(pi, prev => (prev.pending.size === 0 ? prev : { ...prev, pending: new Set<string>() }));
      entry.resolve();
      mirrorPumpRef.current();
    });
    return () => {
      offDelta();
      offDone();
      for (const [pi, entry] of Array.from(mirrorRequestsRef.current)) releaseMirrorRequest(pi, entry, true);
      mirrorQueueRef.current.queued.clear();
      mirrorQueueRef.current.force.clear();
    };
  }, [mirrorActive, patchMirrorPage, releaseMirrorRequest]);

  /**
   * Serial page pump: one page batch in flight per pane, visible page first,
   * so the translation engine never sees a burst of parallel requests.
   */
  const requestMirrorPages = useCallback((): void => {
    const state = mirrorQueueRef.current;
    if (state.running || Date.now() < state.blockedUntil) return;
    state.running = true;
    void (async () => {
      try {
        while (mirrorActiveRef.current) {
          if (state.queued.size === 0) {
            /* Idle: keep translating the rest of the paper (forward from the view, then backward) so a
               scroll later finds everything cached. Only untouched, failure-free pages qualify. */
            const order: number[] = [];
            for (let pi = mirrorMaxRef.current + 3; pi < numPages; pi += 1) order.push(pi);
            for (let pi = Math.min(numPages - 1, mirrorMinRef.current - 4); pi >= 0; pi -= 1) order.push(pi);
            const nextPi = order.find(pi => {
              if (mirrorRequestsRef.current.has(pi) || state.queued.has(pi)) return false;
              const info = mirrorPagesRef.current.get(pi);
              return !info || (info.total > 0 && info.texts.size < info.total && info.failed === 0);
            });
            if (nextPi === undefined) break;
            state.queued.add(nextPi);
          }
          const center = mirrorMinRef.current;
          const pi = Array.from(state.queued).sort((a, b) => Math.abs(a - center) - Math.abs(b - center) || a - b)[0];
          state.queued.delete(pi);
          state.force.delete(pi);
          if (mirrorRequestsRef.current.has(pi)) continue;
          const prev = mirrorPagesRef.current.get(pi);
          if (prev && prev.total > 0 && prev.texts.size >= prev.total) continue;
          const parsed = await ensureMirrorParsed();
          if (!parsed) { state.blockedUntil = Date.now() + 3000; break; }
          if (!mirrorActiveRef.current) break;
          const page = parsed.pages[pi];
          if (!page) continue;
          const blocks = selectMirrorBlocks(page.blocks);
          const scanned = page.lines.length === 0;
          const pageWidth = page.width || pageSizes?.[pi]?.w || 612;
          const pageHeight = page.height || pageSizes?.[pi]?.h || 792;
          const texts = prev?.texts ?? new Map<string, string>();
          const remaining = blocks.filter(b => !texts.has(b.key));
          if (blocks.length === 0 || remaining.length === 0) {
            setMirrorPage(pi, { blocks, pageWidth, pageHeight, texts, pending: new Set(), failed: 0, total: blocks.length, scanned });
            continue;
          }
          /* Chunk to stay inside the IPC limits; chunks run one after another for this page. */
          let start = 0;
          while (start < remaining.length && mirrorActiveRef.current) {
            let end = start;
            let chars = 0;
            while (end < remaining.length && end - start < MIRROR_CHUNK_BLOCKS && (chars === 0 || chars + remaining[end].text.length <= MIRROR_CHUNK_CHARS)) {
              chars += remaining[end].text.length;
              end += 1;
            }
            const chunk = remaining.slice(start, end);
            start = end;
            let resolveDone: () => void = () => undefined;
            const done = new Promise<void>(resolve => { resolveDone = resolve; });
            const entry: MirrorRequestEntry = { requestId: `mir:t${mirrorTokenRef.current}:p${pi}:${++mirrorSeqRef.current}`, done, resolve: resolveDone };
            mirrorRequestsRef.current.set(pi, entry);
            mirrorRequestPageRef.current.set(entry.requestId, pi);
            setMirrorPage(pi, {
              blocks, pageWidth, pageHeight, texts,
              pending: new Set(chunk.map(b => b.key)),
              failed: 0,
              total: blocks.length,
              scanned,
              lastError: prev?.lastError,
            });
            try {
              await window.gather.translate.translateBlocks({ requestId: entry.requestId, blocks: chunk.map(b => ({ key: b.key, text: b.text })) });
            } catch (err) {
              if (mirrorRequestsRef.current.get(pi) === entry) failMirrorRequest(pi, entry, err instanceof Error ? err.message : String(err));
              break;
            }
            const timedOut = await Promise.race([entry.done.then(() => false), new Promise<boolean>(r => setTimeout(() => r(true), MIRROR_REQUEST_TIMEOUT_MS))]);
            if (timedOut && mirrorRequestsRef.current.get(pi) === entry) failMirrorRequest(pi, entry, '翻译请求超时，请重试');
            /* Circuit breaker: a page with zero successes means the service itself is down or out of quota.
               Stop hammering the following pages; 重试 or the next scroll resumes. */
            const info = mirrorPagesRef.current.get(pi);
            if (timedOut || (info && info.texts.size === 0 && info.failed > 0)) {
              state.blockedUntil = Date.now() + 15000;
              break;
            }
            if (timedOut) void window.gather.translate.cancelBlocks(entry.requestId).catch(() => undefined);
          }
        }
      } finally {
        state.running = false;
        if (mirrorActiveRef.current && state.queued.size > 0) mirrorPumpRef.current();
      }
    })();
  }, [ensureMirrorParsed, setMirrorPage, releaseMirrorRequest, failMirrorRequest, pageSizes, numPages]);
  mirrorPumpRef.current = requestMirrorPages;

  /* Queue visible pages (+2 prefetch); drop and abort pages scrolled far away. */
  useEffect(() => {
    if (!mirrorActive || !active || pageSizes === null || numPages === 0 || activePages.size === 0) return;
    const min = Math.min(...activePages);
    const max = Math.max(...activePages);
    const state = mirrorQueueRef.current;
    const keep = (pi: number): boolean => pi >= min - 3 && pi <= max + 5;
    for (const pi of Array.from(state.queued)) if (!keep(pi)) state.queued.delete(pi);
    for (const [pi, entry] of Array.from(mirrorRequestsRef.current)) {
      if (!keep(pi)) releaseMirrorRequest(pi, entry, true);
    }
    for (let pi = Math.max(0, min - 1); pi <= Math.min(max + 2, numPages - 1); pi += 1) {
      if (mirrorRequestsRef.current.has(pi)) continue;
      const prev = mirrorPagesRef.current.get(pi);
      if (prev) {
        if (prev.pending.size > 0) continue;
        if (prev.total === 0 || prev.texts.size >= prev.total) continue;
        /* Pages with real engine failures wait for the explicit 重试 button; no automatic loop. */
        if (prev.failed > 0 && !state.force.has(pi)) continue;
      }
      state.queued.add(pi);
    }
    mirrorPumpRef.current();
  }, [mirrorActive, activePages, active, pageSizes, numPages, releaseMirrorRequest]);

  const retryMirrorFailed = useCallback((): void => {
    const state = mirrorQueueRef.current;
    for (const [pi, info] of mirrorPagesRef.current) {
      if (info.pending.size > 0 || info.blocks.length === 0 || info.texts.size >= info.total) continue;
      state.force.add(pi);
      state.queued.add(pi);
    }
    mirrorPumpRef.current();
  }, []);

  useEffect(() => {
    void loadDocument(false);
    return () => {
      void loadingTaskRef.current?.destroy();
      loadingTaskRef.current = null;
      docRef.current = null;
    };
  }, [loadDocument, reloadToken]);

  useEffect(() => {
    void refreshAnnotations();
  }, [refreshAnnotations]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = window.gather.library.onLibraryChanged(ev => {
      if (!ev || typeof ev.reason !== 'string') return;
      if (!ev.reason.startsWith('annotation.') && ev.reason !== 'paper.merge') return;
      if (Array.isArray(ev.paperIds) && ev.paperIds.length > 0 && !ev.paperIds.includes(paperId)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void refreshAnnotations();
      }, 100);
    });
    return () => {
      if (timer) clearTimeout(timer);
      off();
    };
  }, [paperId, refreshAnnotations]);

  /* hidden-tab release after 60s */
  useEffect(() => {
    if (active) {
      if (hiddenTimerRef.current) {
        clearTimeout(hiddenTimerRef.current);
        hiddenTimerRef.current = null;
      }
      /* Only re-load a document that was loaded before and then released; a failed load must
         not re-trigger itself (that looped ~250 renders/s on entries without a PDF). */
      if (!docRef.current && !loading && !loadError && source !== null && pageSizes === null && numPages === 0) void loadDocument(true);
      return;
    }
    hiddenTimerRef.current = setTimeout(() => {
      void loadingTaskRef.current?.destroy();
      loadingTaskRef.current = null;
      docRef.current = null;
      setPageSizes(null);
      setNumPages(0);
      pageItemsRef.current.clear();
    }, 60_000);
    return () => {
      if (hiddenTimerRef.current) {
        clearTimeout(hiddenTimerRef.current);
        hiddenTimerRef.current = null;
      }
    };
  }, [active, loadDocument, loading, loadError, source, pageSizes, numPages]);

  /* ================= layout ================= */

  const layoutBoxes = useMemo<PageBox[]>(() => {
    if (!pageSizes || pageSizes.length === 0) return [];
    const boxes: PageBox[] = [];
    const contentW = Math.max(320, containerWidth - PAD * 2);
    if (layout === 'two-page') {
      const halfW = Math.max(...pageSizes.map(s => s.w)) * zoom;
      let top = PAD;
      for (let i = 0; i < pageSizes.length; i += 2) {
        const a = pageSizes[i];
        const b = pageSizes[i + 1];
        const ha = (a.h / a.w) * halfW;
        const hb = b ? (b.h / b.w) * halfW : 0;
        const rowH = Math.max(ha, hb);
        const rowW = halfW * (b ? 2 : 1) + (b ? GAP : 0);
        const left0 = PAD + Math.max(0, (contentW - rowW) / 2);
        boxes.push({ pageIndex: i, top, left: left0, width: halfW, height: ha });
        if (b) boxes.push({ pageIndex: i + 1, top, left: left0 + halfW + GAP, width: halfW, height: hb });
        top += rowH + GAP;
      }
      return boxes;
    }
    let top = PAD;
    for (let i = 0; i < pageSizes.length; i++) {
      const w = pageSizes[i].w * zoom;
      const h = (pageSizes[i].h / pageSizes[i].w) * w;
      boxes.push({ pageIndex: i, top, left: PAD + Math.max(0, (contentW - w) / 2), width: w, height: h });
      top += h + GAP;
    }
    return boxes;
  }, [pageSizes, zoom, layout, containerWidth]);

  const totalHeight = layoutBoxes.length > 0
    ? layoutBoxes[layoutBoxes.length - 1].top + layoutBoxes[layoutBoxes.length - 1].height + PAD
    : 0;
  const contentWidth = Math.max(320, containerWidth - PAD * 2);
  const pagesWidth = layoutBoxes.length > 0
    ? Math.max(...layoutBoxes.map(b => b.left + b.width)) + PAD
    : contentWidth + PAD * 2;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width;
      if (w && Math.abs(w - containerWidth) > 2) setContainerWidth(w);
    });
    ro.observe(el);
    setContainerWidth(el.clientWidth || 900);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerWidth, pageSizes !== null]);

  const anchorAtOffset = useCallback((offsetPx: number): { pageIndex: number; offsetRatio: number } | null => {
    if (layoutBoxes.length === 0) return null;
    let idx = 0;
    for (let i = 0; i < layoutBoxes.length; i++) {
      const b = layoutBoxes[i];
      if (offsetPx >= b.top && offsetPx < b.top + b.height) {
        idx = i;
        break;
      }
      if (b.top > offsetPx) {
        idx = Math.max(0, i - 1);
        break;
      }
    }
    const box = layoutBoxes[idx];
    return { pageIndex: idx, offsetRatio: box.height > 0 ? Math.min(1, Math.max(0, (offsetPx - box.top) / box.height)) : 0 };
  }, [layoutBoxes]);

  const layoutBoxesRef = useRef(layoutBoxes);
  layoutBoxesRef.current = layoutBoxes;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onSyncZoomRef = useRef(props.onSyncZoom);
  onSyncZoomRef.current = props.onSyncZoom;
  const zoomAnchorRef = useRef<{ pageIndex: number; fx: number; fy: number; offsetX: number; offsetY: number } | null>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || layoutBoxes.length === 0) return;
    const zAnchor = zoomAnchorRef.current;
    if (zAnchor) {
      const box = layoutBoxes[Math.min(zAnchor.pageIndex, layoutBoxes.length - 1)];
      el.scrollLeft = box.left + zAnchor.fx * box.width - zAnchor.offsetX;
      el.scrollTop = box.top + zAnchor.fy * box.height - zAnchor.offsetY;
      zoomAnchorRef.current = null;
      anchorRef.current = {
        pageIndex: box.pageIndex,
        offsetRatio: Math.min(1, Math.max(0, (el.scrollTop + el.clientHeight * 0.3 - box.top) / Math.max(1, box.height))),
      };
      return;
    }
    const pending = pendingScrollRef.current;
    const anchor = anchorRef.current;
    if (pending) {
      const box = layoutBoxes[Math.min(pending.pageIndex, layoutBoxes.length - 1)];
      el.scrollTop = box.top + pending.offsetRatio * box.height;
      pendingScrollRef.current = null;
      anchorRef.current = { pageIndex: pending.pageIndex, offsetRatio: pending.offsetRatio };
      return;
    }
    if (anchor) {
      const box = layoutBoxes[Math.min(anchor.pageIndex, layoutBoxes.length - 1)];
      el.scrollTop = box.top + anchor.offsetRatio * box.height;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, layout, containerWidth, layoutBoxes.length > 0]);

  /* ================= scroll ================= */

  const saveReading = useDebouncedCallback((pi: number, ratio: number, st: number, z: number, lay: PaperLayout) => {
    void window.gather.reading.save(paperId, { pageIndex: pi, offsetRatio: ratio, zoom: z, layout: lay, scrollTop: st }).catch(() => undefined);
  }, SCROLL_SAVE_MS);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || layoutBoxes.length === 0) return;
    const st = el.scrollTop;
    const vh = el.clientHeight;
    const anchor = anchorAtOffset(st + vh * 0.3);
    const current = anchor?.pageIndex ?? 0;
    setPageIndex(current);
    anchorRef.current = anchor;
    saveReading(current, anchor?.offsetRatio ?? 0, st, zoom, layout);
    const near = new Set<number>();
    for (let i = 0; i < layoutBoxes.length; i++) {
      const b = layoutBoxes[i];
      if (b.top + b.height >= st - vh && b.top <= st + vh * 2) near.add(i);
    }
    setActivePages(near);
    props.onSyncScroll?.(totalHeight > vh ? st / (totalHeight - vh) : 0);
  }, [anchorAtOffset, layout, layoutBoxes, props, saveReading, totalHeight, zoom]);

  useEffect(() => {
    if (layoutBoxes.length === 0 || !active) return;
    onScroll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutBoxes.length > 0, active]);

  /* ================= navigation & zoom ================= */

  const scrollToPage = useCallback((index: number, ratio = 0): void => {
    const el = scrollRef.current;
    if (!el || layoutBoxes.length === 0) return;
    const clamped = Math.min(Math.max(0, index), layoutBoxes.length - 1);
    const box = layoutBoxes[clamped];
    el.scrollTop = box.top + ratio * box.height;
    anchorRef.current = { pageIndex: clamped, offsetRatio: ratio };
  }, [layoutBoxes]);

  const captureZoomAnchor = useCallback((clientX?: number, clientY?: number): void => {
    const el = scrollRef.current;
    const boxes = layoutBoxesRef.current;
    if (!el || boxes.length === 0) return;
    const rect = el.getBoundingClientRect();
    const offsetX = (clientX ?? rect.left + rect.width / 2) - rect.left;
    const offsetY = (clientY ?? rect.top + rect.height * 0.35) - rect.top;
    const contentX = el.scrollLeft + offsetX;
    const contentY = el.scrollTop + offsetY;
    let box = boxes[0];
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (contentY < b.top) { box = boxes[Math.max(0, i - 1)]; break; }
      box = b;
      if (contentY <= b.top + b.height) break;
    }
    zoomAnchorRef.current = {
      pageIndex: box.pageIndex,
      fx: box.width > 0 ? (contentX - box.left) / box.width : 0.5,
      fy: box.height > 0 ? (contentY - box.top) / box.height : 0.5,
      offsetX,
      offsetY,
    };
  }, []);

  /* Local zoom never calls onSyncZoom — otherwise two synced panes recurse into each other. */
  const applyLocalZoom = useCallback((next: number, clientX?: number, clientY?: number): number => {
    const clamped = Math.min(5, Math.max(0.25, next));
    if (Math.abs(clamped - zoomRef.current) < 0.0005) return zoomRef.current;
    captureZoomAnchor(clientX, clientY);
    zoomRef.current = clamped;
    setZoomState(clamped);
    return clamped;
  }, [captureZoomAnchor]);

  const setZoom = useCallback((next: number): void => {
    const clamped = applyLocalZoom(next);
    props.onSyncZoom?.(clamped);
  }, [applyLocalZoom, props]);

  const fitWidth = useCallback(() => {
    if (!pageSizes || pageSizes.length === 0) return;
    const target = pageSizes[pageIndex] ?? pageSizes[0];
    setZoom((Math.max(320, containerWidth - PAD * 2 - 24)) / target.w);
  }, [containerWidth, pageSizes, pageIndex]);

  /* The .pdf-scroll element is normally the scroller; fall back to the nearest scrollable ancestor. */
  const scrollContainer = useCallback((): HTMLElement | null => {
    const el = scrollRef.current;
    if (!el) return null;
    if (el.scrollHeight > el.clientHeight + 1) return el;
    let p: HTMLElement | null = el.parentElement;
    while (p) {
      if (p.scrollHeight > p.clientHeight + 1) return p;
      p = p.parentElement;
    }
    return el;
  }, []);

  useImperativeHandle(ref, () => ({
    getScrollRatio: () => {
      const el = scrollContainer();
      if (!el) return 0;
      return el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight);
    },
    applyScrollRatio: ratio => {
      const el = scrollContainer();
      if (!el) return;
      el.scrollTop = ratio * Math.max(0, el.scrollHeight - el.clientHeight);
    },
    getZoom: () => zoomRef.current,
    applyZoom: z => { applyLocalZoom(z); },
  }), [scrollContainer, applyLocalZoom]);

  /* Trackpad pinch arrives as ctrlKey wheel with many small fractional deltaY; coalesce per frame and scale continuously. */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let accDy = 0;
    let clientX = 0;
    let clientY = 0;
    let raf = 0;
    const flush = (): void => {
      raf = 0;
      const raw = accDy;
      accDy = 0;
      if (!raw) return;
      const dy = Math.max(-240, Math.min(240, raw));
      const factor = Math.exp(-dy * 0.0022);
      const next = applyLocalZoom(zoomRef.current * factor, clientX, clientY);
      onSyncZoomRef.current?.(next);
    };
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1;
      accDy += e.deltaY * unit;
      clientX = e.clientX;
      clientY = e.clientY;
      if (!raf) raf = requestAnimationFrame(flush);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [applyLocalZoom, pageSizes !== null]);

  /* ================= links ================= */

  const onLinkClick = useCallback(async (target: LinkTarget) => {
    if (target.url) {
      const deep = parseGatherDeepLink(target.url);
      if (deep) {
        ws.openPaper(deep.paperId, { focus: { pageIndex: deep.pageIndex, annotationId: deep.annotationId } });
        return;
      }
      const safe = safeExternalUrl(target.url);
      if (safe) void window.gather.shell.openExternal(safe);
      return;
    }
    const doc = docRef.current;
    if (!doc || target.dest === null || target.dest === undefined) return;
    try {
      let dest: unknown = target.dest;
      if (typeof dest === 'string') dest = await doc.getDestination(dest);
      if (!Array.isArray(dest) || dest.length === 0) return;
      const refEntry = dest[0];
      if (!refEntry || typeof refEntry !== 'object' || !('num' in refEntry)) return;
      const targetIndex = await doc.getPageIndex(refEntry as { num: number; gen: number });
      const explicit = dest[1] as { y?: number } | undefined;
      const size = pageSizes?.[targetIndex];
      if (explicit && typeof explicit.y === 'number' && size) {
        scrollToPage(targetIndex, Math.max(0, Math.min(1, 1 - explicit.y / size.h)));
        return;
      }
      scrollToPage(targetIndex);
    } catch { /* unresolvable dest */ }
  }, [pageSizes, scrollToPage, ws]);

  /* ================= selection & bubble ================= */

  const clearSelection = useCallback(() => {
    setSelectionDraft(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onMouseDown = (e: MouseEvent): void => {
      if ((e.target as HTMLElement).closest('.selection-bubble')) return;
      if (selectionRef.current) setSelectionDraft(null);
    };
    const onMouseUp = (): void => {
      if (areaMode) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const rects = [...range.getClientRects()].filter(r => r.width > 1 && r.height > 1);
      if (rects.length === 0) return;
      const groups: SelectionDraft['groups'] = [];
      const pageEls = [...el.querySelectorAll<HTMLElement>('.page-box')];
      for (const node of pageEls) {
        const boxRect = node.getBoundingClientRect();
        if (boxRect.bottom < 0 || boxRect.top > window.innerHeight) {
          // still check, selection may span offscreen pages
        }
        const pageNum = Number(node.dataset.page);
        const pageRects = rects
          .filter(r => {
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            return cx >= boxRect.left && cx <= boxRect.right && cy >= boxRect.top && cy <= boxRect.bottom;
          })
          .map(r => clientRectToFraction(r, boxRect));
        if (pageRects.length === 0) continue;
        groups.push({ pageIndex: pageNum - 1, rects: mergeLineRects(pageRects) });
      }
      if (groups.length === 0) return;
      let lowest: { x: number; y: number } | null = null;
      for (const g of groups) {
        const node = pageEls.find(n => Number(n.dataset.page) === g.pageIndex + 1);
        if (!node) continue;
        const br = node.getBoundingClientRect();
        for (const r of g.rects) {
          const px = br.left + (r.x + r.w / 2) * br.width;
          const py = br.top + (r.y + r.h) * br.height;
          if (!lowest || py > lowest.y) lowest = { x: px, y: py };
        }
      }
      if (!lowest) return;
      setSelectionDraft({ groups, text: sel.toString(), anchorX: lowest.x, anchorY: lowest.y });
    };
    el.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mouseup', onMouseUp);
    return () => {
      el.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mouseup', onMouseUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areaMode, pageSizes !== null]);

  const createAnnotations = useCallback(async (kind: AnnotationKind, note: string) => {
    const draft = selectionRef.current;
    if (!draft || draft.groups.length === 0) return;
    const groupId = crypto.randomUUID();
    try {
      for (const g of draft.groups) {
        await window.gather.annotations.create(paperId, {
          pageIndex: g.pageIndex,
          kind,
          color: bubbleColor,
          rects: g.rects,
          text: draft.text,
          note: note.trim() ? note.trim() : undefined,
          origin: 'user',
          positions: { groupId },
        });
      }
      localStorage.setItem('gather.annColor', bubbleColor);
      await refreshAnnotations();
    } catch (err) {
      toast(errorMessage(err));
    }
    clearSelection();
  }, [bubbleColor, clearSelection, paperId, refreshAnnotations, toast]);

  const addToNote = useCallback(async () => {
    const draft = selectionRef.current;
    if (!draft) return;
    try {
      const note = await window.gather.notes.read(paperId);
      const startPage = draft.groups[0]?.pageIndex ?? 0;
      const block = buildNoteCitationMarkdown({
        paperTitle: props.paperTitle,
        paperId,
        pageIndex: startPage,
        quote: draft.text,
      });
      const sep = note.content === '' || note.content.endsWith('\n') ? '' : '\n';
      await window.gather.notes.write(paperId, `${note.content}${sep}${block}`, note.noteVersion);
      toast('已加入笔记');
    } catch (err) {
      toast(errorMessage(err));
    }
    clearSelection();
  }, [clearSelection, paperId, props.paperTitle, toast]);

  /* ================= area selection ================= */

  useEffect(() => {
    if (!areaMode) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setAreaMode(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [areaMode]);

  const onAreaRect = useCallback(async (pageNumber: number, rect: RectFraction) => {
    setAreaMode(false);
    try {
      const doc = docRef.current;
      let items = pageItemsRef.current.get(pageNumber - 1);
      if (!items && doc) {
        const p = await doc.getPage(pageNumber);
        const vp = p.getViewport({ scale: 1 });
        const tc = await p.getTextContent();
        const arr: RawTextItem[] = [];
        for (const raw of tc.items) {
          if (!('str' in raw)) continue;
          arr.push({ str: raw.str, transform: Array.from(raw.transform), width: raw.width, height: raw.height, fontName: raw.fontName, hasEOL: raw.hasEOL });
        }
        items = { index: pageNumber - 1, width: vp.width, height: vp.height, items: arr };
        pageItemsRef.current.set(pageNumber - 1, items);
        p.cleanup();
      }
      let text = '';
      if (items) {
        const parsedPage = await parseBridge.parsePage(items);
        const zone = {
          x0: rect.x * items.width,
          x1: (rect.x + rect.w) * items.width,
          y0: (1 - rect.y - rect.h) * items.height,
          y1: (1 - rect.y) * items.height,
        };
        text = parsedPage.lines
          .filter(l => l.x < zone.x1 && l.x + l.width > zone.x0 && l.y < zone.y1 && l.y + l.height > zone.y0)
          .map(l => l.text)
          .join('\n');
      }
      await window.gather.annotations.create(paperId, {
        pageIndex: pageNumber - 1,
        kind: 'area',
        color: bubbleColor,
        rects: [rect],
        text,
        origin: 'user',
      });
      await refreshAnnotations();
      toast(text ? '已创建区域批注，并自动提取了区域内文字' : '已创建区域批注');
    } catch (err) {
      toast(errorMessage(err));
    }
  }, [bubbleColor, paperId, refreshAnnotations, toast]);

  /* ================= annotation ops ================= */

  const onAnnotationClick = useCallback((ann: AnnotationRecord, e: React.MouseEvent) => {
    e.preventDefault();
    const colorItems = ANNOTATION_COLORS.map(c => ({
      label: `${c === ann.color ? '●' : '○'} ${c}`,
      onSelect: () => {
        void window.gather.annotations.update(ann.id, { color: c }, ann.version)
          .then(refreshAnnotations)
          .catch(err => toast(errorMessage(err)));
      },
    }));
    const items: Array<{ label?: string; sep?: boolean; danger?: boolean; onSelect?: () => void }> = [...colorItems, { sep: true }];
    if (ann.text) {
      items.push({ label: '复制原文', onSelect: () => void navigator.clipboard.writeText(ann.text) });
    }
    items.push({
      label: '删除批注',
      danger: true,
      onSelect: () => {
        void (async () => {
          try {
            await window.gather.annotations.remove([ann.id]);
            await refreshAnnotations();
            setActionToast({
              message: '已删除批注',
              undo: async () => {
                await window.gather.annotations.restore([ann.id]);
                await refreshAnnotations();
              },
            });
          } catch (err) {
            toast(errorMessage(err));
          }
        })();
      },
    });
    menu.show({ x: e.clientX, y: e.clientY, items });
  }, [menu, refreshAnnotations, toast]);

  useEffect(() => {
    if (!actionToast) return;
    const t = setTimeout(() => setActionToast(null), 6000);
    return () => clearTimeout(t);
  }, [actionToast]);

  /* ================= deep-link focus ================= */

  const focusRequest = useCallback((req: PaperFocusRequest) => {
    void (async () => {
      let targetPage = typeof req.pageIndex === 'number' ? req.pageIndex : null;
      if (req.annotationId) {
        try {
          const t = await window.gather.annotations.deepLinkTarget(req.annotationId, paperId);
          if (t.paperId !== paperId) {
            ws.openPaper(t.paperId, { focus: { pageIndex: t.pageIndex, annotationId: t.annotationId } });
            return;
          }
          targetPage = t.pageIndex ?? targetPage;
          if (t.annotationDeleted) {
            toast(t.snapshotText ? `批注已删除，原文快照：${t.snapshotText.slice(0, 80)}…` : '批注已被删除，已定位到原位置');
          }
          if (t.rects.length > 0 && targetPage !== null) {
            setPulse({ pageIndex: targetPage, rects: t.rects });
          }
        } catch { /* fall through */ }
      }
      if (targetPage !== null) scrollToPage(targetPage);
    })();
  }, [paperId, scrollToPage, toast, ws]);

  useEffect(() => {
    if (!props.registerFocus) return;
    return registerPaperFocus(paperId, focusRequest);
  }, [focusRequest, paperId, props.registerFocus, registerPaperFocus]);

  /* ================= right panel handoff ================= */

  const openSideForSelection = useCallback((kind: 'translate' | 'explain') => {
    const draft = selectionRef.current;
    if (draft) {
      const startPage = draft.groups[0]?.pageIndex ?? 0;
      setSideHandoff({ text: draft.text, pageIndex: startPage, kind, key: Date.now() });
      clearSelection();
    }
    setRightOpen(true);
    setRightTab(kind === 'translate' ? 'translate' : 'ai');
  }, [clearSelection]);

  /* ================= reader command scope ================= */

  useEffect(() => {
    if (!props.registerScope) return;
    return registerCommandScope('reader', id => {
      switch (id) {
        case 'reader.find':
          setFindOpen(true);
          return true;
        case 'reader.leftSidebar':
          setLeftOpen(v => {
            localStorage.setItem('gather.readerLeft', v ? '0' : '1');
            return !v;
          });
          return true;
        case 'reader.rightSidebar':
          setRightOpen(v => {
            localStorage.setItem('gather.readerRight', v ? '0' : '1');
            return !v;
          });
          return true;
        case 'reader.highlight':
          void createAnnotations('highlight', '');
          return selectionRef.current !== null;
        case 'reader.underline':
          void createAnnotations('underline', '');
          return selectionRef.current !== null;
        case 'reader.note':
          void createAnnotations('note', '');
          return selectionRef.current !== null;
        case 'reader.area':
          setAreaMode(v => !v);
          return true;
        case 'reader.translate':
          openSideForSelection('translate');
          return true;
        default:
          return false;
      }
    });
  }, [createAnnotations, openSideForSelection, props.registerScope, registerCommandScope]);

  /* ================= find in document ================= */

  useEffect(() => {
    if (!findOpen) return;
    const seq = ++findSeqRef.current;
    const q = findQuery.trim();
    if (!q) {
      setFindMatches([]);
      setFindCurrent(0);
      setFindBusy(false);
      return;
    }
    setFindBusy(true);
    const timer = setTimeout(() => {
      void (async () => {
        const doc = docRef.current;
        if (!doc || seq !== findSeqRef.current) return;
        const hits: Array<{ pageIndex: number; rect: RectFraction }> = [];
        for (let i = 0; i < doc.numPages; i++) {
          if (seq !== findSeqRef.current) return;
          let items = pageItemsRef.current.get(i);
          if (!items) {
            const p = await doc.getPage(i + 1);
            const vp = p.getViewport({ scale: 1 });
            const tc = await p.getTextContent();
            const arr: RawTextItem[] = [];
            for (const raw of tc.items) {
              if (!('str' in raw)) continue;
              arr.push({ str: raw.str, transform: Array.from(raw.transform), width: raw.width, height: raw.height, fontName: raw.fontName, hasEOL: raw.hasEOL });
            }
            items = { index: i, width: vp.width, height: vp.height, items: arr };
            pageItemsRef.current.set(i, items);
            p.cleanup();
          }
          const res = await parseBridge.find(items, q);
          for (const r of res.rects) hits.push({ pageIndex: i, rect: r });
        }
        if (seq !== findSeqRef.current) return;
        setFindMatches(hits);
        setFindBusy(false);
        if (hits.length > 0) {
          const first = hits.findIndex(h => h.pageIndex >= pageIndex);
          const startIdx = first >= 0 ? first : 0;
          setFindCurrent(startIdx);
          scrollToPage(hits[startIdx].pageIndex, Math.max(0, hits[startIdx].rect.y - 0.08));
        }
      })();
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [findOpen, findQuery]);

  const gotoFind = useCallback((dir: 1 | -1) => {
    if (findMatches.length === 0) return;
    const next = (findCurrent + dir + findMatches.length) % findMatches.length;
    setFindCurrent(next);
    const hit = findMatches[next];
    scrollToPage(hit.pageIndex, Math.max(0, hit.rect.y - 0.08));
  }, [findCurrent, findMatches, scrollToPage]);

  /* ================= render ================= */

  if (loading && !source) {
    return (
      <div className="reader-pane" style={{ alignItems: 'center', justifyContent: 'center', display: 'flex' }}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, color: 'var(--text-3)' }}>
          <Spinner /> 正在打开 PDF…
        </span>
      </div>
    );
  }

  if (loadError && noPdfPaper) {
    const idLabel = noPdfPaper.arxivId
      ? `arXiv:${noPdfPaper.arxivId}`
      : noPdfPaper.doi
        ? `DOI ${noPdfPaper.doi}`
        : noPdfPaper.year
          ? String(noPdfPaper.year)
          : '仅元数据';
    const externalUrl = noPdfPaper.arxivId
      ? `https://arxiv.org/abs/${noPdfPaper.arxivId}`
      : noPdfPaper.doi
        ? `https://doi.org/${noPdfPaper.doi}`
        : safeExternalUrl(noPdfPaper.url);
    return (
      <div className="reader-pane">
        <EmptyState big="这篇文献还没有 PDF">
          <span style={{ maxWidth: 520, textAlign: 'center' }}>
            文库里只有它的元数据（{idLabel}），通常是通过参考文献「入库」或 DOI/arXiv 检索加入的。可以自动下载开放获取版本，或关联一个本地 PDF。
          </span>
          {pdfError ? <span style={{ color: 'var(--danger, #b4553f)', maxWidth: 560, textAlign: 'center' }}>{pdfError}</span> : null}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button className="btn" disabled={pdfBusy !== null} onClick={() => void acquireOpenPdf()}>
              <Download size={15} strokeWidth={1.5} /> {pdfBusy ?? '下载开放获取 PDF'}
            </button>
            <button className="btn ghost" disabled={pdfBusy !== null} onClick={() => void attachLocalPdf()}>
              <FolderOpen size={15} strokeWidth={1.5} /> 关联本地 PDF…
            </button>
            {externalUrl ? (
              <button className="btn ghost" onClick={() => void window.gather.shell.openExternal(externalUrl)}>
                打开出版方页面
              </button>
            ) : null}
          </div>
          <span className="hint-text" style={{ maxWidth: 560, textAlign: 'center' }}>{noPdfPaper.title}</span>
        </EmptyState>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="reader-pane">
        <EmptyState big="无法打开这份 PDF">
          <span>{loadError}</span>
          <button className="btn" onClick={() => setReloadToken(t => t + 1)}>
            <RefreshCw size={15} strokeWidth={1.5} /> 重试
          </button>
        </EmptyState>
      </div>
    );
  }

  const missingPages = source?.missingContentPages ?? [];
  const activeMin = activePages.size > 0 ? Math.min(...activePages) : -10;
  const activeMax = activePages.size > 0 ? Math.max(...activePages) : -10;
  const currentBox = layoutBoxes[Math.min(pageIndex, Math.max(0, layoutBoxes.length - 1))];

  const mirrorStatus = (() => {
    let total = 0;
    let done = 0;
    let failed = 0;
    let pending = 0;
    let lastError = '';
    for (const info of mirrorPages.values()) {
      total += info.total;
      done += info.texts.size;
      failed += info.failed;
      pending += info.pending.size;
      if (!lastError && info.failed > 0 && info.lastError) lastError = info.lastError;
    }
    return { total, done, failed, pending, lastError };
  })();

  return (
    <div className="reader-pane" data-layout={layout}>
      <div className="reader-toolbar">
        <button className="icon-btn" title="上一页" onClick={() => scrollToPage(Math.max(0, pageIndex - 1))} disabled={pageIndex <= 0}>
          <ChevronLeft size={16} strokeWidth={1.5} />
        </button>
        <input
          className="page-input tabular"
          defaultValue={pageIndex + 1}
          key={`pi-${pageIndex}`}
          onChange={e => {
            const v = Number(e.target.value);
            if (Number.isFinite(v) && v >= 1 && v <= Math.max(1, numPages)) scrollToPage(v - 1);
          }}
          aria-label="页码"
        />
        <span className="page-total tabular">/ {numPages}</span>
        {!props.compactSide ? (
          <>
            <span style={{ width: 8 }} />
            <button className="icon-btn" title="缩小" onClick={() => setZoom(zoom / 1.2)}><Minus size={16} strokeWidth={1.5} /></button>
            <span className="page-total tabular" data-zoom-label={Math.round(zoom * 100)} style={{ minWidth: 44, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
            <button className="icon-btn" title="放大" onClick={() => setZoom(zoom * 1.2)}><Plus size={16} strokeWidth={1.5} /></button>
            <button className="icon-btn" title="适宽" onClick={fitWidth}><RectangleHorizontal size={16} strokeWidth={1.5} /></button>
            <span style={{ width: 8 }} />
            <Segmented
              value={layout}
              options={[
                { value: 'continuous', label: '连续', title: '连续滚动' },
                { value: 'single', label: '单页', title: '单页' },
                { value: 'two-page', label: '双页', title: '双页对开' },
              ]}
              onChange={v => setLayout(v)}
            />
            <select
              className="select"
              value={paperTheme}
              onChange={e => {
                const v = e.target.value as 'default' | 'sepia' | 'parchment' | 'night';
                setPaperTheme(v);
                localStorage.setItem('gather.paperTheme', v);
              }}
              title="纸张主题"
            >
              <option value="default">白纸</option>
              <option value="sepia">暖黄</option>
              <option value="parchment">羊皮纸</option>
              <option value="night">夜间</option>
            </select>
          </>
        ) : null}
        {props.onToggleMirrorSplit ? (
          <button
            className={`btn small${props.mirrorSplitActive ? ' primary' : ''}`}
            style={{ flex: 'none' }}
            data-fulltext-mirror-btn={props.mirrorSplitActive ? 'on' : 'off'}
            title={props.mirrorSplitActive ? '退出全文对照翻译（关闭右侧中文栏）' : '全文对照翻译：自动分屏，左边原文，右边按原位显示中文译文，图表与公式不动'}
            onClick={props.onToggleMirrorSplit}
          >
            <Languages size={13} strokeWidth={1.5} /> {props.mirrorSplitActive ? '退出对照' : '全文对照翻译'}
          </button>
        ) : null}
        {props.enableMirror ? (
          <>
            <button
              className={`btn small${mirrorActive ? ' primary' : ''}`}
              style={{ flex: 'none' }}
              title="对照翻译：本栏每页按原位显示中文译文，图表与公式保持原样"
              aria-pressed={mirrorActive}
              onClick={toggleMirror}
            >
              <Languages size={13} strokeWidth={1.5} /> 对照翻译
            </button>
            {mirrorActive && mirrorStatus.total > 0 ? (
              <span
                className="page-total"
                data-mirror-status={`${mirrorStatus.done}/${mirrorStatus.total}`}
                title={[
                  `已翻译 ${mirrorStatus.done}/${mirrorStatus.total} 块`,
                  mirrorStatus.pending > 0 ? `翻译中 ${mirrorStatus.pending} 块` : '',
                  mirrorStatus.failed > 0 ? `失败 ${mirrorStatus.failed} 块` : '',
                  mirrorStatus.lastError,
                ].filter(Boolean).join('；')}
              >
                译 {mirrorStatus.done}/{mirrorStatus.total}
                {mirrorStatus.pending > 0 && mirrorStatus.failed === 0 ? <Spinner /> : null}
                {mirrorStatus.failed > 0 ? (
                  <button className="link" style={{ marginLeft: 6 }} onClick={retryMirrorFailed}>
                    重试 {mirrorStatus.failed}
                  </button>
                ) : null}
              </span>
            ) : null}
          </>
        ) : null}
        {source?.repaired ? (
          <span className="page-total" title={`结构急救已修复 ${source.recoveredObjects} 个对象，原文件未被修改`}>
            <Wrench size={13} strokeWidth={1.5} /> 已急救
          </span>
        ) : null}
        <span className="doc-title">{props.paperTitle}</span>
        <button className="icon-btn" title="页内查找（Ctrl+F）" onClick={() => setFindOpen(v => !v)}>
          <Search size={16} strokeWidth={1.5} />
        </button>
        {!props.compactSide ? (
          <>
            <button
              className="icon-btn"
              title="左侧目录栏（[）"
              onClick={() => setLeftOpen(v => {
                localStorage.setItem('gather.readerLeft', v ? '0' : '1');
                return !v;
              })}
            >
              <Columns2 size={16} strokeWidth={1.5} style={{ transform: 'scaleX(-1)' }} />
            </button>
            <button
              className="icon-btn"
              title="右侧笔记栏（]）"
              onClick={() => setRightOpen(v => {
                localStorage.setItem('gather.readerRight', v ? '0' : '1');
                return !v;
              })}
            >
              <Columns2 size={16} strokeWidth={1.5} />
            </button>
          </>
        ) : null}
      </div>

      {missingPages.length > 0 ? (
        <div className="banner warn reader-banner-stack">
          <FileWarning size={15} strokeWidth={1.5} />
          <span className="grow">第 {missingPages.join('、')} 页内容流缺失，已做结构急救修复，原文件未被修改。</span>
          <button
            className="link"
            onClick={() => {
              void (async () => {
                try {
                  const repaired = await window.gather.pdf.repair(paperId);
                  setSource(repaired);
                  setReloadToken(t => t + 1);
                  toast('已重新急救并刷新文档');
                } catch (err) {
                  toast(errorMessage(err));
                }
              })();
            }}
          >
            重新急救
          </button>
        </div>
      ) : null}

      <div className="reader-body">
        {!props.compactSide ? (
          <>
            <div className="reader-rail">
              <button className="icon-btn" title="目录 / 缩略图（[）" onClick={() => { setLeftOpen(true); setLeftTab('outline'); }}>
                <List size={16} strokeWidth={1.5} />
              </button>
            </div>
            {leftOpen ? (
              <ReaderLeftPanel
                doc={docRef.current}
                numPages={numPages}
                pageSizes={pageSizes}
                structure={structure}
                currentPages={activePages}
                leftTab={leftTab}
                onLeftTab={setLeftTab}
                onJumpPage={scrollToPage}
                scheduler={schedulerRef.current}
                paperId={paperId}
              />
            ) : null}
          </>
        ) : null}
        <div className="pdf-stage">
          <div className="pdf-scroll" ref={scrollRef} tabIndex={0} onScroll={onScroll}>
            {pageSizes === null ? (
              <div className="empty-state"><Spinner /> 正在准备页面…</div>
            ) : (
              <div className="pdf-pages" style={{ position: 'relative', height: totalHeight, width: pagesWidth }}>
                {layoutBoxes.map(box => (
                  <div key={box.pageIndex} style={{ position: 'absolute', left: box.left, top: box.top }}>
                    <PdfPageView
                      doc={docRef.current!}
                      pageNumber={box.pageIndex + 1}
                      cssWidth={box.width}
                      cssHeight={box.height}
                      zoom={zoom}
                      active={docRef.current !== null && activePages.has(box.pageIndex)}
                      releaseBitmap={!activePages.has(box.pageIndex) && (box.pageIndex < activeMin - 6 || box.pageIndex > activeMax + 8)}
                      paperTheme={paperTheme}
                      annotations={annotations.filter(a => a.pageIndex === box.pageIndex)}
                      searchHits={findQuery.trim() ? findMatches.filter(m => m.pageIndex === box.pageIndex).map(m => m.rect) : []}
                      currentSearchHitIndex={(() => {
                        const cursor = findMatches[findCurrent];
                        if (!cursor || cursor.pageIndex !== box.pageIndex) return -1;
                        return findMatches.findIndex(m => m.pageIndex === box.pageIndex) >= 0
                          ? findMatches.filter(m => m.pageIndex === box.pageIndex).indexOf(cursor)
                          : -1;
                      })()}
                      pulseRects={pulse?.pageIndex === box.pageIndex ? pulse.rects : []}
                      mirror={mirrorActive ? mirrorPages.get(box.pageIndex) ?? null : null}
                      schedulerKey={`${paperId}:${box.pageIndex}:${zoom}:${mirrorActive ? 'm' : 'o'}`}
                      priority={currentBox ? Math.abs(box.top - currentBox.top) : 0}
                      scheduler={schedulerRef.current}
                      onAnnotationClick={onAnnotationClick}
                      onLinkClick={target => void onLinkClick(target)}
                      areaMode={areaMode}
                      onAreaRect={(n, r) => void onAreaRect(n, r)}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
          {findOpen ? (
            <div className="findbar">
              <Search size={14} strokeWidth={1.5} style={{ color: 'var(--text-3)' }} />
              <input
                autoFocus
                placeholder="在文档中查找…"
                value={findQuery}
                onChange={e => setFindQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    gotoFind(e.shiftKey ? -1 : 1);
                  } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    setFindOpen(false);
                    setFindQuery('');
                    setFindMatches([]);
                  }
                }}
              />
              <span className="count tabular">
                {findBusy ? '搜索中…' : findQuery.trim() ? `${findCurrent + 1}/${findMatches.length}` : ''}
              </span>
              <button className="icon-btn" title="上一处" onClick={() => gotoFind(-1)} disabled={findMatches.length === 0}><ChevronLeft size={14} strokeWidth={1.5} /></button>
              <button className="icon-btn" title="下一处" onClick={() => gotoFind(1)} disabled={findMatches.length === 0}><ChevronRight size={14} strokeWidth={1.5} /></button>
              <button className="icon-btn" title="关闭" onClick={() => { setFindOpen(false); setFindQuery(''); setFindMatches([]); }}>✕</button>
            </div>
          ) : null}
          {areaMode ? <div className="area-hint">在页面上拖拽框选区域，Esc 取消</div> : null}
        </div>
        {!props.compactSide && rightOpen ? (
          <ReaderRightPanel
            paperId={paperId}
            paperTitle={props.paperTitle}
            annotations={annotations}
            structure={structure}
            tab={rightTab}
            onTab={setRightTab}
            docRef={docRef}
            currentPageIndex={pageIndex}
            handoff={sideHandoff}
            onJumpPage={scrollToPage}
            onAnnotationsChanged={refreshAnnotations}
            onActionToast={setActionToast}
            mirrorSplitActive={props.mirrorSplitActive}
            onToggleMirrorSplit={props.onToggleMirrorSplit}
          />
        ) : null}
        {!props.compactSide ? (
          <div className="reader-rail right">
            <button className="icon-btn" title="批注列表" onClick={() => { setRightOpen(true); setRightTab('annotations'); }}>
              <Highlighter size={16} strokeWidth={1.5} />
            </button>
            <button className="icon-btn" title="笔记" onClick={() => { setRightOpen(true); setRightTab('note'); }}>
              <MessageSquareText size={16} strokeWidth={1.5} />
            </button>
            <button className="icon-btn" title="翻译" onClick={() => { setRightOpen(true); setRightTab('translate'); }}>
              <Languages size={16} strokeWidth={1.5} />
            </button>
            <button className="icon-btn" title="AI 伴读" onClick={() => { setRightOpen(true); setRightTab('ai'); }}>
              <Sparkles size={16} strokeWidth={1.5} />
            </button>
          </div>
        ) : null}
      </div>

      {selectionDraft ? (
        <SelectionBubble
          draft={selectionDraft}
          color={bubbleColor}
          onColorChange={c => {
            setBubbleColor(c);
            localStorage.setItem('gather.annColor', c);
          }}
          onClose={() => setSelectionDraft(null)}
          onCreate={(kind, note) => void createAnnotations(kind, note)}
          onAddToNote={() => void addToNote()}
          onCopyQuote={() => {
            const startPage = selectionDraft.groups[0]?.pageIndex ?? 0;
            void navigator.clipboard.writeText(`${selectionDraft.text}\n——《${props.paperTitle}》 P.${startPage + 1}`);
          }}
          onTranslate={() => openSideForSelection('translate')}
          onExplain={() => openSideForSelection('explain')}
          onAreaMode={() => setAreaMode(true)}
        />
      ) : null}

      {password ? (
        <div className="overlay-backdrop" style={{ zIndex: 140 }}>
          <div className="modal narrow" role="dialog" aria-modal="true" aria-label="需要密码">
            <div className="modal-head"><h2>这份 PDF 受密码保护</h2></div>
            <div className="modal-body">
              <input
                className="text-input"
                type="password"
                style={{ width: '100%' }}
                autoFocus
                value={pwdValue}
                onChange={e => setPwdValue(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && pwdValue) password.submit(pwdValue);
                }}
                placeholder="输入打开密码"
              />
              <div className="hint-text" style={{ marginTop: 6, color: password.error ? 'var(--danger)' : undefined }}>
                {password.error ? '密码不正确，请重试。' : ''}密码只在本窗口内存中使用，不会被保存。
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => { setPassword(null); setPwdValue(''); }}>取消</button>
              <button className="btn primary" disabled={!pwdValue} onClick={() => password.submit(pwdValue)}>打开</button>
            </div>
          </div>
        </div>
      ) : null}

      {actionToast ? (
        <div className="toast-host">
          <div className="toast">
            <span>{actionToast.message}</span>
            {actionToast.undo ? (
              <button
                className="undo-btn"
                onClick={() => {
                  void actionToast.undo?.();
                  setActionToast(null);
                }}
              >
                撤销
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
});
