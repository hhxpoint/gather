/**
 * Font-size fitting for mirror translation blocks (对照翻译). Chinese text
 * replaces English prose inside the original block rect: estimate a size
 * whose wrapped height fits, then `fitMirrorFontSize` verifies with real
 * DOM metrics and grows back toward the original size when there is room.
 */
export function estimateMirrorFontSize(
  text: string,
  boxWidthPx: number,
  boxHeightPx: number,
  fontPt: number,
  zoom: number,
  lineHeight = 1.3,
): number {
  const base = Math.max(6, fontPt * zoom);
  const maxSize = Math.min(Math.max(base * 1.04, 9), 42);
  const minSize = Math.max(6, base * 0.55);
  const t = text.trim();
  if (!t) return minSize;
  const cjk = (t.match(/[㐀-鿿豈-﫿]/g) ?? []).length;
  const other = Math.max(0, t.length - cjk);
  const avg = (cjk * 1.0 + other * 0.56) / t.length;
  const usableW = Math.max(12, boxWidthPx - 8);
  const usableH = Math.max(8, boxHeightPx - 4);
  let size = maxSize;
  for (let i = 0; i < 30; i++) {
    const charW = Math.max(1, avg * size);
    const perLine = Math.max(1, usableW / charW);
    const lines = Math.ceil(t.length / perLine);
    if (lines * size * lineHeight <= usableH) return size;
    if (size <= minSize) return minSize;
    size = Math.max(minSize, size * 0.94);
  }
  return minSize;
}

/**
 * Adjust a font size against the real DOM box: shrink while the text
 * overflows, then grow in small steps while it still fits, never above
 * `maxSize` nor below `minSize`. `measure(size)` must apply the size and
 * return true when the content fits the box.
 */
export function fitMirrorFontSize(
  start: number,
  maxSize: number,
  minSize: number,
  measure: (size: number) => boolean,
): number {
  let size = Math.min(Math.max(start, minSize), maxSize);
  for (let i = 0; i < 24 && !measure(size); i++) {
    const next = Math.max(minSize, size * 0.92);
    if (next >= size) break;
    size = next;
  }
  if (!measure(size)) return size;
  for (let i = 0; i < 12 && size < maxSize; i++) {
    const next = Math.min(maxSize, size * 1.06);
    if (next <= size + 0.05 || !measure(next)) break;
    size = next;
  }
  measure(size);
  return size;
}
