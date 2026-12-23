import type {
  AnchorStatus,
  AnnotationKind,
  AnnotationOrigin,
  AnnotationRecord,
  CollectionRecord,
  ItemType,
  PaperLayout,
  PaperRecord,
  PaperStorage,
  PaperTagRef,
  ReadState,
  ReadingStateRecord,
  RectFraction,
  TagRecord,
} from './types';

type SqlValue = string | number | bigint | null | Uint8Array;

/** node:sqlite rejects `undefined` and booleans cannot be bound directly. */
export function bindVal(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || value instanceof Uint8Array) {
    return value;
  }
  return String(value);
}

export function safeJsonArray(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    return [];
  }
}

export function safeJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || !value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function safeJsonRects(value: unknown): RectFraction[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is RectFraction =>
        Boolean(r) &&
        typeof r === 'object' &&
        typeof (r as RectFraction).x === 'number' &&
        typeof (r as RectFraction).y === 'number' &&
        typeof (r as RectFraction).w === 'number' &&
        typeof (r as RectFraction).h === 'number',
    );
  } catch {
    return [];
  }
}

export interface PaperRow {
  id: string;
  digest: string | null;
  storage: string;
  file_path: string | null;
  origin_path: string | null;
  file_size: number | null;
  file_mtime_ms: number | null;
  page_count: number;
  item_type: string;
  title: string;
  authors_json: string;
  author_sort: string;
  year: number | null;
  date_text: string | null;
  venue: string | null;
  publisher: string | null;
  volume: string | null;
  issue: string | null;
  page_range: string | null;
  doi: string | null;
  arxiv_id: string | null;
  url: string | null;
  isbn: string | null;
  language: string | null;
  abstract: string | null;
  keywords_json: string;
  keywords_text: string;
  citekey: string | null;
  starred: number;
  read_state: string;
  rating: number | null;
  metadata_manual: number;
  parser_revision: string | null;
  note_path: string | null;
  note_mtime_ms: number | null;
  note_version: number;
  note_plain_text: string;
  extra_json: string;
  merged_into: string | null;
  deleted_at: string | null;
  date_added: string;
  date_modified: string;
  last_read_at: string | null;
  version: number;
}

export function rowToPaperRecord(row: PaperRow): PaperRecord {
  const authors = safeJsonArray(row.authors_json);
  return {
    id: row.id,
    digest: row.digest,
    storage: row.storage as PaperStorage,
    filePath: row.file_path,
    originPath: row.origin_path,
    fileSize: row.file_size,
    fileMtimeMs: row.file_mtime_ms,
    pageCount: row.page_count,
    itemType: row.item_type as ItemType,
    title: row.title,
    authors,
    year: row.year,
    dateText: row.date_text,
    venue: row.venue,
    publisher: row.publisher,
    volume: row.volume,
    issue: row.issue,
    pageRange: row.page_range,
    doi: row.doi,
    arxivId: row.arxiv_id,
    url: row.url,
    isbn: row.isbn,
    language: row.language,
    abstract: row.abstract,
    keywords: safeJsonArray(row.keywords_json),
    citekey: row.citekey,
    starred: row.starred === 1,
    readState: row.read_state as ReadState,
    rating: row.rating,
    metadataManual: row.metadata_manual === 1,
    parserRevision: row.parser_revision,
    notePath: row.note_path,
    noteMtimeMs: row.note_mtime_ms,
    noteVersion: row.note_version,
    notePlainText: row.note_plain_text,
    extra: safeJsonObject(row.extra_json),
    mergedInto: row.merged_into,
    deletedAt: row.deleted_at,
    dateAdded: row.date_added,
    dateModified: row.date_modified,
    lastReadAt: row.last_read_at,
    version: row.version,
  };
}

export interface ListItemExtras {
  tags: PaperTagRef[];
  collectionIds: string[];
}

export function rowToListItemBase(row: PaperRow, extras: ListItemExtras) {
  return {
    id: row.id,
    digest: row.digest,
    storage: row.storage as PaperStorage,
    hasPdf: Boolean(row.file_path) && row.storage !== 'none',
    itemType: row.item_type as ItemType,
    title: row.title,
    authors: safeJsonArray(row.authors_json),
    year: row.year,
    venue: row.venue,
    doi: row.doi,
    arxivId: row.arxiv_id,
    pageCount: row.page_count,
    starred: row.starred === 1,
    readState: row.read_state as ReadState,
    rating: row.rating,
    dateAdded: row.date_added,
    dateModified: row.date_modified,
    lastReadAt: row.last_read_at,
    deletedAt: row.deleted_at,
    mergedInto: row.merged_into,
    version: row.version,
    tags: extras.tags,
    collectionIds: extras.collectionIds,
  };
}

export interface AnnotationRow {
  id: string;
  paper_id: string;
  page_index: number;
  kind: string;
  color: string;
  rects_json: string;
  positions_json: string | null;
  text: string;
  note: string;
  tags_json: string;
  origin: string;
  pdf_ref_id: string | null;
  anchor_status: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  version: number;
}

export function rowToAnnotation(row: AnnotationRow): AnnotationRecord {
  let positions: Record<string, unknown> | null = null;
  if (row.positions_json) {
    try {
      const parsed: unknown = JSON.parse(row.positions_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        positions = parsed as Record<string, unknown>;
      }
    } catch {
      positions = null;
    }
  }
  return {
    id: row.id,
    paperId: row.paper_id,
    pageIndex: row.page_index,
    kind: row.kind as AnnotationKind,
    color: row.color,
    rects: safeJsonRects(row.rects_json),
    positions,
    text: row.text,
    note: row.note,
    tags: safeJsonArray(row.tags_json),
    origin: row.origin as AnnotationOrigin,
    pdfRefId: row.pdf_ref_id,
    anchorStatus: row.anchor_status as AnchorStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    version: row.version,
  };
}

export interface CollectionRow {
  id: string;
  parent_id: string;
  name: string;
  color: string | null;
  sort_index: number;
  version: number;
  date_added: string;
  date_modified: string;
}

export function rowToCollection(row: CollectionRow, count?: number): CollectionRecord {
  return {
    id: row.id,
    parentId: row.parent_id,
    name: row.name,
    color: row.color,
    sortIndex: row.sort_index,
    version: row.version,
    dateAdded: row.date_added,
    dateModified: row.date_modified,
    ...(count !== undefined ? { count } : {}),
  };
}

export interface TagRow {
  id: string;
  name: string;
  color: string | null;
}

export function rowToTag(row: TagRow, count?: number): TagRecord {
  return { id: row.id, name: row.name, color: row.color, ...(count !== undefined ? { count } : {}) };
}

export interface ReadingStateRow {
  paper_id: string;
  page_index: number;
  offset_ratio: number;
  zoom: number;
  layout: string;
  scroll_top: number;
  updated_at: string;
  version: number;
}

export function rowToReadingState(row: ReadingStateRow): ReadingStateRecord {
  return {
    paperId: row.paper_id,
    pageIndex: row.page_index,
    offsetRatio: row.offset_ratio,
    zoom: row.zoom,
    layout: row.layout as PaperLayout,
    scrollTop: row.scroll_top,
    updatedAt: row.updated_at,
    version: row.version,
  };
}
