import type { PageInput, ParsedPage, ParsedPaper } from '@gather/paper-core';
import type { RectFraction } from '@gather/core/library';
import ParseWorkerCtor from './parse-worker?worker&inline';
import type { ParseRequestMap, ParseResponseMap } from './parse-worker';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
}

class ParseBridge {
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new ParseWorkerCtor();
      this.worker.onmessage = (event: MessageEvent<{ id: number; kind: keyof ParseResponseMap; result?: unknown; error?: string }>) => {
        const { id, result, error } = event.data;
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        if (error) entry.reject(new Error(error));
        else entry.resolve(result);
      };
      this.worker.onerror = () => {
        for (const entry of this.pending.values()) entry.reject(new Error('解析 Worker 崩溃'));
        this.pending.clear();
        this.worker = null;
      };
    }
    return this.worker;
  }

  private request<K extends keyof ParseRequestMap>(kind: K, payload: ParseRequestMap[K]): Promise<ParseResponseMap[K]> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<ParseResponseMap[K]>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      worker.postMessage({ id, kind, payload });
    });
  }

  parse(pages: PageInput[]): Promise<ParsedPaper> {
    return this.request('parse', { pages });
  }

  parsePage(page: PageInput): Promise<ParsedPage> {
    return this.request('parsePage', { page });
  }

  find(page: PageInput, query: string): Promise<{ count: number; rects: RectFraction[] }> {
    return this.request('find', { page, query });
  }
}

export const parseBridge = new ParseBridge();
