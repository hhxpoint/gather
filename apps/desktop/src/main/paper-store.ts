import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { replaceFileAtomically, replaceFileAtomicallySync } from './atomic-write';
import type {
  AnnotationFile,
  PaperAnnotation,
  PaperReadingState,
  ReadingStateFile,
} from '../shared/paper';

/** Upper bound on PDF bytes handed to the renderer. 256 MiB covers scanned books. */
export const MAX_PAPER_BYTES = 256 * 1024 * 1024;
const STORE_VERSION = 1;
const MAX_ANNOTATIONS_PER_PAPER = 5000;
const MAX_TEXT_LENGTH = 20000;
const MAX_NOTE_LENGTH = 20000;

export function isPdfFile(name: string): boolean {
  return name.toLowerCase().endsWith('.pdf');
}

/** Strip a trailing .pdf extension for display purposes. */
export function paperDisplayName(name: string): string {
  return name.replace(/\.pdf$/i, '') || name;
}

/**
 * Read a PDF from disk, fingerprint it and return the bytes. Any read or size
 * failure throws a user-facing message suitable for IPC.
 */
export async function readPaperFile(path: string): Promise<{
  path: string;
  name: string;
  bytes: Uint8Array;
  digest: string;
  size: number;
}> {
  let info;
  try {
    info = await stat(path);
  } catch {
    throw new Error('PDF 文件不存在或无法访问。');
  }
  if (!info.isFile()) throw new Error('所选路径不是普通文件。');
  if (info.size > MAX_PAPER_BYTES) {
    throw new Error('PDF 超过 256 MiB，暂不支持打开。');
  }
  const buffer = await readFile(path);
  if (buffer.byteLength > MAX_PAPER_BYTES) {
    throw new Error('PDF 超过 256 MiB，暂不支持打开。');
  }
  const digest = createHash('sha256').update(buffer).digest('hex');
  // Copy into a fresh ArrayBuffer so the IPC copy is exactly file-sized.
  const bytes = new Uint8Array(buffer.byteLength);
  bytes.set(buffer);
  return { path, name: basename(path), bytes, digest, size: bytes.byteLength };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validDigest(value: unknown): string | null {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null;
}

function validColor(value: unknown): PaperAnnotation['color'] | null {
  return value === 'yellow' || value === 'green' || value === 'blue' || value === 'pink' || value === 'amber'
    ? value
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Fraction-space rect. Small overshoot is allowed because selections can extend past the page edge. */
function validRect(value: unknown): { x: number; y: number; w: number; h: number } | null {
  if (!isRecord(value)) return null;
  if (!finite(value.x) || !finite(value.y) || !finite(value.w) || !finite(value.h)) return null;
  if (value.w <= 0 || value.h <= 0) return null;
  if (value.x < -0.05 || value.y < -0.05) return null;
  if (value.x + value.w > 1.2 || value.y + value.h > 1.2) return null;
  return { x: value.x, y: value.y, w: value.w, h: value.h };
}

function parseAnnotation(value: unknown): PaperAnnotation | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || !value.id || value.id.length > 128) return null;
  if (!Number.isInteger(value.page) || (value.page as number) < 0) return null;
  if (value.kind !== 'highlight' && value.kind !== 'note') return null;
  if (!Array.isArray(value.rects) || value.rects.length === 0) return null;
  const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const raw of value.rects as unknown[]) {
    const rect = validRect(raw);
    if (!rect) return null;
    rects.push(rect);
  }
  const color = validColor(value.color);
  if (!color) return null;
  if (typeof value.text !== 'string' || value.text.length > MAX_TEXT_LENGTH) return null;
  if (typeof value.note !== 'string' || value.note.length > MAX_NOTE_LENGTH) return null;
  if (typeof value.createdAt !== 'string' || typeof value.updatedAt !== 'string') return null;
  return {
    id: value.id,
    page: value.page as number,
    kind: value.kind,
    color,
    rects,
    text: value.text,
    note: value.note,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
  };
}

function parseReadingState(value: unknown): PaperReadingState | null {
  if (!isRecord(value)) return null;
  if (!Number.isInteger(value.page) || (value.page as number) < 0) return null;
  if (!finite(value.offset) || value.offset < 0 || value.offset > 1) return null;
  if (!finite(value.zoom) || value.zoom < 0.25 || value.zoom > 6) return null;
  return { page: value.page as number, offset: value.offset, zoom: value.zoom };
}

export class AnnotationStore {
  constructor(private readonly filePath: string) {}

  private async load(): Promise<AnnotationFile> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as unknown;
      if (!isRecord(raw) || raw.version !== STORE_VERSION || !isRecord(raw.papers)) {
        return { version: STORE_VERSION, papers: {} };
      }
      const papers: AnnotationFile['papers'] = {};
      for (const [digest, list] of Object.entries(raw.papers)) {
        const key = validDigest(digest);
        if (!key || !Array.isArray(list)) continue;
        const annotations: PaperAnnotation[] = [];
        for (const item of list) {
          const parsed = parseAnnotation(item);
          if (parsed) annotations.push(parsed);
          if (annotations.length >= MAX_ANNOTATIONS_PER_PAPER) break;
        }
        if (annotations.length) papers[key] = annotations;
      }
      return { version: STORE_VERSION, papers };
    } catch {
      return { version: STORE_VERSION, papers: {} };
    }
  }

  async list(digest: string): Promise<PaperAnnotation[]> {
    const key = validDigest(digest);
    if (!key) throw new Error('论文指纹无效。');
    const file = await this.load();
    return file.papers[key] ?? [];
  }

  async save(digest: string, annotations: PaperAnnotation[]): Promise<void> {
    const key = validDigest(digest);
    if (!key) throw new Error('论文指纹无效。');
    if (annotations.length > MAX_ANNOTATIONS_PER_PAPER) {
      throw new Error('单篇论文的标注数量超过上限。');
    }
    const file = await this.load();
    const validated = annotations.map(item => {
      const parsed = parseAnnotation(item);
      if (!parsed) throw new Error('标注数据无效，已拒绝保存。');
      return parsed;
    });
    if (validated.length) file.papers[key] = validated;
    else delete file.papers[key];
    await replaceFileAtomically(this.filePath, `${JSON.stringify(file, null, 2)}\n`);
  }

  /** Remove every annotation of a paper. Used when the user clears all marks. */
  async clear(digest: string): Promise<void> {
    const key = validDigest(digest);
    if (!key) throw new Error('论文指纹无效。');
    const file = await this.load();
    delete file.papers[key];
    await replaceFileAtomically(this.filePath, `${JSON.stringify(file, null, 2)}\n`);
  }
}

export class ReadingStateStore {
  constructor(private readonly filePath: string) {}

  private async load(): Promise<ReadingStateFile> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as unknown;
      if (!isRecord(raw) || raw.version !== STORE_VERSION || !isRecord(raw.papers)) {
        return { version: STORE_VERSION, papers: {} };
      }
      const papers: ReadingStateFile['papers'] = {};
      for (const [digest, state] of Object.entries(raw.papers)) {
        const key = validDigest(digest);
        const parsed = parseReadingState(state);
        if (key && parsed) papers[key] = parsed;
      }
      return { version: STORE_VERSION, papers };
    } catch {
      return { version: STORE_VERSION, papers: {} };
    }
  }

  async read(digest: string): Promise<PaperReadingState | null> {
    const key = validDigest(digest);
    if (!key) return null;
    const file = await this.load();
    return file.papers[key] ?? null;
  }

  async write(digest: string, state: PaperReadingState): Promise<void> {
    const key = validDigest(digest);
    if (!key) throw new Error('论文指纹无效。');
    const parsed = parseReadingState(state);
    if (!parsed) throw new Error('阅读位置无效。');
    const file = await this.load();
    file.papers[key] = parsed;
    await replaceFileAtomically(this.filePath, `${JSON.stringify(file, null, 2)}\n`);
  }

  /** Best-effort flush used while the window is closing. */
  writeSync(digest: string, state: PaperReadingState): void {
    const key = validDigest(digest);
    if (!key) return;
    const parsed = parseReadingState(state);
    if (!parsed) return;
    let file: ReadingStateFile = { version: STORE_VERSION, papers: {} };
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
      if (isRecord(raw) && raw.version === STORE_VERSION && isRecord(raw.papers)) {
        const papers: ReadingStateFile['papers'] = {};
        for (const [d, s] of Object.entries(raw.papers)) {
          const k = validDigest(d);
          const p = parseReadingState(s);
          if (k && p) papers[k] = p;
        }
        file = { version: STORE_VERSION, papers };
      }
    } catch {
      // Missing or unreadable file: start fresh.
    }
    file.papers[key] = parsed;
    replaceFileAtomicallySync(this.filePath, `${JSON.stringify(file, null, 2)}\n`);
  }
}
