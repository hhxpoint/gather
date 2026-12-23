import { PARSER_REVISION, type PageInput, type RawTextItem } from '@gather/paper-core';
import type { ParsedStructureCache } from '../../../shared/ipc';
import { ensurePdfJs } from '../reader/pdfjs';
import { parseBridge } from '../reader/parse-bridge';

export interface IndexerStatus {
  running: boolean;
  total: number;
  done: number;
  currentTitle: string | null;
}

interface QueueEntry {
  id: string;
  title: string;
  digest: string;
}

interface IndexerOptions {
  isParsed(digest: string): boolean;
  onStatus(status: IndexerStatus): void;
  onDone(): void;
}

const SCAN_PAGE_SIZE = 200;

/**
 * Idle-time full-text indexer: walks papers with a PDF whose parser revision
 * is stale, extracts text via pdf.js range requests, parses in the worker and
 * persists both the per-digest structure cache and the SQLite FTS texts.
 */
export class LibraryIndexer {
  private running = false;
  private cancelFlag = false;
  private disposed = false;

  constructor(private readonly opts: IndexerOptions) {}

  async start(): Promise<void> {
    if (this.running || this.disposed) return;
    this.running = true;
    this.cancelFlag = false;
    try {
      const queue = await this.scan();
      if (queue.length === 0) {
        this.opts.onStatus({ running: false, total: 0, done: 0, currentTitle: null });
        return;
      }
      this.opts.onStatus({ running: true, total: queue.length, done: 0, currentTitle: null });
      let done = 0;
      let changed = false;
      for (const entry of queue) {
        if (this.cancelFlag || this.disposed) break;
        this.opts.onStatus({ running: true, total: queue.length, done, currentTitle: entry.title });
        try {
          await this.indexOne(entry);
          changed = true;
        } catch { /* skip broken entries silently */ }
        done += 1;
        this.opts.onStatus({ running: true, total: queue.length, done, currentTitle: entry.title });
      }
      this.opts.onStatus({ running: false, total: 0, done: 0, currentTitle: null });
      if (changed && !this.cancelFlag) this.opts.onDone();
    } finally {
      this.running = false;
    }
  }

  cancel(): void {
    this.cancelFlag = true;
  }

  dispose(): void {
    this.cancel();
    this.disposed = true;
  }

  private async scan(): Promise<QueueEntry[]> {
    const queue: QueueEntry[] = [];
    const seen = new Set<string>();
    let offset = 0;
    while (!this.cancelFlag) {
      const res = await window.gather.library.search({
        smartView: 'all',
        hasPdf: true,
        sortBy: 'dateAdded',
        sortDir: 'desc',
        limit: SCAN_PAGE_SIZE,
        offset,
      });
      for (const item of res.items) {
        if (!item.digest || seen.has(item.id) || this.opts.isParsed(item.digest)) continue;
        seen.add(item.id);
        try {
          const rec = await window.gather.library.getPaper(item.id);
          if (!rec || rec.deletedAt || !rec.digest || rec.parserRevision === PARSER_REVISION) continue;
          queue.push({ id: rec.id, title: rec.title, digest: rec.digest });
        } catch { /* skip */ }
      }
      if (res.items.length < SCAN_PAGE_SIZE) break;
      offset += res.items.length;
      if (queue.length >= 400) break;
    }
    return queue;
  }

  private async indexOne(entry: QueueEntry): Promise<void> {
    if (this.opts.isParsed(entry.digest)) return;
    const src = await window.gather.pdf.source(entry.id);
    if (!src) return;
    const pdfjs = ensurePdfJs();
    const task = pdfjs.getDocument({ url: src.url, disableAutoFetch: true });
    try {
      const doc = await task.promise;
      const pages: PageInput[] = [];
      for (let i = 1; i <= doc.numPages; i++) {
        if (this.cancelFlag || this.disposed) return;
        const page = await doc.getPage(i);
        const viewport = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        const items: RawTextItem[] = [];
        for (const raw of content.items) {
          if (!('str' in raw)) continue;
          items.push({
            str: raw.str,
            transform: Array.from(raw.transform),
            width: raw.width,
            height: raw.height,
            fontName: raw.fontName,
            hasEOL: raw.hasEOL,
          });
        }
        pages.push({ index: i - 1, width: viewport.width, height: viewport.height, items });
        page.cleanup();
      }
      const parsed = await parseBridge.parse(pages);
      const compact: ParsedStructureCache = {
        parserRevision: PARSER_REVISION,
        sourceSize: src.size,
        titleGuess: parsed.titleGuess,
        authorsGuess: parsed.authorsGuess,
        abstract: parsed.abstract,
        keywords: parsed.keywords,
        outline: parsed.outline,
        references: parsed.references,
        captions: parsed.captions,
        sections: parsed.sections,
        keySentences: parsed.keySentences,
        bodyFontSize: parsed.bodyFontSize,
      };
      await window.gather.pdf.saveStructure(entry.digest, compact, src.size);
      await window.gather.library.saveParsedStructure(entry.id, {
        pageTexts: parsed.pageTexts,
        pageCount: doc.numPages,
        parserRevision: PARSER_REVISION,
        metadata: {
          abstract: parsed.abstract ?? undefined,
          keywords: parsed.keywords,
        },
      });
    } finally {
      await task.destroy();
    }
  }
}
