import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

let ready = false;

/** Create the shared pdf.js worker once per renderer; never terminated. */
export function ensurePdfJs(): typeof pdfjs {
  if (!ready) {
    pdfjs.GlobalWorkerOptions.workerPort = new Worker(workerUrl, { type: 'module' });
    ready = true;
  }
  return pdfjs;
}

export { pdfjs };
