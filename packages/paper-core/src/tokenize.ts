/**
 * Converts raw pdf.js text items into geometric text tokens, then groups
 * tokens into lines with hyphenation repair. This is the first and most
 * consequential stage: every downstream stage (columns, blocks, structure)
 * consumes the lines produced here.
 */
import type { BBox, Line, TextToken } from './types';
import { median } from './types';

/** Minimal shape of a pdf.js TextItem we depend on. */
export interface RawTextItem {
  str: string;
  transform: Array<number>;
  width: number;
  height: number;
  fontName?: string;
  hasEOL?: boolean;
}

export interface TokenizeOptions {
  /** Page width/height in points, used to drop tokens outside the media box. */
  pageWidth: number;
  pageHeight: number;
}

const SUBSET_PREFIX = /^[A-Z]{6}\+/;

/** Derive the effective font size from a pdf.js transform matrix (scale components). */
export function transformFontSize(transform: Array<number>): number {
  // transform = [a, b, c, d, e, f]; the Y scale (d) approximates the em size.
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

/**
 * Turn raw items into tokens. Whitespace-only items are dropped; tokens are
 * clipped to the page box. The `str` keeps internal spaces which later
 * stages use for word boundaries.
 */
export function tokenize(items: RawTextItem[], options: TokenizeOptions): TextToken[] {
  const tokens: TextToken[] = [];
  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const text = item.str;
    if (text.length === 0) continue;
    if (text.trim().length === 0 && !/\s/.test(text)) continue;
    const fontSize = transformFontSize(item.transform);
    if (!Number.isFinite(fontSize) || fontSize <= 0.1) continue;
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const token: TextToken = {
      x,
      y,
      width: Math.max(0, item.width),
      height: Math.max(0, item.height || fontSize),
      str: text,
      fontSize,
      fontName: normalizeFontName(item.fontName),
      hasEOL: Boolean(item.hasEOL),
    };
    // Drop tokens fully outside the page box (annotations, hidden layers).
    if (token.x + token.width < -2 || token.x > options.pageWidth + 2) continue;
    if (token.y + token.height < -2 || token.y > options.pageHeight + 2) continue;
    tokens.push(token);
  }
  return tokens;
}

export interface LineBuildingOptions {
  /** Lines whose baselines differ by less than this are merged. Default: 0.5 * median font size. */
  lineTolerance?: number;
  /**
   * Horizontal gap (as a multiple of font size) above which tokens on the same
   * baseline are treated as belonging to different columns and split into
   * separate line fragments. Default 2.5 — real inter-column gutters are at
   * least 2 font sizes wide while word gaps stay well below one.
   */
  columnGapMultiplier?: number;
}

/**
 * Group tokens into lines. Tokens on the same baseline are sorted by x and
 * joined, but a horizontal gap wider than `columnGapMultiplier` font sizes
 * splits the baseline into separate fragments so side-by-side columns do not
 * merge into one giant line. The layout stage joins fragments back into
 * logical lines once columns are known.
 */
export function buildLines(tokens: TextToken[], options: LineBuildingOptions = {}): Line[] {
  if (tokens.length === 0) return [];
  const sizes = tokens.map(token => token.fontSize);
  const fallbackTolerance = median(sizes) * 0.5;
  const tolerance = options.lineTolerance ?? fallbackTolerance;
  const gapMultiplier = options.columnGapMultiplier ?? 2;

  // Sort by baseline (descending y) then x.
  const sorted = [...tokens].sort((a, b) => {
    const baselineDiff = b.y - a.y;
    if (Math.abs(baselineDiff) > tolerance) return baselineDiff;
    return a.x - b.x;
  });

  const lines: Line[] = [];
  let current: TextToken[] = [];
  let currentY = 0;

  const flush = () => {
    if (current.length === 0) return;
    // Split the baseline run at wide horizontal gaps (column boundaries).
    let run: TextToken[] = [current[0]];
    const runs: TextToken[][] = [];
    for (let index = 1; index < current.length; index += 1) {
      const previous = current[index - 1];
      const token = current[index];
      const gap = token.x - (previous.x + previous.width);
      if (gap > Math.max(previous.fontSize, token.fontSize) * gapMultiplier) {
        runs.push(run);
        run = [];
      }
      run.push(token);
    }
    runs.push(run);
    for (const runTokens of runs) {
      const lineFontSize = median(runTokens.map(token => token.fontSize));
      const text = joinTokens(runTokens);
      if (text.length === 0) continue;
      const minX = Math.min(...runTokens.map(token => token.x));
      const maxX = Math.max(...runTokens.map(token => token.x + token.width));
      const minY = Math.min(...runTokens.map(token => token.y));
      const maxY = Math.max(...runTokens.map(token => token.y + token.height));
      lines.push({
        x: minX,
        y: minY,
        width: maxX - minX,
        height: maxY - minY,
        tokens: runTokens,
        text,
        fontSize: lineFontSize,
        centerX: (minX + maxX) / 2,
      });
    }
    current = [];
  };

  for (const token of sorted) {
    if (current.length === 0) {
      current = [token];
      currentY = token.y;
      continue;
    }
    if (Math.abs(token.y - currentY) <= tolerance) {
      current.push(token);
    } else {
      flush();
      current = [token];
      currentY = token.y;
    }
  }
  flush();

  // Lines are produced in descending baseline order (top of page first).
  return lines.filter(line => line.text.trim().length > 0);
}

/**
 * Join tokens on one line. pdf.js splits words at kerning boundaries; a space
 * is inserted when the horizontal gap between consecutive tokens exceeds a
 * fraction of the font size.
 */
function joinTokens(tokens: TextToken[]): string {
  let result = '';
  let prevEnd = -Infinity;
  let prevSize = 0;
  for (const token of tokens) {
    const gap = token.x - prevEnd;
    const needsSpace = result.length > 0
      && gap > prevSize * 0.18
      && !result.endsWith(' ')
      && !token.str.startsWith(' ');
    if (needsSpace) result += ' ';
    result += token.str;
    prevEnd = token.x + token.width;
    prevSize = token.fontSize || prevSize;
  }
  return result.replace(/\s+/g, ' ').trim();
}
