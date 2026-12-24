import type { BlockRole, ClassifiedBlock } from './structure';
import type { BBox } from './types';

/**
 * Selection of PDF text blocks for the bilingual mirror reading mode
 * (对照翻译): original page canvas stays 1:1, only translatable prose
 * blocks are covered with their translation. Figures, tables and vector
 * graphics are never covered because only text blocks are selected.
 */
export interface MirrorBlock {
  /** Stable key within the page (`b<blockIndex>`), used as translation cache id. */
  key: string;
  role: BlockRole;
  rect: BBox;
  /** Character-weighted dominant font size in points (titles keep their large size). */
  fontSize: number;
  /** Number of source lines; single-line blocks (headings, captions) get a tighter line height. */
  lineCount: number;
  text: string;
}

/** Bibliography entries stay in the original language on purpose (titles of cited works). */
const TRANSLATABLE_ROLES = new Set<BlockRole>([
  'title',
  'heading',
  'body',
  'caption',
  'list',
  'toc',
]);
const HEADING_LIKE = new Set<BlockRole>(['title', 'heading']);

const LETTER_RE = /[A-Za-z\u00C0-\u024F]/g;
/** Blocks that are nothing but contact details (author emails, bare URLs). */
const CONTACT_ONLY_RE = /^(?:\s*\S+@\S+\.\S+\s*)+$|^\s*(?:https?:\/\/\S+|www\.\S+)\s*$/i;

/** True when the text looks like translatable prose (enough Latin letters, not a contact line). */
export function isTranslatableMirrorText(text: string, role?: BlockRole): boolean {
  const t = text.trim();
  if (t.length < 4) return false;
  if (CONTACT_ONLY_RE.test(t)) return false;
  const letters = t.match(LETTER_RE)?.length ?? 0;
  /* Headings may be a single word ("Introduction"); prose needs real sentences. */
  const minLetters = role && HEADING_LIKE.has(role) ? 4 : 12;
  if (letters < minLetters) return false;
  if (!(role && HEADING_LIKE.has(role)) && t.split(/\s+/).length < 3) return false;
  const nonSpace = t.replace(/\s+/g, '').length;
  if (nonSpace === 0) return false;
  return letters / nonSpace >= 0.55;
}

function rotatedCharShare(block: ClassifiedBlock): number {
  let rotated = 0;
  let total = 0;
  for (const line of block.lines) {
    for (const token of line.tokens ?? []) {
      const w = Math.max(1, token.str.trim().length);
      total += w;
      if (token.rotated) rotated += w;
    }
  }
  return total === 0 ? 0 : rotated / total;
}

/** Font size that covers the most characters (robust when a block mixes sizes, e.g. superscripts). */
function dominantFontSize(block: ClassifiedBlock): number {
  const weights = new Map<number, number>();
  for (const line of block.lines) {
    for (const token of line.tokens ?? []) {
      const n = token.str.trim().length;
      if (!n) continue;
      const size = Math.round(token.fontSize * 2) / 2;
      weights.set(size, (weights.get(size) ?? 0) + n);
    }
  }
  let best = block.fontSize;
  let bestWeight = -1;
  for (const [size, weight] of weights) {
    if (weight > bestWeight) {
      best = size;
      bestWeight = weight;
    }
  }
  return best > 0 ? best : block.fontSize;
}

/**
 * Pick the blocks of a parsed page that should be translated in mirror
 * mode, in reading order. Equation/header/footer/reference blocks and
 * non-prose text (numbers, math, author lines, emails) are left untouched
 * so the original stays visible in place.
 */
export function selectMirrorBlocks(blocks: ClassifiedBlock[]): MirrorBlock[] {
  const out: MirrorBlock[] = [];
  blocks.forEach((block, index) => {
    if (!TRANSLATABLE_ROLES.has(block.role)) return;
    if (!(block.width > 0) || !(block.height > 0)) return;
    const text = block.text.replace(/\s+/g, ' ').trim();
    if (text.length > 8000) return;
    if (!isTranslatableMirrorText(text, block.role)) return;
    if (rotatedCharShare(block) > 0.3) return;
    out.push({
      key: `b${index}`,
      role: block.role,
      rect: { x: block.x, y: block.y, width: block.width, height: block.height },
      fontSize: dominantFontSize(block),
      lineCount: block.lines.length,
      text,
    });
  });
  return out;
}
