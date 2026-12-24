import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  BootstrapInfo,
  InitialOpenPayload,
  LibraryStats,
  PaperDeepLink,
  SavedSessionTabs,
  SavedTabDescriptor,
  UiPreferences,
} from '../../../shared/ipc';
import { activeScopesForState, isEditableTarget, isImeComposing, shortcutRegistry, shouldIgnoreEnterAfterComposition } from '../../../shared/shortcuts';
import { copyText, MenuHost, MenuProvider, OverlayProvider, useDebouncedCallback, useOpenOverlay, type OverlayApi } from '../components/primitives';
import { ToastHost } from '../components/ToastHost';
import { errorMessage } from '../lib/errors';
import { LibraryIndexer, type IndexerStatus } from './indexer';

export type TabKind = 'library' | 'paper' | 'settings';

export interface Tab {
  id: string;
  kind: TabKind;
  paperId?: string;
  splitPaperId?: string | null;
  /** Bumped each time full-text mirror translation is started from the UI so the side pane turns it on. */
  mirrorToken?: number;
  title: string;
  pinned?: boolean;
}

export interface PaperFocusRequest {
  pageIndex?: number | null;
  annotationId?: string | null;
}

export interface ToastState {
  id: number;
  message: string;
  undo?: { batchId?: string | null };
}

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

export type ImportKind = 'pdf' | 'folder' | 'identifier' | 'text';

export interface MenuStateInput {
  x: number;
  y: number;
  items: Array<{
    label?: string;
    sep?: boolean;
    danger?: boolean;
    disabled?: boolean;
    shortcut?: string;
    hint?: string;
    onSelect?: () => void;
  }>;
  onClose?: () => void;
}

export interface WorkspaceApi {
  bootstrap: BootstrapInfo;
  tabs: Tab[];
  activeTabId: string;
  activeTab: Tab;
  stats: LibraryStats | null;
  uiPrefs: UiPreferences;
  libraryTick: number;
  indexStatus: IndexerStatus;
  leftCollapsed: boolean;
  detailsCollapsed: boolean;
  toasts: ToastState[];
  overlayDepth: number;
  searchFocusTick: number;
  setUiPrefs(patch: Partial<UiPreferences>): void;
  toggleLeft(): void;
  toggleDetails(): void;
  toast(message: string): void;
  undoToast(label: string, batchId?: string | null): void;
  dismissToast(): void;
  runUndo(batchId?: string | null): Promise<void>;
  confirm(req: Omit<ConfirmRequest, 'resolve'>): Promise<boolean>;
  showMenu(state: MenuStateInput): void;
  openLibraryTab(): void;
  openSettingsTab(): void;
  setActiveTab(id: string): void;
  openPaper(paperId: string, opts?: { focus?: PaperFocusRequest }): void;
  setSplit(tabId: string, splitPaperId: string | null): void;
  startMirrorSplit(tabId: string, paperId: string): void;
  openSplitWithPaper(paperId: string): void;
  closeTab(tabId: string): void;
  reopenTab(): void;
  cycleTab(dir: 1 | -1): void;
  runCommand(id: string): void;
  openImport(kind: ImportKind): void;
  closeImport(): void;
  importKind: ImportKind | null;
  quickOpen: boolean;
  setQuickOpen(v: boolean): void;
  duplicatesOpen: boolean;
  setDuplicatesOpen(v: boolean): void;
  helpOpen: boolean;
  setHelpOpen(v: boolean): void;
  registerCommandScope(scope: 'library' | 'reader', fn: (id: string) => boolean): () => void;
  registerPaperFocus(paperId: string, fn: (req: PaperFocusRequest) => void): () => void;
  setSelectedIdsProvider(fn: () => string[]): void;
  getSelectedIds(): string[];
  markReaderParsed(paperId: string, digest: string): void;
  startIndexer(): void;
  cancelIndexer(): void;
  bumpSearchFocus(): void;
  titleForPaper(paperId: string): string | null;
  pushOverlay(): void;
  popOverlay(): void;
  pushEscape(fn: () => void): () => void;
}

const WorkspaceContext = createContext<WorkspaceApi | null>(null);

export function useWorkspace(): WorkspaceApi {
  const api = useContext(WorkspaceContext);
  if (!api) throw new Error('WorkspaceProvider missing');
  return api;
}

const DEFAULT_UI_PREFS: UiPreferences = {
  theme: 'light',
  density: 'compact',
  citationStyle: 'gbt7714',
  autoLookupMetadata: true,
};

let tabSeq = 1;
function nextTabId(prefix: string): string {
  tabSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${tabSeq}`;
}

export function WorkspaceProvider({ children }: { children: ReactNode }): ReactNode {
  const [bootstrap, setBootstrap] = useState<BootstrapInfo | null>(null);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const [stats, setStats] = useState<LibraryStats | null>(null);
  const [uiPrefs, setUiPrefsState] = useState<UiPreferences>(DEFAULT_UI_PREFS);
  const [libraryTick, setLibraryTick] = useState(0);
  const [toasts, setToasts] = useState<ToastState[]>([]);
  const [overlayDepth, setOverlayDepth] = useState(0);
  const [searchFocusTick, setSearchFocusTick] = useState(0);
  const [confirmReq, setConfirmReq] = useState<ConfirmRequest | null>(null);
  const [menuState, setMenuState] = useState<MenuStateInput | null>(null);
  const [importKind, setImportKind] = useState<ImportKind | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [duplicatesOpen, setDuplicatesOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [indexStatus, setIndexStatus] = useState<IndexerStatus>({ running: false, total: 0, done: 0, currentTitle: null });
  const [leftCollapsed, setLeftCollapsed] = useState(() => localStorage.getItem('gather.leftCollapsed') === '1');
  const [detailsCollapsed, setDetailsCollapsed] = useState(() => localStorage.getItem('gather.detailsCollapsed') === '1');

  const escapeStackRef = useRef<Array<() => void>>([]);
  const scopeHandlersRef = useRef<{ library?: (id: string) => boolean; reader?: (id: string) => boolean }>({});
  const focusRegistryRef = useRef<Map<string, Set<(req: PaperFocusRequest) => void>>>(new Map());
  const pendingFocusRef = useRef<Map<string, PaperFocusRequest>>(new Map());
  const selectedIdsRef = useRef<() => string[]>(() => []);
  const titlesRef = useRef<Map<string, string>>(new Map());
  const readerParsedRef = useRef<Map<string, string>>(new Map());
  const closedStackRef = useRef<SavedTabDescriptor[]>([]);
  const tabsRef = useRef<Tab[]>([]);
  const activeTabIdRef = useRef<string>('');
  const recentPaperTabIdRef = useRef<string | null>(null);
  tabsRef.current = tabs;
  activeTabIdRef.current = activeTabId;
  const activeTabNow = tabs.find(t => t.id === activeTabId);
  if (activeTabNow?.kind === 'paper') recentPaperTabIdRef.current = activeTabNow.id;
  const bootstrapRef = useRef<BootstrapInfo | null>(null);
  bootstrapRef.current = bootstrap;
  const overlayDepthRef = useRef(0);
  overlayDepthRef.current = overlayDepth;
  const menuStateRef = useRef(menuState);
  menuStateRef.current = menuState;
  const uiPrefsRef = useRef(uiPrefs);
  uiPrefsRef.current = uiPrefs;

  const toast = useCallback((message: string) => {
    setToasts([{ id: Date.now(), message }]);
  }, []);

  const dismissToast = useCallback(() => setToasts([]), []);

  const refreshStats = useCallback(async () => {
    try {
      setStats(await window.gather.library.stats());
    } catch {
      /* keep previous stats */
    }
  }, []);

  const runUndo = useCallback(async (batchId?: string | null) => {
    try {
      const res = await window.gather.library.undo(batchId ?? undefined);
      if (res.undone) toast(`已撤销：${res.summary ?? '上一步操作'}`);
      else toast('没有可撤销的操作');
      setLibraryTick(t => t + 1);
    } catch (err) {
      toast(errorMessage(err));
    }
  }, [toast]);

  const undoToast = useCallback((label: string, batchId?: string | null) => {
    setToasts([{ id: Date.now(), message: label, undo: { batchId } }]);
  }, []);

  /* ---------- bootstrap ---------- */

  useEffect(() => {
    let disposed = false;
    (async () => {
      try {
        const info = await window.gather.app.bootstrap();
        if (disposed) return;
        try {
          const prefs = await window.gather.settings.get<Partial<UiPreferences>>('uiPreferences');
          if (!disposed && prefs) setUiPrefsState({ ...DEFAULT_UI_PREFS, ...prefs });
        } catch { /* defaults are fine */ }

        const initialTabs: Tab[] = [{ id: 'library-main', kind: 'library', title: '文库', pinned: true }];
        let activeIndex = 0;

        if (info.isPrimaryWindow && info.sessionTabs && info.sessionTabs.tabs.length > 0) {
          const restored: Tab[] = [];
          let hasPinned = false;
          for (const d of info.sessionTabs.tabs) {
            if (d.kind === 'library' && d.pinned && !hasPinned) {
              restored.push({ id: 'library-main', kind: 'library', title: '文库', pinned: true });
              hasPinned = true;
            } else if (d.kind === 'settings') {
              restored.push({ id: nextTabId('settings'), kind: 'settings', title: '设置' });
            } else if (d.kind === 'paper' && d.paperId) {
              if (d.title) titlesRef.current.set(d.paperId, d.title);
              restored.push({ id: nextTabId('paper'), kind: 'paper', paperId: d.paperId, splitPaperId: null, title: d.title || '文献' });
            }
          }
          if (restored.length > 0) {
            initialTabs.length = 0;
            initialTabs.push(...restored);
            activeIndex = Math.min(Math.max(0, info.sessionTabs.activeIndex), restored.length - 1);
          }
        }

        const allPaperIds = [
          ...new Set([
            ...(info.initialOpen.paperIds ?? []),
            ...(info.isPrimaryWindow ? [] : []),
            ...initialTabs.flatMap(t => [t.paperId, t.splitPaperId]).filter((v): v is string => Boolean(v)),
          ]),
        ];
        const validIds = new Set<string>();
        if (allPaperIds.length > 0) {
          try {
            const items = await window.gather.library.listPapersByIds(allPaperIds);
            for (const it of items) {
              if (!it.deletedAt) validIds.add(it.id);
              if (it.title) titlesRef.current.set(it.id, it.title);
            }
          } catch { /* opening will surface errors */ }
        }

        const initial = info.initialOpen;
        const openIds = (initial.paperIds ?? []).filter(id => validIds.has(id));
        for (const pid of openIds) {
          const existing = initialTabs.find(t => t.kind === 'paper' && t.paperId === pid);
          if (existing) {
            if (initial.splitPaperId && validIds.has(initial.splitPaperId) && !existing.splitPaperId) existing.splitPaperId = initial.splitPaperId;
          } else {
            const t: Tab = { id: nextTabId('paper'), kind: 'paper', paperId: pid, splitPaperId: null, title: titlesRef.current.get(pid) ?? '文献' };
            if (initial.splitPaperId && validIds.has(initial.splitPaperId)) t.splitPaperId = initial.splitPaperId;
            initialTabs.push(t);
          }
        }
        initialTabs.forEach((t, i) => {
          if (t.kind === 'paper' && t.paperId && !validIds.has(t.paperId)) {
            initialTabs.splice(i, 1);
          } else if (t.kind === 'paper' && t.splitPaperId && !validIds.has(t.splitPaperId)) {
            t.splitPaperId = null;
          }
        });
        if (!initialTabs.some(t => t.pinned)) {
          initialTabs.unshift({ id: 'library-main', kind: 'library', title: '文库', pinned: true });
          activeIndex += 1;
        }
        activeIndex = Math.min(activeIndex, initialTabs.length - 1);

        setTabs(initialTabs);
        setActiveTabId(initialTabs[activeIndex]?.id ?? initialTabs[0].id);
        setBootstrap(info);

        if (initial.deepLink && validIds.has(initial.deepLink.paperId)) {
          const dl = initial.deepLink;
          const target = initialTabs.find(t => t.kind === 'paper' && t.paperId === dl.paperId);
          if (!target) {
            const t: Tab = { id: nextTabId('paper'), kind: 'paper', paperId: dl.paperId, splitPaperId: null, title: titlesRef.current.get(dl.paperId) ?? '文献' };
            setTabs(prev => [...prev, t]);
            setActiveTabId(t.id);
          } else {
            setActiveTabId(target.id);
          }
          pendingFocusRef.current.set(dl.paperId, { pageIndex: dl.pageIndex, annotationId: dl.annotationId });
        }
        void refreshStats();
      } catch (err) {
        if (!disposed) toast(`初始化失败：${errorMessage(err)}`);
      }
    })();
    return () => {
      disposed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- theme / density ---------- */

  useEffect(() => {
    document.documentElement.dataset.theme = uiPrefs.theme;
    document.documentElement.dataset.density = uiPrefs.density;
  }, [uiPrefs.theme, uiPrefs.density]);

  const setUiPrefs = useCallback((patch: Partial<UiPreferences>) => {
    setUiPrefsState(prev => {
      const next = { ...prev, ...patch };
      void window.gather.settings.set('uiPreferences', next).catch(() => undefined);
      return next;
    });
  }, []);

  /* ---------- session tabs persistence (primary window only) ---------- */

  const persistSession = useDebouncedCallback((currentTabs: Tab[], activeIdx: number) => {
    if (!bootstrapRef.current?.isPrimaryWindow) return;
    const session: SavedSessionTabs = {
      tabs: currentTabs.map<SavedTabDescriptor>(t => ({
        id: t.id,
        kind: t.kind,
        paperId: t.paperId,
        title: t.title,
        pinned: t.pinned,
      })),
      activeIndex: activeIdx,
      updatedAt: new Date().toISOString(),
    };
    void window.gather.app.saveSessionTabs(session).catch(() => undefined);
  }, 350);

  useEffect(() => {
    if (!bootstrap || tabs.length === 0) return;
    const idx = tabs.findIndex(t => t.id === activeTabId);
    persistSession(tabs, Math.max(0, idx));
  }, [tabs, activeTabId, bootstrap, persistSession]);

  /* ---------- library change tick + titles ---------- */

  useEffect(() => {
    if (!bootstrap) return;
    const off = window.gather.library.onLibraryChanged(() => {
      setLibraryTick(t => t + 1);
      void refreshStats();
    });
    return off;
  }, [bootstrap, refreshStats]);

  useEffect(() => {
    if (libraryTick === 0) return;
    const ids = [...new Set(tabsRef.current.flatMap(t => [t.paperId, t.splitPaperId]).filter((v): v is string => Boolean(v)))];
    if (ids.length === 0) return;
    void window.gather.library.listPapersByIds(ids).then(items => {
      for (const it of items) {
        if (it.title) titlesRef.current.set(it.id, it.title);
      }
      setTabs(prev => prev.map(t => {
        if (t.kind === 'paper' && t.paperId) {
          const fresh = titlesRef.current.get(t.paperId);
          return fresh && fresh !== t.title ? { ...t, title: fresh } : t;
        }
        return t;
      }));
    }).catch(() => undefined);
  }, [libraryTick]);

  /* ---------- cross-window events ---------- */

  const openPaperImplRef = useRef<(paperId: string, opts?: { focus?: PaperFocusRequest }) => void>(() => undefined);

  useEffect(() => {
    if (!bootstrap) return;
    const offMenu = window.gather.app.onMenuAction(action => {
      runCommandRef.current(action);
    });
    const offDeep = window.gather.app.onDeepLink((link: PaperDeepLink) => {
      openPaperImplRef.current(link.paperId, { focus: { pageIndex: link.pageIndex, annotationId: link.annotationId } });
    });
    const offOpen = window.gather.app.onOpenPapers((payload: InitialOpenPayload) => {
      for (const pid of payload.paperIds ?? []) openPaperImplRef.current(pid);
      if (payload.deepLink) {
        openPaperImplRef.current(payload.deepLink.paperId, { focus: { pageIndex: payload.deepLink.pageIndex, annotationId: payload.deepLink.annotationId } });
      }
    });
    const offRoot = window.gather.app.onLibraryRootChanged(newRoot => {
      setBootstrap(prev => (prev ? { ...prev, libraryRoot: newRoot } : prev));
      setLibraryTick(t => t + 1);
      void refreshStats();
      toast(`文献库已切换至 ${newRoot}`);
    });
    const offSettings = window.gather.settings.onSettingsChanged(({ keys }) => {
      if (keys.includes('uiPreferences')) {
        void window.gather.settings.get<Partial<UiPreferences>>('uiPreferences').then(p => {
          if (p) setUiPrefsState({ ...DEFAULT_UI_PREFS, ...p });
        }).catch(() => undefined);
      }
    });
    return () => {
      offMenu();
      offDeep();
      offOpen();
      offRoot();
      offSettings();
    };
  }, [bootstrap, refreshStats, toast]);

  /* ---------- tab operations ---------- */

  const setActiveTab = useCallback((id: string) => {
    setActiveTabId(id);
  }, []);

  const openLibraryTab = useCallback(() => {
    const first = tabsRef.current.find(t => t.kind === 'library');
    if (first) {
      setActiveTabId(first.id);
      return;
    }
    const t: Tab = { id: nextTabId('library'), kind: 'library', title: '文库' };
    setTabs(prev => [...prev, t]);
    setActiveTabId(t.id);
  }, []);

  const openSettingsTab = useCallback(() => {
    const existing = tabsRef.current.find(t => t.kind === 'settings');
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }
    const t: Tab = { id: nextTabId('settings'), kind: 'settings', title: '设置' };
    setTabs(prev => [...prev, t]);
    setActiveTabId(t.id);
  }, []);

  const openPaper = useCallback((paperId: string, opts?: { focus?: PaperFocusRequest }) => {
    const existing = tabsRef.current.find(t => t.kind === 'paper' && t.paperId === paperId);
    if (existing) {
      setActiveTabId(existing.id);
      if (opts?.focus) deliverFocusRef.current(paperId, opts.focus);
      return;
    }
    const title = titlesRef.current.get(paperId) ?? '文献';
    const t: Tab = { id: nextTabId('paper'), kind: 'paper', paperId, splitPaperId: null, title };
    setTabs(prev => [...prev, t]);
    setActiveTabId(t.id);
    if (opts?.focus) pendingFocusRef.current.set(paperId, opts.focus);
    void window.gather.library.listPapersByIds([paperId]).then(items => {
      const fresh = items[0]?.title;
      if (fresh) {
        titlesRef.current.set(paperId, fresh);
        setTabs(prev => prev.map(x => (x.id === t.id ? { ...x, title: fresh } : x)));
      }
    }).catch(() => undefined);
  }, []);
  const openPaperRef = useRef(openPaper);
  openPaperRef.current = openPaper;
  openPaperImplRef.current = openPaper;

  const deliverFocusRef = useRef<(paperId: string, req: PaperFocusRequest) => void>(() => undefined);

  const setSplit = useCallback((tabId: string, splitPaperId: string | null) => {
    setTabs(prev => prev.map(t => (t.id === tabId ? { ...t, splitPaperId, mirrorToken: splitPaperId ? t.mirrorToken : undefined } : t)));
  }, []);

  const startMirrorSplit = useCallback((tabId: string, paperId: string) => {
    setTabs(prev => prev.map(t => (t.id === tabId ? { ...t, splitPaperId: paperId, mirrorToken: (t.mirrorToken ?? 0) + 1 } : t)));
  }, []);

  const openSplitWithPaper = useCallback((targetPaperId: string) => {
    const cur = tabsRef.current.find(t => t.id === activeTabIdRef.current);
    if (cur?.kind === 'paper' && cur.paperId && cur.paperId !== targetPaperId) {
      setSplit(cur.id, targetPaperId);
      return;
    }
    const recent = tabsRef.current.find(t => t.id === recentPaperTabIdRef.current && t.kind === 'paper' && t.paperId && t.paperId !== targetPaperId)
      ?? [...tabsRef.current].reverse().find(t => t.kind === 'paper' && t.paperId && t.paperId !== targetPaperId);
    if (recent) {
      setActiveTabId(recent.id);
      setSplit(recent.id, targetPaperId);
      return;
    }
    openPaperRef.current(targetPaperId);
  }, [setSplit]);
  const openSplitWithPaperRef = useRef(openSplitWithPaper);
  openSplitWithPaperRef.current = openSplitWithPaper;

  const closeTab = useCallback((tabId: string) => {
    const t = tabsRef.current.find(x => x.id === tabId);
    if (!t || t.pinned) return;
    closedStackRef.current = [
      { id: t.id, kind: t.kind, paperId: t.paperId, title: t.title, pinned: t.pinned },
      ...closedStackRef.current,
    ].slice(0, 24);
    const idx = tabsRef.current.findIndex(x => x.id === tabId);
    const remaining = tabsRef.current.filter(x => x.id !== tabId);
    setTabs(remaining.length > 0 ? remaining : [{ id: 'library-main', kind: 'library', title: '文库', pinned: true }]);
    if (activeTabIdRef.current === tabId) {
      const target = remaining[Math.max(0, idx - 1)] ?? remaining[remaining.length - 1];
      if (target) setActiveTabId(target.id);
    }
  }, []);

  const reopenTab = useCallback(() => {
    const [entry, ...rest] = closedStackRef.current;
    if (!entry) {
      toast('没有可重新打开的标签页');
      return;
    }
    closedStackRef.current = rest;
    if (entry.kind === 'settings') {
      openSettingsTab();
      return;
    }
    if (entry.kind === 'library') {
      openLibraryTab();
      return;
    }
    const pid = entry.paperId;
    if (!pid) return;
    void (async () => {
      try {
        const p = await window.gather.library.getPaper(pid);
        if (!p || p.deletedAt) {
          toast('该文献已不存在，无法重新打开');
          return;
        }
        openPaperRef.current(pid);
      } catch (err) {
        toast(errorMessage(err));
      }
    })();
  }, [openLibraryTab, openSettingsTab, toast]);

  const cycleTab = useCallback((dir: 1 | -1) => {
    const list = tabsRef.current;
    if (list.length <= 1) return;
    const idx = list.findIndex(t => t.id === activeTabIdRef.current);
    const next = list[(idx + dir + list.length) % list.length];
    if (next) setActiveTabId(next.id);
  }, []);

  /* ---------- overlay plumbing ---------- */

  const pushOverlay = useCallback(() => setOverlayDepth(d => d + 1), []);
  const popOverlay = useCallback(() => setOverlayDepth(d => Math.max(0, d - 1)), []);
  const pushEscape = useCallback((fn: () => void) => {
    escapeStackRef.current.push(fn);
    return () => {
      const arr = escapeStackRef.current;
      const i = arr.lastIndexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    };
  }, []);

  const overlayApi: OverlayApi = useMemo(() => ({
    pushOverlay,
    popOverlay,
    pushEscape,
  }), [pushOverlay, popOverlay, pushEscape]);

  const menuApi = useMemo(() => ({
    show: (state: MenuStateInput) => setMenuState(state),
  }), []);

  const confirm = useCallback((req: Omit<ConfirmRequest, 'resolve'>) => {
    return new Promise<boolean>(resolve => {
      setConfirmReq({ ...req, resolve });
    });
  }, []);

  /* ---------- focus / scope registries ---------- */

  const deliverFocus = useCallback((paperId: string, req: PaperFocusRequest) => {
    const set = focusRegistryRef.current.get(paperId);
    if (set && set.size > 0) {
      for (const fn of set) fn(req);
    } else {
      pendingFocusRef.current.set(paperId, req);
    }
  }, []);
  deliverFocusRef.current = deliverFocus;

  const registerPaperFocus = useCallback((paperId: string, fn: (req: PaperFocusRequest) => void) => {
    let set = focusRegistryRef.current.get(paperId);
    if (!set) {
      set = new Set();
      focusRegistryRef.current.set(paperId, set);
    }
    set.add(fn);
    const pending = pendingFocusRef.current.get(paperId);
    if (pending) {
      pendingFocusRef.current.delete(paperId);
      queueMicrotask(() => fn(pending));
    }
    return () => {
      set?.delete(fn);
    };
  }, []);

  const registerCommandScope = useCallback((scope: 'library' | 'reader', fn: (id: string) => boolean) => {
    scopeHandlersRef.current[scope] = fn;
    return () => {
      if (scopeHandlersRef.current[scope] === fn) scopeHandlersRef.current[scope] = undefined;
    };
  }, []);

  const setSelectedIdsProvider = useCallback((fn: () => string[]) => {
    selectedIdsRef.current = fn;
  }, []);

  const getSelectedIds = useCallback(() => selectedIdsRef.current(), []);

  const markReaderParsed = useCallback((paperId: string, digest: string) => {
    readerParsedRef.current.set(paperId, digest);
  }, []);

  const bumpSearchFocus = useCallback(() => setSearchFocusTick(t => t + 1), []);

  const titleForPaper = useCallback((paperId: string) => titlesRef.current.get(paperId) ?? null, []);

  /* ---------- commands ---------- */

  const toggleLeft = useCallback(() => {
    setLeftCollapsed(prev => {
      localStorage.setItem('gather.leftCollapsed', prev ? '0' : '1');
      return !prev;
    });
  }, []);
  const toggleDetails = useCallback(() => {
    setDetailsCollapsed(prev => {
      localStorage.setItem('gather.detailsCollapsed', prev ? '0' : '1');
      return !prev;
    });
  }, []);

  const copyCitation = useCallback(async (inText: boolean) => {
    const ids = selectedIdsRef.current();
    if (ids.length === 0) {
      toast('请先在文献列表中选择文献');
      return;
    }
    try {
      const { text } = await window.gather.cite.copy({
        paperIds: ids,
        style: inText ? undefined : uiPrefsRef.current.citationStyle,
        inText,
      });
      const ok = await copyText(text);
      toast(ok ? (inText ? '已复制文内引用' : '已复制书目引用') : '复制失败');
    } catch (err) {
      toast(errorMessage(err));
    }
  }, [toast]);

  const exportSelected = useCallback(async (format: 'bibtex' | 'ris' | 'csl-json' = 'bibtex') => {
    const ids = selectedIdsRef.current();
    if (ids.length === 0) {
      toast('请先在文献列表中选择文献');
      return;
    }
    try {
      const { content, suggestedName } = await window.gather.library.exportFormats(ids, format);
      const res = await window.gather.library.saveTextFile(content, suggestedName, [
        { name: 'BibTeX', extensions: ['bib'] },
        { name: 'RIS', extensions: ['ris'] },
        { name: 'CSL JSON', extensions: ['json'] },
      ]);
      toast(res.saved ? `已导出到 ${res.path}` : '已取消导出');
    } catch (err) {
      toast(errorMessage(err));
    }
  }, [toast]);

  const runCommand = useCallback((id: string) => {
    if (id === 'overlay.escape') {
      const fn = escapeStackRef.current.pop();
      fn?.();
      return;
    }
    if (id.startsWith('library.') || id.startsWith('reader.')) {
      const scope = id.startsWith('library.') ? 'library' : 'reader';
      const handler = scopeHandlersRef.current[scope];
      if (handler && handler(id)) return;
      if (id === 'library.openNewWindow') {
        const ids = selectedIdsRef.current();
        if (ids.length === 1) void window.gather.app.newWindow({ paperId: ids[0] });
        return;
      }
      if (id === 'library.openSplit') {
        const ids = selectedIdsRef.current();
        if (ids.length === 1) openSplitWithPaperRef.current(ids[0]);
        return;
      }
      return;
    }
    switch (id) {
      case 'window.new':
      case 'window.newShift':
        void window.gather.app.newWindow().catch(err => toast(errorMessage(err)));
        break;
      case 'tab.new':
        openLibraryTab();
        break;
      case 'tab.reopen':
        reopenTab();
        break;
      case 'tab.close': {
        const t = tabsRef.current.find(x => x.id === activeTabIdRef.current);
        if (t) closeTab(t.id);
        break;
      }
      case 'tab.next':
        cycleTab(1);
        break;
      case 'tab.prev':
        cycleTab(-1);
        break;
      case 'palette.open':
        setQuickOpen(true);
        break;
      case 'app.search':
        openLibraryTab();
        bumpSearchFocus();
        break;
      case 'app.settings':
        openSettingsTab();
        break;
      case 'app.help':
        setHelpOpen(true);
        break;
      case 'cite.copyBib':
        void copyCitation(false);
        break;
      case 'cite.copyInText':
        void copyCitation(true);
        break;
      case 'left.toggle':
        toggleLeft();
        break;
      case 'app.undo':
        void runUndo();
        break;
      case 'view.toggleTheme':
        setUiPrefs({ theme: uiPrefsRef.current.theme === 'dark' ? 'light' : 'dark' });
        break;
      case 'view.toggleDensity':
        setUiPrefs({ density: uiPrefsRef.current.density === 'compact' ? 'comfortable' : 'compact' });
        break;
      case 'file.importPdf':
        setImportKind('pdf');
        break;
      case 'file.importFolder':
        setImportKind('folder');
        break;
      case 'file.importIdentifier':
        setImportKind('identifier');
        break;
      case 'file.importText':
        setImportKind('text');
        break;
      case 'file.exportSelected':
        void exportSelected('bibtex');
        break;
      default:
        break;
    }
  }, [bumpSearchFocus, closeTab, copyCitation, cycleTab, exportSelected, openLibraryTab, openSettingsTab, reopenTab, runUndo, setSplit, setUiPrefs, toast, toggleLeft]);

  const runCommandRef = useRef(runCommand);
  runCommandRef.current = runCommand;

  /* ---------- global keydown ---------- */

  useEffect(() => {
    if (!bootstrap) return;
    let lastCompositionEnd = 0;
    const onCompositionEnd = (): void => {
      lastCompositionEnd = Date.now();
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (isImeComposing(e)) return;
      if (shouldIgnoreEnterAfterComposition(e.key, Date.now(), lastCompositionEnd)) return;
      const activeTab = tabsRef.current.find(t => t.id === activeTabIdRef.current);
      const kind = activeTab?.kind === 'paper' ? 'paper' : activeTab?.kind === 'library' ? 'library' : 'special';
      const scopes = activeScopesForState({
        overlayOpen: overlayDepthRef.current > 0 || menuStateRef.current !== null,
        activeTabKind: kind,
      });
      const def = shortcutRegistry.resolve(e, scopes, {});
      if (!def) return;
      if (def.id === 'app.undo' && isEditableTarget(e.target)) return;
      e.preventDefault();
      runCommandRef.current(def.id);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('compositionend', onCompositionEnd);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('compositionend', onCompositionEnd);
    };
  }, [bootstrap]);

  /* ---------- background full-text indexer (primary window only) ---------- */

  const indexerRef = useRef<LibraryIndexer | null>(null);
  useEffect(() => {
    if (!bootstrap || !bootstrap.isPrimaryWindow || indexerRef.current) return;
    const indexer = new LibraryIndexer({
      isParsed: digest => {
        for (const d of readerParsedRef.current.values()) if (d === digest) return true;
        return false;
      },
      onStatus: setIndexStatus,
      onDone: () => setLibraryTick(t => t + 1),
    });
    indexerRef.current = indexer;
    return () => {
      indexer.dispose();
      indexerRef.current = null;
    };
  }, [bootstrap]);

  const startIndexer = useCallback(() => {
    indexerRef.current?.start();
  }, []);
  const cancelIndexer = useCallback(() => {
    indexerRef.current?.cancel();
  }, []);

  useEffect(() => {
    if (!bootstrap?.isPrimaryWindow) return;
    const t = setTimeout(() => indexerRef.current?.start(), 8000);
    return () => clearTimeout(t);
  }, [bootstrap, libraryTick]);

  /* ---------- misc ---------- */

  const closeImport = useCallback(() => setImportKind(null), []);

  /* ---------- render ---------- */

  const api: WorkspaceApi = useMemo(() => ({
    bootstrap: bootstrap!,
    tabs,
    activeTabId,
    activeTab: tabs.find(t => t.id === activeTabId) ?? tabs[0],
    stats,
    uiPrefs,
    libraryTick,
    indexStatus,
    leftCollapsed,
    detailsCollapsed,
    toasts,
    overlayDepth,
    searchFocusTick,
    setUiPrefs,
    toggleLeft,
    toggleDetails,
    toast,
    undoToast,
    dismissToast,
    runUndo,
    confirm,
    showMenu: menuApi.show,
    openLibraryTab,
    openSettingsTab,
    setActiveTab,
    openPaper,
    setSplit,
    startMirrorSplit,
    openSplitWithPaper,
    closeTab,
    reopenTab,
    cycleTab,
    runCommand,
    openImport: setImportKind,
    closeImport,
    importKind,
    quickOpen,
    setQuickOpen,
    duplicatesOpen,
    setDuplicatesOpen,
    helpOpen,
    setHelpOpen,
    registerCommandScope,
    registerPaperFocus,
    setSelectedIdsProvider,
    getSelectedIds,
    markReaderParsed,
    startIndexer,
    cancelIndexer,
    bumpSearchFocus,
    titleForPaper,
    pushOverlay,
    popOverlay,
    pushEscape,
  }), [
    activeTabId, bootstrap, cancelIndexer, closeImport, confirm, cycleTab, detailsCollapsed, dismissToast,
    duplicatesOpen, getSelectedIds, helpOpen, importKind, indexStatus, libraryTick, leftCollapsed, markReaderParsed,
    menuApi, openLibraryTab, openPaper, openSettingsTab, openSplitWithPaper, setActiveTab, overlayDepth, popOverlay, pushEscape, pushOverlay,
    quickOpen, registerCommandScope, registerPaperFocus, reopenTab, runCommand, runUndo, searchFocusTick,
    setSelectedIdsProvider, setSplit, startMirrorSplit, setUiPrefs, setQuickOpen, setDuplicatesOpen, setHelpOpen,
    stats, startIndexer, tabs, titleForPaper, toast, toasts, toggleDetails, toggleLeft, uiPrefs, undoToast,
  ]);

  if (!bootstrap) {
    return (
      <div className="app-root" role="status" aria-label="正在启动">
        <div className="empty-state">
          <div className="big">正在启动 Gather…</div>
          <div>首次启动会初始化文献库。</div>
        </div>
      </div>
    );
  }

  return (
    <WorkspaceContext.Provider value={api}>
      <OverlayProvider value={overlayApi}>
        <MenuProvider value={menuApi}>
          {children}
          <MenuHost state={menuState} onDismiss={() => setMenuState(null)} />
          <ToastHost />
          {confirmReq ? (
            <ConfirmHost
              req={confirmReq}
              onDone={ok => {
                confirmReq.resolve(ok);
                setConfirmReq(null);
              }}
            />
          ) : null}
        </MenuProvider>
      </OverlayProvider>
    </WorkspaceContext.Provider>
  );
}

function ConfirmHost({ req, onDone }: { req: ConfirmRequest; onDone: (ok: boolean) => void }): ReactNode {
  useOpenOverlay(() => onDone(false), true);
  return (
    <div className="overlay-backdrop" style={{ zIndex: 160 }}>
      <div className="modal narrow" role="alertdialog" aria-modal="true" aria-label={req.title}>
        <div className="modal-head">
          <h2>{req.title}</h2>
        </div>
        <div className="modal-body" style={{ fontSize: 13, lineHeight: 1.6, color: 'var(--text-2)' }}>{req.message}</div>
        <div className="modal-foot">
          <button className="btn" onClick={() => onDone(false)}>取消</button>
          <button className={req.danger ? 'btn danger' : 'btn primary'} onClick={() => onDone(true)}>
            {req.confirmLabel ?? '确定'}
          </button>
        </div>
      </div>
    </div>
  );
}
