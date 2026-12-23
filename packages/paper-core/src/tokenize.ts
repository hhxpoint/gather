/**
 * Converts raw pdf.js text content into geometric tokens, then groups tokens
 * into baseline runs and fragments. Fragment rejoining happens after column
 * detection so stretched word spaces never split a column line while narrow
 * inter-column gutters always separate columns.
 */
import type { TextToken } from './types';
import { median } from './types';

/** Minimal shape of a pdf.js TextItem we depend on. */
export interface RawTextItem {
  str: string;
  transform: Array<number>;
  width: number;
  height: number;
  fontName?: string;
  hasEOL?: boolean;
  /** Optional real-font bold flag resolved from page.commonObjs by the caller. */
  fontBold?: boolean;
}

export interface TokenizeOptions {
  pageWidth: number;
  pageHeight: number;
  /** Keep vertical/rotated margin stamps instead of excluding them. Default false. */
  includeRotated?: boolean;
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/;

export function transformFontSize(transform: Array<number>): number {
  const d = Math.abs(transform[3] ?? 0);
  const b = Math.abs(transform[1] ?? 0);
  return Math.hypot(d, b) || Math.abs(transform[0] ?? 0) || 0;
}

export function normalizeFontName(name: string | undefined): string {
  if (!name) return '';
  return name
    .replace(SUBSET_PREFIX, '')
    .replace(/^[gd]_/i, '')
    .replace(/^d\d+_/i, '');
}

function isBoldFontName(name: string | undefined): boolean {
  return Boolean(name && /bold|black|semibold|demi|heavy|medi|cm bx|cmbx|cmssbx/i.test(name));
}

/**
 * Turn pdf.js items into axis-aligned tokens using the full 2D transform.
 * For rotated text, item.width advances along the rotated baseline vector
 * (a/s, b/s), never horizontally — computing the four corners prevents an
 * arXiv side stamp from pretending to be a 341pt-wide horizontal word.
 */
export function tokenize(items: RawTextItem[], options: TokenizeOptions): TextToken[] {
  const tokens: TextToken[] = [];
  const includeRotated = options.includeRotated ?? false;
  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const text = item.str.replace(/\u0000/g, '');
    if (!text) continue;
    const t = item.transform;
    if (!Array.isArray(t) || t.length < 6) continue;
    const fontSize = transformFontSize(t);
    if (!Number.isFinite(fontSize) || fontSize <= 0.1) continue;

    const a = Number.isFinite(t[0]) ? t[0] : fontSize;
    const b = Number.isFinite(t[1]) ? t[1] : 0;
    const s = Math.hypot(a, b) || fontSize || 1;
    const ux = a / s;
    const uy = b / s;
    const vx = -uy;
    const vy = ux;

    const advance = Math.max(0, Number.isFinite(item.width) ? item.width : text.length * fontSize * 0.5);
    const thickness = Number.isFinite(item.height) && item.height > 0
      ? Math.min(item.height, fontSize * 1.6)
      : fontSize * 0.96;
    const e = Number.isFinite(t[4]) ? t[4] : 0;
    const f = Number.isFinite(t[5]) ? t[5] : 0;

    const xs = [e, e + advance * ux, e + thickness * vx, e + advance * ux + thickness * vx];
    const ys = [f, f + advance * uy, f + thickness * vy, f + advance * uy + thickness * vy];
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const rotated = Math.abs(uy) > 0.25;

    if (rotated && !includeRotated) continue;
    if (maxX < -2 || minX > options.pageWidth + 2) continue;
    if (maxY < -2 || minY > options.pageHeight + 2) continue;

    tokens.push({
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      str: text,
      fontSize,
      fontName: normalizeFontName(item.fontName),
      hasEOL: Boolean(item.hasEOL),
      rotated,
      bold: item.fontBold ?? isBoldFontName(item.fontName),
    });
  }
  return tokens;
}

export interface LineBuildingOptions {
  lineTolerance?: number;
  /** Baseline horizontal gap (multiple of font size) that splits a fragment. Default 2. */
  columnGapMultiplier?: number;
}

/**
 * Build baseline runs and split at wide horizontal gaps. `y` of each output
 * line is its AABB bottom and `y + height` its top (PDF bottom-up convention).
 */
export function buildLines(tokens: TextToken[], options: LineBuildingOptions = {}): LineLike[] {
  const usable = tokens.filter(token => token.str.trim().length > 0);
  if (usable.length === 0) return [];
  const sizes = usable.map(token => token.fontSize);
  const fallbackTolerance = median(sizes) * 0.5;
  const tolerance = options.lineTolerance ?? fallbackTolerance;
  const gapMultiplier = options.columnGapMultiplier ?? 2;

  const sorted = [...usable].sort((a, b) => {
    const diff = b.y - a.y;
    if (Math.abs(diff) > tolerance) return diff;
    return a.x - b.x;
  });

  const runs: TextToken[][] = [];
  let current: TextToken[] = [];
  let meanY = 0;

  const flush = () => {
    if (current.length === 0) return;
    let run: TextToken[] = [current[0]];
    for (let index = 1; index < current.length; index += 1) {
      const prev = current[index - 1];
      const token = current[index];
      const gap = token.x - (prev.x + prev.width);
      if (gap > Math.max(prev.fontSize, token.fontSize) * gapMultiplier) {
        runs.push(run);
        run = [];
      }
      run.push(token);
    }
    runs.push(run);
    current = [];
  };

  for (const token of sorted) {
    if (current.length === 0) {
      current = [token];
      meanY = token.y;
      continue;
    }
    if (Math.abs(token.y - meanY) <= tolerance) {
      current.push(token);
      meanY = (meanY * (current.length - 1) + token.y) / current.length;
    } else {
      flush();
      current = [token];
      meanY = token.y;
    }
  }
  flush();

  return runs.map(runToLine).filter(line => line.text.trim().length > 0);
}

/** Generic shape of a line before concrete `Line` typing is needed. */
type LineLike = ReturnType<typeof runToLine>;

export function lineBoldShare(line: { tokens: TextToken[] }): number {
  if (line.tokens.length === 0) return 0;
  let boldChars = 0;
  let total = 0;
  for (const token of line.tokens) {
    const w = Math.max(1, token.str.trim().length);
    total += w;
    if (token.bold) boldChars += w;
  }
  return total ? boldChars / total : 0;
}

export function runToLine(runTokens: TextToken[]) {
  const sorted = [...runTokens].sort((a, b) => a.x - b.x);
  const fontSize = median(sorted.map(token => token.fontSize));
  const text = joinTokens(sorted);
  const minX = Math.min(...sorted.map(token => token.x));
  const maxX = Math.max(...sorted.map(token => token.x + token.width));
  const minY = Math.min(...sorted.map(token => token.y));
  const maxY = Math.max(...sorted.map(token => token.y + token.height));
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    tokens: sorted,
    text,
    fontSize,
    centerX: (minX + maxX) / 2,
    boldShare: lineBoldShare({ tokens: sorted }),
  };
}

/**
 * Join tokens on a baseline by geometric gap. Adjacent items separated by a
 * gap larger than 0.16 em get a space unless either side is CJK text.
 */
export function joinTokens(tokens: TextToken[]): string {
  let result = '';
  let prevEnd = -Infinity;
  let prevSize = 0;
  for (const token of tokens) {
    const gap = token.x - prevEnd;
    const lastChar = result.slice(-1);
    const firstChar = token.str.charAt(0);
    const cjkPair = isCjk(lastChar) && isCjk(firstChar);
    const needsSpace = result.length > 0
      && gap > prevSize * 0.16
      && !result.endsWith(' ')
      && !token.str.startsWith(' ')
      && !cjkPair;
    if (needsSpace) result += ' ';
    result += token.str;
    prevEnd = token.x + token.width;
    prevSize = token.fontSize || prevSize;
  }
  return result.replace(/\s+/g, ' ').trim();
}

function isCjk(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 0x2e80 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef);
}
