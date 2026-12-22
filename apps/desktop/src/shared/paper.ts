/**
 * Shared contract between the Electron main process and the renderer for the
 * paper reader. Everything here must be structured-cloneable across the IPC
 * boundary; no class instances, no functions, no Node-only objects.
 */

/** Identity of a PDF file on disk. The digest is the stable annotation key. */
export interface PaperFingerprint {
  /** SHA-256 hex of the exact file bytes. */
  digest: string;
  /** Byte length at read time. */
  size: number;
}

/** A PDF opened by the main process: raw bytes plus identity. Parsing happens in the renderer. */
export interface OpenedPaper extends PaperFingerprint {
  path: string;
  name: string;
  /** Raw PDF bytes, transferred as a Uint8Array over IPC. */
  bytes: Uint8Array;
}

/** Metadata resolved lazily by the renderer after pdf.js parses the document. */
export interface PaperMeta {
  title: string | null;
  authors: string[];
  subject: string | null;
  keywords: string[];
  creationDate: string | null;
}

/** One entry of the structural outline (bookmarks / sections). */
export interface PaperOutlineEntry {
  title: string;
  /** 0-based page index. */
  page: number;
  level: number;
}

/** The subset of a parsed document that the UI and the annotation store care about. */
export interface PaperDocumentInfo {
  fingerprint: PaperFingerprint;
  numPages: number;
  meta: PaperMeta;
  outline: PaperOutlineEntry[];
  /** True when the file required a password that was supplied. */
  decrypted: boolean;
}

/** A highlight or note anchored to a region of a page. Coordinates are fractions of page width/height. */
export interface PaperAnnotation {
  id: string;
  /** 0-based page index. */
  page: number;
  kind: 'highlight' | 'note';
  /** Colour name from the fixed palette; `note` always uses `amber`. */
  color: 'yellow' | 'green' | 'blue' | 'pink' | 'amber';
  /** Rectangles in page fraction space (0..1), merged per line. */
  rects: Array<{ x: number; y: number; w: number; h: number }>;
  /** Exact selected text, kept for search and display. */
  text: string;
  /** Free-form note body; empty for highlights. */
  note: string;
  createdAt: string;
  updatedAt: string;
}

/** Annotation store file layout (versioned so future migrations are explicit). */
export interface AnnotationFile {
  version: 1;
  /** Digest → annotations for that paper. */
  papers: Record<string, PaperAnnotation[]>;
}

/** Per-paper UI state that should survive a restart (scroll position, zoom). */
export interface PaperReadingState {
  /** 0-based page index that was visible when the reader was closed. */
  page: number;
  /** 0..1 scroll offset inside that page, clamped on restore. */
  offset: number;
  /** Last zoom level. */
  zoom: number;
}

/** Reading state file layout. */
export interface ReadingStateFile {
  version: 1;
  /** Digest → last reading position. */
  papers: Record<string, PaperReadingState>;
}

/** A reference entry extracted from the reference list of a paper. */
export interface PaperReference {
  index: number;
  /** Raw text as printed, lightly normalised (hyphenation repaired, lines joined). */
  text: string;
  /** Parsed DOI, if any. */
  doi: string | null;
  arxiv: string | null;
  title: string | null;
  year: number | null;
}
