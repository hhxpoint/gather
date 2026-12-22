/**
 * pdf.js bootstrap for the sandboxed renderer.
 *
 * The production CSP is `script-src 'self'`, so the worker is loaded from a
 * same-origin URL that Vite emits as an asset (`?url` import) and handed to
 * pdf.js via `workerPort` instead of a cross-origin `workerSrc`.
 */
import { GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

let worker: Worker | null = null;

function createWorker(): Worker {
  return new Worker(workerUrl, { type: 'module' });
}

export function ensurePdfWorker(): void {
  if (GlobalWorkerOptions.workerPort) return;
  worker = createWorker();
  GlobalWorkerOptions.workerPort = worker;
}

export function releasePdfWorker(): void {
  GlobalWorkerOptions.workerPort = null;
  worker?.terminate();
  worker = null;
}
