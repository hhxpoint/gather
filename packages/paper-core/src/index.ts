/**
 * Public API of @gather/paper-core: turn pdf.js text content into a
 * structured document model with reading order, blocks, roles, references
 * and a versioned schema for persistence.
 */
import type { Block, Line, TextToken } from './types';
import { tokenize, buildLines, type RawTextItem } from './tokenize';
import { detectColumns, reorderLines, groupBlocks, type ColumnOptions } from './layout';
import {
  classifyPage,
  estimateBodyFontSize,
  splitReferences,
  parseReference,
  buildOutline,
  type ClassifiedBlock,
  type DocumentStructure,
} from './structure';

export type { TextToken, Line, Block } from './types';
export type { ClassifiedBlock, BlockRole } from './structure';
export { tokenize, buildLines } from './tokenize';
export { detectColumns, reorderLines, groupBlocks } from './layout';
export { classifyPage, estimateBodyFontSize, splitReferences, parseReference, buildOutline } from './structure';

/** Schema version of the parsed paper model. Bump when fields change semantics. */
export const PAPER_SCHEMA_VERSION = 1;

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
}

export interface ParsedPaper {
  schemaVersion: typeof PAPER_SCHEMA_VERSION;
  pages: ParsedPage[];
  /** All blocks in reading order across the document, tagged with page numbers. */
  blocks: Array<ClassifiedBlock & { page: number }>;
  outline: Array<{ title: string; page: number; level: number }>;
  references: ParsedReference[];
  bodyFontSize: number;
  fullText: string;
}

export interface ParseOptions extends Partial<ColumnOptions> {
  leftToRight?: boolean;
}

/** Parse one page's raw text items into lines/blocks with layout detection. */
export function parsePage(input: PageInput, options: ParseOptions = {}): ParsedPage {
  const tokens = tokenize(input.items, { pageWidth: input.width, pageHeight: input.height });
  const rawLines = buildLines(tokens);
  const columns = detectColumns(rawLines, {
    pageWidth: input.width,
    minColumnShare: options.minColumnShare,
    minGutterWidth: options.minGutterWidth,
    fullWidthThreshold: options.fullWidthThreshold,
  });
  const ordered = reorderLines(rawLines, columns, {
    pageWidth: input.width,
    fullWidthThreshold: options.fullWidthThreshold,
    leftToRight: options.leftToRight,
  });
  const blocks = groupBlocks(ordered);
  return {
    index: input.index,
    width: input.width,
    height: input.height,
    twoColumn: columns.twoColumn,
    lines: ordered,
    blocks: blocks as ClassifiedBlock[],
    text: ordered.map(line => line.text).join('\n'),
  };
}

/**
 * Parse a whole document. Body font size is estimated globally so heading
 * thresholds stay consistent across pages, then every page is classified and
 * the document-level outline/references are assembled.
 */
export function parsePaper(pages: PageInput[], options: ParseOptions = {}): ParsedPaper {
  const parsedPages = pages.map(page => parsePage(page, options));
  const allLines = parsedPages.flatMap(page => page.lines);
  const bodyFontSize = estimateBodyFontSize(allLines);

  const taggedBlocks: Array<ClassifiedBlock & { page: number }> = [];
  for (const page of parsedPages) {
    const classified = classifyPage(page.blocks as Block[], {
      bodyFontSize,
      pageHeight: page.height,
    });
    for (const block of classified) {
      taggedBlocks.push({ ...block, page: page.index });
    }
    (page as ParsedPage).blocks = classified;
  }

  const outline = buildOutline(taggedBlocks);

  const referenceBlocks = taggedBlocks.filter(block => block.role === 'reference');
  const references: ParsedReference[] = [];
  for (const block of referenceBlocks) {
    for (const entry of splitReferences(block.text)) {
      const parsed = parseReference(entry);
      references.push({ index: references.length + 1, ...parsed });
    }
  }

  return {
    schemaVersion: PAPER_SCHEMA_VERSION,
    pages: parsedPages,
    blocks: taggedBlocks,
    outline,
    references,
    bodyFontSize,
    fullText: taggedBlocks.map(block => block.text).join('\n\n'),
  };
}
