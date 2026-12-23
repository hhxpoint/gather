import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { rebuildPdfXref } from '@gather/paper-core';
import { replaceFileAtomicallySync } from './atomic-write';
import { extractPdfInfoMetadata, type PdfInfoFallback } from './pdf-info';

export interface PreparedPdfSource {
  paperId: string | null;
  digest: string;
  sourcePath: string;
  /** Absolute path served to pdf.js (original file or repaired cache copy; source PDF is never modified). */
  servedPath: string;
  repaired: boolean;
  missingContentPages: number[];
  recoveredObjects: number;
  size: number;
  info: PdfInfoFallback;
}

interface RepairSidecar {
  version: 1;
  sourceSize: number;
  sourceMtimeMs: number;
  missingContentPages: number[];
  recoveredObjects: number;
}

const HEAD_BYTES = 4 * 1024 * 1024;
const TAIL_BYTES = 4 * 1024 * 1024;

function readSidecar(path: string): RepairSidecar | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<RepairSidecar>;
    if (raw.version !== 1 || typeof raw.sourceSize !== 'number' || typeof raw.sourceMtimeMs !== 'number') return null;
    if (!Array.isArray(raw.missingContentPages)) return null;
    return {
      version: 1,
      sourceSize: raw.sourceSize,
      sourceMtimeMs: raw.sourceMtimeMs,
      missingContentPages: raw.missingContentPages.filter(n => Number.isInteger(n) && n > 0),
      recoveredObjects: Number(raw.recoveredObjects ?? 0),
    };
  } catch {
    return null;
  }
}

export function looksLikePdfMissingTrailer(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 32) return true;
  if (latin1(bytes.subarray(0, 1024)).indexOf('%PDF-') === -1) return false;
  const tail = latin1(bytes.subarray(Math.max(0, bytes.byteLength - 16384)));
  return tail.indexOf('%%EOF') === -1 || tail.lastIndexOf('startxref') === -1;
}

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
  }
  return s;
}

/** Read only head + tail windows so multi-hundred-MB PDFs never require a full read to check trailer or /Info. */
function readHeadTail(sourcePath: string, fileSize: number): Uint8Array {
  const fd = openSync(sourcePath, 'r');
  try {
    const headLen = Math.min(HEAD_BYTES, fileSize);
    const head = new Uint8Array(headLen);
    readSync(fd, head, 0, headLen, 0);
    if (fileSize <= HEAD_BYTES + TAIL_BYTES) {
      if (fileSize <= HEAD_BYTES) return head;
      const rest = new Uint8Array(fileSize - headLen);
      readSync(fd, rest, 0, rest.byteLength, headLen);
      return concatBytes(head, rest);
    }
    const tail = new Uint8Array(TAIL_BYTES);
    readSync(fd, tail, 0, TAIL_BYTES, fileSize - TAIL_BYTES);
    return concatBytes(head, tail);
  } finally {
    closeSync(fd);
  }
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

export function preparePdfSource(input: {
  cacheDir: string;
  sourcePath: string;
  digest: string;
  paperId?: string | null;
  forceRepair?: boolean;
}): PreparedPdfSource {
  if (!/^[a-f0-9]{64}$/.test(input.digest)) throw new Error('PDF 指纹无效。');
  const st = statSync(input.sourcePath);
  if (!st.isFile()) throw new Error('PDF 文件不存在或已被移动。');
  if (st.size > 512 * 1024 * 1024) throw new Error('PDF 超过 512 MiB，暂不支持打开。');

  mkdirSync(input.cacheDir, { recursive: true });
  const repairedPath = join(input.cacheDir, `${input.digest}.pdf`);
  const sidecarPath = join(input.cacheDir, `${input.digest}.json`);
  const sidecar = readSidecar(sidecarPath);

  const sample = readHeadTail(input.sourcePath, st.size);
  const info = extractPdfInfoMetadata(sample);
  const needsRepair = input.forceRepair === true || looksLikePdfMissingTrailer(sample);

  if (
    !input.forceRepair
    && needsRepair
    && sidecar
    && sidecar.sourceSize === st.size
    && Math.abs(sidecar.sourceMtimeMs - st.mtimeMs) < 2
    && existsSync(repairedPath)
  ) {
    return {
      paperId: input.paperId ?? null,
      digest: input.digest,
      sourcePath: input.sourcePath,
      servedPath: repairedPath,
      repaired: true,
      missingContentPages: sidecar.missingContentPages,
      recoveredObjects: sidecar.recoveredObjects,
      size: st.size,
      info,
    };
  }

  if (!needsRepair) {
    return {
      paperId: input.paperId ?? null,
      digest: input.digest,
      sourcePath: input.sourcePath,
      servedPath: input.sourcePath,
      repaired: false,
      missingContentPages: [],
      recoveredObjects: 0,
      size: st.size,
      info,
    };
  }

  // Only materialise full bytes when xref reconstruction is actually required.
  const rawBuf = readFileSync(input.sourcePath);
  const bytes = new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength);
  const result = rebuildPdfXref(bytes, {
    inflate: (u8) => new Uint8Array(inflateSync(u8)),
  });
  if (!result) {
    if (input.forceRepair) throw new Error('PDF 交叉引用表损坏严重，自动急救未能重建结构。');
    return {
      paperId: input.paperId ?? null,
      digest: input.digest,
      sourcePath: input.sourcePath,
      servedPath: input.sourcePath,
      repaired: false,
      missingContentPages: [],
      recoveredObjects: 0,
      size: st.size,
      info,
    };
  }

  replaceFileAtomicallySync(repairedPath, result.bytes);
  const meta: RepairSidecar = {
    version: 1,
    sourceSize: st.size,
    sourceMtimeMs: st.mtimeMs,
    missingContentPages: result.missingContentPages ?? [],
    recoveredObjects: result.recoveredObjects,
  };
  replaceFileAtomicallySync(sidecarPath, JSON.stringify(meta));
  return {
    paperId: input.paperId ?? null,
    digest: input.digest,
    sourcePath: input.sourcePath,
    servedPath: repairedPath,
    repaired: true,
    missingContentPages: meta.missingContentPages,
    recoveredObjects: meta.recoveredObjects,
    size: st.size,
    info,
  };
}

export function peekPreparedCache(
  cacheDir: string,
  digest: string,
  sourceStat?: { size: number; mtimeMs: number },
): { servedPath: string; missingContentPages: number[]; repaired: boolean } | null {
  if (!/^[a-f0-9]{64}$/.test(digest)) return null;
  const repairedPath = join(cacheDir, `${digest}.pdf`);
  if (!existsSync(repairedPath)) return null;
  const sidecar = readSidecar(join(cacheDir, `${digest}.json`));
  if (!sidecar || !existsSync(repairedPath)) return null;
  if (sourceStat && (sidecar.sourceSize !== sourceStat.size || Math.abs(sidecar.sourceMtimeMs - sourceStat.mtimeMs) >= 2)) {
    return null;
  }
  return { servedPath: repairedPath, missingContentPages: sidecar.missingContentPages, repaired: true };
}
