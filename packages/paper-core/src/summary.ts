/**
 * Document-level content extraction built on classified blocks:
 * abstract, keywords, author guesses, captions, sections and key sentences.
 * Pure functions with no network or DOM access.
 */
import type { ClassifiedBlock } from './structure';
import type { Line } from './types';
import { isContentsLabel, isStandaloneKeywordHeading } from './patterns';

export interface ExtractedCaption {
  kind: 'figure' | 'table' | 'algorithm';
  /** Numeric label text, e.g. "3" (may include subletter like "2a" via label). */
  number: string;
  label: string;
  text: string;
  page: number;
}

export interface PaperSection {
  id: string;
  title: string;
  label: string;
  level: number;
  page: number;
  text: string;
  charCount: number;
}

export type KeySentenceKind = 'problem' | 'contribution' | 'result' | 'limitation' | 'conclusion';

export interface KeySentence {
  kind: KeySentenceKind;
  text: string;
  page: number;
  section: string;
}

const SECTION_ONE_START = /^(?:1\.?\s+(?:introduction|background|overview|preliminaries)|i\.\s+introduction|introduction\b)/i;
const KEYWORD_PREFIX = /^\s*(?:keywords?|index\s+terms|key\s+words)\s*[:—–\-]?\s*/i;
const LICENSE_NOISE = /^(provided proper attribution|permission to make digital|©\s*\d{4}|copyright\b|arXiv:\d{4}\.\d{4,5})/i;
const ABSTRACT_FOOTNOTE_NOISE = /^(?:[*†‡§]|\d\s+\S+@)\s*(?:[A-Za-z]|$)|equal contribution|corresponding author|correspondence to|preprint\.?\s*$|under review|work done (?:at|during)|these authors contributed/i;

export function extractAbstract(blocks: Array<ClassifiedBlock & { page: number }>): string | null {
  const early = blocks.filter(
    b => b.page <= 1 && b.role !== 'header' && b.role !== 'footer' && b.role !== 'title' && b.role !== 'toc',
  );
  for (let i = 0; i < early.length; i += 1) {
    const block = early[i];
    const raw = block.text.trim();
    if (LICENSE_NOISE.test(raw)) continue;

    if (isStandaloneAbstractLabel(raw)) {
      const parts: string[] = [];
      for (let j = i + 1; j < early.length; j += 1) {
        const next = early[j];
        const t = next.text.trim();
        if (next.page - block.page > 1) break;
        if (next.role === 'heading' || isSectionOneHeading(t) || KEYWORD_PREFIX.test(t) || isContentsLabel(t)) break;
        if (ABSTRACT_FOOTNOTE_NOISE.test(t) || LICENSE_NOISE.test(t)) continue;
        if (/\S+@\S+\.[A-Za-z]{2,}/.test(t) && t.length < 180) continue;
        if (next.role === 'reference' || next.role === 'caption') break;
        if (next.role === 'list' && (/^[•●▪◦]\s/.test(t) || t.length < 80)) break;
        if (next.role !== 'body' && next.role !== 'list' && next.role !== 'equation') continue;
        if (next.y > block.y + 120 && parts.length === 0) break;
        parts.push(stripTrailingKeywords(t));
        if (parts.join(' ').length > 4200) break;
      }
      const text = cleanAbstractText(parts.join(' '));
      if (text.length >= 40) return text;
    }

    // Run-in: "Abstract—We propose ..." or "Abstract: We propose ..." or "Abstract—We propose" without space after dash.
    const runIn = /^(?:abstract)\s*(?:[—–:.-]\s*|\s+)([\s\S]{40,})$/i.exec(raw);
    if (runIn && !LICENSE_NOISE.test(runIn[1]) && !/^abstract\b/i.test(runIn[1])) {
      const rest = stripTrailingKeywords(runIn[1]);
      const parts = [rest];
      for (let j = i + 1; j < early.length && early[j].page === block.page; j += 1) {
        const next = early[j];
        const t = next.text.trim();
        if (ABSTRACT_FOOTNOTE_NOISE.test(t) || LICENSE_NOISE.test(t)) continue;
        if (next.role !== 'body' || KEYWORD_PREFIX.test(t) || isSectionOneHeading(t) || isContentsLabel(t)) break;
        if (Math.abs(next.x - block.x) > block.fontSize * 3.5) break;
        const joinedSoFar = parts.join(' ');
        if (joinedSoFar.length > 900 && /[.!?]["”)]?$/.test(joinedSoFar.trim())) break;
        parts.push(stripTrailingKeywords(t));
      }
      const text = cleanAbstractText(parts.join(' '));
      if (text.length >= 40) return text;
    }
  }

  // Lead-paragraph fallback for preprints with no "Abstract" label (e.g. pi-style reports):
  // find the paragraph before the first section heading or Contents label that opens with a canonical lead.
  const page0 = blocks.filter(
    b => b.page === 0 && b.role !== 'header' && b.role !== 'footer' && b.role !== 'title' && b.role !== 'toc',
  );
  const boundaryIdx = page0.findIndex(b => isSectionOneHeading(b.text.trim()) || isContentsLabel(b.text.trim()));
  const pool = boundaryIdx >= 0 ? page0.slice(0, boundaryIdx) : page0;
  const titleBottom = blocks.find(b => b.page === 0 && b.role === 'title')?.y ?? Number.POSITIVE_INFINITY;
  for (let i = 0; i < pool.length; i += 1) {
    const b = pool[i];
    if (b.role !== 'body') continue;
    if (b.y + b.height > titleBottom - 4) continue;
    const raw = b.text.trim();
    if (raw.length < 120 || LICENSE_NOISE.test(raw)) continue;
    if (/^(?:we\s+(?:introduce|present|propose|discuss|describe|develop|report|show|explore)|in\s+this\s+(?:paper|work|report|article)|this\s+(?:paper|work|report)\s+(?:presents|introduces|proposes|describes))\b/i.test(raw)) {
      const parts = [stripTrailingKeywords(raw)];
      for (let j = i + 1; j < pool.length && pool[j].page === 0; j += 1) {
        const next = pool[j];
        if (next.role !== 'body') break;
        const nt = next.text.trim();
        if (isSectionOneHeading(nt) || KEYWORD_PREFIX.test(nt) || isContentsLabel(nt)) break;
        if (Math.abs(next.x - b.x) > b.fontSize * 2.5) break;
        if (parts.join(' ').length > 700 && /[.!?]["”)]?$/.test(parts[parts.length - 1])) break;
        parts.push(stripTrailingKeywords(nt));
      }
      return cleanAbstractText(parts.join(' '));
    }
  }
  return null;
}

function isStandaloneAbstractLabel(text: string): boolean {
  return /^abstract\.?$/i.test(text.trim()) || /^abstract\s*[:：]$/i.test(text.trim());
}

function isSectionOneHeading(text: string): boolean {
  const t = text.trim();
  if (SECTION_ONE_START.test(t) && t.length < 60 && !/[.,;]$/.test(t)) return true;
  if (/^1\.?\s+[A-Z]/.test(t) && t.length < 70 && !/[.,;]$/.test(t)) return true;
  if (isStandaloneKeywordHeading(t) && !/^abstract/i.test(t)) return true;
  return false;
}

function stripTrailingKeywords(text: string): string {
  const idx = /\b(?:keywords?|index\s+terms)\s*[:—–]/i.exec(text);
  return idx ? text.slice(0, idx.index) : text;
}

function cleanAbstractText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/^(?:abstract)\s*[—–:.-]?\s*/i, '')
    .trim()
    .slice(0, 6000);
}

export function extractKeywords(blocks: Array<ClassifiedBlock & { page: number }>): string[] {
  for (const block of blocks) {
    if (block.page > 2) break;
    if (block.role === 'header' || block.role === 'footer' || block.role === 'reference' || block.role === 'toc') continue;
    const text = block.text.replace(/\s+/g, ' ').trim();
    if (!KEYWORD_PREFIX.test(text)) continue;
    let payload = text.replace(KEYWORD_PREFIX, '').trim();
    // Cut before "1 Introduction" if glued into the same block.
    const introCut = payload.search(/\s+(?:1\.?\s+)?Introduction\b/);
    if (introCut > 0) payload = payload.slice(0, introCut);
    const rawTerms = payload.split(/\s*[;；,，·•]\s*|\s+\|\s+/).map(term =>
      term
        .replace(/^[—–\-:\s]+|[.。\s]+$/g, '')
        .trim(),
    );
    const terms: string[] = [];
    for (const term of rawTerms) {
      if (term.length < 2 || term.length > 64) continue;
      if (!/[A-Za-z一-鿿]/.test(term)) continue;
      if (terms.some(existing => existing.toLowerCase() === term.toLowerCase())) continue;
      terms.push(term);
      if (terms.length >= 12) break;
    }
    if (terms.length > 0) return terms;
  }
  return [];
}

const AFFILIATION_LINE = /universit|institute|department|\bdept\b|school of|college of|laborator|research (?:group|center|centre|lab|team)|\blabs?\b|google|deepmind|microsoft|openai|meta ai|facebook ai|amazon|nvidia|apple|ibm|alibaba|tencent|huawei|academy of|corresponding author|equal contribution|work done|these authors|©|copyright|proceedings of|isbn|https?:\/\/|www\.|@\w|\S+@\S+|\brobotics\b|\btechnologies\b|\binc\.?\b|\bltd\.?\b|\bllc\b|\bcorp\.?\b|robot description|end-effector|workspace/i;
const AUTHOR_PARTICLE = /^(?:van|von|de|der|den|di|del|della|le|la|da|dos|das|bin|ibn|al|ter|ten|san|st)$/i;
const AUTHOR_FORBIDDEN = /\b(?:introduce|presents?|proposes?|discuss|describe|reasoning|learning|manipulation|continuous|action-native|pre-training|long-horizon|embodied|parsing|workspace|description|from|with|our|this|these|those)\b/i;
const NAME_INITIAL = /^[A-Z]\.?$|^([A-Z]\.\s*){2,}$/;
const NAME_CAPITALIZED = /^[\p{Lu}][\p{L}'’\-]*$/u;

/** Reconstruct author line from non-superscript tokens, splitting wide inter-author gaps with commas. */
function authorLineText(line: Line): string {
  const toks = (line.tokens ?? []).filter(t => t.str.trim().length > 0 && t.fontSize >= line.fontSize * 0.76);
  if (!toks.length) return line.text.replace(/\s+/g, ' ').trim();
  const sorted = [...toks].sort((a, b) => a.x - b.x);
  let out = '';
  let prevEnd = -Infinity;
  let prevSize = line.fontSize || 10;
  for (const t of sorted) {
    const s = t.str.trim();
    const gap = t.x - prevEnd;
    if (out.length > 0 && !out.endsWith(' ')) {
      if (gap > prevSize * 0.85) out += ', ';
      else if (gap > prevSize * 0.12) out += ' ';
    }
    out += s;
    prevEnd = t.x + t.width;
    prevSize = t.fontSize || prevSize;
  }
  return out.replace(/\s+/g, ' ').trim();
}

function isPlausibleAuthorPiece(rawPiece: string): string | null {
  const cleaned = rawPiece
    .replace(/[∗†‡§¶*#]+/g, '')
    .replace(/^[\d\s.,():[\]]+/, '')
    .replace(/[\s.,():[\]]*\d+(?:\s*,\s*\d+)*[\s.,():[\]]*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.,\s]+|[.,\s]+$/g, '')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 64) return null;
  if (AFFILIATION_LINE.test(cleaned) || AUTHOR_FORBIDDEN.test(cleaned)) return null;
  if (/^(?:we|i|the|a|an|in|on|for|with|by|to|of|and|or|our)\b/i.test(cleaned)) return null;
  if (/[()=+<>\\[\]{}]/.test(cleaned) || /\d/.test(cleaned)) return null;

  const hasCjk = /[一-鿿]/.test(cleaned);
  if (hasCjk) {
    return /^[一-鿿·\s]{2,16}$/.test(cleaned) && cleaned.length <= 12 ? cleaned : null;
  }

  const words = cleaned.split(/\s+/);
  if (words.length < 2 || words.length > 5) return null;
  for (const w of words) {
    if (NAME_INITIAL.test(w) || NAME_CAPITALIZED.test(w) || AUTHOR_PARTICLE.test(w)) continue;
    return null;
  }
  return cleaned;
}

/** Extract likely author names from page-0 lines between title and abstract. */
export function extractAuthorsGuess(
  blocks: Array<ClassifiedBlock & { page: number }>,
  titleText?: string | null,
): string[] {
  const page0 = blocks.filter(
    b => b.page === 0 && b.role !== 'header' && b.role !== 'footer' && b.role !== 'caption' && b.role !== 'toc',
  );
  const titleBlock = page0.find(b => b.role === 'title') ?? null;
  const titleBottomY = titleBlock ? titleBlock.y : Number.POSITIVE_INFINITY;

  let abstractTopY = -Infinity;
  for (const block of page0) {
    if (block.y >= titleBottomY - 4) continue;
    const bt = block.text.trim();
    if (/^abstract\b/i.test(bt) && (isStandaloneAbstractLabel(bt) || block.text.length > 40)) {
      abstractTopY = Math.max(abstractTopY, block.y + block.height);
      break;
    }
    if (isSectionOneHeading(bt) || isContentsLabel(bt)) {
      abstractTopY = Math.max(abstractTopY, block.y + block.height);
      break;
    }
  }

  const bandLines = page0
    .flatMap(block => block.lines)
    .filter(line => {
      const top = line.y + line.height;
      if (top > titleBottomY + 3) return false;
      if (abstractTopY > -Infinity && line.y < abstractTopY - 2) return false;
      return line.text.trim().length >= 2;
    })
    .sort((a, b) => (Math.abs(b.y - a.y) > 3 ? b.y - a.y : a.x - b.x));

  const names: string[] = [];
  let started = false;
  let missBudget = 0;

  for (const line of bandLines) {
    let raw = authorLineText(line);
    if (!raw) continue;
    const affCut = raw.search(/\s*\d*\s*(?:Dept\.|Department\b|School of\b|Institute of\b|University\b|Laboratory of\b)/i);
    if (affCut > 4) {
      const head = raw.slice(0, affCut).replace(/[,\s]+$/, '');
      if (head.split(/\s*,\s*/).length >= 1 && !AFFILIATION_LINE.test(head)) raw = head;
    }
    if (KEYWORD_PREFIX.test(raw) || /^abstract\b/i.test(raw) || isSectionOneHeading(raw) || isContentsLabel(raw)) break;
    if (/^[\d\s.,*†‡∗§#()+\-=–—]+$/.test(raw) || AFFILIATION_LINE.test(raw) || AUTHOR_FORBIDDEN.test(raw)) {
      if (started) {
        missBudget += AFFILIATION_LINE.test(raw) ? 1 : 2;
        if (missBudget >= 6) break;
      } else {
        missBudget += 1;
        if (missBudget > 10) break;
      }
      continue;
    }
    if (raw.length > 260) {
      if (started) break;
      continue;
    }

    const pieces = raw.split(/\s*(?:,|;|·|•|\band\b|&)\s*/i);
    const found: string[] = [];
    for (const piece of pieces) {
      const valid = isPlausibleAuthorPiece(piece);
      if (!valid) continue;
      if (titleText && valid.toLowerCase() === titleText.toLowerCase()) continue;
      if (!found.some(n => n.toLowerCase() === valid.toLowerCase())) found.push(valid);
    }

    // If most comma-separated segments failed validation, treat this line as prose/caption rather than authors.
    const nonEmptySegments = pieces.filter(p => p.trim().length > 1).length;
    const mostlyAuthors = found.length > 0 && found.length >= Math.ceil(nonEmptySegments * 0.6);

    if (mostlyAuthors) {
      for (const name of found) {
        if (!names.some(n => n.toLowerCase() === name.toLowerCase())) names.push(name);
        if (names.length >= 48) return names;
      }
      started = true;
      missBudget = 0;
    } else if (started) {
      // A prose sentence or multi-word lowercase caption after real authors terminates the author band.
      const lowercaseWords = raw.split(/\s+/).filter(w => /^[a-z]/.test(w)).length;
      if (lowercaseWords >= 3 || raw.split(/\s+/).length >= 7) break;
      missBudget += 2;
      if (missBudget >= 4) break;
    } else {
      missBudget += 1;
      if (missBudget > 10) break;
    }
  }
  return names;
}

export function extractCaptions(blocks: Array<ClassifiedBlock & { page: number }>): ExtractedCaption[] {
  const out: ExtractedCaption[] = [];
  const seen = new Map<string, number>();
  const regex = /^(fig\.?|figure|table|algorithm|listing|scheme|chart)\s*[.:]?\s*(\d+)([a-z])?/i;

  for (const block of blocks) {
    if (block.role !== 'caption') continue;
    const clean = block.text.replace(/\s+/g, ' ').trim();
    if (/\.{4,}/.test(clean)) continue; // list of figures/table of contents dotted leaders
    const match = regex.exec(clean);
    if (!match) continue;
    const word = match[1].toLowerCase();
    const kind: ExtractedCaption['kind'] = word.startsWith('fig') ? 'figure' : word === 'table' ? 'table' : 'algorithm';
    const num = `${match[2]}${match[3] ?? ''}`.toLowerCase();
    const dedupeKey = `${kind}:${match[2]}`;
    const labelWord = kind === 'figure' ? 'Figure' : kind === 'table' ? 'Table' : 'Algorithm';
    const label = `${labelWord} ${num}`;
    const entry: ExtractedCaption = { kind, number: num, label, text: clean, page: block.page };
    const existingIdx = seen.get(dedupeKey);
    if (existingIdx === undefined) {
      seen.set(dedupeKey, out.length);
      out.push(entry);
    } else if (entry.text.length > out[existingIdx].text.length * 1.4) {
      out[existingIdx] = entry;
    }
  }
  return out.sort((a, b) => a.page - b.page || a.label.localeCompare(b.label, undefined, { numeric: true }));
}

export function buildSections(blocks: Array<ClassifiedBlock & { page: number }>): PaperSection[] {
  const sections: PaperSection[] = [];
  let current: {
    title: string;
    label: string;
    level: number;
    page: number;
    parts: string[];
    length: number;
  } | null = null;

  for (const block of blocks) {
    if (block.role === 'header' || block.role === 'footer' || block.role === 'title' || block.role === 'toc') continue;
    if (block.role === 'heading') {
      if (current) pushSection(sections, current);
      const label = block.text.replace(/\s+/g, ' ').trim();
      current = {
        title: label.replace(/^(\d{1,2}(?:\.\d{1,2}){0,3}|[IVXLC]{1,6})\.?\s+/, '').trim() || label,
        label,
        level: Math.max(1, block.level || 1),
        page: block.page,
        parts: [],
        length: 0,
      };
      continue;
    }
    if (!current) continue;
    if (block.role === 'reference') continue;
    if (block.text.trim().length === 0) continue;
    if (current.length >= 40000) continue;
    current.parts.push(block.text.replace(/\s+/g, ' ').trim());
    current.length += block.text.length + 1;
  }
  if (current) pushSection(sections, current);
  return sections;
}

function pushSection(
  sections: PaperSection[],
  current: { title: string; label: string; level: number; page: number; parts: string[] },
): void {
  const text = current.parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 40000);
  if (current.title.toLowerCase() === 'references' || current.title.toLowerCase() === 'bibliography') {
    // Keep reference section header out of prose key-sentence pools by returning a section with empty text.
    sections.push({
      id: `sec-${sections.length}`,
      title: current.title,
      label: current.label,
      level: current.level,
      page: current.page,
      text: '',
      charCount: 0,
    });
    return;
  }
  sections.push({
    id: `sec-${sections.length}`,
    title: current.title,
    label: current.label,
    level: current.level,
    page: current.page,
    text,
    charCount: text.length,
  });
}

const ABBREVIATIONS = [
  'et al.', 'e.g.', 'i.e.', 'cf.', 'vs.', 'Fig.', 'Figs.', 'Eq.', 'Eqs.', 'Dr.', 'Prof.', 'Mr.', 'Ms.',
  'St.', 'No.', 'Nos.', 'approx.', 'Sec.', 'Secs.', 'Ch.', 'Vol.', 'pp.', 'al.', 'Inc.', 'Ltd.', 'Corp.',
];

export function splitSentences(text: string): string[] {
  if (!text) return [];
  let protectedText = text.replace(/\s+/g, ' ');
  // Protect decimals and common citation abbreviations from sentence boundary splitting.
  protectedText = protectedText.replace(/(\d)\.(\d)/g, '$1\u0000$2');
  for (const abbr of ABBREVIATIONS) {
    const escaped = abbr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    protectedText = protectedText.replace(new RegExp(escaped, 'gi'), m => m.replace(/\./g, '\u0000'));
  }
  const rough = protectedText.split(/(?<=[.!?])[\s]+(?=[A-Z0-9“"'(])|\n+/);
  return rough
    .map(s => s.replace(/\u0000/g, '.').trim())
    .filter(s => s.length >= 30 && s.length <= 460 && /[a-zA-Z]{5}/.test(s));
}

const SCORERS: Record<KeySentenceKind, Array<[RegExp, number]>> = {
  problem: [
    [/\b(challenge|challenging|bottleneck|drawback|limitation of existing|remains (?:difficult|challenging|unsolved)|struggle(?:s)? to|suffer(?:s)? from|hinder(?:s)?|prohibitively|labor-intensive|time-consuming|data scarcity|lack of)\b/i, 4],
    [/\b(however|unfortunately|despite)\b/i, 1],
    [/\b(we address|motivat\w+|inspired by)\b/i, 1.5],
  ],
  contribution: [
    [/\bwe (propose|present|introduce|develop|design|build|construct|release|demonstrate a novel)\b/i, 5],
    [/\b(this (?:paper|work|study) (?:proposes|presents|introduces|develops|investigates))\b/i, 4.5],
    [/\bour (method|approach|model|framework|architecture|algorithm) (?:is|consists|leverages|combines|achieves|adopts)\b/i, 3],
    [/\b(contribution\w* (?:are|can be summarized|of this paper)|specifically,? our)\b/i, 3],
  ],
  result: [
    [/\b(outperform\w*|state-of-the-art|surpass\w*|achieves? (?:a |an )?\d|achieving \d|improv\w+ (?:by|over)\b|new state-of-the-art)\b/i, 5],
    [/\b(\d+(?:\.\d+)?\s*%|\+\d|absolute (?:gain|improvement)|experimental results (?:show|demonstrate)|results demonstrate|significantly outperform)\b/i, 3.5],
  ],
  limitation: [
    [/\b(limitation\w*|limited to|fails? to|cannot (?:handle|capture|model)|future work|remains an open (?:problem|question|challenge)|drawbacks?)\b/i, 4],
  ],
  conclusion: [
    [/\b(in conclusion|to conclude|in summary|we have presented|this paper presented|overall,? our (?:method|approach|model)|we have demonstrated)\b/i, 5],
  ],
};

const SECTION_WEIGHT: Record<KeySentenceKind, (title: string) => number> = {
  problem: title => (/abstract|intro|background|motivat/i.test(title) ? 2 : 0),
  contribution: title => (/abstract|intro|method|approach|summary|overview/i.test(title) ? 2 : 0),
  result: title => (/abstract|experiment|result|evaluat|conclusion/i.test(title) ? 2.5 : 0),
  limitation: title => (/limitation|discussion|conclusion|future/i.test(title) ? 3 : 0),
  conclusion: title => (/conclusion|summary/i.test(title) ? 4 : 0),
};

export function extractKeySentences(
  sections: PaperSection[],
  abstract: string | null,
): KeySentence[] {
  const results: KeySentence[] = [];
  const kinds: KeySentenceKind[] = ['problem', 'contribution', 'result', 'limitation', 'conclusion'];

  for (const kind of kinds) {
    type Candidate = KeySentence & { score: number; norm: string };
    const pool: Candidate[] = [];
    const pushPool = (text: string, page: number, section: string) => {
      for (const sentence of splitSentences(text)) {
        let score = SECTION_WEIGHT[kind](section);
        for (const [re, weight] of SCORERS[kind]) {
          if (re.test(sentence)) score += weight;
        }
        if (score < 3.5) continue;
        if (sentence.length > 320) score -= 0.6;
        const norm = sentence.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        pool.push({ kind, text: sentence, page, section, score, norm });
      }
    };

    if (abstract) pushPool(abstract, 0, 'Abstract');
    for (const section of sections) {
      if (!section.text) continue;
      pushPool(section.text, section.page, section.title);
    }

    pool.sort((a, b) => b.score - a.score);
    const chosen: Candidate[] = [];
    for (const candidate of pool) {
      if (chosen.some(existing => isNearDuplicate(existing.norm, candidate.norm))) continue;
      chosen.push(candidate);
      if (chosen.length >= 4) break;
    }
    chosen.sort((a, b) => a.page - b.page);
    for (const { kind: k, text, page, section } of chosen) {
      results.push({ kind: k, text, page, section });
    }
  }
  return results;
}

function isNearDuplicate(a: string, b: string): boolean {
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  if (minLen < 40) return false;
  return a.slice(0, minLen * 0.6) === b.slice(0, minLen * 0.6);
}
