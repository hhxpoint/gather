/**
 * Geometry primitives shared by the layout analyser. All coordinates are in
 * PDF user space (points, origin bottom-left) as produced by pdf.js
 * `getTextContent()` items' `transform` arrays.
 */

export interface BBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextToken extends BBox {
  str: string;
  /** Font size in points derived from the transform matrix. */
  fontSize: number;
  /** Font name as reported by pdf.js (normalised, without subset prefix). */
  fontName: string;
  /** True when the token ends with a PDF EOL marker. */
  hasEOL: boolean;
  /** True when the glyph advance direction is not near-horizontal (>~14°). */
  rotated?: boolean;
  /** True when font information indicates a bold/semibold face. */
  bold?: boolean;
}

export interface Line extends BBox {
  tokens: TextToken[];
  text: string;
  /** Dominant font size of the line. */
  fontSize: number;
  /** Median x-centre of the line, used for column clustering. */
  centerX: number;
  /** Share of characters in bold fonts (0..1) when font flags are known. */
  boldShare?: number;
}

export interface Block extends BBox {
  lines: Line[];
  text: string;
  fontSize: number;
}

/** A detected column region in page space. */
export interface Column {
  x: number;
  width: number;
}

export function unionBox(boxes: BBox[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of boxes) {
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.width);
    maxY = Math.max(maxY, box.y + box.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function overlapsVertically(a: BBox, b: BBox, tolerance = 0): boolean {
  return a.y + a.height > b.y + tolerance && b.y + b.height > a.y + tolerance;
}

export function overlapsHorizontally(a: BBox, b: BBox, tolerance = 0): boolean {
  return a.x + a.width > b.x + tolerance && b.x + b.width > a.x + tolerance;
}
