/**
 * Public API of @gather/paper-core: turn pdf.js text content into a
 * structured document model with reading order, blocks, roles, outline,
 * references, abstract, authors, keywords, captions, sections and key sentences.
 */
import type { Block, Line } from './types';
import { median } from './types';
import { tokenize, buildLines, runToLine, type RawTextItem } from './tokenize';
import {
  detectColumns,
  detectLocalTwoColumnZones,
  reorderLines,
  groupBlocks,
  rejoinColumnFragments,
  joinBlockText,
  type ColumnOptions,
  type ColumnDetectResult,
} from './layout';
import {
  classifyPage,
  estimateBodyFontSize,
  splitReferences,
  parseReference,
  buildOutline,
  refinePageZeroTitle,
  computeRunningHeadersFooters,
  type ClassifiedBlock,
} from './structure';
import {
  APPENDIX_START,
  KEYWORD_SECTIONS,
  isContentsLabel,
  isLetterSubheadingText,
  isNumberedHeadingText,
  isRomanHeadingText,
  isStandaloneKeywordHeading,
  looksLikeBibliographicText,
} from './patterns';
import {
  extractAbstract,
  extractKeywords,
  extractAuthorsGuess,
  extractCaptions,
  buildSections,
  extractKeySentences,
  type ExtractedCaption,
  type PaperSection,
  type KeySentence,
} from './summary';

export type { TextToken, Line, Block, BBox, Column } from './types';
export type { ClassifiedBlock, BlockRole, StructureOptions } from './structure';
export type { MirrorBlock } from './mirror';
export type { RawTextItem, TokenizeOptions, LineBuildingOptions } from './tokenize';
export type { ColumnDetectResult, ColumnOptions, ReadingOrderOptions } from './layout';
export type { XrefRepairResult, XrefRepairOptions } from './pdf-repair';
export type {
  ExtractedCaption,
  PaperSection,
  KeySentence,
  KeySentenceKind,
} from './summary';

export { tokenize, buildLines, transformFontSize, normalizeFontName } from './tokenize';
export { detectColumns, detectLocalTwoColumnZones, reorderLines, groupBlocks, rejoinColumnFragments, isFullWidthLine } from './layout';
export {
  classifyBlock,
  classifyPage,
  estimateBodyFontSize,
  splitReferences,
  parseReference,
  buildOutline,
  guessTitle,
  refinePageZeroTitle,
  computeRunningHeadersFooters,
} from './structure';
export {
  extractAbstract,
  extractKeywords,
  extractAuthorsGuess,
  extractCaptions,
  buildSections,
  extractKeySentences,
  splitSentences,
} from './summary';
export { rebuildPdfXref } from './pdf-repair';
export { selectMirrorBlocks, isTranslatableMirrorText } from './mirror';
export { median, unionBox, overlapsVertically, overlapsHorizontally } from './types';

/** Schema version of the parsed paper model. Bump when fields change semantics. */
export const PAPER_SCHEMA_VERSION = 1;
/** Bump when parsing heuristics change so cached structures/FTS can be invalidated. */
export const PARSER_REVISION = '2026.12-5';

export interface PageInput {
  index: number;
  width: number;
  height: number;
  items: RawTextItem[];
}

export interface ParsedPage {
  index: number;
  width: number;
  height: number;
  twoColumn: boolean;
  lines: Line[];
  blocks: ClassifiedBlock[];
  text: string;
}

export interface ParsedReference {
  index: number;
  raw: string;
  doi: string | null;
  arxiv: string | null;
  year: number | null;
  title: string | null;
}

export interface ParsedPaper {
  schemaVersion: typeof PAPER_SCHEMA_VERSION;
  parserRevision: string;
  pages: ParsedPage[];
  /** All blocks in reading order across the document, tagged with 0-based page index. */
  blocks: Array<ClassifiedBlock & { page: number }>;
  outline: Array<{ title: string; page: number; level: number; label: string }>;
  references: ParsedReference[];
  bodyFontSize: number;
  fullText: string;
  /** Plain text of each page without running headers/footers (for search & FTS). */
  pageTexts: string[];
  titleGuess: string | null;
  authorsGuess: string[];
  abstract: string | null;
  keywords: string[];
  captions: ExtractedCaption[];
  sections: PaperSection[];
  keySentences: KeySentence[];
}

export interface ParseOptions extends Partial<ColumnOptions> {
  leftToRight?: boolean;
}

export function parsePage(input: PageInput, options: ParseOptions = {}): ParsedPage {
  const tokens = tokenize(input.items, { pageWidth: input.width, pageHeight: input.height });
  const fragments = buildLines(tokens, { columnGapMultiplier: 1.1 });
  const colOptions = {
    pageWidth: input.width,
    pageHeight: input.height,
    minColumnShare: options.minColumnShare,
    minGutterWidth: options.minGutterWidth,
    fullWidthThreshold: options.fullWidthThreshold,
  };
  const columns = detectColumns(fragments, colOptions);
  let ordered: Line[];
  if (columns.twoColumn) {
    const joined = rejoinColumnFragments(fragments, columns, { pageWidth: input.width });
    ordered = reorderLines(joined, columns, { ...colOptions, leftToRight: options.leftToRight });
  } else {
    // Single-column page overall; some papers place a full-width title/teaser figure above a
    // two-column abstract or body. Order such local bands column-wise and the rest top-down.
    const rawZones = detectLocalTwoColumnZones(fragments, input.width);
    const bands: Array<{ yMin: number; yMax: number; columns: ColumnDetectResult }> = [];
    for (const zone of rawZones) {
      const last = bands[bands.length - 1];
      if (last && zone.yMin <= last.yMax + 10 && zone.yMax >= last.yMin - 10) {
        last.yMin = Math.min(last.yMin, zone.yMin);
        last.yMax = Math.max(last.yMax, zone.yMax);
        const zoneLines = fragments.filter(l => l.y >= last.yMin - 10 && l.y + l.height <= last.yMax + 10);
        last.columns = detectColumns(zoneLines, { pageWidth: input.width });
      } else {
        bands.push({ yMin: zone.yMin, yMax: zone.yMax, columns: zone.columns });
      }
    }
    const validBands = bands.filter(b => b.columns.twoColumn).sort((a, b) => b.yMax - a.yMax);
    if (validBands.length === 0) {
      const joined = rejoinColumnFragments(fragments, columns, { pageWidth: input.width });
      ordered = reorderLines(joined, columns, { ...colOptions, leftToRight: options.leftToRight });
    } else {
      ordered = [];
      const used = new Set<Line>();
      const singleCols: ColumnDetectResult = { columns: [{ x: 0, width: input.width }], twoColumn: false, gutterX: null };
      const orderSlice = (sliceLines: Line[], cols: ColumnDetectResult) => {
        for (const l of sliceLines) used.add(l);
        if (!sliceLines.length) return;
        const j = rejoinColumnFragments(sliceLines, cols, { pageWidth: input.width });
        ordered.push(...reorderLines(j, cols, { ...colOptions, leftToRight: options.leftToRight }));
      };

      let prevBandBottom = Number.POSITIVE_INFINITY;
      for (const band of validBands) {
        const gapLines = fragments.filter(l => !used.has(l) && l.y >= band.yMax && l.y < prevBandBottom + 8);
        orderSlice(gapLines, singleCols);
        const bandLines = fragments.filter(l => !used.has(l) && l.y >= band.yMin && l.y < band.yMax);
        orderSlice(bandLines, band.columns);
        prevBandBottom = band.yMin;
      }
      const restLines = fragments.filter(l => !used.has(l));
      orderSlice(restLines, singleCols);
    }
  }
  const bodyFontSize = estimateBodyFontSize(ordered);
  const blocks = groupBlocks(ordered, { bodyFontSize });
  return {
    index: input.index,
    width: input.width,
    height: input.height,
    twoColumn: columns.twoColumn,
    lines: ordered,
    blocks: blocks as ClassifiedBlock[],
    text: blocks.map(b => b.text).join('\n'),
  };
}

type TaggedBlock = ClassifiedBlock & { page: number };

function looksLikeBibliographyEntry(text: string): boolean {
  const t = text.trim();
  return /^\[\d{1,3}\]/.test(t)
    || (/^\d{1,3}[.)]\s+\S/.test(t) && /(?:19|20)\d{2}|doi|arxiv|et\s+al/i.test(t))
    || DOI_OR_ARXIV.test(t)
    || (/(?:19|20)\d{2}/.test(t) && /[A-Z][a-z]+,/.test(t))
    || /^[A-Z][A-Za-zÀ-ÿ'’\-]+,\s+[A-Z]\./.test(t);
}

const DOI_OR_ARXIV = /10\.\d{4,9}\/[-._;()/:A-Z0-9]+|arxiv[:\s]*\d{4}\.\d{4,5}/i;
const REF_START_EXCLUDE_WORDS = /^(?:In|The|A|An|On|For|With|From|Proceedings|International|Conference|Advances|IEEE|ACM|Springer|University|Journal|Vol|No|arXiv|Preprint|Technical|Report|Retrieved|Available|Http|Https|Accessed)\b/i;

function startsAuthorYearEntry(text: string): boolean {
  const t = text.trim();
  if (!t || REF_START_EXCLUDE_WORDS.test(t)) return false;
  // "Aldaco, J.;" or "Vaswani, A., Shazeer" or "Banerjee, P."
  if (/^[A-Z][A-Za-zÀ-ÿ'’\-]{1,28},\s+(?:[A-Z]\.\s*(?:[A-Z]\.)?)(?:\s*[,;.]|\s+[A-Z])/.test(t)) return true;
  // "A. Vaswani, N. Shazeer" or "A. Vaswani et al."
  if (/^(?:[A-Z]\.\s+){1,3}[A-Z][A-Za-zÀ-ÿ'’\-]{2,28}(?:,|\s+(?:and|et\s+al\.))/.test(t) && !/^[A-Z]\.\s+(?:In|Proc|The)\b/.test(t)) return true;
  // "Devlin, J., Chang, M.-W." handled above; "Devlin J, Chang MW" PubMed style with year nearby:
  if (/^[A-Z][a-z]{2,20}\s+[A-Z]{1,3}(?:,|\s+[A-Z][a-z]{2,20}\s+[A-Z]{1,3}){1,}/.test(t) && /(?:19|20)\d{2}/.test(t.slice(0, 140))) return true;
  return false;
}

function isReferenceZoneEnd(block: TaggedBlock, following: TaggedBlock[]): boolean {
  const text = block.text.trim();
  if (block.role !== 'heading') return false;
  if (KEYWORD_SECTIONS.test(text)) return false;
  if (looksLikeBibliographyEntry(text) || startsAuthorYearEntry(text) || looksLikeBibliographicText(text)) return false;
  if (/(?:19|20)\d{2}|https?:\/\/|10\.\d{4}/i.test(text)) return false;
  if (block.lines.length > 3) return false;

  let bibCount = 0;
  let checked = 0;
  for (const next of following) {
    if (next.role === 'header' || next.role === 'footer' || next.role === 'toc') continue;
    checked += 1;
    if (next.role === 'reference' || looksLikeBibliographyEntry(next.text) || startsAuthorYearEntry(next.text)) bibCount += 1;
    if (checked >= 8) break;
  }
  if (bibCount >= 3) return false;

  if (APPENDIX_START.test(text)) return true;
  if (/^(?:acknowledg(?:e)?ments?|supplementary\s+(?:material|information)|appendices)\b\.?$/i.test(text) && block.level <= 2) return true;
  if (block.level === 1 && isNumberedHeadingText(text) && text.length < 75) return true;
  if (block.level === 1 && isRomanHeadingText(text) && text.length < 75) return true;
  if (/^[A-Z]\.\s+[A-Z][^\n]{2,70}$/.test(text) && block.lines.length === 1 && !/,/.test(text.slice(2)) && text.split(/\s+/).length <= 10) return true;
  return false;
}

function looksLikeBodySentence(b: TaggedBlock): boolean {
  const t = b.text.trim();
  return t.length >= 110 && /[.!?]["”)]?$/.test(t) && b.x < 160;
}

/**
 * Detect and mark table-of-contents pages/bands with role='toc' so they never pollute
 * outline, reference boundary detection, abstract or section text.
 * Geometry-first: uses trailing page-number columns on the right margin and stops
 * permanently at the first body heading/paragraph that is not a TOC row.
 */
function markTableOfContentsBlocks(taggedBlocks: TaggedBlock[], parsedPages: ParsedPage[]): void {
  const labelBlock = taggedBlocks.find(
    b => b.page <= 2 && isContentsLabel(b.text.trim()) && b.role !== 'header' && b.role !== 'footer',
  );
  if (!labelBlock) return;
  const startPage = labelBlock.page;
  const startPageWidth = parsedPages[startPage]?.width ?? 612;

  const isPageNumberBlock = (b: TaggedBlock, pageWidth: number): boolean =>
    b.x >= pageWidth * 0.78 && b.width < 80 && /^\d{1,3}(?:\s+\d{1,3})*$/.test(b.text.trim());

  const nonFurniture = taggedBlocks.filter(b => b.role !== 'header' && b.role !== 'footer' && b.page >= startPage && b.page <= startPage + 2);

  const isTocRowInBand = (group: TaggedBlock[], allDigits: TaggedBlock[], pageWidth: number): boolean => {
    if (group.some(b => isPageNumberBlock(b, pageWidth) || /\.{4,}\s*\d+\s*$/.test(b.text))) return true;
    const minX = Math.min(...group.map(b => b.x));
    const maxYBottom = Math.max(...group.map(b => b.y));
    const maxYTop = Math.max(...group.map(b => b.y + b.height));
    return allDigits.some(d =>
      d.x > minX + 40
      && d.x >= pageWidth * 0.78
      && d.y < maxYTop + 10
      && d.y + d.height > maxYBottom - 10
    );
  };

  labelBlock.role = 'toc';
  labelBlock.level = 0;

  // Group blocks into visual rows (vertical overlap or small y difference).
  const groupVisualRows = (items: TaggedBlock[]): TaggedBlock[][] => {
    const sorted = [...items].sort((a, b) => (b.y + b.height / 2) - (a.y + a.height / 2));
    const rows: TaggedBlock[][] = [];
    for (const b of sorted) {
      const row = rows[rows.length - 1];
      if (row) {
        const rowMid = row.reduce((acc, r) => acc + r.y + r.height / 2, 0) / row.length;
        if (Math.abs((b.y + b.height / 2) - rowMid) <= Math.max(5, b.fontSize * 0.6)) {
          row.push(b);
          continue;
        }
      }
      rows.push([b]);
    }
    return rows;
  };

  const processPageRows = (pageIndex: number, restrictBelowContents: boolean): 'continue' | 'stop' => {
    const pageWidth = parsedPages[pageIndex]?.width ?? startPageWidth;
    const pageBlocks = nonFurniture.filter(b => b.page === pageIndex);
    const digits = pageBlocks.filter(b => isPageNumberBlock(b, pageWidth));
    const eligible = pageBlocks.filter(b => restrictBelowContents ? (b.y + b.height <= labelBlock.y + 2) : true);
    const rows = groupVisualRows(eligible).filter(row => {
      // Ignore tiny isolated math glyphs (like a stray √) when deciding whether TOC ended.
      return row.some(b => b.text.trim().length >= 2 || /^\d+$/.test(b.text.trim()) || isPageNumberBlock(b, pageWidth));
    });

    const pending: TaggedBlock[] = [];
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      const matched = isTocRowInBand(row, digits, pageWidth) || isPageNumberBlock(row[0], pageWidth);
      if (matched) {
        pending.push(...row);
        continue;
      }

      // Bridge short heading-only lines between TOC rows whose page-number block got merged vertically.
      const rowText = row.map(b => b.text).join(' ').trim();
      const nextRow = rows[r + 1];
      const nextMatched = nextRow ? isTocRowInBand(nextRow, digits, pageWidth) : false;
      const isShortTitle = rowText.length < 105
        && !/[.!?]$/.test(rowText)
        && !/[•√]/.test(rowText)
        && row.every(b => b.x < pageWidth * 0.75 || isPageNumberBlock(b, pageWidth));
      if (pending.length > 0 && isShortTitle && nextMatched) {
        pending.push(...row);
        continue;
      }

      // For non-page-number TOCs on the first page (no trailing digit column detected), accept short title sequences.
      if (pageIndex === startPage && pending.length > 0 && digits.length < 4) {
        const tocish = rowText.length < 100
          && !/[.!?]$/.test(rowText)
          && (isNumberedHeadingText(rowText) || isRomanHeadingText(rowText) || isLetterSubheadingText(rowText)
            || isStandaloneKeywordHeading(rowText) || APPENDIX_START.test(rowText) || /^Appendix\s+[A-Z]\b/.test(rowText));
        if (tocish) {
          pending.push(...row);
          continue;
        }
      }

      if (pending.length > 0) {
        for (const b of pending) {
          b.role = 'toc';
          b.level = 0;
        }
        // Also absorb any non-furniture blocks vertically sandwiched inside the TOC span (e.g. stray √ glyphs).
        const top = Math.max(...pending.map(b => b.y + b.height));
        const bottom = Math.min(...pending.map(b => b.y));
        for (const b of pageBlocks) {
          if (b.y + b.height <= top + 2 && b.y >= bottom - 2) {
            b.role = 'toc';
            b.level = 0;
          }
        }
        return 'stop';
      }
      return 'stop';
    }

    if (pending.length > 0) {
      for (const b of pending) {
        b.role = 'toc';
        b.level = 0;
      }
    }
    return 'continue';
  };

  const firstResult = processPageRows(startPage, true);
  if (firstResult === 'stop') return;

  for (let p = startPage + 1; p <= Math.min(startPage + 2, parsedPages.length - 1); p += 1) {
    const result = processPageRows(p, false);
    if (result === 'stop') return;
  }
}

interface ReferenceEntryGroup {
  lines: Line[];
  page: number;
  streamFirst: boolean;
}

/**
 * Extract individual bibliography entries from the reference zone at LINE level,
 * partitioned into (page, column) streams so cross-column/cross-page gaps never glue
 * unrelated references together. Supports [n] labels, hanging-indent author-year,
 * non-hanging AAAI "Surname, X.;" and PubMed/APA comma-initial formats.
 */
function mergeVisualRow(group: Line[]): Line {
  if (group.length === 1) return group[0];
  const sorted = [...group].sort((a, b) => a.x - b.x);
  const allTokens = sorted.flatMap(l => l.tokens ?? []);
  if (allTokens.length > 0) return runToLine(allTokens);
  const minX = Math.min(...sorted.map(l => l.x));
  const minY = Math.min(...sorted.map(l => l.y));
  const maxX = Math.max(...sorted.map(l => l.x + l.width));
  const maxY = Math.max(...sorted.map(l => l.y + l.height));
  const fontSize = median(sorted.map(l => l.fontSize));
  const text = sorted.map(l => l.text.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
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

function extractReferenceEntryGroups(zoneBlocks: TaggedBlock[], parsedPages: ParsedPage[]): ReferenceEntryGroup[] {
  const linesByPage = new Map<number, Line[]>();
  for (const block of zoneBlocks) {
    if (block.role === 'header' || block.role === 'footer' || block.role === 'toc' || block.role === 'caption') continue;
    const arr = linesByPage.get(block.page) ?? [];
    for (const line of block.lines ?? []) {
      if (line.text.trim()) arr.push(line);
    }
    linesByPage.set(block.page, arr);
  }
  const refTwoColPages = new Set<number>();
  for (const [pageIdx, lines] of linesByPage.entries()) {
    const pageInfo = parsedPages[pageIdx];
    const pageWidth = pageInfo?.width ?? 612;
    const leftLines = lines.filter(l => l.centerX < pageWidth * 0.48 && l.x + l.width <= pageWidth * 0.53 && l.width >= pageWidth * 0.13);
    const rightLines = lines.filter(l => l.centerX > pageWidth * 0.52 && l.x >= pageWidth * 0.47 && l.width >= pageWidth * 0.13);
    if (pageInfo?.twoColumn || (leftLines.length >= 6 && rightLines.length >= 6)) refTwoColPages.add(pageIdx);
  }

  const streams: Array<{ page: number; lines: Line[] }> = [];
  let currentLines: Line[] = [];
  let currentPage = -1;
  let currentSide = -1;

  const flushStream = () => {
    if (currentLines.length > 0) streams.push({ page: currentPage, lines: currentLines });
    currentLines = [];
  };

  for (const block of zoneBlocks) {
    if (block.role === 'header' || block.role === 'footer' || block.role === 'toc' || block.role === 'caption') continue;
    const pageInfo = parsedPages[block.page];
    const pageWidth = pageInfo?.width ?? 612;
    const isTwoCol = refTwoColPages.has(block.page);
    for (const line of block.lines ?? []) {
      if (!line.text.trim()) continue;
      const side = isTwoCol ? (line.centerX < pageWidth * 0.5 ? 0 : 1) : 0;
      if (currentLines.length === 0) {
        currentPage = block.page;
        currentSide = side;
      }
      const prev = currentLines[currentLines.length - 1];
      const jumpedBackUp = prev && (line.y - prev.y) > line.fontSize * 4.5;
      if (block.page !== currentPage || side !== currentSide || jumpedBackUp) {
        flushStream();
        currentPage = block.page;
        currentSide = side;
      }
      currentLines.push(line);
    }
  }
  flushStream();

  const groups: ReferenceEntryGroup[] = [];
  for (const stream of streams) {
    // Rebuild whole visual rows first so wide inter-word gaps never split one line into separate entries.
    const lines: Line[] = [];
    let pending: Line[] = [];
    const flushRow = () => {
      if (pending.length) lines.push(mergeVisualRow(pending));
      pending = [];
    };
    for (const rawLine of stream.lines) {
      if (pending.length) {
        const ref = pending[0];
        const tol = Math.max(1.8, Math.min(ref.fontSize, rawLine.fontSize) * 0.32);
        if (Math.abs(rawLine.y - ref.y) > tol) flushRow();
      }
      pending.push(rawLine);
    }
    flushRow();
    if (lines.length === 0) continue;

    const longLines = lines.filter(l => l.text.trim().length >= 20);
    const xs = (longLines.length >= 3 ? longLines : lines).map(l => l.x).sort((a, b) => a - b);
    const colMargin = xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.12))] ?? xs[0] ?? 0;

    const fsTyp = median(lines.map(l => l.fontSize || 10)) || 10;
    const flushCount = lines.filter(l => l.x <= colMargin + (l.fontSize || 10) * 0.8).length;
    const indentCount = lines.length - flushCount;
    const hasHangingIndent = indentCount >= 3 && flushCount >= 2 && indentCount >= lines.length * 0.22;

    const gaps: number[] = [];
    for (let i = 1; i < lines.length; i += 1) {
      const g = lines[i - 1].y - (lines[i].y + lines[i].height);
      if (g > -2) gaps.push(g);
    }
    gaps.sort((a, b) => a - b);
    const normalGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 2;

    let cur: Line[] = [];
    let firstInStream = true;
    const pushEntry = () => {
      if (cur.length) groups.push({ lines: cur, page: stream.page, streamFirst: firstInStream });
      firstInStream = false;
      cur = [];
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const text = line.text.trim();
      if (/^\d{1,3}$/.test(text) && lines.length > 8) continue;
      const fs = line.fontSize || fsTyp;
      if (cur.length === 0) {
        cur.push(line);
        continue;
      }
      const prev = cur[cur.length - 1];
      const gap = prev.y - (line.y + line.height);
      const prevText = prev.text.trim();
      const prevEndsSentence = /[.!?]["”)]?$/.test(prevText) || /\d{4}[a-z]?[.)]$/.test(prevText);
      const prevEndsHyphen = /[A-Za-z]-$/.test(prevText);

      const startsBracket = /^\[\d{1,3}\]\s*\S/.test(text);
      const dotMatch = /^(\d{1,3})[.)]\s+\S/.test(text) ? /^(\d{1,3})/.exec(text) : null;
      const startsDotNumber = Boolean(dotMatch && Number(dotMatch[1]) <= 600 && (
        /(?:19|20)\d{2}|doi|arxiv/i.test(text)
        || line.x <= colMargin + fs * 1.6
      ));

      const strongAuthorStart = /^\[?\s*(?:[A-Z][A-Za-zÀ-ÿ'’\-]{1,28},\s+(?:[A-Z]\.\s*(?:[A-Z]\.)?))/.test(text) && !REF_START_EXCLUDE_WORDS.test(text);
      const authorStart = startsAuthorYearEntry(text);

      let newEntry = false;
      if (startsBracket) {
        newEntry = true;
      } else if (startsDotNumber) {
        newEntry = true;
      } else if (hasHangingIndent) {
        const backToFlush = line.x <= colMargin + fs * 0.85;
        const tinyLabelCarry = cur.length === 1 && prevText.length < 12 && !/[.:]/.test(prevText);
        if (backToFlush && !tinyLabelCarry) newEntry = true;
      } else {
        const backToMargin = line.x <= colMargin + fs * 1.2;
        const tightGap = gap >= -fs * 0.5 && gap <= fs * 3.2;
        if (!prevEndsHyphen && authorStart && (prevEndsSentence || gap > normalGap * 1.6 || (strongAuthorStart && prevText.endsWith('.')))) {
          if (prevEndsSentence || /\)\.$/.test(prevText) || (strongAuthorStart && gap >= -fs * 0.2 && prevText.length < 90 && !/[a-z],$/.test(prevText) && prevEndsYearOrBracket(prevText))) {
            newEntry = true;
          }
        }
        if (!newEntry && !prevEndsHyphen && backToMargin && tightGap && (prevEndsSentence || prevText.endsWith(')'))) {
          if (authorStart || DOI_OR_ARXIV.test(text) || /(?:19|20)\d{2}/.test(text)) newEntry = true;
        }
      }

      if (newEntry) pushEntry();
      cur.push(line);
    }
    if (cur.length) groups.push({ lines: cur, page: stream.page, streamFirst: firstInStream });
  }

  // Stitch cross-column / cross-page continuations: a new stream's first group that lacks any
  // entry marker and follows an entry that did not end with sentence punctuation is a continuation.
  const mergedGroups: ReferenceEntryGroup[] = [];
  for (const g of groups) {
    const firstText = g.lines[0]?.text.trim() ?? '';
    const lastGroup = mergedGroups[mergedGroups.length - 1];
    if (lastGroup && g.streamFirst) {
      const lastText = lastGroup.lines.map(l => l.text.trim()).join(' ').trim();
      const prevOpen = !/[.!?]["”)]?$/.test(lastText) || /[,;:–—-]$/.test(lastText) || /\b(?:and|et\s+al\.?)$/i.test(lastText);
      const explicitStart = /^\[\d{1,3}\]/.test(firstText) || /^\d{1,3}[.)]\s+/.test(firstText) || startsAuthorYearEntry(firstText);
      if (prevOpen && !explicitStart) {
        lastGroup.lines = [...lastGroup.lines, ...g.lines];
        continue;
      }
    }
    mergedGroups.push(g);
  }

  return mergedGroups;
}

function prevEndsYearOrBracket(text: string): boolean {
  return /(?:19|20)\d{2}[a-z]?\.?$|\)\.?$/.test(text.trim());
}

function materialiseReferenceGroups(groups: ReferenceEntryGroup[]): TaggedBlock[] {
  const out: TaggedBlock[] = [];
  let strongSeen = 0;
  for (const g of groups) {
    let text = joinBlockText(g.lines).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    text = text.replace(/\s+[•●▪◦]\s+[^[]*$/g, '').trim();
    const figCaptionIdx = /\s+(?:Figure|Fig\.)\s+\d+\s*:/.exec(text);
    if (figCaptionIdx && figCaptionIdx.index > 60 && /(?:19|20)\d{2}|10\.\d{4}/.test(text.slice(0, figCaptionIdx.index))) {
      text = text.slice(0, figCaptionIdx.index).trim();
    }
    const hasBibSignal = /(?:19|20)\d{2}|10\.\d{4}|arxiv/i.test(text) || /^\[\d{1,3}\]/.test(text) || startsAuthorYearEntry(text);
    if (strongSeen >= 3 && !hasBibSignal) continue;
    if (/^[•●▪◦]\s/.test(text) && !/(?:19|20)\d{2}/.test(text) && !DOI_OR_ARXIV.test(text)) continue;
    if (text.length < 18 && !/(?:19|20)\d{2}/.test(text) && !DOI_OR_ARXIV.test(text)) continue;
    if (/(?:19|20)\d{2}|10\.\d{4}|arxiv/i.test(text) || /^\[\d{1,3}\]/.test(text)) strongSeen += 1;

    const boxLines = g.lines.slice(0, 6);
    const minX = Math.min(...boxLines.map(l => l.x));
    const maxX = Math.max(...boxLines.map(l => l.x + l.width));
    const minY = Math.min(...boxLines.map(l => l.y));
    const maxY = Math.max(...boxLines.map(l => l.y + l.height));

    out.push({
      x: minX,
      y: minY,
      width: maxX - minX,
      height: Math.max(1, maxY - minY),
      lines: g.lines,
      text,
      fontSize: boxLines[0].fontSize,
      role: 'reference',
      level: 0,
      page: g.page,
    });
  }
  return out;
}

function cleanOutlineEntries(entries: Array<{ title: string; page: number; level: number; label: string }>) {
  const out: Array<{ title: string; page: number; level: number; label: string }> = [];
  for (const entry of entries) {
    if (entry.level < 1) continue;
    let t = entry.title.trim().replace(/\s+/g, ' ').replace(/\b([A-Za-z]{2,})\s+\1\b/g, '$1');
    if (t.length < 2) continue;
    if (/^(arxiv:|https?:|www\.)/i.test(t)) continue;
    if (!/[A-Za-z]{2}|[一-鿿]{2}/.test(t)) continue;
    if (/^[a-zA-Z]\s+[a-zA-Z]\s+[a-zA-Z]/.test(t)) continue;
    if (/^[a-z]\)\s*/.test(entry.label.trim())) continue;
    // Table debris and parameter fragments.
    if (/%/.test(t) || /\b\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+/.test(t)) continue;
    if (/^[A-Z0-9\-\s+]{2,28}$/.test(t) && !isStandaloneKeywordHeading(t)) continue;
    const lowercaseCount = (t.match(/[a-z]/g) ?? []).length;
    const isNumberedOrRomanOrLetter = /^\d{1,2}(?:\.\d{0,2})*\.?\s+[A-Z]/.test(entry.label) || /^[IVXLC]{1,6}\.\s+/.test(entry.label) || /^[A-Z]\.\s+/.test(entry.label);
    const isKeyword = isStandaloneKeywordHeading(t);
    if (!isNumberedOrRomanOrLetter && !isKeyword && lowercaseCount < 2) continue;
    if (/^F:\s|^rounds\s+\d+|\s+F:\s/i.test(t)) continue;
    if (/\bet\s+al\b|[A-Z]\.,/i.test(t)) continue;
    if (/^(?:Question|Answer)\s*:/i.test(t) || /^(?:\d+[.)]\s*)?Question\b/i.test(t)) continue;
    if (/^[A-Za-z]\s+[A-Za-z]{1,3}$/.test(t)) continue;
    if (/^[A-Za-z]?\d+\s+(?:are|is)\b/i.test(t) || /^[a-z]{1,5},\s+(?:predicting|where|with)\b/i.test(t)) continue;
    if (/^[A-Za-z]\s+[a-z]{2,5}\([^)]*[;|]/.test(t)) continue;
    if (/\[\d{1,3}\]/.test(t) && !isNumberedOrRomanOrLetter) continue;
    if (t.length <= 22 && /\.$/.test(t) && !isKeyword && !/^appendix\b/i.test(t) && !isNumberedOrRomanOrLetter) continue;
    if (/[.!?]$/.test(t) && t.length > 65 && !isNumberedHeadingText(entry.label) && !isKeyword) continue;
    const prev = out[out.length - 1];
    if (prev && prev.title.toLowerCase() === t.toLowerCase() && Math.abs(prev.page - entry.page) <= 1) continue;
    out.push({ ...entry, title: t });
  }
  return out;
}

/**
 * Parse a whole document in two passes:
 * Pass A classifies per page with global body font size and cross-page running
 * header/footer signatures; document title is refined on page 0.
 * Pass B locates the References/Bibliography boundary, marks the reference
 * zone (including author-year bibliographies without numbering), splits and
 * parses entries, and builds outline/abstract/authors/keywords/captions/sections.
 */
export function parsePaper(pages: PageInput[], options: ParseOptions = {}): ParsedPaper {
  const parsedPages = pages.map(page => parsePage(page, options));
  const allLines = parsedPages.flatMap(page => page.lines);
  const bodyFontSize = estimateBodyFontSize(allLines);

  const { headers, footers } = computeRunningHeadersFooters(
    parsedPages.map(page => ({ height: page.height, blocks: page.blocks as Block[] })),
  );

  let taggedBlocks: TaggedBlock[] = [];
  for (const page of parsedPages) {
    const classified = classifyPage(page.blocks as Block[], {
      bodyFontSize,
      pageHeight: page.height,
      pageIndex: page.index,
      runningHeaders: headers,
      runningFooters: footers,
    });
    for (const block of classified) {
      taggedBlocks.push({ ...block, page: page.index });
    }
  }

  markTableOfContentsBlocks(taggedBlocks, parsedPages);
  refinePageZeroTitle(taggedBlocks, parsedPages[0]?.height ?? 792);

  // Locate bibliography start: explicit References/Bibliography heading outside TOC,
  // verified by bibliography-looking entries shortly after it (prevents TOC matches or
  // in-text mentions from swallowing the paper body).
  const refCandidates: number[] = [];
  for (let i = 0; i < taggedBlocks.length; i += 1) {
    const b = taggedBlocks[i];
    if (b.role === 'toc') continue;
    if (b.role === 'heading' && KEYWORD_SECTIONS.test(b.text.trim())) {
      refCandidates.push(i);
    } else if ((b.role === 'body' || b.role === 'unknown') && b.text.trim().length <= 26 && KEYWORD_SECTIONS.test(b.text.trim())) {
      refCandidates.push(i);
    }
  }
  const refEvidenceScore = (idx: number): number => {
    let score = 0;
    let examined = 0;
    for (let j = idx + 1; j < taggedBlocks.length && examined < 12; j += 1) {
      const b = taggedBlocks[j];
      if (b.role === 'header' || b.role === 'footer' || b.role === 'toc') continue;
      examined += 1;
      if (b.role === 'reference' || looksLikeBibliographyEntry(b.text) || startsAuthorYearEntry(b.text)) score += 1;
      if (looksLikeBodySentence(b) && !looksLikeBibliographyEntry(b.text)) break;
    }
    return score;
  };
  let refHeadingIdx = -1;
  for (const idx of refCandidates) {
    if (refEvidenceScore(idx) >= 2) {
      refHeadingIdx = idx;
      break;
    }
  }
  if (refHeadingIdx < 0 && refCandidates.length > 0) {
    // Prefer the last non-TOC candidate (in-body trailing section) over early front-matter mentions.
    refHeadingIdx = refCandidates[refCandidates.length - 1];
  }
  if (refHeadingIdx >= 0 && taggedBlocks[refHeadingIdx].role !== 'heading') {
    taggedBlocks[refHeadingIdx].role = 'heading';
    taggedBlocks[refHeadingIdx].level = 1;
  }

  const referenceItems: TaggedBlock[] = [];
  let finalBlocks: TaggedBlock[];
  if (refHeadingIdx >= 0) {
    const afterHeading = taggedBlocks.slice(refHeadingIdx + 1);
    let zoneEndOffset = afterHeading.length;
    for (let i = 0; i < afterHeading.length; i += 1) {
      if (isReferenceZoneEnd(afterHeading[i], afterHeading.slice(i + 1))) {
        zoneEndOffset = i;
        break;
      }
    }
    const zoneBlocks = afterHeading.slice(0, zoneEndOffset);
    const entryGroups = extractReferenceEntryGroups(zoneBlocks, parsedPages);
    referenceItems.push(...materialiseReferenceGroups(entryGroups));

    finalBlocks = [
      ...taggedBlocks.slice(0, refHeadingIdx + 1),
      ...referenceItems,
      ...afterHeading.slice(zoneEndOffset),
    ];
  } else {
    finalBlocks = taggedBlocks;
  }

  // referenceItems already hold one entry per block; only re-split when several
  // explicit bracket numbers were fused into a single line.
  const rawEntries: string[] = [];
  for (const block of referenceItems) {
    const inlineBrackets = (block.text.match(/\[\d{1,3}\]/g) ?? []).length;
    if (inlineBrackets >= 2) {
      const splits = splitReferences(block.text);
      if (splits.length >= 2) {
        for (const entry of splits) rawEntries.push(entry);
        continue;
      }
    }
    if (block.text.length >= 14) rawEntries.push(block.text);
  }
  if (refHeadingIdx < 0) {
    for (const block of finalBlocks) {
      if (block.role !== 'reference') continue;
      const splits = splitReferences(block.text);
      for (const entry of splits) rawEntries.push(entry);
    }
  }

  const references: ParsedReference[] = [];
  let prevRaw = '';
  for (const raw of rawEntries) {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    if (cleaned === prevRaw) continue;
    if (!/^\[?\d{1,3}[\].)]\s*/.test(cleaned) && cleaned.length < 25 && !/\d{4}/.test(cleaned)) continue;
    prevRaw = cleaned;
    const parsed = parseReference(cleaned);
    references.push({ index: references.length + 1, ...parsed });
  }

  const outline = cleanOutlineEntries(buildOutline(finalBlocks));
  const abstract = extractAbstract(finalBlocks);
  const keywords = extractKeywords(finalBlocks);
  const titleBlock = finalBlocks.find(b => b.role === 'title' && b.page === 0);
  const titleGuess = titleBlock ? titleBlock.text : null;
  const authorsGuess = extractAuthorsGuess(finalBlocks, titleGuess);
  const captions = extractCaptions(finalBlocks);
  const sections = buildSections(finalBlocks);
  const keySentences = extractKeySentences(sections, abstract);

  // Sync page blocks and per-page clean text back onto ParsedPage.
  const pageTexts: string[] = [];
  for (const page of parsedPages) {
    const pageBlocks = finalBlocks.filter(b => b.page === page.index);
    page.blocks = pageBlocks;
    const cleanBlocks = pageBlocks.filter(b => b.role !== 'header' && b.role !== 'footer' && b.role !== 'toc');
    const pageText = cleanBlocks.map(b => b.text).join('\n');
    page.text = pageText;
    pageTexts.push(pageText);
  }

  const fullText = pageTexts.join('\n\n');

  return {
    schemaVersion: PAPER_SCHEMA_VERSION,
    parserRevision: PARSER_REVISION,
    pages: parsedPages,
    blocks: finalBlocks,
    outline,
    references,
    bodyFontSize,
    fullText,
    pageTexts,
    titleGuess,
    authorsGuess,
    abstract,
    keywords,
    captions,
    sections,
    keySentences,
  };
}

/** Convenience: is a line a standalone reference section label? */
export function isReferencesHeadingLine(line: Line): boolean {
  return KEYWORD_SECTIONS.test(line.text.trim());
}
