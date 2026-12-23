/// <reference lib="webworker" />
import {
  buildLines,
  parsePage,
  parsePaper,
  tokenize,
  type PageInput,
  type ParsedPage,
  type ParsedPaper,
  type RawTextItem,
  type TextToken,
} from '@gather/paper-core';
import { mergeLineRects } from '../lib/rects';
import type { RectFraction } from '@gather/core/library';

export interface ParseRequestMap {
  parse: { pages: PageInput[] };
  parsePage: { page: PageInput };
  find: { page: PageInput; query: string };
}

export interface ParseResponseMap {
  parse: ParsedPaper;
  parsePage: ParsedPage;
  find: { count: number; rects: RectFraction[] };
}

interface Req<K extends keyof ParseRequestMap> {
  id: number;
  kind: K;
  payload: ParseRequestMap[K];
}

function pdfBoxToFraction(
  box: { x: number; y: number; width: number; height: number },
  pageWidth: number,
  pageHeight: number,
): RectFraction {
  return {
    x: box.x / pageWidth,
    y: 1 - (box.y + box.height) / pageHeight,
    w: box.width / pageWidth,
    h: box.height / pageHeight,
  };
}

function findOnPage(page: PageInput, query: string): { count: number; rects: RectFraction[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { count: 0, rects: [] };
  const tokens: TextToken[] = tokenize(page.items, { pageWidth: page.width, pageHeight: page.height });
  const parts: string[] = [];
  const spans: Array<{ start: number; end: number; token: TextToken }> = [];
  let cursor = 0;
  for (const t of tokens) {
    const s = t.str ?? '';
    if (parts.length > 0) {
      parts.push(' ');
      cursor += 1;
    }
    const start = cursor;
    parts.push(s);
    cursor += s.length;
    spans.push({ start, end: cursor, token: t });
  }
  const haystack = parts.join('').toLowerCase();
  const raw: RectFraction[] = [];
  let idx = haystack.indexOf(q);
  while (idx !== -1) {
    const end = idx + q.length;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const span of spans) {
      if (span.end <= idx || span.start >= end) continue;
      if (!span.token.str.trim()) continue;
      minX = Math.min(minX, span.token.x);
      minY = Math.min(minY, span.token.y);
      maxX = Math.max(maxX, span.token.x + span.token.width);
      maxY = Math.max(maxY, span.token.y + span.token.height);
    }
    if (minX < maxX) {
      raw.push(pdfBoxToFraction({ x: minX, y: minY, width: maxX - minX, height: maxY - minY }, page.width, page.height));
    }
    idx = haystack.indexOf(q, end);
  }
  return { count: raw.length, rects: mergeLineRects(raw) };
}

self.onmessage = (event: MessageEvent<Req<keyof ParseRequestMap>>): void => {
  const { id, kind, payload } = event.data;
  try {
    if (kind === 'parse') {
      const result = parsePaper((payload as ParseRequestMap['parse']).pages);
      (self as unknown as Worker).postMessage({ id, kind, result });
    } else if (kind === 'parsePage') {
      const result = parsePage((payload as ParseRequestMap['parsePage']).page);
      (self as unknown as Worker).postMessage({ id, kind, result });
    } else if (kind === 'find') {
      const { page, query } = payload as ParseRequestMap['find'];
      const result = findOnPage(page, query);
      (self as unknown as Worker).postMessage({ id, kind, result });
    }
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, kind, error: err instanceof Error ? err.message : String(err) });
  }
};

export type { RawTextItem };
