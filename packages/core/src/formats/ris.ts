import { cleanInlineWhitespace, extractYear, normalizeBibliographicItem, toDisplayAuthor, type BibliographicInput, type BibliographicItem, type BiblioItemType } from '../biblio';
import { hasCjk, normalizeArxivId, normalizeDoi } from '../identifiers';

interface RawRisRecord {
  fields: Array<{ tag: string; value: string }>;
}

function mapRisType(ty: string | undefined, hasArxiv: boolean): BiblioItemType {
  switch ((ty ?? '').toUpperCase()) {
    case 'JOUR':
    case 'JFULL':
    case 'MGZN':
      return 'journal';
    case 'CONF':
    case 'CONFER':
      return 'conference';
    case 'BOOK':
    case 'CHAP':
    case 'INBK':
    case 'EDBOOK':
      return 'book';
    case 'THES':
      return 'thesis';
    case 'RPRT':
      return 'report';
    case 'UNPB':
    case 'PREP':
      return 'preprint';
    default:
      return hasArxiv ? 'preprint' : 'misc';
  }
}

function recordToBiblio(rec: RawRisRecord): BibliographicItem | null {
  const byTag = new Map<string, string[]>();
  for (const { tag, value } of rec.fields) {
    const arr = byTag.get(tag) ?? [];
    arr.push(value);
    byTag.set(tag, arr);
  }
  const first = (...tags: string[]): string | null => {
    for (const t of tags) {
      const arr = byTag.get(t);
      if (arr && arr.length && arr[0]) return arr[0];
    }
    return null;
  };

  const ty = first('TY') ?? 'JOUR';
  const title = first('TI', 'T1') ?? '';
  const rawAuthors = [...(byTag.get('AU') ?? []), ...(byTag.get('A1') ?? [])];
  const authors = rawAuthors.map(a => toDisplayAuthor(cleanInlineWhitespace(a))).filter(Boolean);

  const py = first('PY', 'Y1');
  const year = extractYear(py);
  const doi = normalizeDoi(first('DO'));

  const urls = [...(byTag.get('UR') ?? []), ...(byTag.get('L1') ?? []), ...(byTag.get('L2') ?? [])];
  let url: string | null = urls[0] ?? null;
  if (url && !/^https?:\/\//i.test(url)) url = null;
  let arxivId = first('AR') ? normalizeArxivId(first('AR')) : null;
  if (!arxivId && url) arxivId = normalizeArxivId(url);
  if (!arxivId && doi?.startsWith('10.48550/arxiv.')) arxivId = normalizeArxivId(doi.slice('10.48550/arxiv.'.length));

  let itemType = mapRisType(ty, Boolean(arxivId));
  if (itemType === 'journal' && arxivId && !first('JO', 'JF', 'JA')) itemType = 'preprint';

  const venue = itemType === 'conference' || itemType === 'book'
    ? first('T2', 'BT', 'JF', 'JO', 'JA')
    : itemType === 'journal'
      ? first('JO', 'JF', 'JA', 'T2')
      : itemType === 'thesis'
        ? first('PB', 'T2')
        : first('T2', 'JO', 'JF', 'JA');

  const sp = first('SP');
  const ep = first('EP');
  const pageRange = sp ? (ep ? `${sp}-${ep}` : sp) : null;

  const sn = first('SN');
  const isbnLike = sn && /^(?:97[89][-\d]{9,}|[-\d]{10,17})$/.test(sn.replace(/\s+/g, ''));
  const isbn = itemType === 'book' || itemType === 'thesis' || isbnLike ? sn : null;
  const issn = !isbn && sn ? sn : null;

  const kwRaw = [...(byTag.get('KW') ?? [])];
  const keywords = kwRaw.flatMap(k => k.split(/[;]/)).map(k => cleanInlineWhitespace(k)).filter(Boolean);

  const m1 = first('M1');
  const issue = first('IS') ?? (m1 && /^\d+$/.test(m1) ? m1 : null);

  if (!title && !doi && !authors.length) return null;
  const input: BibliographicInput = {
    itemType,
    title: title || `未命名文献 (${doi ?? url ?? 'RIS'})`,
    authors,
    year,
    dateText: py ?? null,
    venue: venue ? cleanInlineWhitespace(venue) : null,
    publisher: first('PB'),
    volume: first('VL'),
    issue,
    pageRange,
    doi,
    arxivId,
    url,
    isbn,
    issn,
    language: first('LA'),
    abstract: first('AB', 'N2'),
    keywords,
  };
  return normalizeBibliographicItem(input);
}

/** Parse RIS (Zotero / EndNote / Mendeley export). Supports multi-record files and continuation lines. */
export function parseRis(text: string): BibliographicItem[] {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  const records: RawRisRecord[] = [];
  let cur: RawRisRecord = { fields: [] };

  const flush = () => {
    if (cur.fields.some(f => f.tag !== 'ER')) records.push(cur);
    cur = { fields: [] };
  };

  for (const rawLine of lines) {
    if (!rawLine.trim()) continue;
    const m = rawLine.match(/^\s*([A-Z][A-Z0-9])\s{0,2}-\s?(.*)$/);
    if (m) {
      const tag = m[1];
      const value = m[2].trim();
      if (tag === 'TY' && cur.fields.length > 0) flush();
      cur.fields.push({ tag, value });
      if (tag === 'ER') flush();
    } else if (cur.fields.length > 0) {
      const last = cur.fields[cur.fields.length - 1];
      last.value = `${last.value} ${rawLine.trim()}`.trim();
    }
  }
  flush();

  const out: BibliographicItem[] = [];
  for (const rec of records) {
    const item = recordToBiblio(rec);
    if (item) out.push(item);
  }
  return out;
}

const RIS_TYPES: Record<BiblioItemType, string> = {
  journal: 'JOUR',
  conference: 'CONF',
  book: 'BOOK',
  thesis: 'THES',
  report: 'RPRT',
  preprint: 'UNPB',
  misc: 'GEN',
};

function risLine(tag: string, value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const clean = String(value).replace(/\r?\n/g, ' ').trim();
  if (!clean) return null;
  return `${tag}  - ${clean}`;
}

export function serializeRis(items: BibliographicItem[]): string {
  const chunks: string[] = [];
  for (const raw of items) {
    const item = normalizeBibliographicItem(raw);
    const lines: Array<string | null> = [
      `TY  - ${RIS_TYPES[item.itemType] ?? 'GEN'}`,
      risLine('TI', item.title),
    ];
    for (const a of item.authors) lines.push(risLine('AU', a.includes(',') ? a : authorToRis(a)));
    lines.push(
      risLine('PY', item.year !== null ? `${item.year}${item.dateText ? `/${item.dateText.slice(5, 7) || '01'}/${item.dateText.slice(8, 10) || '01'}` : '///'}` : null),
      risLine(item.itemType === 'conference' || item.itemType === 'book' ? 'T2' : 'JF', item.venue),
      risLine('PB', item.publisher ?? (item.itemType === 'preprint' ? 'arXiv' : null)),
      risLine('VL', item.volume),
      risLine('IS', item.issue),
    );
    if (item.pageRange) {
      const parts = item.pageRange.split('-');
      lines.push(risLine('SP', parts[0]));
      if (parts.length > 1) lines.push(risLine('EP', parts.slice(1).join('-')));
    }
    lines.push(
      risLine('DO', item.doi),
      risLine('UR', item.url ?? (item.arxivId ? `https://arxiv.org/abs/${item.arxivId}` : null)),
      risLine('SN', item.isbn ?? item.issn),
      risLine('LA', item.language),
      risLine('AB', item.abstract),
    );
    for (const kw of item.keywords ?? []) lines.push(risLine('KW', kw));
    lines.push('ER  - ');
    chunks.push(lines.filter((l): l is string => l !== null).join('\r\n'));
  }
  return chunks.join('\r\n\r\n') + (chunks.length ? '\r\n' : '');
}

function authorToRis(name: string): string {
  const clean = name.trim();
  if (hasCjk(clean) && !clean.includes(' ') && !clean.includes(',')) return clean;
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[parts.length - 1]}, ${parts.slice(0, -1).join(' ')}`;
}
