/**
 * Column detection and reading-order reconstruction for two-column papers.
 *
 * Strategy (mirrors what production extractors like Grobid/CERMINE do, but
 * geometrically): project line x-intervals onto the horizontal axis, find the
 * widest vertical whitespace band (the gutter) that splits the page into two
 * halves each containing a comparable share of lines. Lines spanning the full
 * width (titles, abstracts, wide tables) are treated as full-width and emitted
 * between column groups at their vertical position.
 */
import type { Block, Column, Line } from './types';
import { median } from './types';

export interface ColumnDetectResult {
  columns: Column[];
  /** True when a two-column layout was detected. */
  twoColumn: boolean;
  /** X position of the gutter centre when twoColumn is true. */
  gutterX: number | null;
}

export interface ColumnOptions {
  pageWidth: number;
  /** Minimum share of lines that must fit each side for a two-column split. Default 0.25. */
  minColumnShare?: number;
  /** Minimum gutter width in points. Default 12. */
  minGutterWidth?: number;
  /** A line whose width exceeds this fraction of the page is full-width. Default 0.7. */
  fullWidthThreshold?: number;
}

export function isFullWidthLine(line: Line, pageWidth: number, threshold: number): boolean {
  return line.width >= pageWidth * threshold;
}

/**
 * Detect the gutter by scanning candidate split positions near the page
 * centre. The best split maximises whitespace coverage while keeping both
 * sides reasonably populated.
 */
export function detectColumns(lines: Line[], options: ColumnOptions): ColumnDetectResult {
  const pageWidth = options.pageWidth;
  const minShare = options.minColumnShare ?? 0.25;
  const minGutter = options.minGutterWidth ?? 12;
  const fullThreshold = options.fullWidthThreshold ?? 0.7;

  const bodyLines = lines.filter(line => !isFullWidthLine(line, pageWidth, fullThreshold));
  if (bodyLines.length < 6) {
    return { columns: [{ x: 0, width: pageWidth }], twoColumn: false, gutterX: null };
  }

  // Candidate gutter centres: sample the middle band of the page.
  const candidates: number[] = [];
  const bandStart = pageWidth * 0.3;
  const bandEnd = pageWidth * 0.7;
  const step = Math.max(2, pageWidth * 0.01);
  for (let x = bandStart; x <= bandEnd; x += step) candidates.push(x);

  let best: { x: number; left: number; right: number } | null = null;
  let bestScore = -Infinity;

  for (const centre of candidates) {
    // For each line, compute how much horizontal space around the centre is free.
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
        // Line crosses the candidate: penalise.
        crossing += 1;
      }
    }
    if (leftCount === 0 || rightCount === 0) continue;
    const total = leftCount + rightCount + crossing;
    const share = Math.min(leftCount, rightCount) / total;
    if (share < minShare) continue;
    const gutter = Math.min(freeLeft === Infinity ? 0 : freeLeft, freeRight === Infinity ? 0 : freeRight) * 2;
    if (gutter < minGutter) continue;
    const score = gutter - crossing * gutter * 0.5 + share * 20;
    if (score > bestScore) {
      bestScore = score;
      best = { x: centre, left: leftCount, right: rightCount };
    }
  }

  if (!best) {
    return { columns: [{ x: 0, width: pageWidth }], twoColumn: false, gutterX: null };
  }

  // Refine the gutter edges from the actual line extents.
  let gutterLeft = best.x;
  let gutterRight = best.x;
  for (const line of bodyLines) {
    const lineLeft = line.x;
    const lineRight = line.x + line.width;
    if (lineRight <= best.x) gutterLeft = Math.min(gutterLeft, lineRight - 0);
    if (lineLeft >= best.x) gutterRight = Math.max(gutterRight, lineLeft);
  }
  // gutterLeft currently holds the minimal right edge of left lines, which is
  // not what we want; recompute as the maximal right edge of left-column lines.
  gutterLeft = 0;
  gutterRight = pageWidth;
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

export interface ReadingOrderOptions extends ColumnOptions {
  /** When true (default) the left column is read before the right column. */
  leftToRight?: boolean;
}

/**
 * Reorder lines into natural reading order for the detected layout.
 *
 * Full-width lines act as separators: the sequence becomes
 *   [full-width block] [left column lines until next full-width] [right column lines] ...
 */
export function reorderLines(lines: Line[], columns: ColumnDetectResult, options: ReadingOrderOptions): Line[] {
  if (!columns.twoColumn) {
    return [...lines].sort((a, b) => b.y - a.y || a.x - b.x);
  }
  const [leftColumn, rightColumn] = columns.columns;
  const leftToRight = options.leftToRight ?? true;
  const fullThreshold = options.fullWidthThreshold ?? 0.7;
  const centre = (leftColumn.x + leftColumn.width + rightColumn.x) / 2;

  // Bucket each line: 'full' | 'left' | 'right' (by centre point).
  type Bucket = 'full' | 'left' | 'right';
  const bucketOf = (line: Line): Bucket => {
    if (isFullWidthLine(line, options.pageWidth, fullThreshold)) return 'full';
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

  // Process top-down. Runs reset at each full-width line.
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

/** Group ordered lines into paragraph-like blocks using vertical gaps and font-size changes. */
export function groupBlocks(lines: Line[], options: { maxGapMultiplier?: number } = {}): Block[] {
  if (lines.length === 0) return [];
  const gapMultiplier = options.maxGapMultiplier ?? 1.6;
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
    const gap = previous.y - (line.y + line.height);
    const sizeRatio = Math.max(line.fontSize, previous.fontSize) / Math.min(line.fontSize, previous.fontSize);
    const sameColumn = Math.abs(line.centerX - previous.centerX)
      < Math.max(line.width, previous.width) * 0.9 + 20;
    const continues = gap <= line.fontSize * gapMultiplier && sizeRatio < 1.35 && sameColumn;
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

/**
 * Join block lines with hyphenation repair. A line ending in a letter + hyphen
 * followed by a lowercase continuation is merged without the hyphen; compound
 * words keep their hyphen when the next line starts uppercase or a digit.
 */
export function joinBlockText(lines: Line[]): string {
  let text = '';
  for (let index = 0; index < lines.length; index += 1) {
    let lineText = lines[index].text;
    if (index < lines.length - 1) {
      const next = lines[index + 1].text;
      if (/[A-Za-z]-$/.test(lineText)) {
        const nextStartsLower = /^[a-z]/.test(next);
        if (nextStartsLower) {
          lineText = lineText.slice(0, -1);
        } else {
          // Keep the hyphen for compounds like "state-of-\nthe-art".
          lineText = `${lineText}`;
        }
        text += lineText;
        continue;
      }
      text += `${lineText} `;
    } else {
      text += lineText;
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}
