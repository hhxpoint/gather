import { useEffect, useRef } from 'react';
import type { PaperAnnotation } from '../../shared/paper';

/** Rect in page-fraction space (0..1 of page width/height). */
export type FractionRect = { x: number; y: number; w: number; h: number };

export const ANNOTATION_COLORS: Record<PaperAnnotation['color'], string> = {
  yellow: 'rgba(250, 210, 90, .38)',
  green: 'rgba(125, 190, 120, .38)',
  blue: 'rgba(110, 160, 235, .38)',
  pink: 'rgba(240, 130, 170, .38)',
  amber: 'rgba(230, 170, 80, .45)',
};

export const ANNOTATION_BORDER: Record<PaperAnnotation['color'], string> = {
  yellow: '#c9a227',
  green: '#5f9a5a',
  blue: '#4a76c2',
  pink: '#c26088',
  amber: '#b8862e',
};

/** Merge line boxes of one selection into vertical runs (one rect per text line). */
export function mergeLineRects(rects: FractionRect[]): FractionRect[] {
  if (rects.length === 0) return [];
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: FractionRect[] = [];
  for (const rect of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(rect.y - last.y) <= Math.max(rect.h, last.h) * 0.6) {
      const x = Math.min(last.x, rect.x);
      const right = Math.max(last.x + last.w, rect.x + rect.w);
      const y = Math.min(last.y, rect.y);
      const bottom = Math.max(last.y + last.h, rect.y + rect.h);
      lines[lines.length - 1] = { x, y, w: right - x, h: bottom - y };
    } else {
      lines.push({ ...rect });
    }
  }
  return lines;
}

/**
 * Convert the current DOM selection into page-fraction rects for the page
 * element that contains it. Returns null when the selection is empty or spans
 * more than one page (unsupported for now; keep highlights single-page).
 */
export function selectionToPageRects(pageElement: HTMLElement): { rects: FractionRect[]; text: string } | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const text = selection.toString().replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const pageBox = pageElement.getBoundingClientRect();
  if (pageBox.width < 1 || pageBox.height < 1) return null;
  const rects: FractionRect[] = [];
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    for (const rect of Array.from(range.getClientRects())) {
      if (rect.width < 1 || rect.height < 1) continue;
      // Skip client rects that fall outside this page (selection leaked to another page).
      if (
        rect.bottom < pageBox.top
        || rect.top > pageBox.bottom
        || rect.right < pageBox.left
        || rect.left > pageBox.right
      ) {
        continue;
      }
      const x = (rect.left - pageBox.left) / pageBox.width;
      const y = (rect.top - pageBox.top) / pageBox.height;
      const w = rect.width / pageBox.width;
      const h = rect.height / pageBox.height;
      rects.push({ x, y, w, h });
    }
  }
  if (rects.length === 0) return null;
  return { rects: mergeLineRects(rects), text };
}

/** React hook: run a callback when the selection inside `rootRef` is released. */
export function useSelectionCapture(
  rootRef: React.RefObject<HTMLElement | null>,
  onCapture: (pageElement: HTMLElement, payload: { rects: FractionRect[]; text: string }) => void,
): void {
  const callbackRef = useRef(onCapture);
  callbackRef.current = onCapture;
  useEffect(() => {
    const handler = () => {
      window.setTimeout(() => {
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed) return;
        const anchor = selection.anchorNode;
        const node = anchor?.nodeType === Node.TEXT_NODE ? anchor.parentElement : (anchor as Element | null);
        const pageElement = node?.closest?.('.paper-page') as HTMLElement | null;
        if (!pageElement) return;
        const payload = selectionToPageRects(pageElement);
        if (payload) callbackRef.current(pageElement, payload);
      }, 10);
    };
    document.addEventListener('selectionchange', handler);
    document.addEventListener('mouseup', handler);
    return () => {
      document.removeEventListener('selectionchange', handler);
      document.removeEventListener('mouseup', handler);
    };
  }, [rootRef]);
}
