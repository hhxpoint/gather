import {
  cleanInlineWhitespace,
  extractYear,
  normalizeBibliographicItem,
  toDisplayAuthor,
  type BibliographicInput,
  type BibliographicItem,
  type BiblioItemType,
} from '../biblio';
import { lastNameOf, normalizeArxivId, normalizeDoi, normalizeTitleKey } from '../identifiers';
import { ServiceError } from './errors';
import { safeFetchBytes, type FetchLike, type LookupFn } from './ssrf';

export type MetadataSource = 'crossref' | 'datacite' | 'openalex' | 'semantic-scholar' | 'arxiv';

export interface MetadataCandidate {
  item: BibliographicItem;
  source: MetadataSource;
  score: number;
  confidence: 'high' | 'medium' | 'low';
  openAccessPdfUrl: string | null;
}

export interface MetadataLookupOptions {
  fetchFn?: FetchLike;
  lookupFn?: LookupFn;
  timeoutMs?: number;
  signal?: AbortSignal;
  mailto?: string;
  sleepFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  s2ApiKey?: string;
  /** Allow medium-confidence title matches (0.90–0.95 with corroborating author/year) in auto results. */
  allowMediumTitleMatch?: boolean;
}

export interface MetadataCacheAdapter {
  getCachedMetadata(key: string): { payload: unknown; stale: boolean; source: string } | null;
  putCachedMetadata(key: string, source: string, payload: unknown, ttlMs: number): void;
}

export interface CachedLookupResult {
  candidates: MetadataCandidate[];
  fromCache: boolean;
  stale: boolean;
  refreshing?: Promise<void>;
}

const METADATA_TTL_MS = 30 * 24 * 3600 * 1000;
const USER_AGENT = 'Gather/0.3.0 (https://github.com/hhxpoint/gather)';
const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function ua(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'User-Agent': USER_AGENT,
    Accept: 'application/json',
    ...extra,
  };
}

function withMailto(url: string, mailto: string | undefined): string {
  if (!mailto || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mailto)) return url;
  const u = new URL(url);
  u.searchParams.set('mailto', mailto);
  return u.toString();
}

function isAbortOrCancel(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err instanceof ServiceError && (err.code === 'ABORTED' || err.code === 'SSRF_BLOCKED' || err.code === 'INVALID_URL'));
}

async function fetchJsonWithStatus<T = unknown>(
  url: string,
  opts: MetadataLookupOptions,
  headers: Record<string, string> = {},
): Promise<{ status: number; data: T | null; headers: Headers }> {
  const res = await safeFetchBytes(url, {
    fetchFn: opts.fetchFn,
    lookupFn: opts.lookupFn,
    timeoutMs: opts.timeoutMs ?? 8000,
    maxBytes: 8 * 1024 * 1024,
    signal: opts.signal,
    headers: ua(headers),
  });
  if (res.status === 204 || res.status === 404 || res.status === 400) return { status: res.status, data: null, headers: res.headers };
  if (res.status < 200 || res.status >= 300) return { status: res.status, data: null, headers: res.headers };
  try {
    const data = JSON.parse(new TextDecoder('utf-8').decode(res.body)) as T;
    return { status: res.status, data, headers: res.headers };
  } catch {
    throw new ServiceError('PARSE_ERROR', '元数据服务返回了无效 JSON。');
  }
}

function stripJatsMarkup(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const noTags = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return noTags.replace(/^(Abstract|ABSTRACT)\s*[:—-]?\s*/i, '') || null;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&');
}

function xmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[a-zA-Z0-9_-]+:)?${tag}>`, 'i');
  const m = re.exec(block);
  return m ? decodeXmlEntities(m[1]).trim() : null;
}

function xmlAllBlocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[a-zA-Z0-9_-]+:)?${tag}(?:\\s[^>]*)?>[\\s\\S]*?</(?:[a-zA-Z0-9_-]+:)?${tag}>`, 'gi');
  return xml.match(re) ?? [];
}

function crossrefTypeToBiblio(type: string | undefined): BiblioItemType {
  switch (type) {
    case 'journal-article':
    case 'journal-issue':
    case 'article':
      return 'journal';
    case 'proceedings-article':
    case 'proceedings':
      return 'conference';
    case 'book':
    case 'monograph':
    case 'book-chapter':
    case 'edited-book':
      return 'book';
    case 'dissertation':
      return 'thesis';
    case 'report':
      return 'report';
    case 'posted-content':
    case 'preprint':
      return 'preprint';
    default:
      return 'misc';
  }
}

function pickFirstString(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.length && typeof v[0] === 'string') return v[0];
  return null;
}

function parseCrossrefWork(msg: Record<string, unknown>, source: MetadataSource = 'crossref'): MetadataCandidate | null {
  const title = cleanInlineWhitespace(pickFirstString(msg.title) ?? '');
  const doi = normalizeDoi(typeof msg.DOI === 'string' ? msg.DOI : null);
  if (!title && !doi) return null;

  const authors: string[] = [];
  if (Array.isArray(msg.author)) {
    for (const a of msg.author) {
      if (!a || typeof a !== 'object') continue;
      const obj = a as Record<string, unknown>;
      if (typeof obj.name === 'string' && obj.name.trim()) {
        authors.push(cleanInlineWhitespace(obj.name));
        continue;
      }
      const family = typeof obj.family === 'string' ? obj.family : '';
      const given = typeof obj.given === 'string' ? obj.given : '';
      if (family || given) {
        const joined = toDisplayAuthor(given ? `${family}, ${given}` : family);
        if (joined) authors.push(joined);
      }
    }
  }

  const issued = (msg.issued as { 'date-parts'?: number[][] } | undefined)?.['date-parts']?.[0]
    ?? (msg.published as { 'date-parts'?: number[][] } | undefined)?.['date-parts']?.[0]
    ?? (msg.created as { 'date-parts'?: number[][] } | undefined)?.['date-parts']?.[0];
  const year = extractYear(issued?.[0]) ?? extractYear(typeof msg.created === 'object' && msg.created ? (msg.created as { 'date-time'?: string })['date-time'] : null);
  const dateText = year
    ? [String(year), issued?.[1] ? String(issued[1]).padStart(2, '0') : null, issued?.[2] ? String(issued[2]).padStart(2, '0') : null].filter(Boolean).join('-')
    : null;

  const venue = pickFirstString(msg['container-title']) ?? pickFirstString(msg.event && typeof msg.event === 'object' ? (msg.event as Record<string, unknown>).name : null);
  const license = Array.isArray(msg.license) ? msg.license as Array<{ URL?: string }> : [];
  const isCcLicense = license.some(l => typeof l.URL === 'string' && l.URL.includes('creativecommons.org'));
  let openAccessPdfUrl: string | null = null;
  if (Array.isArray(msg.link)) {
    for (const l of msg.link as Array<{ URL?: string; 'content-type'?: string; 'intended-application'?: string }>) {
      if (l && typeof l.URL === 'string' && (l['content-type'] === 'application/pdf' || l.URL.toLowerCase().endsWith('.pdf'))) {
        if (isCcLicense || l['intended-application'] === 'unspecified' && isCcLicense) {
          openAccessPdfUrl = l.URL;
          break;
        }
      }
    }
  }

  const keywords = Array.isArray(msg.subject) ? msg.subject.filter((s): s is string => typeof s === 'string') : [];
  const itemType = crossrefTypeToBiblio(typeof msg.type === 'string' ? msg.type : undefined);
  const arxivId = doi?.startsWith('10.48550/arxiv.') ? normalizeArxivId(doi.slice('10.48550/arxiv.'.length)) : normalizeArxivId(typeof msg.URL === 'string' ? msg.URL : null);

  return {
    item: normalizeBibliographicItem({
      itemType: itemType === 'misc' && arxivId ? 'preprint' : itemType,
      title: title || `未命名文献 (${doi})`,
      authors,
      year,
      dateText,
      venue,
      publisher: typeof msg.publisher === 'string' ? msg.publisher : null,
      volume: msg.volume !== undefined ? String(msg.volume) : null,
      issue: msg.issue !== undefined ? String(msg.issue) : null,
      pageRange: typeof msg.page === 'string' ? msg.page : null,
      doi,
      arxivId,
      url: typeof msg.URL === 'string' ? msg.URL : null,
      isbn: pickFirstString(msg.ISBN),
      issn: pickFirstString(msg.ISSN),
      abstract: stripJatsMarkup(typeof msg.abstract === 'string' ? msg.abstract : null),
      keywords,
    }),
    source,
    score: typeof msg.score === 'number' ? msg.score : 0,
    confidence: 'high',
    openAccessPdfUrl,
  };
}

function parseDataciteDoi(data: Record<string, unknown>): MetadataCandidate | null {
  const dataObj = (data.data ?? data) as Record<string, unknown>;
  const attrs = dataObj.attributes as Record<string, unknown> | undefined;
  if (!attrs) return null;
  const titles = Array.isArray(attrs.titles) ? attrs.titles as Array<{ title?: string }> : [];
  const title = cleanInlineWhitespace(titles.map(t => t.title ?? '').find(Boolean) ?? '');
  const doi = normalizeDoi(typeof attrs.doi === 'string' ? attrs.doi : null);
  const creators = Array.isArray(attrs.creators) ? attrs.creators as Array<Record<string, unknown>> : [];
  const authors = creators.map(c => {
    if (typeof c.familyName === 'string' && c.familyName) {
      return toDisplayAuthor(typeof c.givenName === 'string' && c.givenName ? `${c.familyName}, ${c.givenName}` : c.familyName);
    }
    return typeof c.name === 'string' ? toDisplayAuthor(c.name) : '';
  }).filter(Boolean);

  const descriptions = Array.isArray(attrs.descriptions) ? attrs.descriptions as Array<{ description?: string; descriptionType?: string }> : [];
  const abstractEntry = descriptions.find(d => (d.descriptionType ?? '').toLowerCase() === 'abstract') ?? descriptions[0];
  const subjects = Array.isArray(attrs.subjects) ? attrs.subjects as Array<{ subject?: string }> : [];
  const url = typeof attrs.url === 'string' ? attrs.url : null;
  const arxivId = doi?.startsWith('10.48550/arxiv.') ? normalizeArxivId(doi.slice('10.48550/arxiv.'.length)) : normalizeArxivId(url);

  return {
    item: normalizeBibliographicItem({
      itemType: arxivId ? 'preprint' : 'misc',
      title: title || `未命名文献 (${doi})`,
      authors,
      year: extractYear(attrs.publicationYear),
      venue: null,
      publisher: typeof attrs.publisher === 'string' ? attrs.publisher : (typeof (attrs.publisher as { name?: string } | undefined)?.name === 'string' ? (attrs.publisher as { name: string }).name : null),
      doi,
      arxivId,
      url,
      abstract: abstractEntry?.description ? stripJatsMarkup(abstractEntry.description) : null,
      keywords: subjects.map(s => s.subject ?? '').filter(Boolean),
    }),
    source: 'datacite',
    score: 1,
    confidence: 'high',
    openAccessPdfUrl: arxivId ? `https://arxiv.org/pdf/${arxivId}` : null,
  };
}

function reconstructAbstract(inverted: unknown): string | null {
  if (!inverted || typeof inverted !== 'object' || Array.isArray(inverted)) return null;
  const positions: Array<[number, string]> = [];
  for (const [word, idxs] of Object.entries(inverted as Record<string, unknown>)) {
    if (!Array.isArray(idxs)) continue;
    for (const idx of idxs) {
      if (typeof idx === 'number' && idx >= 0 && idx < 100000) positions.push([idx, word]);
    }
  }
  if (!positions.length) return null;
  positions.sort((a, b) => a[0] - b[0]);
  return positions.map(p => p[1]).join(' ');
}

function parseOpenAlexWork(w: Record<string, unknown>): MetadataCandidate | null {
  const title = cleanInlineWhitespace(typeof w.title === 'string' ? w.title : typeof w.display_name === 'string' ? w.display_name : '');
  const doi = normalizeDoi(typeof w.doi === 'string' ? w.doi : null);
  if (!title && !doi) return null;

  const authors: string[] = [];
  if (Array.isArray(w.authorships)) {
    for (const a of w.authorships) {
      if (!a || typeof a !== 'object') continue;
      const name = (a as { author?: { display_name?: string } }).author?.display_name;
      if (typeof name === 'string' && name.trim()) authors.push(cleanInlineWhitespace(name));
    }
  }
  const primary = w.primary_location && typeof w.primary_location === 'object' ? (w.primary_location as Record<string, unknown>) : null;
  const sourceObj = primary?.source && typeof primary.source === 'object' ? (primary.source as Record<string, unknown>) : null;
  const venue = sourceObj && typeof sourceObj.display_name === 'string' ? sourceObj.display_name : null;
  const biblio = w.biblio && typeof w.biblio === 'object' ? (w.biblio as Record<string, unknown>) : {};
  const fp = typeof biblio.first_page === 'string' ? biblio.first_page : null;
  const lp = typeof biblio.last_page === 'string' ? biblio.last_page : null;
  const pageRange = fp ? (lp ? `${fp}-${lp}` : fp) : null;

  let arxivId = null;
  if (Array.isArray(w.locations)) {
    for (const loc of w.locations as Array<{ landing_page_url?: string }>) {
      if (loc?.landing_page_url && loc.landing_page_url.includes('arxiv.org')) {
        arxivId = normalizeArxivId(loc.landing_page_url);
        if (arxivId) break;
      }
    }
  }

  const oa = w.open_access && typeof w.open_access === 'object' ? (w.open_access as Record<string, unknown>) : null;
  const bestLoc = w.best_oa_location && typeof w.best_oa_location === 'object' ? (w.best_oa_location as Record<string, unknown>) : null;
  const pdfUrl = bestLoc && typeof bestLoc.pdf_url === 'string' ? bestLoc.pdf_url : null;
  const openAccessPdfUrl = (oa?.is_oa === true ? pdfUrl ?? (arxivId ? `https://arxiv.org/pdf/${arxivId}` : null) : null);

  const typeStr = typeof w.type === 'string' ? w.type : 'article';
  let itemType: BiblioItemType = 'journal';
  if (typeStr === 'preprint' || sourceObj?.type === 'repository' || arxivId && !venue) itemType = 'preprint';
  else if (typeStr === 'article') itemType = 'journal';
  else if (typeStr === 'book-chapter') itemType = 'book';
  else if (typeStr === 'book') itemType = 'book';
  else if (typeStr === 'dissertation') itemType = 'thesis';
  else if (typeStr === 'report') itemType = 'report';

  const keywords = Array.isArray(w.keywords)
    ? (w.keywords as Array<{ display_name?: string }>).map(k => k.display_name ?? '').filter(Boolean)
    : [];

  return {
    item: normalizeBibliographicItem({
      itemType,
      title: title || `未命名文献 (${doi})`,
      authors,
      year: extractYear(w.publication_year),
      dateText: w.publication_date && /^\d{4}-\d{2}/.test(String(w.publication_date)) ? String(w.publication_date) : null,
      venue,
      publisher: sourceObj && typeof sourceObj.host_organization_name === 'string' ? sourceObj.host_organization_name : null,
      volume: biblio.volume ? String(biblio.volume) : null,
      issue: biblio.issue ? String(biblio.issue) : null,
      pageRange,
      doi,
      arxivId,
      url: primary && typeof primary.landing_page_url === 'string' ? primary.landing_page_url : null,
      abstract: reconstructAbstract(w.abstract_inverted_index),
      keywords,
    }),
    source: 'openalex',
    score: typeof w.relevance_score === 'number' ? w.relevance_score : 0,
    confidence: 'high',
    openAccessPdfUrl: pdfUrl ?? openAccessPdfUrl ?? (typeStr === 'preprint' && arxivId ? `https://arxiv.org/pdf/${arxivId}` : null),
  };
}

function parseS2Paper(p: Record<string, unknown>): MetadataCandidate | null {
  const title = typeof p.title === 'string' ? cleanInlineWhitespace(p.title) : '';
  if (!title) return null;
  const ext = p.externalIds && typeof p.externalIds === 'object' ? (p.externalIds as Record<string, unknown>) : {};
  const doi = normalizeDoi(typeof ext.DOI === 'string' ? ext.DOI : null);
  const arxivId = ext.ArXiv ? normalizeArxivId(String(ext.ArXiv)) : null;
  const authors = Array.isArray(p.authors)
    ? (p.authors as Array<{ name?: string }>).map(a => cleanInlineWhitespace(a.name ?? '')).filter(Boolean)
    : [];
  const journal = p.journal && typeof p.journal === 'object' ? (p.journal as Record<string, unknown>) : null;
  const pubTypes = Array.isArray(p.publicationTypes) ? (p.publicationTypes as string[]) : [];
  let itemType: BiblioItemType = 'journal';
  if (pubTypes.includes('Conference')) itemType = 'conference';
  else if (pubTypes.includes('Preprint') && !p.venue) itemType = 'preprint';
  else if (!p.venue && arxivId) itemType = 'preprint';

  const oaPdf = p.openAccessPdf && typeof p.openAccessPdf === 'object' ? (p.openAccessPdf as Record<string, unknown>) : null;
  const openAccessPdfUrl = oaPdf && typeof oaPdf.url === 'string' && oaPdf.url.endsWith('.pdf') || (oaPdf && typeof oaPdf.url === 'string' && oaPdf.url.includes('arxiv.org'))
    ? oaPdf.url as string
    : (arxivId ? `https://arxiv.org/pdf/${arxivId}` : null);

  return {
    item: normalizeBibliographicItem({
      itemType,
      title,
      authors,
      year: extractYear(p.year),
      venue: journal && typeof journal.name === 'string' ? journal.name : typeof p.venue === 'string' ? p.venue : null,
      volume: journal && journal.volume ? String(journal.volume) : null,
      pageRange: journal && typeof journal.pages === 'string' ? journal.pages : null,
      doi,
      arxivId,
      abstract: typeof p.abstract === 'string' ? p.abstract : null,
    }),
    source: 'semantic-scholar',
    score: 0,
    confidence: 'high',
    openAccessPdfUrl,
  };
}

const S2_FIELDS = 'title,authors,year,venue,externalIds,abstract,openAccessPdf,publicationTypes,journal';

function parseArxivAtom(xml: string): Array<{ candidate: MetadataCandidate; rawId: string }> {
  const out: Array<{ candidate: MetadataCandidate; rawId: string }> = [];
  for (const entry of xmlAllBlocks(xml, 'entry')) {
    const idUrl = xmlTag(entry, 'id') ?? '';
    const rawId = idUrl.split('/abs/')[1] ?? idUrl;
    const arxivId = normalizeArxivId(rawId);
    if (!arxivId) continue;
    if (/^0000\.0000|^9999\.9999/.test(arxivId) || entry.includes('Entry not found') || idUrl.endsWith('/abs/')) {
      // arXiv returns a synthetic error entry for unknown IDs
      if (entry.toLowerCase().includes('error')) continue;
    }
    const title = cleanInlineWhitespace(xmlTag(entry, 'title') ?? '');
    if (!title) continue;
    const authors: string[] = [];
    for (const authorBlock of xmlAllBlocks(entry, 'author')) {
      const name = xmlTag(authorBlock, 'name');
      if (name) authors.push(cleanInlineWhitespace(name));
    }
    const published = xmlTag(entry, 'published') ?? '';
    const year = extractYear(published);
    const doi = normalizeDoi(xmlTag(entry, 'doi'));
    const summary = xmlTag(entry, 'summary');
    const categories = [...entry.matchAll(/<category[^>]*\bterm="([^"]+)"/g)].map(m => m[1]).slice(0, 5);

    out.push({
      rawId,
      candidate: {
        item: normalizeBibliographicItem({
          itemType: 'preprint',
          title,
          authors,
          year,
          dateText: published ? published.slice(0, 10) : null,
          doi,
          arxivId,
          url: `https://arxiv.org/abs/${arxivId}`,
          publisher: 'arXiv',
          abstract: summary ? cleanInlineWhitespace(summary) : null,
          keywords: categories,
        }),
        source: 'arxiv',
        score: 1,
        confidence: 'high',
        openAccessPdfUrl: `https://arxiv.org/pdf/${arxivId}`,
      },
    });
  }
  return out;
}

// Shared rate-limit clock so concurrent callers cannot exceed arXiv's 1 req / 3s policy.
let arxivNextAllowedAt = 0;

async function throttleArxiv(opts: MetadataLookupOptions): Promise<void> {
  const nowFn = opts.nowFn ?? Date.now;
  const sleepFn = opts.sleepFn ?? defaultSleep;
  const now = nowFn();
  const waitMs = Math.max(0, arxivNextAllowedAt - now);
  if (waitMs > 0) await sleepFn(waitMs);
  arxivNextAllowedAt = Math.max(nowFn(), now) + 3000;
}

/** Reset arXiv throttle clock (test-only helper). */
export function resetArxivRateLimiterForTests(): void {
  arxivNextAllowedAt = 0;
}

async function fetchArxivQuery(queryUrl: string, opts: MetadataLookupOptions): Promise<Array<{ candidate: MetadataCandidate; rawId: string }>> {
  await throttleArxiv(opts);
  const res = await safeFetchBytes(queryUrl, {
    fetchFn: opts.fetchFn,
    lookupFn: opts.lookupFn,
    timeoutMs: opts.timeoutMs ?? 10000,
    maxBytes: 8 * 1024 * 1024,
    signal: opts.signal,
    headers: { 'User-Agent': USER_AGENT },
  });
  if (res.status < 200 || res.status >= 300) return [];
  return parseArxivAtom(new TextDecoder('utf-8').decode(res.body));
}

export function titleSimilarity(a: string, b: string): number {
  const na = normalizeTitleKey(a);
  const nb = normalizeTitleKey(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.length < 2 || nb.length < 2) return na === nb ? 1 : 0;
  const gramsA = new Map<string, number>();
  const gramsB = new Map<string, number>();
  for (let i = 0; i < na.length - 1; i += 1) {
    const g = na.slice(i, i + 2);
    gramsA.set(g, (gramsA.get(g) ?? 0) + 1);
  }
  for (let i = 0; i < nb.length - 1; i += 1) {
    const g = nb.slice(i, i + 2);
    gramsB.set(g, (gramsB.get(g) ?? 0) + 1);
  }
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;
  for (const c of gramsA.values()) totalA += c;
  for (const [g, c] of gramsB.entries()) {
    totalB += c;
    overlap += Math.min(c, gramsA.get(g) ?? 0);
  }
  return totalA + totalB > 0 ? (2 * overlap) / (totalA + totalB) : 0;
}

export function classifyTitleMatch(queryItem: Pick<BibliographicItem, 'title'>, candidate: MetadataCandidate): MetadataCandidate {
  const sim = titleSimilarity(queryItem.title, candidate.item.title);
  let confidence: MetadataCandidate['confidence'] = 'low';
  if (sim >= 0.95) confidence = 'high';
  else if (sim >= 0.90) confidence = 'medium';
  return { ...candidate, score: sim, confidence };
}

async function crossrefByDoi(doi: string, opts: MetadataLookupOptions): Promise<MetadataCandidate | null> {
  const url = withMailto(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, opts.mailto);
  const res = await fetchJsonWithStatus<{ message?: Record<string, unknown> }>(url, opts);
  if (res.status !== 200 || !res.data?.message) return null;
  return parseCrossrefWork(res.data.message);
}

async function crossrefSearch(title: string, opts: MetadataLookupOptions): Promise<MetadataCandidate[]> {
  const url = withMailto(`https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(title)}&rows=5`, opts.mailto);
  const res = await fetchJsonWithStatus<{ message?: { items?: Array<Record<string, unknown>> } }>(url, opts);
  if (res.status !== 200 || !Array.isArray(res.data?.message?.items)) return [];
  return res.data.message.items.map(w => parseCrossrefWork(w)).filter((c): c is MetadataCandidate => c !== null);
}

async function dataciteByDoi(doi: string, opts: MetadataLookupOptions): Promise<MetadataCandidate | null> {
  const res = await fetchJsonWithStatus<Record<string, unknown>>(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`, opts);
  if (res.status !== 200 || !res.data) return null;
  return parseDataciteDoi(res.data);
}

async function openalexByDoi(doi: string, opts: MetadataLookupOptions): Promise<MetadataCandidate | null> {
  const url = withMailto(`https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}`, opts.mailto);
  const res = await fetchJsonWithStatus<Record<string, unknown>>(url, opts);
  if (res.status !== 200 || !res.data) return null;
  return parseOpenAlexWork(res.data);
}

async function openalexSearch(title: string, opts: MetadataLookupOptions): Promise<MetadataCandidate[]> {
  const url = withMailto(`https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=5`, opts.mailto);
  const res = await fetchJsonWithStatus<{ results?: Array<Record<string, unknown>> }>(url, opts);
  if (res.status !== 200 || !Array.isArray(res.data?.results)) return [];
  return res.data.results.map(w => parseOpenAlexWork(w)).filter((c): c is MetadataCandidate => c !== null);
}

async function s2ByDoi(doi: string, opts: MetadataLookupOptions): Promise<MetadataCandidate | null> {
  const url = `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=${S2_FIELDS}`;
  const headers: Record<string, string> = {};
  if (opts.s2ApiKey) headers['x-api-key'] = opts.s2ApiKey;
  let res = await fetchJsonWithStatus<Record<string, unknown>>(url, opts, headers);
  if (res.status === 429) {
    const sleepFn = opts.sleepFn ?? defaultSleep;
    const retryAfter = Number(res.headers.get('retry-after'));
    const delayMs = Math.min(4000, Math.max(800, (Number.isFinite(retryAfter) ? retryAfter : 1.5) * 1000));
    await sleepFn(delayMs);
    res = await fetchJsonWithStatus<Record<string, unknown>>(url, opts, headers);
  }
  if (res.status !== 200 || !res.data) return null;
  return parseS2Paper(res.data);
}

async function s2Search(title: string, opts: MetadataLookupOptions): Promise<MetadataCandidate[]> {
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(title)}&limit=5&fields=${S2_FIELDS}`;
  const headers: Record<string, string> = {};
  if (opts.s2ApiKey) headers['x-api-key'] = opts.s2ApiKey;
  let res = await fetchJsonWithStatus<{ data?: Array<Record<string, unknown>> }>(url, opts, headers);
  if (res.status === 429) {
    const sleepFn = opts.sleepFn ?? defaultSleep;
    await sleepFn(1500);
    res = await fetchJsonWithStatus<{ data?: Array<Record<string, unknown>> }>(url, opts, headers);
  }
  if (res.status !== 200 || !Array.isArray(res.data?.data)) return [];
  return res.data.data.map(p => parseS2Paper(p)).filter((c): c is MetadataCandidate => c !== null);
}

async function arxivById(arxivId: string, opts: MetadataLookupOptions): Promise<MetadataCandidate | null> {
  const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}&max_results=1`;
  try {
    const rows = await fetchArxivQuery(url, opts);
    const exact = rows.find(r => normalizeArxivId(r.rawId) === normalizeArxivId(arxivId));
    return (exact ?? rows[0])?.candidate ?? null;
  } catch (err) {
    if (isAbortOrCancel(err, opts.signal)) throw err;
    return null;
  }
}

function mergeCandidateItems(candidates: MetadataCandidate[], arxivIdHint: string | null): BibliographicItem | null {
  if (!candidates.length) return null;
  const pickStr = (...vals: Array<string | null | undefined>): string | null => {
    for (const v of vals) if (v && v.trim()) return v.trim();
    return null;
  };
  const arxivCand = candidates.find(c => c.source === 'arxiv');
  const crossrefCand = candidates.find(c => c.source === 'crossref');
  const dataciteCand = candidates.find(c => c.source === 'datacite');
  const s2Cand = candidates.find(c => c.source === 'semantic-scholar');
  const oaCand = candidates.find(c => c.source === 'openalex');

  const orderedForMeta = [crossrefCand, dataciteCand, arxivCand, s2Cand, oaCand].filter(Boolean) as MetadataCandidate[];
  const orderedForAuthors = arxivCand
    ? [arxivCand, crossrefCand, dataciteCand, oaCand, s2Cand].filter(Boolean) as MetadataCandidate[]
    : orderedForMeta;
  const bestAuthors = orderedForAuthors.find(c => c.item.authors.length)?.item.authors ?? [];
  const bestAbstract = (arxivCand && !crossrefCand ? arxivCand.item.abstract : pickStr(crossrefCand?.item.abstract, arxivCand?.item.abstract, s2Cand?.item.abstract, oaCand?.item.abstract, dataciteCand?.item.abstract));
  const base: BibliographicInput = {
    itemType: arxivIdHint && !crossrefCand?.item.venue ? 'preprint' : undefined,
    title: pickStr(crossrefCand?.item.title, arxivCand?.item.title, dataciteCand?.item.title, s2Cand?.item.title, oaCand?.item.title) ?? '',
    authors: bestAuthors,
    year: orderedForMeta.find(c => c.item.year !== null)?.item.year ?? null,
    dateText: orderedForMeta.find(c => c.item.dateText)?.item.dateText ?? null,
    venue: pickStr(crossrefCand?.item.venue, s2Cand?.item.venue, oaCand?.item.venue),
    publisher: pickStr(crossrefCand?.item.publisher, dataciteCand?.item.publisher),
    volume: pickStr(crossrefCand?.item.volume, oaCand?.item.volume, s2Cand?.item.volume),
    issue: pickStr(crossrefCand?.item.issue, oaCand?.item.issue),
    pageRange: pickStr(crossrefCand?.item.pageRange, s2Cand?.item.pageRange, oaCand?.item.pageRange),
    doi: orderedForMeta.map(c => c.item.doi).find(Boolean) ?? null,
    arxivId: arxivIdHint ?? orderedForMeta.map(c => c.item.arxivId).find(Boolean) ?? null,
    url: pickStr(arxivCand?.item.url, crossrefCand?.item.url, oaCand?.item.url),
    isbn: pickStr(crossrefCand?.item.isbn, oaCand?.item.isbn),
    issn: pickStr(crossrefCand?.item.issn),
    abstract: bestAbstract ?? null,
    keywords: [...new Set(orderedForMeta.flatMap(c => c.item.keywords ?? []))].slice(0, 30),
  };
  return normalizeBibliographicItem(base);
}

export function mergeMetadataIntoPaper(
  current: Partial<BibliographicItem>,
  incoming: BibliographicItem,
  opts: { metadataManual?: boolean } = {},
): BibliographicInput {
  if (opts.metadataManual) return { ...current };
  const merged: BibliographicInput = {
    ...current,
    itemType: current.itemType ?? incoming.itemType,
  };
  const titleFromFile = Boolean((current as Record<string, unknown>).titleFromFileName);
  if (!current.title || titleFromFile) merged.title = incoming.title || current.title;
  if (!current.authors?.length && incoming.authors.length) merged.authors = incoming.authors;
  if (current.year == null && incoming.year != null) merged.year = incoming.year;
  if (!current.venue && incoming.venue) merged.venue = incoming.venue;
  if (!current.publisher && incoming.publisher) merged.publisher = incoming.publisher;
  if (!current.volume && incoming.volume) merged.volume = incoming.volume;
  if (!current.issue && incoming.issue) merged.issue = incoming.issue;
  if (!current.pageRange && incoming.pageRange) merged.pageRange = incoming.pageRange;
  if (!current.doi && incoming.doi) merged.doi = incoming.doi;
  if (!current.arxivId && incoming.arxivId) merged.arxivId = incoming.arxivId;
  if (!current.url && incoming.url) merged.url = incoming.url;
  if (!current.isbn && incoming.isbn) merged.isbn = incoming.isbn;
  if (!current.abstract && incoming.abstract) merged.abstract = incoming.abstract;
  if ((!current.keywords || !current.keywords.length) && incoming.keywords?.length) merged.keywords = incoming.keywords;
  return merged;
}

export async function lookupMetadataByDoi(doiInput: string, opts: MetadataLookupOptions = {}): Promise<MetadataCandidate[]> {
  const doi = normalizeDoi(doiInput);
  if (!doi) throw new ServiceError('INVALID_INPUT', 'DOI 格式无效。');

  const arxivFromDoi = doi.startsWith('10.48550/arxiv.') ? normalizeArxivId(doi.slice('10.48550/arxiv.'.length)) : null;
  const isDatacitePrefix = doi.startsWith('10.48550/') || doi.startsWith('10.5281/zenodo.');

  const [primary, arxivRes, oaRes, s2Res] = await Promise.allSettled([
    arxivFromDoi || isDatacitePrefix ? dataciteByDoi(doi, opts) : crossrefByDoi(doi, opts),
    arxivFromDoi ? arxivById(arxivFromDoi, opts) : Promise.resolve(null),
    openalexByDoi(doi, opts),
    s2ByDoi(doi, opts),
  ]);

  const rawCandidates: MetadataCandidate[] = [];
  for (const r of [primary, arxivRes, oaRes, s2Res]) {
    if (r.status === 'fulfilled' && r.value) rawCandidates.push(r.value);
  }
  if (!rawCandidates.length) {
    // Last-chance Crossref for DOIs registered at DataCite/Zenodo that Crossref also mirrors (rare), else empty.
    if (!arxivFromDoi) {
      try {
        const cr = await crossrefByDoi(doi, opts);
        if (cr) rawCandidates.push(cr);
      } catch (err) {
        if (opts.signal?.aborted) throw err;
      }
    }
    if (!rawCandidates.length) return [];
  }

  const mergedItem = mergeCandidateItems(rawCandidates, arxivFromDoi)!;
  const oaPdf = rawCandidates.find(c => c.source === 'openalex')?.openAccessPdfUrl
    ?? rawCandidates.find(c => c.source === 'arxiv')?.openAccessPdfUrl
    ?? rawCandidates.find(c => c.source === 'semantic-scholar')?.openAccessPdfUrl
    ?? null;
  return [{ item: mergedItem, source: rawCandidates[0].source, score: 1, confidence: 'high', openAccessPdfUrl: oaPdf }, ...rawCandidates];
}

export async function lookupMetadataByArxiv(arxivInput: string, opts: MetadataLookupOptions = {}): Promise<MetadataCandidate[]> {
  const id = normalizeArxivId(arxivInput);
  if (!id) throw new ServiceError('INVALID_INPUT', 'arXiv 编号格式无效。');
  const [arxivCand, s2Res] = await Promise.all([
    arxivById(id, opts),
    s2ByDoi(`10.48550/arXiv.${id}`, opts).catch(() => null),
  ]);
  const candidates: MetadataCandidate[] = [];
  if (arxivCand) candidates.push(arxivCand);
  if (s2Res) candidates.push(s2Res);
  if (!candidates.length) return [];
  const merged = mergeCandidateItems(candidates, id);
  if (!merged) return [];
  return [{ item: merged, source: 'arxiv', score: 1, confidence: 'high', openAccessPdfUrl: `https://arxiv.org/pdf/${id}` }, ...candidates];
}

export async function searchMetadataByTitle(titleInput: string, opts: MetadataLookupOptions = {}): Promise<MetadataCandidate[]> {
  return searchMetadataForPaper({ title: titleInput }, opts);
}

export interface TitleSearchHints {
  title: string;
  firstAuthor?: string | null;
  year?: number | null;
  allowMedium?: boolean;
  maxCandidates?: number;
}

export async function searchMetadataForPaper(hints: TitleSearchHints, opts: MetadataLookupOptions = {}): Promise<MetadataCandidate[]> {
  const title = cleanInlineWhitespace(hints.title);
  if (!title || title.length < 3) return [];
  const settled = await Promise.allSettled([crossrefSearch(title, opts), openalexSearch(title, opts), s2Search(title, opts)]);
  const pool: MetadataCandidate[] = [];
  for (const s of settled) {
    if (s.status === 'fulfilled') pool.push(...s.value);
  }
  const scored = pool.map(c => classifyTitleMatch({ title }, c));
  const out = scored.filter(c => {
    if (c.confidence === 'high') return true;
    if (c.confidence !== 'medium') return false;
    let corroborated = false;
    if (hints.firstAuthor) {
      const fa = lastNameOf(hints.firstAuthor).toLowerCase();
      const cb = c.item.authors[0] ? lastNameOf(c.item.authors[0]).toLowerCase() : '';
      if (fa && cb && (fa === cb || fa.includes(cb) || cb.includes(fa))) corroborated = true;
    }
    if (hints.year != null && c.item.year !== null && Math.abs(hints.year - c.item.year) <= 1) corroborated = true;
    if (!hints.firstAuthor && hints.year == null) corroborated = false;
    return corroborated || opts.allowMediumTitleMatch === true;
  });
  return dedupeCandidatesByDoi(out)
    .sort((a, b) => (a.confidence === b.confidence ? b.score - a.score : a.confidence === 'high' ? -1 : 1))
    .slice(0, hints.maxCandidates ?? 5);
}

function dedupeCandidatesByDoi(cands: MetadataCandidate[]): MetadataCandidate[] {
  const seen = new Set<string>();
  const out: MetadataCandidate[] = [];
  for (const c of cands) {
    const key = c.item.doi ? `doi:${c.item.doi}` : `t:${normalizeTitleKey(c.item.title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

export async function lookupArxivBatch(idsInput: string[], opts: MetadataLookupOptions = {}): Promise<MetadataCandidate[]> {
  const ids = [...new Set(idsInput.map(id => normalizeArxivId(id)).filter((id): id is string => Boolean(id)))].slice(0, 200);
  const out: MetadataCandidate[] = [];
  for (let i = 0; i < ids.length; i += 20) {
    const slice = ids.slice(i, i + 20);
    const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(slice.join(','))}&max_results=${slice.length}`;
    try {
      const rows = await fetchArxivQuery(url, opts);
      for (const r of rows) out.push(r.candidate);
    } catch (err) {
      if (isAbortOrCancel(err, opts.signal)) throw err;
    }
  }
  return out;
}

export async function lookupMetadataCached(
  cache: MetadataCacheAdapter,
  cacheKey: string,
  loader: () => Promise<MetadataCandidate[]>,
  opts: { onRevalidated?: (fresh: MetadataCandidate[]) => void } = {},
): Promise<CachedLookupResult> {
  const hit = cache.getCachedMetadata(cacheKey);
  if (hit && Array.isArray(hit.payload)) {
    const items = hit.payload as MetadataCandidate[];
    if (!hit.stale) {
      return { candidates: items, fromCache: true, stale: false };
    }
    const refreshing = loader()
      .then(fresh => {
        if (fresh.length) {
          cache.putCachedMetadata(cacheKey, fresh[0].source, fresh, METADATA_TTL_MS);
          opts.onRevalidated?.(fresh);
        }
      })
      .catch(() => undefined);
    return { candidates: items, fromCache: true, stale: true, refreshing };
  }
  const fresh = await loader();
  if (fresh.length) cache.putCachedMetadata(cacheKey, fresh[0].source, fresh, METADATA_TTL_MS);
  return { candidates: fresh, fromCache: false, stale: false };
}

export async function downloadOpenAccessPdf(
  url: string,
  opts: {
    fetchFn?: FetchLike;
    lookupFn?: LookupFn;
    /** Budget for headers only; the body may stream for up to maxTotalMs as long as bytes keep arriving. */
    timeoutMs?: number;
    stallMs?: number;
    maxTotalMs?: number;
    maxBytes?: number;
    signal?: AbortSignal;
    onProgress?: (loadedBytes: number, totalBytes: number | null) => void;
  } = {},
): Promise<{ bytes: Uint8Array; finalUrl: string; totalBytes: number }> {
  const res = await safeFetchBytes(url, {
    fetchFn: opts.fetchFn,
    lookupFn: opts.lookupFn,
    timeoutMs: opts.timeoutMs ?? 30_000,
    stallMs: opts.stallMs ?? 60_000,
    maxTotalMs: opts.maxTotalMs ?? 30 * 60_000,
    maxBytes: opts.maxBytes ?? 120 * 1024 * 1024,
    signal: opts.signal,
    expectedPdf: true,
    onProgress: opts.onProgress,
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/pdf,*/*;q=0.5' },
  });
  if (res.status === 403 || res.status === 401) {
    throw new ServiceError('HTTP_ERROR', '出版方要求订阅权限，无法直接下载开放获取 PDF。', { status: res.status });
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ServiceError('HTTP_ERROR', `下载失败（HTTP ${res.status}）。`, { status: res.status });
  }
  return { bytes: res.body, finalUrl: res.url, totalBytes: res.body.byteLength };
}

export interface AcquirePdfHints {
  title?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  year?: number | null;
  firstAuthor?: string | null;
  /** Direct link already known from a metadata candidate (tried first). */
  openAccessPdfUrl?: string | null;
}

export type AcquirePdfSource = 'candidate' | 'arxiv' | 'arxiv-export' | 'openalex' | 'semantic-scholar';

export interface AcquirePdfAttempt {
  source: AcquirePdfSource;
  url: string;
  ok: boolean;
  error?: string;
}

export interface AcquirePdfOptions extends MetadataLookupOptions {
  onAttempt?: (attempt: AcquirePdfAttempt) => void;
  /** Upper bound of download attempts (default 6). */
  maxAttempts?: number;
  stallMs?: number;
  maxTotalMs?: number;
  onProgress?: (loadedBytes: number, totalBytes: number | null) => void;
}

export interface AcquirePdfResult {
  bytes: Uint8Array;
  url: string;
  source: AcquirePdfSource;
  totalBytes: number;
  attempts: AcquirePdfAttempt[];
}

const ACQUIRE_SOURCE_LABEL: Record<AcquirePdfSource, string> = {
  candidate: '候选链接',
  arxiv: 'arxiv.org',
  'arxiv-export': 'export.arxiv.org',
  openalex: 'OpenAlex',
  'semantic-scholar': 'Semantic Scholar',
};

/**
 * Build the ordered list of open-access PDF links worth trying for a paper:
 * the known direct link, the arXiv mirrors, then links discovered through
 * OpenAlex / Semantic Scholar (by DOI or title). Discovery failures are
 * tolerated; the list may simply be shorter.
 */
export async function collectOpenAccessPdfUrls(hints: AcquirePdfHints, opts: MetadataLookupOptions = {}): Promise<Array<{ source: AcquirePdfSource; url: string }>> {
  const out: Array<{ source: AcquirePdfSource; url: string }> = [];
  const seen = new Set<string>();
  const push = (source: AcquirePdfSource, url: string | null | undefined): void => {
    if (!url) return;
    const u = url.trim();
    if (!/^https?:\/\//i.test(u) || seen.has(u)) return;
    seen.add(u);
    out.push({ source, url: u });
  };
  const arxivId = hints.arxivId ? normalizeArxivId(hints.arxivId) : null;
  const doi = hints.doi ? normalizeDoi(hints.doi) : null;

  push('candidate', hints.openAccessPdfUrl);
  if (arxivId) {
    push('arxiv-export', `https://export.arxiv.org/pdf/${arxivId}`);
    push('arxiv', `https://arxiv.org/pdf/${arxivId}`);
  }
  if (doi) {
    try {
      const oa = await openalexByDoi(doi, opts);
      push('openalex', oa?.openAccessPdfUrl);
    } catch { /* discovery is best effort */ }
    try {
      const s2 = await s2ByDoi(doi, opts);
      push('semantic-scholar', s2?.openAccessPdfUrl);
    } catch { /* discovery is best effort */ }
  } else if (!arxivId && hints.title && hints.title.trim().length >= 12) {
    try {
      const cands = await openalexSearch(hints.title.slice(0, 200), opts);
      const best = cands
        .map(c => ({ c, sim: titleSimilarity(hints.title!, c.item.title) }))
        .filter(x => x.sim >= 0.9 && (!hints.year || !x.c.item.year || Math.abs(x.c.item.year - hints.year) <= 1))
        .sort((a, b) => b.sim - a.sim)[0];
      push('openalex', best?.c.openAccessPdfUrl);
      if (best && best.c.item.doi) {
        try {
          const s2 = await s2ByDoi(best.c.item.doi, opts);
          push('semantic-scholar', s2?.openAccessPdfUrl);
        } catch { /* best effort */ }
      }
    } catch { /* discovery is best effort */ }
  }
  return out;
}

/**
 * Download an open-access PDF for a paper, walking the candidate links in
 * order. Every attempt is validated (HTTP 2xx + `%PDF-` header). When all
 * attempts fail the error message names each source and its reason.
 */
export async function acquireOpenAccessPdf(hints: AcquirePdfHints, opts: AcquirePdfOptions = {}): Promise<AcquirePdfResult> {
  const links = (await collectOpenAccessPdfUrls(hints, opts)).slice(0, Math.max(1, opts.maxAttempts ?? 6));
  const attempts: AcquirePdfAttempt[] = [];
  for (const { source, url } of links) {
    if (opts.signal?.aborted) throw new ServiceError('ABORTED', '下载已取消。');
    try {
      const dl = await downloadOpenAccessPdf(url, { ...opts, timeoutMs: opts.timeoutMs ?? 45_000, stallMs: opts.stallMs ?? 60_000 });
      const attempt: AcquirePdfAttempt = { source, url, ok: true };
      attempts.push(attempt);
      opts.onAttempt?.(attempt);
      return { bytes: dl.bytes, url: dl.finalUrl, source, totalBytes: dl.totalBytes, attempts };
    } catch (err) {
      if (opts.signal?.aborted) throw new ServiceError('ABORTED', '下载已取消。', { cause: err });
      const attempt: AcquirePdfAttempt = { source, url, ok: false, error: err instanceof Error ? err.message : String(err) };
      attempts.push(attempt);
      opts.onAttempt?.(attempt);
    }
  }
  const summary = attempts
    .map(a => `${ACQUIRE_SOURCE_LABEL[a.source]}（${a.error ?? '失败'}）`)
    .join('；');
  throw new ServiceError(
    'NO_PDF',
    attempts.length > 0 ? `没有下载到开放获取 PDF：${summary}` : '没有找到可用的开放获取 PDF 链接（可能不是开放获取文献）。',
    { detail: attempts },
  );
}
