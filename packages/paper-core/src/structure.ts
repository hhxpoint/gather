/**
 * Structural classification of text blocks: headings, captions, references,
 * headers/footers. Uses a combination of regular expressions (numbered
 * sections, caption labels) and font-size statistics relative to the body.
 */
import type { Block, Line } from './types';
import { median } from './types';

export type BlockRole =
  | 'title'
  | 'heading'
  | 'body'
  | 'caption'
  | 'reference'
  | 'header'
  | 'footer'
  | 'equation'
  | 'list'
  | 'unknown';

export interface ClassifiedBlock extends Block {
  role: BlockRole;
  /** Heading level (1-based) when role is heading; 0 otherwise. */
  level: number;
}

/** Numbered heading patterns: "1 Introduction", "2.3 Methods", "3.1.2 Setup". */
const NUMBERED_HEADING = /^(\d{1,2}(?:\.\d{1,2}){0,2})\.?\s+([A-Z][^\n]{1,90})$/;
/** Unnumbered headings common in CS papers. */
const KEYWORD_HEADING = /^(abstract|introduction|background|related work|methods?|methodology|approach|experiments?|experimental setup|results|evaluation|discussion|limitations|conclusion[s]?|concluding remarks|acknowledg(e)?ments?|references|bibliography|appendix|supplementary material|declarations|ethics statement)\b/i;
const CAPTION_LABEL = /^(fig\.?|figure|table|algorithm|listing|scheme|chart|equation|eq\.?)\s*\d+/i;
const REFERENCE_MARKER = /^\[?\d{1,3}[\].)]\s+/;
const DOI_PATTERN = /\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i;
const ARXIV_PATTERN = /arXiv[:\s]*(\d{4}\.\d{4,5})(?:v\d+)?/i;
const EQUATION_HINT = /^[\s(]*[\d(]?[\s]*[=+\-−×÷∑∫]|\(\d+\)\s*$/;
const FOOTER_PAGE_NUMBER = /^\s*(?:page\s*)?\d{1,4}\s*$/i;
const HEADER_DRAFT = /^(arXiv:|preprint|submitted|manuscript|proceedings|conference|journal|in press|under review)/i;

export interface StructureOptions {
  /** Median body font size computed across the document; blocks well above it become title/heading candidates. */
  bodyFontSize: number;
  /** Page height in points, used to classify strips near the top/bottom edge. */
  pageHeight: number;
  /** Strip height (points) at the top/bottom treated as header/footer zones. */
  edgeZone?: number;
}

export function classifyBlock(block: Block, index: number, all: Block[], options: StructureOptions): ClassifiedBlock {
  const text = block.text.trim();
  const edgeZone = options.edgeZone ?? 56;
  const topEdge = block.y + block.height >= options.pageHeight - edgeZone;
  const bottomEdge = block.y <= edgeZone;
  const sizeRatio = block.fontSize / options.bodyFontSize;

  let role: BlockRole = 'body';
  let level = 0;

  const numbered = NUMBERED_HEADING.exec(text);
  const keyword = KEYWORD_HEADING.exec(text);

  if (topEdge && (HEADER_DRAFT.test(text) || text.length < 120)) {
    role = 'header';
  } else if (bottomEdge && (FOOTER_PAGE_NUMBER.test(text) || text.length < 80)) {
    role = 'footer';
  } else if (numbered && text.length <= 92 && sizeRatio >= 0.95 && block.lines.length <= 2) {
    role = 'heading';
    level = numbered[1].split('.').length;
  } else if (keyword && text.length <= 60 && sizeRatio >= 0.95 && block.lines.length === 1) {
    role = 'heading';
    level = 1;
  } else if (CAPTION_LABEL.test(text) && block.lines.length <= 4) {
    role = 'caption';
  } else if (REFERENCE_MARKER.test(text) && (text.length > 40 || DOI_PATTERN.test(text) || ARXIV_PATTERN.test(text))) {
    role = 'reference';
  } else if (block.lines.length >= 1 && sizeRatio > 1.35 && index === 0) {
    role = 'title';
  } else if (sizeRatio > 1.25 && text.length <= 120 && block.lines.length <= 3) {
    role = 'heading';
    level = 1;
  } else if (block.lines.every(line => EQUATION_HINT.test(line.text) && line.text.length < 80)) {
    role = 'equation';
  } else if (block.lines.every(line => /^[\s•–—*-]|\(\d+\)|[a-z]\)/.test(line.text.trim()))) {
    role = 'list';
  }

  // The first block of the document is the title when it is the largest.
  if (index === 0 && all.length > 2) {
    const maxSize = Math.max(...all.slice(0, 4).map(candidate => candidate.fontSize));
    if (block.fontSize >= maxSize * 0.98 && block.fontSize > options.bodyFontSize) {
      role = 'title';
      level = 0;
    }
  }

  return { ...block, role, level };
}

export interface DocumentStructure {
  blocks: ClassifiedBlock[];
  /** Median font size of body text across the document. */
  bodyFontSize: number;
}

/** Compute the body font size as the median of all line font sizes weighted by character count. */
export function estimateBodyFontSize(lines: Line[]): number {
  const weighted: number[] = [];
  for (const line of lines) {
    const weight = Math.max(1, Math.min(20, Math.round(line.text.length / 4)));
    for (let index = 0; index < weight; index += 1) weighted.push(line.fontSize);
  }
  return weighted.length ? median(weighted) : 10;
}

/** Classify every block of a page. */
export function classifyPage(blocks: Block[], options: StructureOptions): ClassifiedBlock[] {
  return blocks.map((block, index) => classifyBlock(block, index, blocks, options));
}

/** Split a reference block into individual entries by leading [n] markers. */
export function splitReferences(text: string): string[] {
  const entries: string[] = [];
  const pattern = /\[(\d{1,3})\]\s*/g;
  let match: RegExpExecArray | null;
  const positions: Array<{ index: number; marker: number }> = [];
  while ((match = pattern.exec(text)) !== null) {
    positions.push({ index: match.index, marker: Number(match[1]) });
  }
  if (positions.length === 0) {
    // Try "1." or "1)" style numbering.
    const alt = /(?:^|\s)(\d{1,3})[.)]\s+/g;
    while ((match = alt.exec(text)) !== null) {
      positions.push({ index: match.index + (match[0].length - match[0].trimStart().length), marker: Number(match[1]) });
    }
  }
  for (let index = 0; index < positions.length; index += 1) {
    const start = positions[index].index;
    const end = index + 1 < positions.length ? positions[index + 1].index : text.length;
    const entry = text.slice(start, end).trim();
    if (entry.length > 10) entries.push(entry);
  }
  return entries;
}

/** Extract DOI / arXiv / year from a reference string. */
export function parseReference(entry: string): { doi: string | null; arxiv: string | null; year: number | null; raw: string } {
  const doiMatch = DOI_PATTERN.exec(entry);
  const arxivMatch = ARXIV_PATTERN.exec(entry);
  const yearMatch = /\b(19|20)\d{2}\b/.exec(entry);
  return {
    doi: doiMatch ? doiMatch[0].replace(/[.,;)]+$/, '') : null,
    arxiv: arxivMatch ? arxivMatch[1] : null,
    year: yearMatch ? Number(yearMatch[0]) : null,
    raw: entry,
  };
}

/** Assemble a plain-text title guess when the PDF metadata has none. */
export function guessTitle(blocks: ClassifiedBlock[]): string | null {
  const title = blocks.find(block => block.role === 'title');
  if (title) return title.text;
  const heading = blocks.find(block => block.role === 'heading' && block.level <= 1);
  return heading ? heading.text : null;
}

/** Build a hierarchical outline from classified heading blocks. */
export function buildOutline(blocks: ClassifiedBlock[]): Array<{ title: string; page: number; level: number }> {
  const outline: Array<{ title: string; page: number; level: number }> = [];
  for (const block of blocks) {
    if (block.role !== 'heading' && block.role !== 'title') continue;
    const page = (block as Block & { page?: number }).page ?? 0;
    outline.push({
      title: block.role === 'title' ? block.text : block.text.replace(NUMBERED_HEADING, '$2').trim(),
      page,
      level: block.role === 'title' ? 0 : Math.max(1, block.level),
    });
  }
  return outline;
}
