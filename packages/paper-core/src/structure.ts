/**
 * Structural classification of text blocks: headings, captions, references,
 * headers/footers, plus document-level title assignment and reference
 * sequence-chain splitting.
 */
import type { Block, Line } from './types';
import { median } from './types';
import {
  APPENDIX_START,
  ARXIV_EXPLICIT_PATTERN,
  ARXIV_OLD_PATTERN,
  ARXIV_PATTERN,
  CAPTION_LABEL,
  DOI_PATTERN,
  KEYWORD_HEADING,
  KEYWORD_SECTIONS,
  NUMBERED_HEADING,
  LETTER_SUBHEADING,
  REFERENCE_MARKER,
  ROMAN_HEADING,
  isCaptionStartText,
  isLetterSubheadingText,
  isNumberedHeadingText,
  isRomanHeadingText,
  isStandaloneKeywordHeading,
  looksLikeBibliographicText,
  normalizeRunningText,
} from './patterns';
import { lineBoldShare } from './tokenize';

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
  | 'toc'
  | 'unknown';

export interface ClassifiedBlock extends Block {
  role: BlockRole;
  /** Heading level (1-based) when role is heading; 0 otherwise. */
  level: number;
}

export {
  APPENDIX_START,
  ARXIV_PATTERN,
  CAPTION_LABEL,
  DOI_PATTERN,
  KEYWORD_HEADING,
  KEYWORD_SECTIONS,
  NUMBERED_HEADING,
  REFERENCE_MARKER,
  ROMAN_HEADING,
};

const BRACKET_REF_START = /^\[\d{1,3}\]\s*/;
const DOT_REF_START = /^\d{1,3}[.)]\s+/;
const EQUATION_HINT = /^[\s(]*[\d(]?[\s]*[=+\-−×÷∑∫]|\(\d+\)\s*$/;
const FOOTER_PAGE_NUMBER = /^\s*(?:page\s*)?\d{1,4}\s*$/i;
const HEADER_DRAFT = /^(arxiv:|preprint\b|submitted\b|manuscript\b|proceedings of\b|under review\b)/i;

export interface StructureOptions {
  bodyFontSize: number;
  pageHeight: number;
  /** Strip height (points) at the top/bottom treated as header/footer zones. Default 56. */
  edgeZone?: number;
  /** 0-based page index; when supplied, title/header/footer rules use document position. */
  pageIndex?: number;
  /** Normalized texts recurring in the top margin across pages. */
  runningHeaders?: ReadonlySet<string>;
  /** Normalized texts recurring in the bottom margin across pages. */
  runningFooters?: ReadonlySet<string>;
}

function blockBoldShare(block: Block): number {
  if (block.lines.some(line => (line.tokens?.length ?? 0) > 0)) {
    let bold = 0;
    let total = 0;
    for (const line of block.lines) {
      for (const t of line.tokens ?? []) {
        const w = Math.max(1, t.str.trim().length);
        total += w;
        if (t.bold) bold += w;
      }
    }
    return total ? bold / total : 0;
  }
  const lines = block.lines.length ? block.lines : [{ tokens: [] as never, text: block.text }];
  return lines.reduce((acc, line) => acc + lineBoldShare(line), 0) / lines.length;
}

const LIST_ITEM_LINE = /^(?:[•●▪◦]\s*|[-–—*]\s+|\(\d{1,2}\)\s+|\([a-z]\)\s+|[a-z]\)\s+|\d{1,2}[.)]\s+)\S/;

function looksLikeAuthorListLine(text: string): boolean {
  const t = text.trim();
  if (/@/.test(t)) return true;
  const fullNames = t.match(/[A-Z][a-zÀ-ÿ]{1,20}\s+[A-Z][a-zÀ-ÿ]{1,20}/g) ?? [];
  const commas = (t.match(/,/g) ?? []).length;
  if (/[A-Za-zÀ-ÿ]\d(?:,\d+)?(?:\s*[,*†‡]|\s*$)/.test(t) && commas >= 1 && fullNames.length >= 1) return true;
  if (fullNames.length >= 3 && commas >= 2) return true;
  if ((t.match(/(?:^|,\s*)[A-Z]\.\s*(?:[A-Z]\.\s*)?[A-Z][a-zÀ-ÿ'-]+/g) ?? []).length >= 2) return true;
  return false;
}

export function classifyBlock(block: Block, index: number, all: Block[], options: StructureOptions): ClassifiedBlock {
  const text = block.text.trim();
  const edgeZone = options.edgeZone ?? 56;
  const topEdge = block.y + block.height >= options.pageHeight - edgeZone;
  const bottomEdge = block.y <= edgeZone;
  const sizeRatio = block.fontSize / Math.max(0.1, options.bodyFontSize);
  const strict = options.pageIndex !== undefined;
  const normalized = normalizeRunningText(text);
  const looksReferenceStart = strict
    ? BRACKET_REF_START.test(text) || (
      DOT_REF_START.test(text)
      && text.length > 55
      && sizeRatio <= 1.12
      && (/(?:19|20)\d{2}/.test(text) || DOI_PATTERN.test(text) || ARXIV_PATTERN.test(text) || /\bet\s+al\.?/i.test(text))
    )
    : BRACKET_REF_START.test(text) || (DOT_REF_START.test(text) && text.length > 45 && sizeRatio <= 1.12);

  let role: BlockRole = 'body';
  let level = 0;

  const runningHeaderHit = Boolean(
    options.runningHeaders
    && options.runningHeaders.size > 0
    && normalized.length > 0
    && options.runningHeaders.has(normalized)
    && block.y + block.height >= options.pageHeight - 90
    && sizeRatio <= 1.28
    && !looksReferenceStart,
  );
  const runningFooterHit = Boolean(
    options.runningFooters
    && options.runningFooters.size > 0
    && normalized.length > 0
    && options.runningFooters.has(normalized)
    && block.y <= 85
    && sizeRatio <= 1.28
    && !looksReferenceStart,
  );

  const numberedMatch = NUMBERED_HEADING.exec(text);
  const romanMatch = ROMAN_HEADING.exec(text);
  const looksNumberedListExplanation = /^\d{1,2}[.)]\s+(?:Question|Answer|Q)\b/i.test(text)
    || /^\d{1,2}[.)]\s+[^\n:]{1,40}:\s+(?:Does|Do|Is|Are|Can|Could|How|Why|What|When|Which|Should|Will)\b/i.test(text);
  const numbered = Boolean(
    (numberedMatch || romanMatch || isNumberedHeadingText(text) || isRomanHeadingText(text))
    && text.length <= 105
    && !/[.,;:!?]$/.test(text)
    && sizeRatio >= 0.84
    && block.lines.length <= 2
    && !isCaptionStartText(text)
    && !looksNumberedListExplanation
    && !(DOT_REF_START.test(text) && text.length > 72 && !numberedMatch?.[1]?.includes('.')),
  );
  const letterSub = strict && isLetterSubheadingText(text) && block.lines.length === 1 && sizeRatio >= 0.8 && sizeRatio <= 1.4;
  const keyword = isStandaloneKeywordHeading(text) && sizeRatio >= 0.9 && block.lines.length === 1;
  const boldShare = blockBoldShare(block);
  const allCapsHeading = text.length >= 5
    && text.length <= 70
    && text.includes(' ')
    && text === text.toUpperCase()
    && /[A-Z]/.test(text)
    && !/[.,;]$/.test(text)
    && block.lines.length === 1
    && sizeRatio >= 0.92;

  if (runningHeaderHit) {
    role = 'header';
  } else if (runningFooterHit) {
    role = 'footer';
  } else if (topEdge && HEADER_DRAFT.test(text) && block.lines.length <= 2 && !keyword) {
    role = 'header';
  } else if (strict && topEdge && /^\d{1,4}$/.test(text)) {
    role = 'header';
  } else if (strict && bottomEdge && block.lines.length <= 2 && (FOOTER_PAGE_NUMBER.test(text) || (text.length < 90 && sizeRatio <= 1.15)) && !looksReferenceStart) {
    role = 'footer';
  } else if (!strict && topEdge && (HEADER_DRAFT.test(text) || (text.length < 120 && sizeRatio <= 1.2)) && !looksReferenceStart) {
    role = 'header';
  } else if (!strict && bottomEdge && (FOOTER_PAGE_NUMBER.test(text) || (text.length < 80 && !looksReferenceStart))) {
    role = 'footer';
  } else if (keyword) {
    role = 'heading';
    level = 1;
  } else if (letterSub) {
    role = 'heading';
    level = 2;
  } else if (numbered) {
    role = 'heading';
    level = numberedMatch ? numberedMatch[1].split('.').length : 1;
  } else if (allCapsHeading) {
    role = 'heading';
    level = 1;
  } else if (isCaptionStartText(text) && (strict ? block.lines.length <= 8 && text.length <= 1400 : block.lines.length <= 4)) {
    role = 'caption';
  } else if (
    looksReferenceStart
    && (text.length > 40 || DOI_PATTERN.test(text) || ARXIV_PATTERN.test(text))
  ) {
    role = 'reference';
  } else if (strict) {
    if (
      boldShare >= 0.6
      && block.lines.length === 1
      && sizeRatio >= 0.96
      && sizeRatio < 1.25
      && text.length >= 3
      && text.length <= 80
      && !/[.,;:!?]$/.test(text)
      && !/^\d{1,3}[.)]\s/.test(text)
      && /[A-Za-z]{3}/.test(text)
      && block.y < options.pageHeight - edgeZone
      && block.y > edgeZone
      && !/^(\d{1,2})[.)]\s+/.test(text)
      && !looksLikeBibliographicText(text)
      && !/^(?:Question|Answer)\s*:/i.test(text)
    ) {
      role = 'heading';
      level = 1;
    } else if (
      options.pageIndex === 0
      && sizeRatio >= 1.2
      && text.length >= 4
      && text.length <= 300
      && block.lines.length <= 4
      && block.y + block.height >= options.pageHeight * 0.45
      && !/[.!?]$/.test(text)
      && /[A-Za-z]{3}|[一-鿿]{2}/.test(text)
    ) {
      role = 'title';
      level = 0;
    } else if (
      sizeRatio > 1.25
      && text.length >= 4
      && text.length <= 120
      && block.lines.length <= 2
      && !/[.!?]$/.test(text)
      && /[A-Za-z]{3}/.test(text)
      && !CAPTION_LABEL.test(text)
      && !looksLikeBibliographicText(text)
    ) {
      role = 'heading';
      level = 1;
    } else if (block.lines.length >= 1 && block.lines.every(line => EQUATION_HINT.test(line.text.trim()) && line.text.length < 90)) {
      role = 'equation';
    } else if (block.lines.length > 0 && block.lines.every(line => LIST_ITEM_LINE.test(line.text.trim()))) {
      role = 'list';
    }
  } else {
    // Legacy single-block behaviour (used by direct unit tests without pageIndex).
    if (block.lines.length >= 1 && sizeRatio > 1.35 && index === 0) {
      role = 'title';
    } else if (sizeRatio > 1.25 && text.length <= 120 && block.lines.length <= 3 && /[A-Za-z]{3}/.test(text)) {
      role = 'heading';
      level = 1;
    } else if (block.lines.length >= 1 && block.lines.every(line => EQUATION_HINT.test(line.text) && line.text.length < 80)) {
      role = 'equation';
    } else if (block.lines.length > 0 && block.lines.every(line => LIST_ITEM_LINE.test(line.text.trim()))) {
      role = 'list';
    }
    if (index === 0 && all.length > 2) {
      const maxSize = Math.max(...all.slice(0, 4).map(candidate => candidate.fontSize));
      if (block.fontSize >= maxSize * 0.98 && block.fontSize > options.bodyFontSize) {
        role = 'title';
        level = 0;
      }
    }
  }

  return { ...block, role, level };
}

/**
 * Choose one authoritative title on page 0 among title candidates (largest
 * font above Abstract/first section heading) and demote other false title
 * candidates. Also merge immediately adjacent title lines with identical font.
 */
export function refinePageZeroTitle(
  blocks: Array<ClassifiedBlock & { page: number }>,
  pageHeight = 792,
): void {
  const page0 = blocks.filter(block => block.page === 0);
  if (page0.length === 0) return;

  const firstSectionIdx = page0.findIndex(
    b => (b.role === 'heading' && b.level === 1 && !/^abstract\b/i.test(b.text)) || /^abstract\b/i.test(b.text),
  );
  const upperLimit = firstSectionIdx >= 0 ? firstSectionIdx : Math.min(page0.length, 10);

  const candidates = page0.slice(0, upperLimit).filter(b =>
    (b.role === 'title' || b.role === 'heading' || b.role === 'body')
    && b.fontSize > 0
    && b.text.trim().length >= 4
    && b.y + b.height >= pageHeight * 0.42
    && !isCaptionStartText(b.text)
    && !looksLikeAuthorListLine(b.text)
    && !looksLikeBibliographicText(b.text)
    && !/^(abstract|keywords|index terms)\b/i.test(b.text),
  );

  for (const b of page0) {
    if (b.role === 'title') {
      b.role = 'body';
      b.level = 0;
    }
  }

  if (candidates.length === 0) return;
  const bodyish = blocks
    .filter(b => b.role === 'body' || b.role === 'reference')
    .map(b => b.fontSize);
  const typical = bodyish.length ? median(bodyish) : 10;
  const maxFont = Math.max(...candidates.map(b => b.fontSize));
  if (maxFont < typical * 1.06) return;

  const pool = candidates.filter(b => b.fontSize >= maxFont * 0.94);
  pool.sort((a, b) => (b.y + b.height) - (a.y + a.height));
  const topCandidate = pool[0];
  const ordered = [...page0].sort((a, b) => (b.y + b.height) - (a.y + a.height));
  const topEdgeIdx = ordered.indexOf(topCandidate);
  if (topEdgeIdx < 0) return;

  const belowGroup: ClassifiedBlock[] = [];
  for (const next of ordered.slice(topEdgeIdx + 1, topEdgeIdx + 6)) {
    if (next.role === 'header' || next.role === 'footer') continue;
    if (next.y + next.height < pageHeight * 0.42) break;
    const fsClose = next.fontSize >= topCandidate.fontSize * 0.75 && next.fontSize <= topCandidate.fontSize * 1.32 && next.fontSize >= typical * 1.2;
    const anchorBottom = belowGroup.length ? belowGroup[belowGroup.length - 1] : topCandidate;
    const pitch = anchorBottom.y - next.y;
    const tight = pitch >= next.fontSize * 0.72 && pitch <= next.fontSize * 1.8;
    if (fsClose && tight && next.text.length < 130 && !/^(abstract\b|\d+\.?\s+[A-Z])/i.test(next.text) && !looksLikeAuthorListLine(next.text) && !looksLikeBibliographicText(next.text)) {
      belowGroup.push(next);
    } else {
      break;
    }
  }

  const aboveGroup: ClassifiedBlock[] = [];
  for (let k = topEdgeIdx - 1; k >= Math.max(0, topEdgeIdx - 4); k -= 1) {
    const prev = ordered[k];
    if (prev.role === 'header' || prev.role === 'footer') continue;
    const fsClose = prev.fontSize >= topCandidate.fontSize * 0.72
      && prev.fontSize <= topCandidate.fontSize * 1.35
      && prev.fontSize >= typical * 1.2;
    const anchor = aboveGroup.length ? aboveGroup[0] : topCandidate;
    const pitch = prev.y - anchor.y;
    if (
      fsClose
      && pitch >= prev.fontSize * 0.85
      && pitch <= prev.fontSize * 1.95
      && prev.text.trim().length >= 2
      && prev.text.length < 130
      && !/[.,;!?]$/.test(prev.text.trim())
      && !/^(abstract\b|keywords?\b|index\s+terms\b)/i.test(prev.text.trim())
      && !/^\d+$/.test(prev.text.trim())
      && !/^(?:\d{1,2})\.\s+[A-Z]/.test(prev.text.trim())
      && !looksLikeAuthorListLine(prev.text)
      && !looksLikeBibliographicText(prev.text)
      && !/[@]/.test(prev.text)
      && (prev.role === 'title' || prev.role === 'heading' || prev.role === 'body')
    ) {
      aboveGroup.unshift(prev);
    } else {
      break;
    }
  }

  const mergedGroup = [...aboveGroup, topCandidate, ...belowGroup].sort(
    (a, b) => (b.y + b.height) - (a.y + a.height),
  );

  const combined = mergedGroup.map(b => b.text.trim()).join(' ').replace(/\s+/g, ' ').trim();
  topCandidate.text = combined;
  topCandidate.role = 'title';
  topCandidate.level = 0;
  topCandidate.fontSize = Math.max(...mergedGroup.map(b => b.fontSize));
  const minX = Math.min(...mergedGroup.map(b => b.x));
  const maxX = Math.max(...mergedGroup.map(b => b.x + b.width));
  const minY = Math.min(...mergedGroup.map(b => b.y));
  const maxY = Math.max(...mergedGroup.map(b => b.y + b.height));
  topCandidate.x = minX;
  topCandidate.y = minY;
  topCandidate.width = maxX - minX;
  topCandidate.height = maxY - minY;
  topCandidate.lines = mergedGroup.flatMap(b => b.lines).sort((a, b) => b.y - a.y || a.x - b.x);
  for (const member of mergedGroup) {
    if (member === topCandidate) continue;
    const idx = blocks.indexOf(member as ClassifiedBlock & { page: number });
    if (idx >= 0) blocks.splice(idx, 1);
  }
}

export interface DocumentStructure {
  blocks: ClassifiedBlock[];
  bodyFontSize: number;
}

export function estimateBodyFontSize(lines: Line[]): number {
  const weighted: number[] = [];
  for (const line of lines) {
    if (line.text.trim().length < 2) continue;
    const weight = Math.max(1, Math.min(20, Math.round(line.text.length / 4)));
    for (let index = 0; index < weight; index += 1) weighted.push(line.fontSize);
  }
  return weighted.length ? median(weighted) : 10;
}

export function classifyPage(blocks: Block[], options: StructureOptions): ClassifiedBlock[] {
  return blocks.map((block, index) => classifyBlock(block, index, blocks, options));
}

/**
 * Compute running header/footer signatures from blocks across pages.
 * A normalized text must appear in the top (or bottom) strip on at least
 * minPagesThreshold pages to be treated as running furniture.
 */
export function computeRunningHeadersFooters(
  pages: Array<{ height: number; blocks: Block[] }>,
): { headers: Set<string>; footers: Set<string> } {
  const headerCounts = new Map<string, number>();
  const footerCounts = new Map<string, number>();
  const pageCount = pages.length;

  for (const page of pages) {
    const seenTop = new Set<string>();
    const seenBottom = new Set<string>();
    for (const block of page.blocks) {
      const text = block.text.trim();
      if (!text || text.length > 130 || looksLikeRef(text)) continue;
      const norm = normalizeRunningText(text);
      if (!norm) continue;
      if (block.y + block.height >= page.height - 62) {
        seenTop.add(norm);
      }
      if (block.y <= 50) {
        seenBottom.add(norm);
      }
    }
    for (const key of seenTop) headerCounts.set(key, (headerCounts.get(key) ?? 0) + 1);
    for (const key of seenBottom) footerCounts.set(key, (footerCounts.get(key) ?? 0) + 1);
  }

  const threshold = pageCount >= 4 ? Math.max(3, Math.ceil(pageCount * 0.25)) : pageCount >= 2 ? 2 : Infinity;
  const headers = new Set<string>();
  const footers = new Set<string>();
  for (const [key, count] of headerCounts) if (count >= threshold && key.replace(/#/g, '').trim().length >= 2) headers.add(key);
  for (const [key, count] of footerCounts) if (count >= threshold) footers.add(key);
  return { headers, footers };
}

function looksLikeRef(text: string): boolean {
  return BRACKET_REF_START.test(text) && text.length > 30;
}

/**
 * Split a reference blob into entries using the longest consecutive numeric
 * chain (e.g. [1] [2] [3] ...). Inline citations like "in [12] we show" are
 * ignored whenever a real consecutive chain exists.
 */
export function splitReferences(text: string): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];

  const collect = (regex: RegExp, offsetOfMarker: (m: RegExpExecArray) => number): Array<{ index: number; marker: number }> => {
    const out: Array<{ index: number; marker: number }> = [];
    let match: RegExpExecArray | null;
    regex.lastIndex = 0;
    while ((match = regex.exec(clean)) !== null) {
      out.push({ index: offsetOfMarker(match), marker: Number(match[1]) });
      if (regex.lastIndex === match.index) regex.lastIndex += 1;
    }
    return out.sort((a, b) => a.index - b.index);
  };

  const findBestChain = (positions: Array<{ index: number; marker: number }>) => {
    let best: Array<{ index: number; marker: number }> = [];
    // Prefer chains starting at 1, else the longest consecutive run.
    for (let i = 0; i < positions.length; i += 1) {
      const chain = [positions[i]];
      for (let j = i + 1; j < positions.length; j += 1) {
        if (positions[j].index - chain[chain.length - 1].index < 8) continue;
        if (positions[j].marker === chain[chain.length - 1].marker + 1) {
          chain.push(positions[j]);
        }
      }
      if (chain.length > best.length || (chain.length === best.length && chain[0].marker === 1 && best[0]?.marker !== 1)) {
        best = chain;
      }
    }
    return best;
  };

  const bracketPositions = collect(/\[(\d{1,3})\]\s*/g, m => m.index);
  let chosen: Array<{ index: number; marker: number }> = [];
  if (bracketPositions.length > 0) {
    const chain = findBestChain(bracketPositions);
    if (chain.length >= 3 || (chain.length >= 1 && bracketPositions.length <= 2 && chain[0].marker === 1)) {
      chosen = chain;
    } else if (chain.length >= 2) {
      chosen = chain;
    } else {
      // Fall back to markers near line starts only is impossible after whitespace collapse;
      // take all markers that match >=1 if monotonic non-decreasing.
      chosen = bracketPositions.filter((p, i) => i === 0 || p.marker >= bracketPositions[i - 1].marker);
    }
  } else {
    const altPositions = collect(/(?:^|\s)(\d{1,3})[.)]\s+/g, m => m.index + (m[0].length - m[0].trimStart().length));
    const chain = findBestChain(altPositions);
    chosen = chain.length >= 2 ? chain : altPositions;
  }

  const entries: string[] = [];
  for (let index = 0; index < chosen.length; index += 1) {
    const start = chosen[index].index;
    const end = index + 1 < chosen.length ? chosen[index + 1].index : clean.length;
    const entry = clean.slice(start, end).replace(/\s+/g, ' ').trim();
    if (entry.length > 10) entries.push(entry);
  }
  return entries;
}

function cleanDoi(raw: string): string {
  let doi = raw.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '');
  doi = doi.replace(/[.,;:\s]+$/g, '');
  while (doi.endsWith(')') && (doi.split(')').length - 1) > (doi.split('(').length - 1)) {
    doi = doi.slice(0, -1);
  }
  while (doi.endsWith(']') && (doi.split(']').length - 1) > (doi.split('[').length - 1)) {
    doi = doi.slice(0, -1);
  }
  return doi;
}

/** Extract DOI / arXiv / year / title from a reference string. */
export function parseReference(entry: string): {
  doi: string | null;
  arxiv: string | null;
  year: number | null;
  title: string | null;
  raw: string;
} {
  const clean = entry.replace(/\s+/g, ' ').trim();
  const doiMatch = DOI_PATTERN.exec(clean);
  const explicitArxiv = ARXIV_EXPLICIT_PATTERN.exec(clean);
  const oldArxiv = ARXIV_OLD_PATTERN.exec(clean);
  const genericArxiv = ARXIV_PATTERN.exec(clean);

  const arxiv = explicitArxiv ? explicitArxiv[1] : oldArxiv ? oldArxiv[1] : genericArxiv ? genericArxiv[1] : null;
  const doi = doiMatch ? cleanDoi(doiMatch[0]) : null;

  // Mask identifiers before looking for a publication year so 1810.04805 is not read as year 1810.
  const masked = clean
    .replace(/10\.\d{4,9}\/[-._;()/:A-Z0-9]+/gi, ' ')
    .replace(/\d{4}\.\d{4,5}(?:v\d+)?/g, ' ')
    .replace(/arxiv[:\s]*\S+/gi, ' ');
  const yearMatch = /\b(19\d{2}|20\d{2})[a-z]?\b/.exec(masked);
  const year = yearMatch ? Number(yearMatch[1]) : null;

  return { doi, arxiv, year, title: extractReferenceTitle(clean, year), raw: entry };
}

function extractReferenceTitle(clean: string, year: number | null): string | null {
  const body = clean
    .replace(/^\s*\[?\d{1,3}[\].)]\s*/, '')
    .replace(/(?:https?:\/\/(?:dx\.)?doi\.org\/\S+|doi:\s*\S+)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const quoted = /[“"]([^”"]{8,300})[”"]/.exec(body);
  if (quoted) return quoted[1].replace(/[.,\s]+$/, '').trim();

  if (year !== null) {
    const parenYear = new RegExp(`\\(${year}[a-z]?\\)\\.?\\s+(.+)$`).exec(body);
    if (parenYear) {
      const seg = firstTitleSegment(parenYear[1]);
      if (seg) return seg;
    }
  }

  // IEEE-ish: "A. Author, Title of work, in Proc. ..." or "A. Author, Title of work. Journal, 2019"
  const commaSplit = body.split(/,\s+(?=(?:in\s+)?(?:Proc\.|Proceedings|IEEE|ACM|In\b|Advances|Journal|Trans\.|arXiv)|[A-Z][a-z]+\s+et al\.)/i);
  if (commaSplit.length >= 2) {
    const candidate = commaSplit[0].replace(/^[^,]{3,70},\s*/, '').trim();
    if (candidate.length >= 8 && /[a-zA-Z]{4}/.test(candidate) && !/^et al\.?$/i.test(candidate)) {
      return candidate.replace(/[.,\s]+$/, '');
    }
  }

  const segments = body.split(/\.\s+(?=[A-Z“"])/).map(s => s.trim()).filter(Boolean);
  if (segments.length >= 2) {
    // First segment is usually authors ("J. Smith et al" or "A. Vaswani, N. Shazeer").
    const second = segments[1].replace(/[.,]+$/, '');
    if (second.length >= 10 && !/^(in|proc\.|proceedings|arxiv|vol\.|pp\.|doi)\b/i.test(second) && !/^\d{4}$/.test(second)) {
      return second;
    }
  }
  return null;
}

function firstTitleSegment(rest: string): string | null {
  const stop = /\.\s+(?:In\b|in\b|Proc\.|Proceedings|Journal|IEEE|ACM|Advances|arXiv|vol\.|pp\.|Retrieved)|,\s+(?:In|in)\s+/i;
  const match = stop.exec(rest);
  const candidate = (match ? rest.slice(0, match.index) : rest.split(/\.\s+/)[0] ?? '').trim().replace(/[.,\s]+$/, '');
  return candidate.length >= 8 ? candidate : null;
}

export function guessTitle(blocks: ClassifiedBlock[]): string | null {
  const title = blocks.find(block => block.role === 'title');
  if (title) return title.text;
  const heading = blocks.find(block => block.role === 'heading' && block.level <= 1);
  return heading ? heading.text : null;
}

export function buildOutline(
  blocks: ClassifiedBlock[],
): Array<{ title: string; page: number; level: number; label: string }> {
  const outline: Array<{ title: string; page: number; level: number; label: string }> = [];
  for (const block of blocks) {
    if (block.role !== 'heading' && block.role !== 'title') continue;
    const page = (block as Block & { page?: number }).page ?? 0;
    const label = block.text.replace(/\s+/g, ' ').trim();
    const stripped = label
      .replace(NUMBERED_HEADING, '$2')
      .replace(ROMAN_HEADING, '$2')
      .replace(LETTER_SUBHEADING, '$2')
      .trim();
    outline.push({
      title: block.role === 'title' ? label : (stripped || label),
      page,
      level: block.role === 'title' ? 0 : Math.max(1, block.level),
      label,
    });
  }
  return outline;
}
