import type {
  AiConversationSummary,
  AiMessageRecord,
  AnnotationInput,
  AnnotationKind,
  AnnotationRecord,
  AnnotationUpdateInput,
  CollectionRecord,
  DeepLinkTarget,
  DuplicateGroup,
  LibraryChangeEvent,
  LibraryStats,
  PaperLayout,
  PaperListItem,
  PaperMetadataInput,
  PaperRecord,
  PaperTagRef,
  PaperUpdateInput,
  ReadState,
  ReadingStateRecord,
  RectFraction,
  SearchPapersOptions,
  SearchPapersResult,
  SearchScope,
  SmartView,
  Snippet,
  SortField,
  TagRecord,
  UndoResult,
} from '@gather/core/library';
import type { CollectionPatch, TagSelectorFilter } from '@gather/core/library';
import type { BibliographicItem, CitationStyleId } from '@gather/core';
import type {
  ExtractedCaption,
  KeySentence,
  PaperSection,
} from '@gather/paper-core';
import type {
  LocalPaperOverview,
  LlmPreset,
  MetadataCandidate,
  TranslateEngine,
  TranslateResult,
} from '@gather/core/services';
import type { LegacyMigrationResult } from '@gather/core/library';

export type {
  AiConversationSummary,
  AiMessageRecord,
  AnnotationInput,
  AnnotationKind,
  AnnotationRecord,
  AnnotationUpdateInput,
  BibliographicItem,
  CitationStyleId,
  CollectionPatch,
  CollectionRecord,
  DeepLinkTarget,
  DuplicateGroup,
  ExtractedCaption,
  KeySentence,
  LibraryChangeEvent,
  LibraryStats,
  LocalPaperOverview,
  LlmPreset,
  MetadataCandidate,
  PaperLayout,
  PaperListItem,
  PaperMetadataInput,
  PaperRecord,
  PaperSection,
  PaperTagRef,
  PaperUpdateInput,
  ReadState,
  ReadingStateRecord,
  RectFraction,
  SearchPapersOptions,
  SearchPapersResult,
  SearchScope,
  SmartView,
  Snippet,
  SortField,
  TagRecord,
  TagSelectorFilter,
  TranslateEngine,
  TranslateResult,
  UndoResult,
};

export interface IpcErrorShape {
  code: string;
  message: string;
  current?: unknown;
}

export type IpcEnvelope<T> = { ok: true; data: T } | { ok: false; error: IpcErrorShape };

export interface PaperDeepLink {
  paperId: string;
  pageIndex: number | null;
  annotationId: string | null;
}

export interface InitialOpenPayload {
  paperIds: string[];
  deepLink?: PaperDeepLink | null;
  splitPaperId?: string | null;
}

export interface SavedTabDescriptor {
  id: string;
  kind: 'library' | 'paper' | 'settings';
  paperId?: string;
  title?: string;
  pinned?: boolean;
}

export interface SavedSessionTabs {
  tabs: SavedTabDescriptor[];
  activeIndex: number;
  updatedAt: string;
}

export type ImportMode = 'managed' | 'linked';

export interface BootstrapInfo {
  appVersion: string;
  platform: NodeJS.Platform;
  windowId: number;
  isPrimaryWindow: boolean;
  libraryRoot: string;
  defaultLibraryRoot: string;
  userDataDir: string;
  importMode: ImportMode;
  migration: LegacyMigrationResult | null;
  safeStorageAvailable: boolean;
  sessionTabs: SavedSessionTabs | null;
  initialOpen: InitialOpenPayload;
}

export interface ImportItemError {
  path: string;
  error: string;
}

export interface ImportSummary {
  imported: PaperRecord[];
  already: number;
  restored: number;
  errors: ImportItemError[];
}

export interface ImportTextSummary {
  created: PaperRecord[];
  duplicates: number;
  total: number;
}

export interface ImportOptions {
  mode?: ImportMode;
  collectionIds?: string[];
  tags?: string[];
}

export interface ImportCandidateResult {
  paper: PaperRecord;
  pdfDownloaded: boolean;
  pdfError: string | null;
}

export interface PdfInfoFallbackDto {
  title: string | null;
  authors: string[];
  subject: string | null;
  keywords: string[];
  doi: string | null;
  arxivId: string | null;
}

export interface PdfSourceInfo {
  paperId: string;
  url: string;
  digest: string;
  filePath: string;
  fileName: string;
  repaired: boolean;
  missingContentPages: number[];
  recoveredObjects: number;
  size: number;
  info: PdfInfoFallbackDto;
}

/** Compact, structured-cloneable paper structure persisted per digest for instant reopen. */
export interface ParsedStructureCache {
  parserRevision: string;
  sourceSize: number | null;
  titleGuess: string | null;
  authorsGuess: string[];
  abstract: string | null;
  keywords: string[];
  outline: Array<{ title: string; page: number; level: number; label: string }>;
  references: Array<{ index: number; raw: string; doi: string | null; arxiv: string | null; year: number | null; title: string | null }>;
  captions: ExtractedCaption[];
  sections: PaperSection[];
  keySentences: KeySentence[];
  bodyFontSize: number;
}

export interface TranslateSettings {
  engine: TranslateEngine;
  targetLang: string;
  sourceLang: string;
  glossary: Record<string, string>;
  keepOriginalTerms: string[];
  customBaseUrl: string;
  customModel: string;
}

/** One text block of a PDF page for the bilingual mirror mode (对照翻译). */
export interface TranslateBlockRequestItem {
  /** Stable block id within the page (e.g. `b12`). */
  key: string;
  text: string;
}

/** Progressive per-block translation event pushed to the requesting window. */
export interface TranslateBlockDelta {
  requestId: string;
  key: string;
  text?: string;
  engine?: string;
  error?: string;
}

/** Progress of an open-access PDF download attached to an existing entry. */
export interface MetaDownloadProgress {
  paperId: string;
  loadedBytes: number;
  totalBytes: number | null;
}

/** Final event of a translateBlocks request. */
export interface TranslateBlockDone {
  requestId: string;
  ok: number;
  failed: number;
  aborted?: boolean;
}

export interface LlmSettingsPublic {
  profileId: string;
  baseUrl: string;
  model: string;
}

export interface AiConfigInfo {
  settings: LlmSettingsPublic;
  hasApiKey: boolean;
  safeStorageAvailable: boolean;
  presets: LlmPreset[];
}

export interface AiAskRequest {
  requestId: string;
  paperId?: string;
  conversationId: string;
  question: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  selectedText?: string;
  contextSnippet?: string;
  focusPageIndex?: number;
  mode?: 'qa' | 'explain' | 'summary';
  persist?: boolean;
}

export interface AiChunkEvent {
  requestId: string;
  delta: string;
}

export interface AiDoneEvent {
  requestId: string;
  text: string;
  aborted: boolean;
}

export interface AiAskResult {
  text: string;
  aborted: boolean;
  citations: Array<{ pageNumber: number; pageIndex: number }>;
}

export interface NoteFilePayload {
  paperId: string;
  path: string;
  content: string;
  mtimeMs: number;
  noteVersion: number;
}

export interface NoteExternalChangeEvent {
  paperId: string;
  mtimeMs: number;
  noteVersion: number;
}

export interface MetadataLookupResult {
  candidates: MetadataCandidate[];
  fromCache: boolean;
  stale: boolean;
}

export interface CitationCopyOptions {
  paperIds: string[];
  style?: CitationStyleId;
  inText?: boolean;
  narrative?: boolean;
}

export interface WindowNewOptions {
  paperId?: string;
  pageIndex?: number;
  annotationId?: string;
  splitPaperId?: string;
}

export type ThemeMode = 'light' | 'dark';

export interface UiPreferences {
  theme: ThemeMode;
  density: 'compact' | 'comfortable';
  citationStyle: CitationStyleId;
  autoLookupMetadata: boolean;
}

export interface GatherApi {
  app: {
    bootstrap(): Promise<BootstrapInfo>;
    newWindow(opts?: WindowNewOptions): Promise<{ windowId: number }>;
    closeWindow(): Promise<void>;
    setImportMode(mode: ImportMode): Promise<void>;
    saveSessionTabs(session: SavedSessionTabs): Promise<void>;
    onMenuAction(cb: (action: string) => void): () => void;
    onDeepLink(cb: (link: PaperDeepLink) => void): () => void;
    onOpenPapers(cb: (payload: InitialOpenPayload) => void): () => void;
    onLibraryRootChanged(cb: (libraryRoot: string) => void): () => void;
  };
  library: {
    search(opts: SearchPapersOptions): Promise<SearchPapersResult>;
    getPaper(id: string): Promise<PaperRecord | null>;
    listPapersByIds(ids: string[]): Promise<PaperListItem[]>;
    createPaper(input: PaperMetadataInput & { digest?: string; collectionIds?: string[]; tags?: string[]; starred?: boolean }): Promise<PaperRecord>;
    updatePaper(id: string, patch: PaperUpdateInput, expectedVersion?: number): Promise<PaperRecord>;
    softDelete(ids: string[]): Promise<number>;
    restoreTrash(ids: string[]): Promise<PaperRecord[]>;
    permanentDelete(ids: string[], confirmed: boolean): Promise<{ deletedIds: string[]; quarantinedCount: number }>;
    undo(batchId?: string): Promise<UndoResult>;
    undoState(): Promise<{ canUndo: boolean; summary: string | null }>;
    stats(): Promise<LibraryStats>;
    resolvePaperId(id: string): Promise<string | null>;
    importPaths(paths: string[], opts?: ImportOptions): Promise<ImportSummary>;
    importDialog(opts?: ImportOptions): Promise<ImportSummary>;
    importFolderDialog(opts?: ImportOptions): Promise<ImportSummary>;
    importText(text: string, format: 'bibtex' | 'ris' | 'csl-json', opts?: ImportOptions): Promise<ImportTextSummary>;
    importTextDialog(opts?: ImportOptions): Promise<ImportTextSummary & { cancelled?: boolean }>;
    importCandidate(candidate: MetadataCandidate, opts?: { downloadPdf?: boolean } & ImportOptions): Promise<ImportCandidateResult>;
    exportFormats(paperIds: string[], format: 'bibtex' | 'ris' | 'csl-json'): Promise<{ content: string; suggestedName: string }>;
    saveTextFile(content: string, defaultName: string, filters?: Array<{ name: string; extensions: string[] }>): Promise<{ saved: boolean; path?: string }>;
    saveParsedStructure(paperId: string, input: {
      pageTexts?: string[];
      pageCount?: number;
      metadata?: PaperMetadataInput;
      parserRevision?: string;
      pageCountOnly?: boolean;
    }): Promise<PaperRecord>;
    onLibraryChanged(cb: (ev: LibraryChangeEvent) => void): () => void;
  };
  pdf: {
    source(paperId: string): Promise<PdfSourceInfo>;
    repair(paperId: string): Promise<PdfSourceInfo>;
    loadStructure(digest: string): Promise<ParsedStructureCache | null>;
    saveStructure(digest: string, structure: ParsedStructureCache, sourceSize?: number | null): Promise<void>;
  };
  annotations: {
    list(paperId: string): Promise<AnnotationRecord[]>;
    create(paperId: string, input: AnnotationInput): Promise<AnnotationRecord>;
    update(id: string, patch: AnnotationUpdateInput, expectedVersion?: number): Promise<AnnotationRecord>;
    remove(ids: string[]): Promise<number>;
    restore(ids: string[]): Promise<number>;
    deepLinkTarget(annotationId: string, requestedPaperId?: string): Promise<DeepLinkTarget>;
  };
  notes: {
    read(paperId: string): Promise<NoteFilePayload>;
    write(paperId: string, content: string, expectedNoteVersion?: number): Promise<NoteFilePayload>;
    exportMarkdown(paperId: string, content: string): Promise<{ saved: boolean; path?: string }>;
    reveal(paperId: string): Promise<void>;
    onExternalChange(cb: (ev: NoteExternalChangeEvent) => void): () => void;
  };
  reading: {
    get(paperId: string): Promise<ReadingStateRecord | null>;
    save(paperId: string, state: Partial<Pick<ReadingStateRecord, 'pageIndex' | 'offsetRatio' | 'zoom' | 'layout' | 'scrollTop'>>): Promise<ReadingStateRecord>;
  };
  collections: {
    list(withCounts?: boolean): Promise<CollectionRecord[]>;
    create(input: { name: string; parentId?: string; color?: string | null }): Promise<CollectionRecord>;
    update(id: string, patch: CollectionPatch): Promise<CollectionRecord>;
    remove(id: string): Promise<void>;
    addPapers(paperIds: string[], collectionIds: string[]): Promise<number>;
    removePapers(paperIds: string[], collectionIds: string[]): Promise<number>;
  };
  tags: {
    list(): Promise<TagRecord[]>;
    selector(filter?: TagSelectorFilter): Promise<TagRecord[]>;
    add(paperIds: string[], tagNames: string[]): Promise<number>;
    remove(paperIds: string[], tagIds: string[]): Promise<number>;
    setColor(tagId: string, color: string | null): Promise<TagRecord>;
    rename(tagId: string, name: string): Promise<TagRecord>;
    removeTag(tagId: string): Promise<void>;
  };
  duplicates: {
    find(): Promise<DuplicateGroup[]>;
    merge(targetId: string, sourceIds: string[]): Promise<{ target: PaperRecord; mergedSourceIds: string[]; batchId: string }>;
  };
  cite: {
    preview(paperIds: string[], style: CitationStyleId): Promise<string>;
    copy(opts: CitationCopyOptions): Promise<{ text: string }>;
  };
  meta: {
    lookup(query: string, opts?: { type?: 'auto' | 'doi' | 'arxiv' | 'title' }): Promise<MetadataLookupResult>;
    lookupForPaper(paperId: string): Promise<MetadataLookupResult>;
    applyCandidate(paperId: string, candidate: MetadataCandidate, opts?: { downloadPdf?: boolean; expectedVersion?: number }): Promise<PaperRecord>;
    /** Download the open-access PDF (direct link when `url` is given, otherwise discovered from DOI/arXiv/title) and attach it. */
    downloadPdf(paperId: string, url?: string): Promise<PaperRecord>;
    /** Pick a local PDF file with the OS dialog and attach it to an existing entry. */
    attachPdfDialog(paperId: string): Promise<{ paper: PaperRecord | null; canceled: boolean }>;
    onDownloadProgress(cb: (progress: MetaDownloadProgress) => void): () => void;
  };
  translate: {
    translate(input: { requestId?: string; text: string; engine?: TranslateEngine; targetLang?: string; sourceLang?: string; skipTargetLanguage?: boolean }): Promise<TranslateResult>;
    cancel(requestId: string): Promise<boolean>;
    translateBlocks(input: { requestId: string; blocks: TranslateBlockRequestItem[]; engine?: TranslateEngine; targetLang?: string }): Promise<{ accepted: number }>;
    cancelBlocks(requestId: string): Promise<boolean>;
    onBlockDelta(cb: (delta: TranslateBlockDelta) => void): () => void;
    onBlockDone(cb: (done: TranslateBlockDone) => void): () => void;
  };
  ai: {
    getConfig(): Promise<AiConfigInfo>;
    saveConfig(input: { profileId: string; baseUrl: string; model: string; apiKey?: string; clearKey?: boolean }): Promise<AiConfigInfo>;
    testConnection(input?: { profileId?: string; baseUrl?: string; model?: string; apiKey?: string }): Promise<{ ok: true; latencyMs: number; model: string; preview: string }>;
    localOverview(input: {
      title: string;
      abstract?: string | null;
      keywords?: string[];
      sections?: PaperSection[];
      keySentences?: KeySentence[];
      captions?: ExtractedCaption[];
      pageCount?: number;
    }): Promise<LocalPaperOverview>;
    ask(input: AiAskRequest): Promise<AiAskResult>;
    stop(requestId: string): Promise<boolean>;
    conversations(paperId?: string): Promise<AiConversationSummary[]>;
    messages(conversationId: string): Promise<AiMessageRecord[]>;
    deleteConversation(conversationId: string): Promise<void>;
    onChunk(cb: (ev: AiChunkEvent) => void): () => void;
    onDone(cb: (ev: AiDoneEvent) => void): () => void;
  };
  settings: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    getMany(keys: string[]): Promise<Record<string, unknown>>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
    setLibraryRoot(newPath: string, allowCloudLibrary?: boolean): Promise<{ libraryRoot: string }>;
    pickLibraryRoot(): Promise<{ path: string | null }>;
    onSettingsChanged(cb: (ev: { keys: string[]; sourceWindowId: number }) => void): () => void;
  };
  shell: {
    openExternal(url: string): Promise<void>;
  };
  files: {
    getPathForFile(file: File): string;
  };
}

export const IPC_CHANNELS = {
  bootstrap: 'app:bootstrap',
  newWindow: 'window:new',
  closeWindow: 'window:close-self',
  setImportMode: 'app:set-import-mode',
  saveSessionTabs: 'app:save-session-tabs',
  menuAction: 'menu-action',
  deepLink: 'app:deep-link',
  openPapers: 'app:open-papers',
  libraryRootChanged: 'app:library-root-changed',

  search: 'lib:search',
  getPaper: 'lib:getPaper',
  listPapersByIds: 'lib:listPapersByIds',
  createPaper: 'lib:createPaper',
  updatePaper: 'lib:updatePaper',
  softDelete: 'lib:softDelete',
  restoreTrash: 'lib:restoreTrash',
  permanentDelete: 'lib:permanentDelete',
  undo: 'lib:undo',
  undoState: 'lib:undoState',
  stats: 'lib:stats',
  resolvePaperId: 'lib:resolvePaperId',
  importPaths: 'lib:importPaths',
  importDialog: 'lib:importDialog',
  importFolderDialog: 'lib:importFolderDialog',
  importText: 'lib:importText',
  importTextDialog: 'lib:importTextDialog',
  importCandidate: 'lib:importCandidate',
  exportFormats: 'lib:exportFormats',
  saveTextFile: 'lib:saveTextFile',
  saveParsedStructure: 'lib:saveParsedStructure',
  libraryChanged: 'library:changed',

  pdfSource: 'pdf:source',
  pdfRepair: 'pdf:repair',
  pdfLoadStructure: 'pdf:loadStructure',
  pdfSaveStructure: 'pdf:saveStructure',

  annList: 'ann:list',
  annCreate: 'ann:create',
  annUpdate: 'ann:update',
  annDelete: 'ann:delete',
  annRestore: 'ann:restore',
  annDeepLinkTarget: 'ann:deepLinkTarget',

  noteRead: 'note:read',
  noteWrite: 'note:write',
  noteExportMarkdown: 'note:exportMarkdown',
  noteReveal: 'note:openInFolder',
  noteExternalChange: 'note:external-change',

  readingGet: 'reading:get',
  readingSave: 'reading:save',

  listCollections: 'lib:listCollections',
  createCollection: 'lib:createCollection',
  updateCollection: 'lib:updateCollection',
  deleteCollection: 'lib:deleteCollection',
  addToCollections: 'lib:addToCollections',
  removeFromCollections: 'lib:removeFromCollections',

  listTags: 'lib:listTags',
  tagSelector: 'lib:tagSelector',
  addTags: 'lib:addTags',
  removeTags: 'lib:removeTags',
  setTagColor: 'lib:setTagColor',
  renameTag: 'lib:renameTag',
  deleteTag: 'lib:deleteTag',

  findDuplicates: 'lib:findDuplicates',
  mergePapers: 'lib:mergePapers',

  citePreview: 'cite:preview',
  citeCopy: 'cite:copy',

  metaLookup: 'meta:lookup',
  metaLookupForPaper: 'meta:lookupForPaper',
  metaApplyCandidate: 'meta:applyCandidate',
  metaDownloadPdf: 'meta:downloadPdf',
  metaAttachPdfDialog: 'meta:attachPdfDialog',
  metaDownloadProgress: 'meta:downloadProgress',

  trTranslate: 'tr:translate',
  trCancel: 'tr:cancel',
  trBlocks: 'tr:blocks',
  trBlocksCancel: 'tr:blocks-cancel',
  trBlocksDelta: 'tr:blocks-delta',
  trBlocksDone: 'tr:blocks-done',

  aiConfig: 'ai:config',
  aiSaveConfig: 'ai:saveConfig',
  aiTestConnection: 'ai:testConnection',
  aiLocalOverview: 'ai:localOverview',
  aiAsk: 'ai:ask',
  aiStop: 'ai:stop',
  aiConversations: 'ai:conversations',
  aiMessages: 'ai:messages',
  aiDeleteConversation: 'ai:deleteConversation',
  aiChunk: 'ai:chunk',
  aiDone: 'ai:done',

  settingsGet: 'settings:get',
  settingsGetMany: 'settings:getMany',
  settingsSet: 'settings:set',
  settingsDelete: 'settings:delete',
  setLibraryRoot: 'lib:setLibraryRoot',
  pickLibraryRoot: 'lib:pickLibraryRoot',
  settingsChanged: 'settings:changed',

  openExternal: 'shell:openExternal',
} as const;
