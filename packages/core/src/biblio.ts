import {
  cleanPdfBaseName,
  hasCjk,
  lastNameOf,
  makeBaseCitekey,
  normalizeArxivId,
  normalizeDoi,
} from './identifiers';

export type BiblioItemType = 'preprint' | 'journal' | 'conference' | 'book' | 'thesis' | 'report' | 'misc';

/** Pure serializable bibliographic record aligned with PaperMetadataInput field names. */
export interface BibliographicItem {
  itemType: BiblioItemType;
  title: string;
  authors: string[];
  year: number | null;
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
  issn?: string | null;
  language?: string | null;
  abstract?: string | null;
  keywords?: string[];
  citekey?: string | null;
}

export type BibliographicInput = Partial<BibliographicItem> & { title?: string };

export function cleanInlineWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

export function normalizePages(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim().replace(/-{2,}/g, '-').replace(/^\s*pp?\.?\s*/i, '');
  return s || null;
}

export function extractYear(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const y = Math.trunc(raw);
    return y >= 1000 && y <= 3000 ? y : null;
  }
  if (typeof raw !== 'string') return null;
  const m = raw.match(/(1[5-9]\d{2}|2\d{3})/);
  if (!m) return null;
  const y = Number(m[1]);
  return y >= 1500 && y <= 3000 ? y : null;
}

/** Split BibTeX-style author string on top-level ` and ` (ignoring braces). */
export function splitBibtexAuthors(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  const s = raw.replace(/\s+/g, ' ').trim();
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{') { depth += 1; cur += ch; i += 1; continue; }
    if (ch === '}') { depth = Math.max(0, depth - 1); cur += ch; i += 1; continue; }
    if (depth === 0 && ch === ' ') {
      const m = /^ +and(?: +|$)/i.exec(s.slice(i, i + 64));
      if (m) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += m[0].length;
        continue;
      }
    }
    cur += ch;
    i += 1;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function normalizeBibliographicItem(input: BibliographicInput): BibliographicItem {
  const title = cleanInlineWhitespace(input.title ?? '') || '未命名文献';
  const authors = (input.authors ?? [])
    .map(a => cleanInlineWhitespace(a))
    .filter(a => a.length > 0);
  const doi = normalizeDoi(input.doi ?? null);
  let arxivId = normalizeArxivId(input.arxivId ?? null);
  if (!arxivId && doi?.startsWith('10.48550/arxiv.')) {
    arxivId = normalizeArxivId(doi.slice('10.48550/arxiv.'.length));
  }
  const year = input.year ?? extractYear(input.dateText ?? null);
  let itemType: BiblioItemType = input.itemType ?? 'journal';
  if (!input.itemType) {
    if (arxivId || doi?.startsWith('10.48550/arxiv.')) itemType = 'preprint';
  }
  const keywords = Array.from(new Set((input.keywords ?? []).map(k => cleanInlineWhitespace(k)).filter(Boolean))).slice(0, 100);
  return {
    itemType,
    title,
    authors,
    year: year ?? null,
    dateText: input.dateText ?? null,
    venue: input.venue ? cleanInlineWhitespace(input.venue) || null : null,
    publisher: input.publisher ? cleanInlineWhitespace(input.publisher) || null : null,
    volume: input.volume ? cleanInlineWhitespace(input.volume) || null : null,
    issue: input.issue ? cleanInlineWhitespace(input.issue) || null : null,
    pageRange: normalizePages(input.pageRange ?? null),
    doi,
    arxivId,
    url: input.url ? input.url.trim() || null : arxivId ? `https://arxiv.org/abs/${arxivId}` : null,
    isbn: input.isbn ?? null,
    issn: input.issn ?? null,
    language: input.language ?? null,
    abstract: input.abstract ? cleanInlineWhitespace(input.abstract) || null : null,
    keywords,
    citekey: input.citekey ? cleanInlineWhitespace(input.citekey).replace(/\s+/g, '') || null : makeBaseCitekey(authors, year, title),
  };
}

export interface PaperLikeForBiblio {
  title: string;
  itemType: BiblioItemType;
  authors: string[];
  year: number | null;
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
  extra?: Record<string, unknown>;
}

export function biblioFromPaper(paper: PaperLikeForBiblio): BibliographicItem {
  const rawIssn = paper.extra && typeof paper.extra.issn === 'string' ? paper.extra.issn : null;
  return normalizeBibliographicItem({
    ...paper,
    issn: rawIssn,
    citekey: paper.citekey ?? makeBaseCitekey(paper.authors, paper.year, paper.title),
  });
}

export function titleFromPdfFileName(fileName: string): string {
  const base = cleanPdfBaseName(fileName)
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return base || cleanPdfBaseName(fileName);
}

export function toDisplayAuthor(raw: string): string {
  const clean = raw.trim().replace(/\s+/g, ' ');
  if (!clean) return '';
  if (clean.includes(',')) {
    const { family, given } = ((): { family: string; given: string } => {
      const idx = clean.indexOf(',');
      return { family: clean.slice(0, idx).trim(), given: clean.slice(idx + 1).trim() };
    })();
    if (!given) return family;
    return `${given} ${family}`;
  }
  return clean;
}

export function authorIsCjk(author: string): boolean {
  return hasCjk(author);
}

export function firstAuthorFamily(item: Pick<BibliographicItem, 'authors'>): string {
  return item.authors.length ? lastNameOf(item.authors[0]) : '';
}
