import type { CSSProperties } from 'react';
import type { RectFraction } from '../../../shared/ipc';

export const ANNOTATION_COLORS = [
  '#E0B44C',
  '#D47968',
  '#97B069',
  '#6CA3C4',
  '#A493C4',
  '#2B5C4F',
  '#8A857C',
] as const;

export function hexWithAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function rectsStyle(rects: RectFraction[], color: string): CSSProperties[] {
  return rects.map(r => ({
    left: `${r.x * 100}%`,
    top: `${r.y * 100}%`,
    width: `${r.w * 100}%`,
    height: `${r.h * 100}%`,
    color,
    background: undefined,
  }));
}

export interface PagePixelBox {
  width: number;
  height: number;
}

/** Convert a viewport-space client rect into page-fraction coordinates. */
export function clientRectToFraction(rect: DOMRect, pageBox: DOMRect): RectFraction {
  const x = Math.max(0, Math.min(1, (rect.left - pageBox.left) / pageBox.width));
  const y = Math.max(0, Math.min(1, (rect.top - pageBox.top) / pageBox.height));
  const w = Math.max(0, Math.min(1 - x, rect.width / pageBox.width));
  const h = Math.max(0, Math.min(1 - y, rect.height / pageBox.height));
  return { x, y, w, h };
}

/** PDF user-space line box (bottom-left origin) to page-fraction (top-left origin). */
export function pdfLineToFraction(
  line: { x: number; y: number; width: number; height: number },
  pageWidth: number,
  pageHeight: number,
): RectFraction {
  return {
    x: line.x / pageWidth,
    y: 1 - (line.y + line.height) / pageHeight,
    w: line.width / pageWidth,
    h: line.height / pageHeight,
  };
}

/**
 * Merge visual-line fragments into larger runs without ever bridging a
 * double-column gutter: only same-page fragments that overlap vertically by
 * more than 50% and whose horizontal gap is at most ~1.2x the line height
 * are joined; anything wider starts a new run.
 */
export function mergeLineRects(rects: RectFraction[]): RectFraction[] {
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const out: RectFraction[] = [];
  for (const cur of sorted) {
    if (cur.w <= 0 || cur.h <= 0) continue;
    const last = out[out.length - 1];
    if (!last) {
      out.push({ ...cur });
      continue;
    }
    const overlap = Math.min(last.y + last.h, cur.y + cur.h) - Math.max(last.y, cur.y);
    const minH = Math.min(last.h, cur.h);
    const verticalOk = minH > 0 && overlap / minH > 0.5;
    const lineH = Math.max(last.h, cur.h);
    const gap = cur.x - (last.x + last.w);
    const horizontalOk = gap <= Math.max(6 / 792, lineH * 1.2);
    if (verticalOk && horizontalOk) {
      const x = Math.min(last.x, cur.x);
      const y = Math.min(last.y, cur.y);
      const right = Math.max(last.x + last.w, cur.x + cur.w);
      const bottom = Math.max(last.y + last.h, cur.y + cur.h);
      out[out.length - 1] = { x, y, w: right - x, h: bottom - y };
    } else {
      out.push({ ...cur });
    }
  }
  return out;
}

export function unionRects(rects: RectFraction[]): RectFraction {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  if (minX > maxX) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function rectsIntersect(a: RectFraction, b: RectFraction): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
