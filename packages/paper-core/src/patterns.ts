/**
 * Shared lexical patterns for academic paper structure. Pure ES2022, no DOM.
 */

export const NUMBERED_HEADING = /^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+([A-Z0-9][^\n]{0,120})$/;
export const ROMAN_HEADING = /^([IVXLC]{1,6})\.\s+([A-Z][^\n]{1,120})$/;
export const LETTER_SUBHEADING = /^([A-Z])\.\s+([A-Z][^\n]{1,85})$/;
export const KEYWORD_HEADING = /^(abstract|introduction|background|related works?|methods?|methodology|approach|materials and methods|experiments?|experimental setup|experimental results|results( and discussion)?|evaluation|discussion|limitations|conclusion[s]?|concluding remarks|acknowledg(e)?ments?|references|bibliography|appendix|appendices|supplementary material|declarations|ethics statement|funding|data availability)\b/i;
export const KEYWORD_HEADING_FULL = /^(abstract|introduction|background|related works?|methods?|methodology|approach|materials and methods|experiments?|experimental setup|experimental results|results( and discussion)?|evaluation|discussion|limitations|conclusions?|conclusions? and future work|concluding remarks|acknowledg(e)?ments?|references|bibliography|appendix(\s+[A-Za-z])?|appendices|supplementary material|declarations|ethics statement|funding|data availability)\.?$/i;
export const CAPTION_LABEL = /^(fig\.?|figure|table|algorithm|listing|scheme|chart)\s*[.:]?\s*\d+/i;
/** Sentences like "Figure 3 shows ..." reference a figure rather than captioning it. */
export const CAPTION_PROSE_REFERENCE = /^(fig\.?|figure|table)\s*\d+[a-z]?\s+(shows?|illustrates?|presents?|depicts?|demonstrates?|compares?|summarizes?|lists?|gives?|plots?|reports?|contains?|compares|is|are|was|were|has|have|provides?|visualizes?|compares)\b/i;
export const REFERENCE_MARKER = /^\[?\d{1,3}[\].)]\s+/;
export const REFERENCE_BRACKET_MARKER = /^\[(\d{1,3})\]\s*/;
export const DOI_PATTERN = /\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i;
export const ARXIV_PATTERN = /(?:arxiv[:\s]*)?(\d{4}\.\d{4,5})(?:v\d+)?/i;
export const ARXIV_EXPLICIT_PATTERN = /arxiv[:\s]*(\d{4}\.\d{4,5})(?:v\d+)?/i;
export const ARXIV_OLD_PATTERN = /arxiv[:\s]*([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(?:v\d+)?/i;
export const KEYWORD_SECTIONS = /^(references|bibliography)\.?$/i;
export const APPENDIX_START = /^(appendix|appendices|supplementary(\s+material)?|supplemental)\b/i;

export type LineKind = 'heading' | 'refStart' | 'caption' | 'body';

function endsWithSentencePunctuation(text: string): boolean {
  return /[.,;:!?]$/.test(text);
}

export function isNumberedHeadingText(text: string): boolean {
  const trimmed = text.trim();
  return NUMBERED_HEADING.test(trimmed) && !endsWithSentencePunctuation(trimmed) && trimmed.length <= 105;
}

export function isRomanHeadingText(text: string): boolean {
  const trimmed = text.trim();
  return ROMAN_HEADING.test(trimmed) && !endsWithSentencePunctuation(trimmed) && trimmed.length <= 105;
}

export function isLetterSubheadingText(text: string): boolean {
  const trimmed = text.trim();
  if (!LETTER_SUBHEADING.test(trimmed) || endsWithSentencePunctuation(trimmed)) return false;
  if (trimmed.length > 85) return false;
  // Exclude author initials like "A. Smith, ..." or "J. R. ...".
  if (/^[A-Z]\.\s+(?:[A-Z]\.|and\b|[a-z]+\s+[A-Z]\.)/.test(trimmed)) return false;
  if (/^[A-Z]\.\s+[A-Z][a-z]+,\s/.test(trimmed)) return false;
  return true;
}

export function isContentsLabel(text: string): boolean {
  return /^\s*(?:contents|table\s+of\s+contents)\s*$/i.test(text);
}

export function isStandaloneKeywordHeading(text: string): boolean {
  const t = text.trim();
  if (!KEYWORD_HEADING_FULL.test(t)) return false;
  if (/^[a-z]/.test(t) && /\.$/.test(t)) return false;
  return true;
}

/** Author-year / numbered bibliography line signatures that never belong to a section heading. */
export function looksLikeBibliographicText(text: string): boolean {
  const t = text.trim();
  return /\bet\s+al\b\.?/i.test(t)
    || /(?:^|\s)[A-Z]\.,/.test(t)
    || /(?:^|\s)(?:[A-Z]\.\s*){2,}[A-Z]/.test(t)
    || /\((?:19|20)\d{2}[a-z]?\)/.test(t)
    || /\b(?:19|20)\d{2}\.\s+[A-Z]/.test(t);
}

export function isCaptionStartText(text: string): boolean {
  const trimmed = text.trim();
  return CAPTION_LABEL.test(trimmed) && !CAPTION_PROSE_REFERENCE.test(trimmed);
}

/**
 * Classify a single line's structural shape for block segmentation. Heading
 * lines and reference starts never glue onto neighbouring paragraph lines.
 */
export function classifyLineKind(text: string, fontSize: number, bodyFontSize: number, boldShare = 0): LineKind {
  const trimmed = text.trim();
  if (!trimmed) return 'body';
  if (isCaptionStartText(trimmed)) return 'caption';
  if (/^\[\d{1,3}\]\s+\S/.test(trimmed)) return 'refStart';
  if (isStandaloneKeywordHeading(trimmed)) return 'heading';
  if (isNumberedHeadingText(trimmed) || isRomanHeadingText(trimmed)) return 'heading';
  if (
    boldShare >= 0.6
    && fontSize >= bodyFontSize * 0.96
    && trimmed.length >= 2
    && trimmed.length <= 80
    && !endsWithSentencePunctuation(trimmed)
    && !/^\d{1,3}[.)]\s/.test(trimmed)
  ) {
    return 'heading';
  }
  if (fontSize >= bodyFontSize * 1.28 && trimmed.length <= 95 && !/[.!?]$/.test(trimmed)) return 'heading';
  return 'body';
}

/** Normalize text for matching recurring running headers/footers across pages. */
export function normalizeRunningText(text: string): string {
  return text
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—|·]+|[\s\-–—|·]+$/g, '')
    .trim();
}
