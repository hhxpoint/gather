import { cleanInlineWhitespace, extractYear, normalizeBibliographicItem, toDisplayAuthor, type BibliographicInput, type BibliographicItem, type BiblioItemType } from '../biblio';
import { joinAuthorName, normalizeArxivId, normalizeDoi, splitAuthorName } from '../identifiers';

function strOrFirst(v: unknown): string | null {
  if (typeof v === 'string') return cleanInlineWhitespace(v) || null;
  if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'string') return cleanInlineWhitespace(v[0]) || null;
  return null;
}

function cslAuthors(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry === 'string') {
      const s = toDisplayAuthor(cleanInlineWhitespace(entry));
      if (s) out.push(s);
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.literal === 'string' && obj.literal.trim()) {
      out.push(cleanInlineWhitespace(obj.literal));
      continue;
    }
    if (typeof obj.name === 'string' && obj.name.trim()) {
      out.push(toDisplayAuthor(cleanInlineWhitespace(obj.name)));
      continue;
    }
    const family = typeof obj.family === 'string' ? obj.family : '';
    const given = typeof obj.given === 'string' ? obj.given : '';
    const full = joinAuthorName(family, given);
    if (full) out.push(full);
  }
  return out;
}

function parseIssued(raw: unknown): { year: number | null; dateText: string | null } {
  if (!raw || typeof raw !== 'object') return { year: null, dateText: null };
  const obj = raw as Record<string, unknown>;
  const dp = obj['date-parts'];
  if (Array.isArray(dp) && Array.isArray(dp[0]) && dp[0].length > 0) {
    const parts = dp[0] as unknown[];
    const year = extractYear(parts[0]);
    const dateText = year
      ? [String(year), parts[1] ? String(parts[1]).padStart(2, '0') : null, parts[2] ? String(parts[2]).padStart(2, '0') : null].filter(Boolean).join('-')
      : null;
    return { year, dateText };
  }
  const lit = obj.literal ?? obj.raw;
  if (typeof lit === 'string') return { year: extractYear(lit), dateText: lit };
  return { year: null, dateText: null };
}

function mapCslType(type: string, arxivId: string | null, venue: string | null): BiblioItemType {
  switch (type) {
    case 'article-journal':
      return 'journal';
    case 'paper-conference':
      return 'conference';
    case 'article':
      return arxivId && !venue ? 'preprint' : arxivId && venue === 'arXiv' ? 'preprint' : 'journal';
    case 'posted-content':
    case 'manuscript':
      return 'preprint';
    case 'book':
      return 'book';
    case 'chapter':
    case 'entry-encyclopedia':
      return 'book';
    case 'thesis':
      return 'thesis';
    case 'report':
      return 'report';
    default:
      return arxivId && !venue ? 'preprint' : 'misc';
  }
}

function cslItemToBiblio(raw: Record<string, unknown>): BibliographicItem | null {
  const title = typeof raw.title === 'string' ? cleanInlineWhitespace(raw.title) : Array.isArray(raw.title) ? cleanInlineWhitespace(String(raw.title[0] ?? '')) : '';
  const doi = normalizeDoi(typeof raw.DOI === 'string' ? raw.DOI : typeof raw.doi === 'string' ? raw.doi : null);
  let arxivId = normalizeArxivId(typeof raw.archive_location === 'string' ? raw.archive_location : null);
  const callNumber = typeof raw['call-number'] === 'string' ? raw['call-number'] : '';
  if (!arxivId && callNumber) {
    const m = callNumber.match(/arXiv:\s*([^\s,]+)/i);
    if (m) arxivId = normalizeArxivId(m[1]);
  }
  const url = typeof raw.URL === 'string' ? raw.URL : typeof raw.url === 'string' ? raw.url : null;
  if (!arxivId && url) arxivId = normalizeArxivId(url);
  if (!arxivId && doi?.startsWith('10.48550/arxiv.')) arxivId = normalizeArxivId(doi.slice('10.48550/arxiv.'.length));

  const cslType = typeof raw.type === 'string' ? raw.type : 'article-journal';
  const venue = strOrFirst(raw['container-title']);
  const itemType = mapCslType(cslType, arxivId, venue);

  const { year, dateText } = parseIssued(raw.issued);
  const authors = cslAuthors(raw.author);

  let citekey: string | null = typeof raw['citation-key'] === 'string' ? raw['citation-key'] : null;
  if (!citekey && typeof raw.extra === 'string') {
    const m = raw.extra.match(/(?:^|\n)Citation Key:\s*([^\s]+)/i);
    if (m) citekey = m[1];
  }

  const isbn = strOrFirst(raw.ISBN ?? raw.isbn);
  const issn = strOrFirst(raw.ISSN ?? raw.issn);

  let keywords: string[] = [];
  if (Array.isArray(raw.keyword)) {
    keywords = raw.keyword.flatMap(k => (typeof k === 'string' ? k.split(/[;,]/) : [])).map(k => k.trim()).filter(Boolean);
  } else if (typeof raw.keyword === 'string') {
    keywords = raw.keyword.split(/[;,]/).map(k => k.trim()).filter(Boolean);
  }

  if (!title && !doi && !authors.length) return null;
  const input: BibliographicInput = {
    itemType,
    title: title || `未命名文献 (${doi ?? arxivId ?? 'CSL'})`,
    authors,
    year,
    dateText,
    venue,
    publisher: strOrFirst(raw.publisher),
    volume: strOrFirst(raw.volume),
    issue: strOrFirst(raw.issue),
    pageRange: strOrFirst(raw.page),
    doi,
    arxivId,
    url,
    isbn,
    issn,
    language: typeof raw.language === 'string' ? raw.language : null,
    abstract: typeof raw.abstract === 'string' ? raw.abstract : null,
    keywords,
    citekey,
  };
  return normalizeBibliographicItem(input);
}

export function parseCslJson(input: string | unknown): BibliographicItem[] {
  const data: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  let list: unknown[] = [];
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).items)) {
    list = (data as Record<string, unknown>).items as unknown[];
  } else if (data && typeof data === 'object' && ('title' in data || 'type' in data || 'DOI' in data)) {
    list = [data];
  } else {
    throw new Error('CSL JSON 必须是数组或包含 items 数组的对象。');
  }
  const out: BibliographicItem[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = cslItemToBiblio(entry as Record<string, unknown>);
    if (item) out.push(item);
  }
  return out;
}

const CSL_TYPES: Record<BiblioItemType, string> = {
  journal: 'article-journal',
  conference: 'paper-conference',
  book: 'book',
  thesis: 'thesis',
  report: 'report',
  preprint: 'posted-content',
  misc: 'article',
};

export function serializeCslJson(items: BibliographicItem[]): string {
  const out = items.map((raw, idx) => {
    const item = normalizeBibliographicItem(raw);
    const obj: Record<string, unknown> = {
      id: item.citekey ?? `item-${idx + 1}`,
      type: CSL_TYPES[item.itemType] ?? 'article',
      title: item.title,
    };
    if (item.authors.length) {
      obj.author = item.authors.map(a => {
        const { family, given } = splitAuthorName(a);
        return given ? { family, given } : { literal: family };
      });
    }
    if (item.dateText && /^\d{4}-\d{2}-\d{2}/.test(item.dateText)) {
      obj.issued = { 'date-parts': [[Number(item.dateText.slice(0, 4)), Number(item.dateText.slice(5, 7)), Number(item.dateText.slice(8, 10))]] };
    } else if (item.year !== null) {
      obj.issued = { 'date-parts': [[item.year]] };
    }
    if (item.venue) obj['container-title'] = item.venue;
    if (item.publisher) obj.publisher = item.publisher;
    if (item.volume) obj.volume = item.volume;
    if (item.issue) obj.issue = item.issue;
    if (item.pageRange) obj.page = item.pageRange;
    if (item.doi) obj.DOI = item.doi;
    if (item.url) obj.URL = item.url;
    if (item.isbn) obj.ISBN = item.isbn;
    if (item.issn) obj.ISSN = item.issn;
    if (item.abstract) obj.abstract = item.abstract;
    if (item.keywords?.length) obj.keyword = item.keywords.join(', ');
    if (item.language) obj.language = item.language;
    if (item.itemType === 'preprint' && item.arxivId) {
      obj.archive = 'arXiv';
      obj['call-number'] = `arXiv:${item.arxivId}`;
    }
    if (item.citekey) obj['citation-key'] = item.citekey;
    return obj;
  });
  return JSON.stringify(out, null, 2);
}
