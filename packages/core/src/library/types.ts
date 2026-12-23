/**
 * Domain contracts for the Gather 0.3 library kernel.
 * Everything returned to callers is plain structured-cloneable data so it can
 * cross Electron IPC unchanged.
 */

export type PaperStorage = 'managed' | 'linked' | 'none';
export type ItemType = 'preprint' | 'journal' | 'conference' | 'book' | 'thesis' | 'report' | 'misc';
export type ReadState = 'unread' | 'reading' | 'read';
export type AnnotationKind = 'highlight' | 'underline' | 'strikethrough' | 'note' | 'area';
export type AnchorStatus = 'anchored' | 'unanchored' | 'orphaned';
export type AnnotationOrigin = 'user' | 'import' | 'pdf' | 'ai';
export type PaperLayout = 'continuous' | 'single' | 'two-page';

/** A highlight/snippet segment expressed as plain text + [start, end) ranges into `text`. Never HTML. */
export interface Snippet {
  text: string;
  ranges: Array<[number, number]>;
}

export interface PaperTagRef {
  id: string;
  name: string;
  color: string | null;
}

export interface PaperRecord {
  id: string;
  digest: string | null;
  storage: PaperStorage;
  /** Relative path inside library root for managed files, absolute path for linked files. */
  filePath: string | null;
  originPath: string | null;
  fileSize: number | null;
  fileMtimeMs: number | null;
  pageCount: number;
  itemType: ItemType;
  title: string;
  authors: string[];
  year: number | null;
  dateText: string | null;
  venue: string | null;
  publisher: string | null;
  volume: string | null;
  issue: string | null;
  pageRange: string | null;
  doi: string | null;
  arxivId: string | null;
  url: string | null;
  isbn: string | null;
  language: string | null;
  abstract: string | null;
  keywords: string[];
  citekey: string | null;
  starred: boolean;
  readState: ReadState;
  rating: number | null;
  /** True once the user edits bibliographic fields manually; auto-import stops overwriting them. */
  metadataManual: boolean;
  parserRevision: string | null;
  notePath: string | null;
  noteMtimeMs: number | null;
  noteVersion: number;
  notePlainText: string;
  extra: Record<string, unknown>;
  mergedInto: string | null;
  deletedAt: string | null;
  dateAdded: string;
  dateModified: string;
  lastReadAt: string | null;
  version: number;
}

export interface PaperListItem {
  id: string;
  digest: string | null;
  storage: PaperStorage;
  hasPdf: boolean;
  itemType: ItemType;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxivId: string | null;
  pageCount: number;
  starred: boolean;
  readState: ReadState;
  rating: number | null;
  dateAdded: string;
  dateModified: string;
  lastReadAt: string | null;
  deletedAt: string | null;
  mergedInto: string | null;
  version: number;
  tags: PaperTagRef[];
  collectionIds: string[];
  matchedPages?: Array<{ pageIndex: number; snippet: Snippet }>;
}

export interface PaperMetadataInput {
  itemType?: ItemType;
  title?: string;
  authors?: string[];
  year?: number | null;
  dateText?: string | null;
  venue?: string | null;
  publisher?: string | null;
  volume?: string | null;
  issue?: string | null;
  pageRange?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  url?: string | null;
  isbn?: string | null;
  language?: string | null;
  abstract?: string | null;
  keywords?: string[];
  citekey?: string | null;
}

export interface PaperUpdateInput extends PaperMetadataInput {
  starred?: boolean;
  readState?: ReadState;
  rating?: number | null;
}

export interface CollectionRecord {
  id: string;
  /** Empty string = root level (avoids NULL-unique pitfalls in SQLite). */
  parentId: string;
  name: string;
  color: string | null;
  sortIndex: number;
  version: number;
  dateAdded: string;
  dateModified: string;
  /** Filled by listCollections(true). */
  count?: number;
}

export interface TagRecord {
  id: string;
  name: string;
  color: string | null;
  count?: number;
}

export interface RectFraction {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AnnotationRecord {
  id: string;
  paperId: string;
  /** 0-based page index. */
  pageIndex: number;
  kind: AnnotationKind;
  color: string;
  rects: RectFraction[];
  /** Optional PDF-space geometry / text anchors for re-anchoring and cross-zoom precision. */
  positions: Record<string, unknown> | null;
  text: string;
  note: string;
  tags: string[];
  origin: AnnotationOrigin;
  pdfRefId: string | null;
  anchorStatus: AnchorStatus;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  version: number;
}

export interface AnnotationInput {
  id?: string;
  pageIndex: number;
  kind: AnnotationKind;
  color: string;
  rects: RectFraction[];
  positions?: Record<string, unknown> | null;
  text?: string;
  note?: string;
  tags?: string[];
  origin?: AnnotationOrigin;
  pdfRefId?: string | null;
  anchorStatus?: AnchorStatus;
}

export interface AnnotationUpdateInput {
  color?: string;
  note?: string;
  text?: string;
  tags?: string[];
  rects?: RectFraction[];
  positions?: Record<string, unknown> | null;
  anchorStatus?: AnchorStatus;
}

export interface DeepLinkTarget {
  paperId: string;
  /** The originally requested paper id (may have been merged into another). */
  requestedPaperId: string;
  pageIndex: number | null;
  annotationId: string | null;
  annotationDeleted: boolean;
  annotation: AnnotationRecord | null;
  /** Quoted text snapshot available even if annotation row was removed. */
  snapshotText: string | null;
  rects: RectFraction[];
}

export interface ReadingStateRecord {
  paperId: string;
  pageIndex: number;
  offsetRatio: number;
  zoom: number;
  layout: PaperLayout;
  scrollTop: number;
  updatedAt: string;
  version: number;
}

export type SearchScope = 'title-author-year' | 'all-fields' | 'fulltext' | 'notes' | 'tags';
export type SmartView = 'all' | 'starred' | 'unread' | 'recent' | 'trash' | 'unfiled';
export type SortField = 'title' | 'author' | 'year' | 'dateAdded' | 'dateModified' | 'lastRead' | 'relevance';

export interface SearchPapersOptions {
  query?: string;
  scope?: SearchScope;
  smartView?: SmartView;
  collectionId?: string | null;
  includeSubcollections?: boolean;
  tagIds?: string[];
  tagMode?: 'and' | 'or';
  yearFrom?: number;
  yearTo?: number;
  itemType?: ItemType;
  readState?: ReadState;
  hasPdf?: boolean;
  sortBy?: SortField;
  sortDir?: 'asc' | 'desc';
  limit?: number;
  offset?: number;
}

export interface SearchPapersResult {
  items: PaperListItem[];
  total: number;
}

export interface DuplicateGroup {
  reason: 'digest' | 'doi' | 'title';
  key: string;
  papers: PaperListItem[];
}

export interface UndoResult {
  undone: boolean;
  batchId: string | null;
  summary: string | null;
  affectedPaperIds: string[];
}

export interface LibraryChangeEvent {
  paperIds: string[];
  collectionIds: string[];
  tagsChanged: boolean;
  reason: string;
  sourceWindowId?: number;
  batchId?: string;
}

export interface LibraryStats {
  activePapers: number;
  trashedPapers: number;
  collections: number;
  tags: number;
  annotations: number;
  dbSizeBytes: number;
  libraryRoot: string;
}

export type LibraryErrorCode = 'VERSION_CONFLICT' | 'NOT_FOUND' | 'VALIDATION' | 'CLOUD_PATH' | 'INTERNAL';

export class LibraryError extends Error {
  readonly code: LibraryErrorCode;
  readonly current?: unknown;

  constructor(code: LibraryErrorCode, message: string, current?: unknown) {
    super(message);
    this.name = 'LibraryError';
    this.code = code;
    this.current = current;
  }
}

export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: LibraryErrorCode; message: string; current?: unknown };

/** Convert thrown domain errors into structured-clone-safe IPC envelopes. */
export function toIpcResult<T>(fn: () => T): IpcResult<T> {
  try {
    return { ok: true, data: fn() };
  } catch (error) {
    if (error instanceof LibraryError) {
      return { ok: false, code: error.code, message: error.message, current: error.current };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, code: 'INTERNAL', message };
  }
}
