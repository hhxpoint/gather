/**
 * Pure helpers for paper metadata and outline normalisation. Kept free of DOM
 * and pdf.js imports so they are unit-testable in node.
 */

export interface RawMeta {
  info?: Record<string, unknown>;
  metadata?: Record<string, unknown> | null;
}

export interface NormalizedMeta {
  title: string | null;
  authors: string[];
  subject: string | null;
  keywords: string[];
  creationDate: string | null;
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 500) : null;
}

/** Pull the best available title/authors from Info dictionary and XMP metadata. */
export function normalizeMeta(raw: RawMeta | null | undefined): NormalizedMeta {
  const info = raw?.info ?? {};
  const metadata = raw?.metadata ?? {};
  const getMeta = (key: string): unknown => metadata?.[key] ?? metadata?.[key.replace(/^dc:/, '')];
  const title = clean(info.Title) ?? clean(getMeta('dc:title')) ?? null;
  const authorRaw = clean(info.Author) ?? clean(getMeta('dc:creator')) ?? null;
  const authors = authorRaw
    ? authorRaw.split(/[,;]/).map(part => part.trim()).filter(Boolean).slice(0, 50)
    : [];
  const subject = clean(info.Subject) ?? clean(getMeta('dc:description')) ?? null;
  const keywordsRaw = clean(info.Keywords) ?? null;
  const keywords = keywordsRaw
    ? keywordsRaw.split(/[,;]/).map(part => part.trim()).filter(Boolean).slice(0, 50)
    : [];
  const creationDate = clean(info.CreationDate) ?? clean(getMeta('xmp:CreateDate')) ?? null;
  return { title, authors, subject, keywords, creationDate };
}

export interface RawOutlineItem {
  title: string;
  dest?: unknown;
  url?: string | null;
  items?: RawOutlineItem[];
}

export interface OutlineEntry {
  title: string;
  /** 0-based page index; resolved by the caller because dest resolution needs the document. */
  page: number;
  level: number;
}

/** Flatten a pdf.js outline tree into level-tagged entries, preserving document order. */
export function flattenOutline(items: RawOutlineItem[] | null | undefined): Array<Omit<OutlineEntry, 'page'> & { dest: unknown }> {
  const out: Array<{ title: string; level: number; dest: unknown }> = [];
  const walk = (list: RawOutlineItem[] | undefined, level: number) => {
    if (!list) return;
    for (const item of list) {
      if (!item) continue;
      const title = clean(item.title) ?? 'Untitled';
      if (item.dest !== undefined || item.url) {
        out.push({ title, level, dest: item.dest });
      }
      walk(item.items, level + 1);
    }
  };
  walk(items ?? undefined, 0);
  return out;
}
