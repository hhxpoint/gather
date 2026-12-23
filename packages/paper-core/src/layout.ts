/**
 * Column detection, column-aware fragment rejoining, reading-order
 * reconstruction and structure-aware paragraph grouping.
 */
import type { Block, Column, Line, TextToken } from './types';
import { median } from './types';
import { runToLine } from './tokenize';
import {
  CAPTION_LABEL,
  isCaptionStartText,
  isLetterSubheadingText,
  isNumberedHeadingText,
  isRomanHeadingText,
  isStandaloneKeywordHeading,
  looksLikeBibliographicText,
} from './patterns';

export interface ColumnDetectResult {
  columns: Column[];
  twoColumn: boolean;
  gutterX: number | null;
}

export interface ColumnOptions {
  pageWidth: number;
  /** Page height in points; when known, top/bottom margin strips are ignored. */
  pageHeight?: number;
  /** Minimum share of lines that must fit each side for a two-column split. Default 0.25. */
  minColumnShare?: number;
  /** Minimum gutter width in points. Default 12. */
  minGutterWidth?: number;
  /** A line whose width exceeds this fraction of the page is full-width. Default 0.7. */
  fullWidthThreshold?: number;
  /** Max share of non-full-width lines allowed to cross a candidate gutter. Default 0.12. */
  maxCrossingShare?: number;
}

export function isFullWidthLine(line: Line, pageWidth: number, threshold: number): boolean {
  return line.width >= pageWidth * threshold;
}

/**
 * Detect the gutter by scanning candidate split positions near the page
 * centre. Pages whose body lines frequently cross the gutter (e.g. single
 * column with occasional wide equations) are rejected via maxCrossingShare.
 */
export function detectColumns(lines: Line[], options: ColumnOptions): ColumnDetectResult {
  const pageWidth = options.pageWidth;
  const pageHeight = options.pageHeight;
  const minShare = options.minColumnShare ?? 0.25;
  const minGutter = options.minGutterWidth ?? 12;
  const fullThreshold = options.fullWidthThreshold ?? 0.7;
  const maxCrossingShare = options.maxCrossingShare ?? 0.12;

  const single = (): ColumnDetectResult => ({
    columns: [{ x: 0, width: pageWidth }],
    twoColumn: false,
    gutterX: null,
  });

  const bodyLines = lines.filter((line) => {
    if (isFullWidthLine(line, pageWidth, fullThreshold)) return false;
    if (pageHeight !== undefined) {
      const top = line.y + line.height;
      if (top >= pageHeight - 42 || line.y <= 36) return false;
    }
    const t = line.text.trim();
    if (t.length < 2) return false;
    // Axis ticks and tiny figure tags are not prose; they must not penalise a candidate gutter.
    if (line.width < pageWidth * 0.16 && t.length < 22) {
      if (/^[\d\s.,%()+\-–—]+$/.test(t) || t.length <= 10) return false;
    }
    return true;
  });
  if (bodyLines.length < 8) return single();

  const candidates: number[] = [];
  const bandStart = pageWidth * 0.3;
  const bandEnd = pageWidth * 0.7;
  const step = Math.max(2, pageWidth * 0.01);
  for (let x = bandStart; x <= bandEnd; x += step) candidates.push(x);

  let best: { x: number } | null = null;
  let bestScore = -Infinity;

  for (const centre of candidates) {
    let freeLeft = Infinity;
    let freeRight = Infinity;
    let leftCount = 0;
    let rightCount = 0;
    let crossing = 0;
    for (const line of bodyLines) {
      const lineLeft = line.x;
      const lineRight = line.x + line.width;
      if (lineRight <= centre) {
        leftCount += 1;
        freeLeft = Math.min(freeLeft, centre - lineRight);
      } else if (lineLeft >= centre) {
        rightCount += 1;
        freeRight = Math.min(freeRight, lineLeft - centre);
      } else {
        crossing += 1;
      }
    }
    const total = leftCount + rightCount + crossing;
    if (leftCount === 0 || rightCount === 0 || total === 0) continue;
    if (crossing / total > maxCrossingShare) continue;
    const share = Math.min(leftCount, rightCount) / total;
    if (share < minShare) continue;
    const gutter = Math.min(freeLeft === Infinity ? 0 : freeLeft, freeRight === Infinity ? 0 : freeRight) * 2;
    if (gutter < minGutter) continue;
    const score = gutter - crossing * 8 + share * 20;
    if (score > bestScore) {
      bestScore = score;
      best = { x: centre };
    }
  }

  if (!best) return single();

  // Reject false splits where the "right column" is just a TOC page-number column or axis tick labels.
  const rightSide = bodyLines.filter(l => l.x >= best.x);
  const leftSide = bodyLines.filter(l => l.x + l.width <= best.x);
  if (rightSide.length >= 4) {
    const numericLike = rightSide.filter(l => /^[\d\s.,]+$/.test(l.text.trim()) && l.width <= Math.max(40, l.fontSize * 5)).length;
    const medianRightLen = median(rightSide.map(l => l.text.trim().length));
    if (numericLike / rightSide.length > 0.4 && medianRightLen < 12) return single();
  }
  if (leftSide.length >= 4 && median(leftSide.map(l => l.text.trim().length)) < 10 && median(rightSide.map(l => l.text.trim().length)) < 10) {
    return single();
  }

  let gutterLeft = 0;
  let gutterRight = pageWidth;
  for (const line of bodyLines) {
    const lineRight = line.x + line.width;
    if (lineRight <= best.x) gutterLeft = Math.max(gutterLeft, lineRight);
    if (line.x >= best.x) gutterRight = Math.min(gutterRight, line.x);
  }

  return {
    columns: [
      { x: 0, width: gutterLeft },
      { x: gutterRight, width: pageWidth - gutterRight },
    ],
    twoColumn: true,
    gutterX: (gutterLeft + gutterRight) / 2,
  };
}

function mergeLineGroup(group: Line[]): Line {
  if (group.length === 1) return group[0];
  const sorted = [...group].sort((a, b) => a.x - b.x);
  const allTokens: TextToken[] = sorted.flatMap(line => line.tokens ?? []);
  if (allTokens.length > 0) {
    return runToLine(allTokens);
  }
  const minX = Math.min(...sorted.map(line => line.x));
  const minY = Math.min(...sorted.map(line => line.y));
  const maxX = Math.max(...sorted.map(line => line.x + line.width));
  const maxY = Math.max(...sorted.map(line => line.y + line.height));
  const fontSize = median(sorted.map(line => line.fontSize));
  const text = sorted
    .map(line => line.text.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ');
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    tokens: [],
    text,
    fontSize,
    centerX: (minX + maxX) / 2,
  };
}

/**
 * Rejoin fragments that were split at stretched word spaces, without ever
 * bridging the gutter of a two-column page. Call after detectColumns and
 * before reorderLines.
 */
export function rejoinColumnFragments(
  lines: Line[],
  columns: ColumnDetectResult,
  options: { pageWidth: number; maxGapMultiplier?: number } = { pageWidth: 612 },
): Line[] {
  if (lines.length === 0) return [];
  const sorted = [...lines].sort((a, b) => (Math.abs(b.y - a.y) <= 2 ? a.x - b.x : b.y - a.y));
  const bands: Line[][] = [];
  for (const line of sorted) {
    const lastBand = bands[bands.length - 1];
    if (lastBand) {
      const ref = lastBand[0];
      const tolerance = Math.max(1.5, Math.min(ref.fontSize, line.fontSize) * 0.38);
      if (Math.abs(line.y - ref.y) <= tolerance) {
        lastBand.push(line);
        continue;
      }
    }
    bands.push([line]);
  }

  const result: Line[] = [];
  const centre = columns.gutterX ?? options.pageWidth / 2;
  const maxGapMultiplier = options.maxGapMultiplier ?? 2.4;

  for (const band of bands) {
    const row = [...band].sort((a, b) => a.x - b.x);
    let current: Line[] = [row[0]];
    const flush = () => {
      result.push(mergeLineGroup(current));
      current = [];
    };

    for (let index = 1; index < row.length; index += 1) {
      const prev = current[current.length - 1];
      const next = row[index];
      const prevRight = prev.x + prev.width;
      const gap = next.x - prevRight;
      const fs = Math.min(prev.fontSize, next.fontSize);
      const effectiveMaxGap = columns.twoColumn ? maxGapMultiplier : Math.min(maxGapMultiplier, 1.6);
      let joinable = gap >= -fs * 0.2 && gap <= fs * effectiveMaxGap;

      if (columns.twoColumn) {
        const prevSide = prev.centerX < centre ? 0 : 1;
        const nextSide = next.centerX < centre ? 0 : 1;
        const bridgesGutter = (prevRight < centre && next.x > centre) || prevSide !== nextSide;
        if (bridgesGutter) {
          joinable = false;
        } else if (gap > 0 && gap <= fs * 4.2 && !isCaptionStartText(next.text) && !/^\[\d+\]/.test(next.text)) {
          joinable = true;
        }
      }

      if (joinable) {
        current.push(next);
      } else {
        flush();
        current = [next];
      }
    }
    flush();
  }

  return result;
}

export interface LocalTwoColumnZone {
  yMin: number;
  yMax: number;
  columns: ColumnDetectResult;
}

/**
 * On pages with a full-width title/teaser figure above a two-column body
 * (or abstract), global gutter detection may report single-column. Find
 * contiguous vertical intervals where many baselines split around a common
 * central gutter so those bands can be ordered as two-column locally.
 */
export function detectLocalTwoColumnZones(
  fragments: Line[],
  pageWidth: number,
  options: { minPairs?: number } = {},
): LocalTwoColumnZone[] {
  const minPairs = options.minPairs ?? 5;
  type Pair = { y: number; leftRight: number; rightLeft: number; lines: [Line, Line] };
  const pairsByBaseline: Array<Pair & { mid: number }> = [];

  // Columns can be vertically offset from each other (e.g. 9pt abstract vs 10pt body beside it),
  // so match each left line to its nearest unused right neighbour within a vertical tolerance
  // instead of requiring both to share one exact baseline bucket.
  const leftCandidates = fragments
    .filter(l => l.x < pageWidth * 0.46
      && l.x + l.width >= pageWidth * 0.32
      && l.x + l.width <= pageWidth * 0.505
      && l.width >= pageWidth * 0.16
      && l.text.trim().length >= 3)
    .sort((a, b) => b.y - a.y);
  const rightPool = fragments.filter(l => l.x >= pageWidth * 0.5
    && l.x <= pageWidth * 0.67
    && l.width >= pageWidth * 0.12
    && l.text.trim().length >= 3);
  const usedRight = new Set<Line>();
  for (const l of leftCandidates) {
    const lRight = l.x + l.width;
    const tol = Math.max(6, l.fontSize * 0.8);
    let best: Line | null = null;
    let bestDy = Infinity;
    for (const r of rightPool) {
      if (usedRight.has(r)) continue;
      const dy = Math.abs(r.y - l.y);
      if (dy > tol || dy >= bestDy) continue;
      const gap = r.x - lRight;
      if (gap < 6 || gap > pageWidth * 0.14) continue;
      best = r;
      bestDy = dy;
    }
    if (best) {
      usedRight.add(best);
      pairsByBaseline.push({
        y: Math.max(l.y, best.y),
        leftRight: lRight,
        rightLeft: best.x,
        lines: [l, best],
        mid: (lRight + best.x) / 2,
      });
    }
  }
  pairsByBaseline.sort((a, b) => b.y - a.y);

  if (pairsByBaseline.length < minPairs) return [];

  type Cluster = { items: typeof pairsByBaseline };
  const clusters: Cluster[] = [];
  for (const pair of pairsByBaseline) {
    const lastCluster = clusters[clusters.length - 1];
    if (lastCluster) {
      const last = lastCluster.items[lastCluster.items.length - 1];
      if (Math.abs(last.y - pair.y) <= 24 && Math.abs(last.mid - pair.mid) <= 24) {
        lastCluster.items.push(pair);
        continue;
      }
    }
    clusters.push({ items: [pair] });
  }

  const zones: LocalTwoColumnZone[] = [];
  for (const cluster of clusters) {
    if (cluster.items.length < minPairs) continue;
    const ys = cluster.items.map(p => p.y);
    let yMin = Math.min(...ys) - 20;
    const yMax = Math.max(...ys) + 30;

    // Extend downward to follow an uneven left column that continues below the right column
    // (common when a two-column abstract has different lengths on each side).
    const leftStartX = median(cluster.items.map(p => p.lines[0].x));
    const leftEndRight = median(cluster.items.map(p => p.leftRight));
    const leftChain = fragments
      .filter(l => l.x >= leftStartX - 22 && l.x <= leftStartX + 36 && l.x + l.width <= leftEndRight + 34 && l.text.trim().length >= 2 && l.y >= 48)
      .sort((a, b) => b.y - a.y);
    let curY = Math.min(...ys);
    for (const l of leftChain) {
      if (l.y >= curY - 4) continue;
      if (curY - l.y <= Math.max(22, l.fontSize * 3.1)) {
        yMin = Math.min(yMin, l.y - 14);
        curY = l.y;
      } else {
        break;
      }
    }

    const inZone = fragments.filter(l => l.y >= yMin - 4 && l.y + l.height <= yMax + 20);
    const cols = detectColumns(inZone, { pageWidth });
    if (cols.twoColumn) {
      zones.push({ yMin, yMax, columns: cols });
    }
  }
  return zones.sort((a, b) => b.yMax - a.yMax);
}

export interface ReadingOrderOptions extends ColumnOptions {
  /** When true (default) the left column is read before the right column. */
  leftToRight?: boolean;
}

/**
 * Reorder lines into natural reading order for the detected layout.
 * Full-width lines act as separators between column runs. Wide lines that do
 * not span most of the page (e.g. wide equations centred across both columns)
 * still flush the current column run so they are never buried mid-paragraph.
 */
export function reorderLines(lines: Line[], columns: ColumnDetectResult, options: ReadingOrderOptions): Line[] {
  if (!columns.twoColumn) {
    return [...lines].sort((a, b) => b.y - a.y || a.x - b.x);
  }
  const [leftColumn, rightColumn] = columns.columns;
  const leftToRight = options.leftToRight ?? true;
  const fullThreshold = options.fullWidthThreshold ?? 0.7;
  const centre = columns.gutterX ?? (leftColumn.x + leftColumn.width + rightColumn.x) / 2;

  const gutterHalf = Math.max(6, (rightColumn.x - leftColumn.width) / 2);
  type Bucket = 'full' | 'left' | 'right';
  const bucketOf = (line: Line): Bucket => {
    const lineLeft = line.x;
    const lineRight = line.x + line.width;
    const extendsLeft = lineLeft < centre - gutterHalf - leftColumn.width * 0.45;
    const extendsRight = lineRight > centre + gutterHalf + rightColumn.width * 0.45;
    if (isFullWidthLine(line, options.pageWidth, fullThreshold) || (extendsLeft && extendsRight)) return 'full';
    return line.centerX < centre ? 'left' : 'right';
  };

  const ordered: Line[] = [];
  let leftRun: Line[] = [];
  let rightRun: Line[] = [];

  const flushRun = () => {
    const first = leftToRight ? leftRun : rightRun;
    const second = leftToRight ? rightRun : leftRun;
    ordered.push(...first.sort((a, b) => b.y - a.y), ...second.sort((a, b) => b.y - a.y));
    leftRun = [];
    rightRun = [];
  };

  const sorted = [...lines].sort((a, b) => b.y - a.y || a.x - b.x);
  for (const line of sorted) {
    const bucket = bucketOf(line);
    if (bucket === 'full') {
      flushRun();
      ordered.push(line);
    } else if (bucket === 'left') {
      leftRun.push(line);
    } else {
      rightRun.push(line);
    }
  }
  flushRun();
  return ordered;
}

type SegmentKind = 'keyword' | 'heading' | 'caption' | 'ref' | 'body';

function segmentKind(line: Line, bodyFontSize: number): SegmentKind {
  const text = line.text.trim();
  if (isCaptionStartText(text)) return 'caption';
  if (/^\[\d{1,3}\]\s+\S/.test(text)) return 'ref';
  if (isStandaloneKeywordHeading(text)) return 'keyword';
  const bold = line.boldShare ?? 0;
  const looksHeading = isNumberedHeadingText(text)
    || isRomanHeadingText(text)
    || (isLetterSubheadingText(text) && line.fontSize >= bodyFontSize * 0.8)
    || (line.fontSize >= bodyFontSize * 1.24 && text.length <= 105 && !/[.!?]$/.test(text) && /[A-Za-z]{3}/.test(text) && !/[:|]/.test(text) && !looksLikeBibliographicText(text))
    || (bold >= 0.6 && line.fontSize >= bodyFontSize * 0.98 && text.length >= 3 && text.length <= 85 && !/[.!?]$/.test(text) && !/^\d{1,3}[.)]\s/.test(text) && !looksLikeBibliographicText(text) && !/^(?:Question|Q)\s*:/i.test(text));
  if (looksHeading && text.length >= 2) return 'heading';
  if (/^\d{1,3}[.)]\s+\S/.test(text) && text.length > 25) return 'ref';
  if (CAPTION_LABEL.test(text) && text.length < 300) return 'caption';
  return 'body';
}

function startsWithSectionNumber(text: string): boolean {
  return /^(?:\d{1,2}(?:\.\d{1,2}){0,3}|[IVXLC]{1,6})\.?\s+\S/.test(text.trim());
}

function horizontalAffinity(a: Line, b: Line): boolean {
  const aLeft = a.x;
  const aRight = a.x + a.width;
  const bLeft = b.x;
  const bRight = b.x + b.width;
  const overlap = Math.min(aRight, bRight) - Math.max(aLeft, bLeft);
  const minWidth = Math.max(1, Math.min(a.width, b.width));
  if (overlap / minWidth >= 0.3) return true;
  const fs = Math.min(a.fontSize, b.fontSize);
  if (Math.abs(a.x - b.x) <= fs * 2.5) return true;
  return Math.abs(a.centerX - b.centerX) < minWidth * 0.55;
}

/** Group ordered lines into paragraph-like blocks using vertical gaps, structure kinds and indents. */
export function groupBlocks(
  lines: Line[],
  options: { maxGapMultiplier?: number; bodyFontSize?: number } = {},
): Block[] {
  if (lines.length === 0) return [];
  const gapMultiplier = options.maxGapMultiplier ?? 0.85;
  const bodyFontSize = options.bodyFontSize ?? median(lines.map(line => line.fontSize)) ?? 10;
  const blocks: Block[] = [];
  let current: Line[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const fontSize = median(current.map(line => line.fontSize));
    const minX = Math.min(...current.map(line => line.x));
    const minY = Math.min(...current.map(line => line.y));
    const maxX = Math.max(...current.map(line => line.x + line.width));
    const maxY = Math.max(...current.map(line => line.y + line.height));
    blocks.push({
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
      lines: current,
      text: joinBlockText(current),
      fontSize,
    });
    current = [];
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (current.length === 0) {
      current = [line];
      continue;
    }
    const previous = current[current.length - 1];
    const first = current[0];
    const fs = Math.min(line.fontSize, previous.fontSize);
    const gap = previous.y - (line.y + line.height);
    const sizeRatio = Math.max(line.fontSize, previous.fontSize) / Math.max(0.1, Math.min(line.fontSize, previous.fontSize));
    const kindPrev = segmentKind(previous, bodyFontSize);
    const kindCurr = segmentKind(line, bodyFontSize);
    const sameColumn = horizontalAffinity(previous, line);
    const leftDelta = line.x - previous.x;

    let continues = false;
    if (kindPrev === 'keyword' || kindCurr === 'keyword') {
      continues = false;
    } else if (kindCurr === 'ref' || kindCurr === 'caption') {
      continues = false;
    } else if (kindPrev === 'ref') {
      // Reference entry continuation: must stay in same column, tight gap, and keep hanging indent.
      const hangJump = line.x < first.x - fs * 0.5;
      continues = !hangJump
        && sameColumn
        && gap >= -fs * 0.45
        && gap <= fs * Math.max(gapMultiplier, 1.15)
        && sizeRatio < 1.2;
    } else if (kindPrev === 'heading' || kindCurr === 'heading') {
      continues = kindPrev === 'heading'
        && kindCurr === 'heading'
        && !startsWithSectionNumber(line.text)
        && !isStandaloneKeywordHeading(line.text)
        && !/[.,;:!?]$/.test(previous.text.trim())
        && sizeRatio < 1.28
        && gap >= -fs * 0.35
        && gap <= fs * 0.85
        && Math.abs(line.x - previous.x) <= fs * 3
        && (previous.text.length + line.text.length) <= 120;
    } else if (kindPrev === 'caption') {
      continues = kindCurr === 'body'
        && sameColumn
        && sizeRatio < 1.22
        && gap >= -fs * 0.4
        && gap <= fs * 1.15
        && !/^\[\d+\]/.test(line.text.trim());
    } else {
      // Ordinary body continuation. Reject negative gaps (jump across columns or into next column).
      const refContext = /^\[\d{1,3}\]/.test(first.text.trim());
      const hangOutdent = refContext && line.x <= first.x + fs * 0.4 && line.x < previous.x - fs * 0.5;
      const newIndentedParagraph = leftDelta > fs * 1.45
        && /[.!?]["”']?$/.test(previous.text.trim())
        && !/-$/.test(previous.text.trim());
      continues = !hangOutdent
        && !newIndentedParagraph
        && sameColumn
        && gap >= -fs * 0.45
        && gap <= fs * gapMultiplier
        && sizeRatio < 1.28;
    }

    if (continues) {
      current.push(line);
    } else {
      flush();
      current = [line];
    }
  }
  flush();
  return blocks;
}

const COMPOUND_STEMS = new Set([
  'of', 'in', 'on', 'to', 'for', 'and', 'by', 'non', 'pre', 'post', 'anti', 'co', 'sub', 'inter', 'intra',
  'multi', 'cross', 'self', 'semi', 're', 'un', 'over', 'under', 'well', 'large', 'small', 'high', 'low',
  'real', 'zero', 'one', 'two', 'three', 'long', 'short', 'fine', 'few', 'zero-shot', 'up', 'out', 'off',
]);

/**
 * Join block lines with hyphenation repair. A line ending in a letter + hyphen
 * followed by a lowercase continuation drops the hyphen for broken words
 * ("transforma-tion" -> "transformation") but keeps it for compound prefixes
 * and hyphenated terms ("state-of-\nthe-art" -> "state-of-the-art").
 */
export function joinBlockText(lines: Line[]): string {
  let text = '';
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index].text.trim();
    if (index === lines.length - 1) {
      text += lineText;
      continue;
    }
    const nextRaw = lines[index + 1].text.trim();
    if (!nextRaw) continue;
    if (/[A-Za-z]-$/.test(lineText)) {
      const nextStartsLower = /^[a-z]/.test(nextRaw);
      if (nextStartsLower) {
        const stem = (lineText.slice(0, -1).split(/[\s(/-]/).pop() ?? '').toLowerCase();
        const nextToken = (nextRaw.split(/[\s,.;:)]+/)[0] ?? '').toLowerCase();
        const keepHyphen = COMPOUND_STEMS.has(stem)
          || stem.length <= 2
          || nextToken.includes('-')
          || nextToken.endsWith('-');
        text += keepHyphen ? lineText : lineText.slice(0, -1);
      } else {
        text += lineText;
      }
      continue;
    }
    // Do not insert a space between adjacent CJK characters.
    if (isCjkChar(lineText.slice(-1)) && isCjkChar(nextRaw.charAt(0))) {
      text += lineText;
    } else {
      text += `${lineText} `;
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

function isCjkChar(ch: string): boolean {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (code >= 0x2e80 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef);
}
