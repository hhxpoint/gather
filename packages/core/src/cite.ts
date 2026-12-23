import { cleanInlineWhitespace, normalizeBibliographicItem, type BibliographicInput, type BibliographicItem } from './biblio';
import { hasCjk, splitAuthorName } from './identifiers';
import { serializeBibtex } from './formats/bibtex';
import { serializeCslJson } from './formats/csl-json';

export type CitationStyleId = 'gbt7714' | 'gbt7714-ay' | 'apa7' | 'ieee' | 'bibtex' | 'csl-json';

export interface CitationStyleOption {
  id: CitationStyleId;
  label: string;
  kind: 'entry' | 'export';
}

export const CITATION_STYLE_OPTIONS: CitationStyleOption[] = [
  { id: 'gbt7714', label: 'GB/T 7714-2015（顺序编码）', kind: 'entry' },
  { id: 'gbt7714-ay', label: 'GB/T 7714-2015（著者-出版年）', kind: 'entry' },
  { id: 'apa7', label: 'APA 7th', kind: 'entry' },
  { id: 'ieee', label: 'IEEE', kind: 'entry' },
  { id: 'bibtex', label: 'BibTeX', kind: 'export' },
  { id: 'csl-json', label: 'CSL JSON', kind: 'export' },
];

export function escapeHtmlText(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function gbtTypeCode(itemType: BibliographicItem['itemType']): string {
  switch (itemType) {
    case 'journal': return 'J';
    case 'conference': return 'C';
    case 'book': return 'M';
    case 'thesis': return 'D';
    case 'report': return 'R';
    case 'preprint': return 'EB/OL';
    default: return 'EB/OL';
  }
}

function givenInitials(given: string, withDots: boolean): string {
  return given
    .split(/[\s-]+/)
    .filter(Boolean)
    .map(w => {
      const first = w.replace(/[^A-Za-zÀ-ɏ]/g, '').slice(0, 1);
      return first ? (withDots ? `${first.toUpperCase()}.` : first.toUpperCase()) : '';
    })
    .filter(Boolean)
    .join(' ');
}

function gbtAuthor(raw: string): string {
  const name = cleanInlineWhitespace(raw);
  if (!name) return '';
  if (hasCjk(name) && !name.includes(', ')) return name.replace(/\s+/g, '');
  const { family, given } = splitAuthorName(name);
  const init = givenInitials(given, false);
  return `${family.toUpperCase()}${init ? ` ${init}` : ''}`.trim();
}

function apaAuthor(raw: string): string {
  const name = cleanInlineWhitespace(raw);
  if (!name) return '';
  if (hasCjk(name) && !name.includes(', ')) return name.replace(/\s+/g, '');
  const { family, given } = splitAuthorName(name);
  const init = givenInitials(given, true);
  return `${family}${init ? `, ${init}` : ''}`.trim();
}

function ieeeAuthor(raw: string): string {
  const name = cleanInlineWhitespace(raw);
  if (!name) return '';
  if (hasCjk(name) && !name.includes(', ')) return name.replace(/\s+/g, '');
  const { family, given } = splitAuthorName(name);
  const init = givenInitials(given, true);
  return `${init ? `${init} ` : ''}${family}`.trim();
}

function itemIsCjk(item: BibliographicItem): boolean {
  return hasCjk(item.title) || (item.authors.length > 0 && hasCjk(item.authors[0]));
}

function gbtAuthors(authors: string[], cjk: boolean): string {
  const formatted = authors.map(gbtAuthor).filter(Boolean);
  if (!formatted.length) return '';
  if (formatted.length <= 3) return formatted.join(', ');
  return `${formatted.slice(0, 3).join(', ')}, ${cjk ? '等' : 'et al.'}`;
}

function apaAuthors(authors: string[]): string {
  const formatted = authors.map(apaAuthor).filter(Boolean);
  if (!formatted.length) return '';
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]}, & ${formatted[1]}`;
  if (formatted.length <= 20) return `${formatted.slice(0, -1).join(', ')}, & ${formatted[formatted.length - 1]}`;
  return `${formatted.slice(0, 19).join(', ')}, … ${formatted[formatted.length - 1]}`;
}

function ieeeAuthors(authors: string[]): string {
  const formatted = authors.map(ieeeAuthor).filter(Boolean);
  if (!formatted.length) return '';
  if (formatted.length > 6) return `${formatted[0]} et al.`;
  if (formatted.length === 1) return formatted[0];
  if (formatted.length === 2) return `${formatted[0]} and ${formatted[1]}`;
  return `${formatted.slice(0, -1).join(', ')}, and ${formatted[formatted.length - 1]}`;
}

interface Seg {
  t: string;
  italic?: boolean;
}

function renderPlain(segs: Seg[]): string {
  const raw = segs.map(s => s.t.replace(/<[^>]*>/g, '')).join('');
  return raw
    .replace(/[ \t]+/g, m => (m.includes('\t') ? m : ' '))
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/\s+([–])/g, '$1')
    .replace(/,\s*\./g, '.')
    .replace(/\.\s*\./g, '.')
    .trim();
}

function renderHtml(segs: Seg[]): string {
  const raw = segs
    .map(s => {
      if (!s.italic) return escapeHtmlText(s.t);
      const m = s.t.match(/^(\s*)([\s\S]*?)(\s*)$/);
      const lead = m?.[1] ?? '';
      const mid = m?.[2] ?? s.t;
      const trail = m?.[3] ?? '';
      if (!mid) return escapeHtmlText(s.t);
      return `${escapeHtmlText(lead)}<i>${escapeHtmlText(mid)}</i>${escapeHtmlText(trail)}`;
    })
    .join('');
  return raw
    .replace(/[ \t]+/g, m => (m.includes('\t') ? m : ' '))
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/,\s*\./g, '.')
    .trim();
}

function doiUrl(doi: string): string {
  return `https://doi.org/${doi}`;
}

function formatEntrySegments(item: BibliographicItem, style: CitationStyleId, number?: number): Seg[] {
  const cjk = itemIsCjk(item);
  const year = item.year !== null ? String(item.year) : null;
  const pages = item.pageRange ?? null;

  if (style === 'gbt7714' || style === 'gbt7714-ay') {
    const isAy = style === 'gbt7714-ay';
    const prefix = !isAy && number !== undefined ? `[${number}] ` : '';
    const authors = item.authors.length ? gbtAuthors(item.authors, cjk) : (item.venue ?? '佚名');
    const code = gbtTypeCode(item.itemType);
    const segs: Seg[] = [{ t: `${prefix}${authors}. ` }];

    if (isAy) segs.push({ t: `${year ?? '出版年不详'}. ` });
    segs.push({ t: `${item.title}[${code}]. ` });

    if (item.itemType === 'preprint') {
      if (!isAy && year) segs.push({ t: `(${year}). ` });
      if (item.arxivId) segs.push({ t: `arXiv:${item.arxivId}. ` });
      const link = item.arxivId ? `https://arxiv.org/abs/${item.arxivId}` : item.url ?? (item.doi ? doiUrl(item.doi) : null);
      if (link) segs.push({ t: `${link}.` });
      return segs;
    }

    if (item.itemType === 'conference') {
      // Replace the `[C]. ` suffix with GB/T `[C]//` separator.
      segs[segs.length - 1] = { t: `${item.title}[C]//` };
      if (item.venue) segs.push({ t: item.venue });
      const pubBits: string[] = [];
      if (item.publisher) pubBits.push(item.publisher);
      if (!isAy && year) pubBits.push(year);
      if (pubBits.length) segs.push({ t: `. ${pubBits.join(', ')}` });
      else segs.push({ t: '.' });
      if (pages) segs.push({ t: `: ${pages}` });
      segs.push({ t: '.' });
    } else if (item.itemType === 'journal') {
      if (item.venue) segs.push({ t: item.venue });
      const tail: string[] = [];
      if (!isAy && year) tail.push(year);
      if (item.volume) tail.push(`${item.volume}${item.issue ? `(${item.issue})` : ''}`);
      else if (item.issue) tail.push(`(${item.issue})`);
      if (tail.length) segs.push({ t: `, ${tail.join(', ')}` });
      if (pages) segs.push({ t: `: ${pages}` });
      segs.push({ t: '.' });
    } else {
      if (item.venue) segs.push({ t: item.venue });
      const pubBits: string[] = [];
      if (item.publisher && item.publisher !== item.venue) pubBits.push(item.publisher);
      if (!isAy && year) pubBits.push(year);
      if (item.publisher || item.venue) segs.push({ t: pubBits.length ? `, ${pubBits.join(', ')}` : '' });
      else if (!isAy && year) segs.push({ t: year });
      if (pages) segs.push({ t: `: ${pages}` });
      segs.push({ t: '.' });
    }
    if (item.doi) segs.push({ t: ` DOI: ${item.doi}.` });
    return segs;
  }

  if (style === 'apa7') {
    const segs: Seg[] = [];
    const auth = apaAuthors(item.authors);
    if (auth) segs.push({ t: `${auth} ` });
    segs.push({ t: `(${year ?? 'n.d.'}). ` });
    segs.push({ t: item.title, italic: item.itemType === 'book' });
    segs.push({ t: '.' });

    if (item.itemType === 'journal') {
      if (item.venue) segs.push({ t: ` ${item.venue}`, italic: true });
      if (item.volume) {
        segs.push({ t: ', ' });
        segs.push({ t: item.volume, italic: true });
        if (item.issue) segs.push({ t: `(${item.issue})` });
      } else if (item.issue) {
        segs.push({ t: ` (${item.issue})` });
      }
      if (pages) segs.push({ t: `, ${pages}` });
      segs.push({ t: '.' });
    } else if (item.itemType === 'conference') {
      if (item.venue) {
        segs.push({ t: ' In ' });
        segs.push({ t: item.venue, italic: true });
        if (pages) segs.push({ t: ` (pp. ${pages})` });
        segs.push({ t: '.' });
      } else if (pages) {
        segs.push({ t: ` (pp. ${pages}).` });
      }
      if (item.publisher) segs.push({ t: ` ${item.publisher}.` });
    } else if (item.itemType === 'preprint') {
      if (item.arxivId) segs.push({ t: ' arXiv.' });
      else if (item.venue) segs.push({ t: ` ${item.venue}.`, italic: true });
    } else {
      if (item.venue && item.venue !== item.publisher) segs.push({ t: ` ${item.venue}.` });
      if (item.publisher) segs.push({ t: ` ${item.publisher}.` });
    }
    if (item.doi) segs.push({ t: ` ${doiUrl(item.doi)}` });
    else {
      const link = item.url ?? (item.arxivId ? `https://arxiv.org/abs/${item.arxivId}` : null);
      if (link) segs.push({ t: ` ${link}` });
    }
    return segs;
  }

  // IEEE
  const segs: Seg[] = [];
  if (number !== undefined) segs.push({ t: `[${number}] ` });
  const auth = ieeeAuthors(item.authors);
  if (auth) segs.push({ t: `${auth}, ` });
  segs.push({ t: `"${item.title},"` });
  if (item.itemType === 'journal') {
    if (item.venue) segs.push({ t: ` ${item.venue}`, italic: true });
    if (item.volume) segs.push({ t: `, vol. ${item.volume}` });
    if (item.issue) segs.push({ t: `, no. ${item.issue}` });
    if (item.pageRange) segs.push({ t: `, pp. ${item.pageRange}` });
    if (year) segs.push({ t: `, ${year}` });
    segs.push({ t: '.' });
  } else if (item.itemType === 'conference') {
    if (item.venue) segs.push({ t: ' in ' });
    if (item.venue) segs.push({ t: item.venue, italic: true });
    if (item.pageRange) segs.push({ t: `, pp. ${item.pageRange}` });
    if (year) segs.push({ t: `, ${year}` });
    segs.push({ t: '.' });
  } else if (item.itemType === 'preprint') {
    segs.push({ t: item.arxivId ? ` arXiv preprint arXiv:${item.arxivId}, ${year ?? ''}.` : ` preprint, ${year ?? ''}.` });
  } else {
    if (item.venue) segs.push({ t: ` ${item.venue}` });
    if (item.publisher) segs.push({ t: `. ${item.publisher}` });
    if (year) segs.push({ t: `, ${year}` });
    segs.push({ t: '.' });
  }
  if (item.doi) segs.push({ t: ` doi: ${item.doi}.` });
  return segs;
}

export function formatCitation(item: BibliographicInput, style: CitationStyleId): string {
  if (style === 'bibtex') return serializeBibtex([normalizeBibliographicItem(item)]).trim();
  if (style === 'csl-json') return serializeCslJson([normalizeBibliographicItem(item)]);
  return renderPlain(formatEntrySegments(normalizeBibliographicItem(item), style));
}

export function formatBibliography(items: BibliographicInput[], style: CitationStyleId): string {
  const normalized = items.map(i => normalizeBibliographicItem(i));
  if (style === 'bibtex') return serializeBibtex(normalized).trim();
  if (style === 'csl-json') return serializeCslJson(normalized);
  const numeric = style === 'gbt7714' || style === 'ieee';
  return normalized
    .map((item, idx) => renderPlain(formatEntrySegments(item, style, numeric ? idx + 1 : undefined)))
    .join('\n\n');
}

export interface InTextOptions {
  number?: number;
  numbers?: number[];
  narrative?: boolean;
}

function authorShortName(raw: string): string {
  const name = raw.trim();
  if (!name) return '';
  if (hasCjk(name) && !name.includes(', ')) return name.replace(/\s+/g, '');
  const { family } = splitAuthorName(name);
  return family || name;
}

export function compactNumberRanges(nums: number[]): string {
  const sorted = [...new Set(nums.filter(n => Number.isFinite(n) && n > 0))].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j += 1;
    if (j - i >= 2) parts.push(`${sorted[i]}–${sorted[j]}`);
    else if (j === i + 1) parts.push(`${sorted[i]}, ${sorted[j]}`);
    else parts.push(String(sorted[i]));
    i = j + 1;
  }
  return parts.join(', ');
}

export function formatInTextCitation(item: BibliographicInput, style: CitationStyleId, opts: InTextOptions = {}): string {
  const norm = normalizeBibliographicItem(item);
  const cjk = itemIsCjk(norm);
  const etAl = cjk ? '等' : 'et al.';

  if (style === 'gbt7714' || style === 'ieee') {
    const nums = opts.numbers ?? (opts.number !== undefined ? [opts.number] : [1]);
    return `[${compactNumberRanges(nums)}]`;
  }

  const year = norm.year !== null ? String(norm.year) : 'n.d.';
  if (!norm.authors.length) {
    const title = norm.title.length > 30 ? `${norm.title.slice(0, 30)}…` : norm.title;
    return opts.narrative ? `${title} (${year})` : `(${title}, ${year})`;
  }
  const names = norm.authors.map(authorShortName).filter(Boolean);
  let group: string;
  if (names.length === 1) {
    group = names[0];
  } else if (names.length === 2) {
    group = opts.narrative
      ? `${names[0]} ${cjk ? '和' : 'and'} ${names[1]}`
      : `${names[0]} & ${names[1]}`;
  } else {
    group = `${names[0]} ${etAl}`;
  }
  return opts.narrative ? `${group} (${year})` : `(${group}, ${year})`;
}

export interface ClipboardCitation {
  text: string;
  html: string;
}

export function formatCitationForClipboard(item: BibliographicInput, style: CitationStyleId, number?: number): ClipboardCitation {
  const norm = normalizeBibliographicItem(item);
  if (style === 'bibtex' || style === 'csl-json') {
    const t = formatCitation(norm, style);
    return { text: t, html: `<pre>${escapeHtmlText(t)}</pre>` };
  }
  const segs = formatEntrySegments(norm, style, number);
  return { text: renderPlain(segs), html: renderHtml(segs) };
}

export type CitationSegment = { type: 'text'; text: string } | { type: 'cite'; text: string; pageNumber: number; pageIndex: number };

export function splitCitationSegments(text: string): CitationSegment[] {
  const out: CitationSegment[] = [];
  const re = /\[(?:p\.?|P\.?)\s*(\d{1,4})\]|【\s*p\.?\s*(\d{1,4})\s*】/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ type: 'text', text: text.slice(last, m.index) });
    const pageNumber = Number(m[1] ?? m[2]);
    out.push({ type: 'cite', text: m[0], pageNumber, pageIndex: pageNumber - 1 });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}
