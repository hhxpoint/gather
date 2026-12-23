import { createHash, randomUUID } from 'node:crypto';
import type { RectFraction, Snippet } from './types';
import { LibraryError } from './types';

export function newId(): string {
  return randomUUID();
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
}

export function codePointLength(s: string): number {
  return [...s].length;
}

/** Split a user query into terms, honouring double-quoted phrases; cap at 24 terms. */
export function splitSearchTerms(query: string | undefined | null): string[] {
  if (!query) return [];
  const out: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query)) !== null && out.length < 24) {
    const raw = (m[1] ?? m[2] ?? '').trim();
    if (raw) out.push(raw);
  }
  return out;
}

/** Build an FTS5 trigram MATCH expression from terms of >=3 code points (escaped literals). */
export function ftsMatchExpression(terms: string[]): string {
  return terms
    .map(t => `"${t.replace(/"/g, '""')}"`)
    .join(' AND ');
}

/** Lowercase-insensitive literal positions of all terms inside `text`. */
export function allTermsPresent(text: string, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const lower = text.toLowerCase();
  for (const term of terms) {
    if (!lower.includes(term.toLowerCase())) return false;
  }
  return true;
}

/**
 * Build a clean plain-text snippet with exact highlight ranges (relative to returned text).
 * Never produces HTML, so React renders `<mark>` directly with zero XSS surface.
 */
export function buildSnippet(text: string, terms: string[], radius = 70): Snippet {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return { text: '', ranges: [] };
  const lower = clean.toLowerCase();
  const loweredTerms = terms.map(t => t.toLowerCase()).filter(Boolean);

  let firstStart = -1;
  let firstEnd = 0;
  for (const t of loweredTerms) {
    const idx = lower.indexOf(t);
    if (idx !== -1 && (firstStart === -1 || idx < firstStart)) {
      firstStart = idx;
      firstEnd = idx + t.length;
    }
  }
  if (firstStart === -1) {
    const textOut = clean.length > radius * 2 ? `${clean.slice(0, radius * 2)}…` : clean;
    return { text: textOut, ranges: [] };
  }

  const rawStart = Math.max(0, firstStart - radius);
  const rawEnd = Math.min(clean.length, Math.max(firstEnd, firstStart) + radius * 2);
  // Prefer not to start mid-word for ASCII text.
  let start = rawStart;
  if (start > 0 && /[A-Za-z0-9]/.test(clean[start] ?? '') && /[A-Za-z0-9]/.test(clean[start - 1] ?? '')) {
    const spaceIdx = clean.indexOf(' ', start);
    if (spaceIdx !== -1 && spaceIdx < firstStart) start = spaceIdx + 1;
  }
  const prefix = start > 0 ? '…' : '';
  const suffix = rawEnd < clean.length ? '…' : '';
  const slice = clean.slice(start, rawEnd);
  const snippetText = `${prefix}${slice}${suffix}`;
  const offset = start - prefix.length;

  const sliceEndRel = prefix.length + slice.length;
  const spans: Array<[number, number]> = [];
  for (const t of loweredTerms) {
    if (t.length === 0) continue;
    let from = Math.max(0, start - t.length);
    let found = 0;
    while (found < 200) {
      const idx = lower.indexOf(t, from);
      if (idx === -1 || idx >= rawEnd) break;
      const relStart = Math.max(prefix.length, idx - offset);
      const relEnd = Math.min(sliceEndRel, idx + t.length - offset);
      if (relEnd > relStart) spans.push([relStart, relEnd]);
      from = idx + Math.max(1, t.length);
      found += 1;
    }
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const ranges: Array<[number, number]> = [];
  for (const span of spans) {
    const last = ranges[ranges.length - 1];
    if (last && span[0] <= last[1]) {
      if (span[1] > last[1]) last[1] = span[1];
    } else {
      ranges.push([span[0], span[1]]);
    }
  }
  return { text: snippetText, ranges };
}

export {
  normalizeDoi,
  normalizeArxivId,
  extractIdentifiersFromText,
  normalizeTitleKey,
  lastNameOf,
  authorSortKey,
  makeBaseCitekey,
  cleanPdfBaseName,
} from '../identifiers';

export function isHexDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function assertId(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || /[\u0000-\u001f]/.test(value)) {
    throw new LibraryError('VALIDATION', `${label}无效。`);
  }
  return value;
}

export function assertText(value: unknown, label: string, maxLen: number): string {
  if (typeof value !== 'string') throw new LibraryError('VALIDATION', `${label}必须是字符串。`);
  if (value.length > maxLen) throw new LibraryError('VALIDATION', `${label}超过长度上限（${maxLen}）。`);
  return value;
}

export function optionalText(value: unknown, label: string, maxLen: number): string | null {
  if (value === undefined || value === null || value === '') return null;
  return assertText(value, label, maxLen);
}

const NAMED_COLORS = new Set(['yellow', 'green', 'blue', 'pink', 'amber', 'red', 'orange', 'purple', 'teal', 'gray', 'grey']);

export function assertColor(value: unknown, label = '颜色'): string {
  if (typeof value !== 'string') throw new LibraryError('VALIDATION', `${label}无效。`);
  const v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(v)) return v;
  if (NAMED_COLORS.has(v)) return v;
  throw new LibraryError('VALIDATION', `${label}不在支持的颜色范围内。`);
}

export function optionalTagColor(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return assertColor(value, '标签颜色');
}

export function parseRects(value: unknown): RectFraction[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2000) {
    throw new LibraryError('VALIDATION', '批注区域无效。');
  }
  const out: RectFraction[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') throw new LibraryError('VALIDATION', '批注矩形无效。');
    const r = item as Record<string, unknown>;
    for (const k of ['x', 'y', 'w', 'h']) {
      if (typeof r[k] !== 'number' || !Number.isFinite(r[k] as number)) {
        throw new LibraryError('VALIDATION', '批注矩形坐标无效。');
      }
    }
    const x = r.x as number;
    const y = r.y as number;
    const w = r.w as number;
    const h = r.h as number;
    if (w <= 0 || h <= 0 || x < -0.05 || y < -0.05 || x + w > 1.2 || y + h > 1.2) {
      throw new LibraryError('VALIDATION', '批注矩形超出页面允许范围。');
    }
    out.push({ x, y, w, h });
  }
  return out;
}

const CLOUD_SEGMENTS: Array<{ needle: string; label: string }> = [
  { needle: 'onedrive', label: 'OneDrive' },
  { needle: 'dropbox', label: 'Dropbox' },
  { needle: 'google drive', label: 'Google Drive' },
  { needle: 'googledrive', label: 'Google Drive' },
  { needle: 'icloud drive', label: 'iCloud Drive' },
  { needle: 'iclouddrive', label: 'iCloud Drive' },
  { needle: 'baidunetdisk', label: '百度网盘' },
  { needle: '百度网盘', label: '百度网盘' },
  { needle: 'nutstore', label: '坚果云' },
  { needle: '坚果云', label: '坚果云' },
  { needle: 'synologydrive', label: 'Synology Drive' },
  { needle: 'seadrive', label: 'SeaDrive' },
  { needle: 'aliyundrive', label: '阿里云盘' },
  { needle: '阿里云盘', label: '阿里云盘' },
];

/** Detect whether a directory sits inside a known cloud-sync folder (unsafe for live SQLite WAL). */
export function detectCloudSyncPath(dirPath: string, extraHints: string[] = []): { cloud: boolean; provider: string | null } {
  const norm = dirPath.replace(/\\/g, '/').toLowerCase();
  const segments = norm.split('/').filter(Boolean);
  for (const { needle, label } of CLOUD_SEGMENTS) {
    if (segments.some(seg => seg === needle || seg.startsWith(`${needle} `))) {
      return { cloud: true, provider: label };
    }
  }
  for (const hint of extraHints) {
    if (hint && norm.startsWith(hint.replace(/\\/g, '/').toLowerCase().replace(/\/$/, '') + '/')) {
      return { cloud: true, provider: 'OneDrive/网盘同步目录' };
    }
  }
  return { cloud: false, provider: null };
}

/** Render highlight ranges of a Snippet into segments for React rendering (no HTML needed). */
export function snippetSegments(snippet: Snippet): Array<{ text: string; highlighted: boolean }> {
  const out: Array<{ text: string; highlighted: boolean }> = [];
  let cursor = 0;
  for (const [s, e] of snippet.ranges) {
    if (s > cursor) out.push({ text: snippet.text.slice(cursor, s), highlighted: false });
    if (e > Math.max(cursor, s)) out.push({ text: snippet.text.slice(Math.max(cursor, s), e), highlighted: true });
    cursor = Math.max(cursor, e);
  }
  if (cursor < snippet.text.length) out.push({ text: snippet.text.slice(cursor), highlighted: false });
  return out;
}
