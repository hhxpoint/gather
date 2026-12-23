import { extractYear, normalizeBibliographicItem, splitBibtexAuthors, toDisplayAuthor, type BibliographicInput, type BibliographicItem, type BiblioItemType } from '../biblio';
import { makeBaseCitekey, normalizeArxivId, normalizeDoi } from '../identifiers';

const MONTHS: Record<string, string> = {
  jan: '1', feb: '2', mar: '3', apr: '4', may: '5', jun: '6',
  jul: '7', aug: '8', sep: '9', oct: '10', nov: '11', dec: '12',
};

const ACCENT_MAP: Record<string, string> = {
  '"': '̈', "'": '́', '`': '̀', '^': '̂', '~': '̃', '=': '̄', '.': '̇',
  u: '̆', v: '̌', H: '̋', c: '̧', d: '̣', k: '̨', r: '̊',
};

const SYMBOLS: Record<string, string> = {
  ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', aa: 'å', AA: 'Å', i: 'i', j: 'j',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  times: '×', infty: '∞', leq: '≤', geq: '≥', neq: '≠', cdot: '·',
  LaTeX: 'LaTeX', TeX: 'TeX', textbackslash: '\\', textasciitilde: '~', textasciicircum: '^',
};

export function latexToUnicode(input: string): string {
  let s = input;
  // \href{url}{label} -> label ; \url{...} / \doi{...} -> inner
  s = s.replace(/\\href\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$2');
  s = s.replace(/\\(?:url|doi|path)\s*\{([^{}]*)\}/g, '$1');
  s = s.replace(/\\(?:textbf|textit|emph|underline|texttt|textrm|textsf|textsc|mathrm|mathbf|mathit|text|mbox|hbox)\s*\{([^{}]*)\}/g, '$1');

  // Accent commands: {\'e}, \'{e}, \"o, \c{c}, \~{n}
  s = s.replace(/\\(["'`^~=.])\s*\{?([A-Za-z])\}?/g, (_m, acc: string, ch: string) => (ch + (ACCENT_MAP[acc] ?? '')).normalize('NFC'));
  for (const [cmd, mark] of Object.entries({ u: '̆', v: '̌', H: '̋', c: '̧', d: '̣', k: '̨', r: '̊' })) {
    const re = new RegExp(`\\\\${cmd}\\s*\\{?([A-Za-z])\\}?`, 'g');
    s = s.replace(re, (_m, ch: string) => (ch + mark).normalize('NFC'));
  }

  // Escaped specials
  s = s.replace(/\\([&%$_#{}])/g, (_m, ch: string) => `\uE000${ch.charCodeAt(0).toString(16)}\uE001`);

  // Known symbol macros (longest name first so \alpha wins over \a)
  const names = Object.keys(SYMBOLS).sort((a, b) => b.length - a.length);
  s = s.replace(new RegExp(`\\\\(${names.join('|')})(?![A-Za-z])\\{\\s*\\}|\\\\(${names.join('|')})(?![A-Za-z])`, 'g'),
    (_m, braced: string | undefined, bare: string | undefined) => SYMBOLS[braced ?? bare ?? ''] ?? '');

  // Remove remaining TeX control words (keep trailing space separation clean)
  s = s.replace(/\\[a-zA-Z]+\s*/g, '');
  s = s.replace(/\\[,;:! ]/g, ' ');
  s = s.replace(/\$/g, '');
  s = s.replace(/---/g, '—').replace(/--/g, '–');
  s = s.replace(/``/g, '“').replace(/''/g, '”');

  // Strip remaining grouping braces (outer case-protection braces like {GPT-4})
  s = s.replace(/[{}]/g, '');

  s = s.replace(/\uE000([0-9a-f]+)\uE001/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return s.replace(/\s+/g, ' ').trim();
}

function decodeFieldString(raw: string): string {
  return latexToUnicode(raw);
}

interface ParsedBibEntry {
  type: string;
  key: string;
  fields: Record<string, string>;
}

class BibtexLexer {
  private pos = 0;
  private strings = new Map<string, string>();
  private entries: ParsedBibEntry[] = [];
  constructor(private readonly src: string) {}

  parse(): ParsedBibEntry[] {
    const s = this.src;
    while (this.pos < s.length) {
      const at = s.indexOf('@', this.pos);
      if (at === -1) break;
      this.pos = at + 1;
      this.skipWs();
      const type = this.readIdent().toLowerCase();
      this.skipWs();
      const open = s[this.pos];
      if (open !== '{' && open !== '(') continue;
      const close = open === '{' ? '}' : ')';
      this.pos += 1;
      if (!type) continue;
      if (type === 'comment') {
        this.skipBalanced(open, close);
        continue;
      }
      if (type === 'preamble') {
        this.readValue();
        this.skipUntil(close);
        this.pos += 1;
        continue;
      }
      if (type === 'string') {
        const key = this.readIdent().toLowerCase();
        this.skipWs();
        if (s[this.pos] === '=') {
          this.pos += 1;
          this.skipWs();
          const val = this.readValue();
          this.strings.set(key, val);
        }
        this.skipUntil(close);
        this.pos += 1;
        continue;
      }

      this.skipWs();
      const keyStart = this.pos;
      while (this.pos < s.length && s[this.pos] !== ',' && s[this.pos] !== close && s[this.pos] !== '\n') {
        this.pos += 1;
      }
      const key = s.slice(keyStart, this.pos).trim();
      if (s[this.pos] === ',') this.pos += 1;
      const fields: Record<string, string> = {};
      while (this.pos < s.length) {
        this.skipWs();
        while (s[this.pos] === ',') {
          this.pos += 1;
          this.skipWs();
        }
        if (this.pos >= s.length) break;
        if (s[this.pos] === close) {
          this.pos += 1;
          break;
        }
        // New @ entry without closing brace: bail out safely.
        if (s[this.pos] === '@') break;
        const fname = this.readIdent().toLowerCase();
        this.skipWs();
        if (!fname || s[this.pos] !== '=') {
          this.pos += 1;
          continue;
        }
        this.pos += 1;
        this.skipWs();
        const value = this.readValue();
        fields[fname] = value;
      }
      this.entries.push({ type, key, fields });
    }
    return this.entries;
  }

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) this.pos += 1;
  }

  private readIdent(): string {
    const start = this.pos;
    while (this.pos < this.src.length && /[A-Za-z0-9_:-]/.test(this.src[this.pos])) this.pos += 1;
    return this.src.slice(start, this.pos);
  }

  private skipUntil(ch: string): void {
    while (this.pos < this.src.length && this.src[this.pos] !== ch) this.pos += 1;
  }

  private skipBalanced(open: string, close: string): void {
    let depth = 1;
    while (this.pos < this.src.length && depth > 0) {
      if (this.src[this.pos] === '\\') { this.pos += 2; continue; }
      if (this.src[this.pos] === open) depth += 1;
      else if (this.src[this.pos] === close) depth -= 1;
      this.pos += 1;
    }
  }

  private readValue(): string {
    const parts: string[] = [];
    for (;;) {
      this.skipWs();
      parts.push(this.readTerm());
      this.skipWs();
      if (this.src[this.pos] === '#') {
        this.pos += 1;
        continue;
      }
      break;
    }
    return parts.join('');
  }

  private readTerm(): string {
    const ch = this.src[this.pos];
    if (ch === '{') {
      this.pos += 1;
      let depth = 1;
      const start = this.pos;
      while (this.pos < this.src.length && depth > 0) {
        const c = this.src[this.pos];
        if (c === '\\') { this.pos += 2; continue; }
        if (c === '{') depth += 1;
        else if (c === '}') {
          depth -= 1;
          if (depth === 0) {
            const out = this.src.slice(start, this.pos);
            this.pos += 1;
            return out;
          }
        }
        this.pos += 1;
      }
      return this.src.slice(start, this.pos);
    }
    if (ch === '"') {
      this.pos += 1;
      let depth = 0;
      let out = '';
      while (this.pos < this.src.length) {
        const c = this.src[this.pos];
        if (c === '\\' && this.pos + 1 < this.src.length) {
          out += c + this.src[this.pos + 1];
          this.pos += 2;
          continue;
        }
        if (c === '{') depth += 1;
        else if (c === '}') depth = Math.max(0, depth - 1);
        else if (c === '"' && depth === 0) {
          this.pos += 1;
          return out;
        }
        out += c;
        this.pos += 1;
      }
      return out;
    }
    if (ch && /[0-9]/.test(ch)) {
      const start = this.pos;
      while (this.pos < this.src.length && /[0-9]/.test(this.src[this.pos])) this.pos += 1;
      return this.src.slice(start, this.pos);
    }
    const ident = this.readIdent();
    if (!ident) {
      if (this.pos < this.src.length) this.pos += 1;
      return '';
    }
    const lower = ident.toLowerCase();
    if (this.strings.has(lower)) return this.strings.get(lower)!;
    if (Object.prototype.hasOwnProperty.call(MONTHS, lower)) return MONTHS[lower];
    return ident;
  }
}

function pagesFrom(fields: Record<string, string>): string | null {
  if (fields.pages) return fields.pages.trim().replace(/-{2,}/g, '-');
  if (fields.sp || fields.pagestart) {
    const sp = fields.sp ?? fields.pagestart;
    const ep = fields.ep ?? fields.pageend;
    return ep ? `${sp}-${ep}` : sp;
  }
  return null;
}

const CROSSREF_INHERITABLE = new Set([
  'year', 'month', 'date', 'publisher', 'address', 'location', 'organization', 'institution', 'school', 'isbn', 'issn',
]);

function crossrefFields(entry: ParsedBibEntry, byKey: Map<string, ParsedBibEntry>, depth = 0): Record<string, string> {
  if (depth > 5) return { ...entry.fields };
  const parentKey = entry.fields.crossref?.trim().toLowerCase();
  if (!parentKey) return { ...entry.fields };
  const parent = byKey.get(parentKey);
  if (!parent) return { ...entry.fields };
  const parentResolved = crossrefFields(parent, byKey, depth + 1);
  const inherited: Record<string, string> = {};
  for (const k of CROSSREF_INHERITABLE) {
    if (parentResolved[k]) inherited[k] = parentResolved[k];
  }
  if (
    (entry.type === 'inproceedings' || entry.type === 'conference' || entry.type === 'incollection' || entry.type === 'inbook') &&
    !entry.fields.booktitle && !entry.fields.journal && !entry.fields.journaltitle && parentResolved.title
  ) {
    inherited.booktitle = parentResolved.title;
  }
  return { ...inherited, ...entry.fields };
}

function entryToBiblio(entry: ParsedBibEntry, allByKey: Map<string, ParsedBibEntry>): BibliographicItem | null {
  const f = crossrefFields(entry, allByKey);
  const type = entry.type;
  const rawTitle = decodeFieldString(f.title ?? '');
  if (!rawTitle && !f.doi && !f.eprint) return null;

  const dateRaw = f.date || f.year || '';
  const year = extractYear(f.year ?? dateRaw) ?? extractYear(dateRaw);
  const fullMonthNames: Record<string, string> = {
    january: '1', february: '2', march: '3', april: '4', june: '6', july: '7', august: '8',
    september: '9', october: '10', november: '11', december: '12',
  };
  const monthRaw = f.month ? f.month.trim().toLowerCase() : '';
  const month = monthRaw
    ? MONTHS[monthRaw] ?? fullMonthNames[monthRaw] ?? (/^\d{1,2}$/.test(monthRaw) ? monthRaw : null)
    : null;
  let dateText: string | null = null;
  if (/^\d{4}-\d{1,2}/.test(dateRaw)) dateText = dateRaw.trim();
  else if (year) dateText = month && /^\d{1,2}$/.test(month) ? `${year}-${month.padStart(2, '0')}` : String(year);

  let itemType: BiblioItemType = 'misc';
  if (type === 'article' || type === 'periodical') itemType = 'journal';
  else if (type === 'inproceedings' || type === 'conference' || type === 'proceedings') itemType = 'conference';
  else if (type === 'book' || type === 'incollection' || type === 'inbook') itemType = 'book';
  else if (type === 'phdthesis' || type === 'mastersthesis') itemType = 'thesis';
  else if (type === 'techreport' || type === 'report') itemType = 'report';
  else if (type === 'unpublished' || type === 'online') itemType = 'preprint';

  const venue =
    f.journaltitle || f.journal || f.booktitle ||
    (itemType === 'thesis' || itemType === 'report' || itemType === 'preprint' ? f.school || f.institution || f.organization : f.school || f.institution) ||
    null;

  const archivePrefix = (f.archiveprefix || f.archive || '').toLowerCase();
  let arxivId = normalizeArxivId(f.eprint && (archivePrefix.includes('arxiv') || /^\d{4}\.\d{4,5}/.test(f.eprint) || f.eprint.includes('/')) ? f.eprint : null);
  if (!arxivId && archivePrefix === 'arxiv' && f.eprint) arxivId = normalizeArxivId(f.eprint);
  if (!arxivId && f.url) arxivId = normalizeArxivId(f.url);
  let doi = normalizeDoi(f.doi ?? null);
  if (!doi && f.url) {
    const u = f.url.trim();
    if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(u)) doi = normalizeDoi(u);
  }
  if (!itemType || type === 'misc' || type === 'unpublished' || type === 'online') {
    itemType = arxivId ? 'preprint' : 'misc';
  } else if (itemType === 'journal' && !venue && (arxivId || doi?.startsWith('10.48550/arxiv.'))) {
    itemType = 'preprint';
  }

  const authors = splitBibtexAuthors(f.author ?? '')
    .map(a => toDisplayAuthor(decodeFieldString(a)))
    .filter(Boolean);

  const keywords = f.keywords
    ? decodeFieldString(f.keywords).split(/[;,]/).map(k => k.trim()).filter(Boolean)
    : [];

  const input: BibliographicInput = {
    itemType,
    title: rawTitle || `未命名文献 (${doi ?? arxivId ?? entry.key})`,
    authors,
    year,
    dateText,
    venue: venue ? decodeFieldString(venue) : null,
    publisher: f.publisher ? decodeFieldString(f.publisher) : null,
    volume: f.volume ? decodeFieldString(f.volume) : null,
    issue: f.number ? decodeFieldString(f.number) : f.issue ? decodeFieldString(f.issue) : null,
    pageRange: pagesFrom(f) ? decodeFieldString(pagesFrom(f)!) : null,
    doi,
    arxivId,
    url: f.url ? decodeFieldString(f.url) : arxivId ? `https://arxiv.org/abs/${arxivId}` : null,
    isbn: f.isbn ?? null,
    issn: f.issn ?? null,
    language: f.language ? decodeFieldString(f.language) : null,
    abstract: f.abstract ? decodeFieldString(f.abstract) : null,
    keywords,
    citekey: entry.key && !/\s/.test(entry.key) ? entry.key : null,
  };
  return normalizeBibliographicItem(input);
}

export function parseBibtex(text: string): BibliographicItem[] {
  const clean = text.replace(/^\uFEFF/, '');
  const entries = new BibtexLexer(clean).parse();
  const byKey = new Map<string, ParsedBibEntry>();
  for (const e of entries) if (e.key) byKey.set(e.key.toLowerCase(), e);
  const out: BibliographicItem[] = [];
  for (const e of entries) {
    const item = entryToBiblio(e, byKey);
    if (item) out.push(item);
  }
  return out;
}

const BIBTEX_TYPES: Record<BiblioItemType, string> = {
  journal: 'article',
  conference: 'inproceedings',
  book: 'book',
  thesis: 'phdthesis',
  report: 'techreport',
  preprint: 'misc',
  misc: 'misc',
};

function wrapBibtexValue(value: string): string {
  const escaped = value
    .replace(/(?<!\\)&/g, '\\&')
    .replace(/(?<!\\)%/g, '\\%')
    .replace(/(?<!\\)_/g, '\\_');
  return `{${escaped}}`;
}

export function assignCitekeys(items: BibliographicItem[]): string[] {
  const used = new Set<string>();
  return items.map(item => {
    const base = (item.citekey && item.citekey.trim()) || makeBaseCitekey(item.authors, item.year, item.title);
    let candidate = base.replace(/\s+/g, '');
    let suffix = 0;
    while (used.has(candidate.toLowerCase())) {
      suffix += 1;
      candidate = `${base}${suffix === 1 ? 'a' : suffix === 2 ? 'b' : String.fromCharCode(96 + Math.min(26, suffix))}`;
      if (suffix > 26) candidate = `${base}-${suffix}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export function serializeBibtex(items: BibliographicItem[]): string {
  const keys = assignCitekeys(items);
  const blocks = items.map((raw, idx) => {
    const item = normalizeBibliographicItem(raw);
    const entryType = BIBTEX_TYPES[item.itemType] ?? 'misc';
    const lines: string[] = [`@${entryType}{${keys[idx]},`];
    const push = (name: string, val: string | null | undefined) => {
      if (val === null || val === undefined || val === '') return;
      lines.push(`  ${name} = ${wrapBibtexValue(val)},`);
    };
    push('title', item.title);
    if (item.authors.length) push('author', item.authors.join(' and '));
    if (item.itemType === 'journal' && item.venue) push('journal', item.venue);
    else if ((item.itemType === 'conference' || item.itemType === 'book') && item.venue) push('booktitle', item.venue);
    else if (item.venue) push('howpublished', item.venue);
    if (item.itemType === 'preprint') {
      if (item.arxivId) {
        push('eprint', item.arxivId);
        push('archivePrefix', 'arXiv');
      }
      push('note', item.venue ?? (item.arxivId ? `arXiv preprint arXiv:${item.arxivId}` : null));
    }
    if (item.publisher) push('publisher', item.publisher);
    if (item.year !== null) push('year', String(item.year));
    if (item.volume) push('volume', item.volume);
    if (item.issue) push('number', item.issue);
    if (item.pageRange) push('pages', item.pageRange.replace('-', '--'));
    if (item.doi) push('doi', item.doi);
    if (item.url) push('url', item.url);
    if (item.isbn) push('isbn', item.isbn);
    if (item.issn) push('issn', item.issn);
    if (item.abstract) push('abstract', item.abstract);
    if (item.keywords?.length) push('keywords', item.keywords.join(', '));
    lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, '');
    lines.push('}');
    return lines.join('\n');
  });
  return blocks.join('\n\n') + (blocks.length ? '\n' : '');
}
