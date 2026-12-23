import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryError } from '@gather/core/library';
import {
  collectPdfFilesInDir,
  extractPdfPathsFromArgv,
  okEnvelope,
  reqId,
  safeExportFileName,
  toErrorEnvelope,
} from '../src/main/ipc-helpers';
import { peekPreparedCache, preparePdfSource } from '../src/main/pdf-prepare';

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'gather-ipc-test-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function minimalPdf(): Buffer {
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n',
    '4 0 obj\n<< /Length 24 >>\nstream\nBT (Hi) Tj ET\nendstream\nendobj\n',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += o;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 5\n0000000000 65535 f \n`;
  for (let i = 1; i < 5; i += 1) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('ipc error envelopes and validation', () => {
  it('passes through domain LibraryError code and current snapshot', async () => {
    const current = { noteVersion: 7, content: '最新' };
    const env = toErrorEnvelope(new LibraryError('VERSION_CONFLICT', '冲突', current));
    expect(env).toEqual({ ok: false, error: { code: 'VERSION_CONFLICT', message: '冲突', current } });
    const plain = await okEnvelope(() => { throw new Error('bad input'); });
    expect(plain).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'bad input' } });
    const ok = await okEnvelope(async () => 42);
    expect(ok).toEqual({ ok: true, data: 42 });
  });

  it('rejects path traversal and malformed IDs and names', () => {
    expect(() => reqId('../../etc/passwd')).toThrow();
    expect(() => reqId('a b')).toThrow();
    expect(reqId('paper-123_x')).toBe('paper-123_x');
    expect(safeExportFileName('Attention: Is / All * You? "Need"\n', '.bib')).toBe('Attention Is All You Need.bib');
    expect(safeExportFileName('   ', 'md')).toBe('Gather-notes.md');
    expect(safeExportFileName('t', '..pdf')).toBe('t.pdf');
  });
});

describe('argv PDF extraction and directory scanning', () => {
  it('skips flags, executable and dev script path, deduplicates real PDFs', () => {
    const dir = tempDir();
    const pdf = join(dir, 'paper.pdf');
    writeFileSync(pdf, minimalPdf());
    const dev = extractPdfPathsFromArgv(
      ['/app/electron', join(dir, 'out/main/index.js'), '--no-sandbox', pdf, pdf],
      dir,
      false,
    );
    expect(dev).toEqual([pdf]);

    const prod = extractPdfPathsFromArgv(['C:\\Gather\\Gather.exe', pdf, '--flag', 'missing.pdf'], dir, true);
    expect(prod).toEqual([pdf]);
  });

  it('walks subdirectories deterministically while skipping symlinks and hidden entries', () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'sub/deep'), { recursive: true });
    mkdirSync(join(dir, '.hidden'), { recursive: true });
    writeFileSync(join(dir, 'b.pdf'), minimalPdf());
    writeFileSync(join(dir, 'a.PDF'), minimalPdf());
    writeFileSync(join(dir, 'sub/c.pdf'), minimalPdf());
    writeFileSync(join(dir, 'sub/deep/d.pdf'), minimalPdf());
    writeFileSync(join(dir, '.hidden/secret.pdf'), minimalPdf());
    writeFileSync(join(dir, 'notes.txt'), 'hi');
    let hasSymlink = true;
    try {
      symlinkSync(join(dir, 'sub'), join(dir, 'linked'), 'dir');
    } catch {
      hasSymlink = false; // Windows without Developer Mode cannot create symlinks unelevated
    }

    const found = collectPdfFilesInDir(dir);
    const rel = found.map(p => p.slice(dir.length + 1).replaceAll('\\', '/')).sort();
    expect(rel).toEqual(['a.PDF', 'b.pdf', 'sub/c.pdf', 'sub/deep/d.pdf']);
    expect(hasSymlink || rel.length === 4).toBe(true);
    expect(found.some(p => p.includes('.hidden') || p.includes('linked'))).toBe(false);
    expect(collectPdfFilesInDir(dir, 0)).toHaveLength(2);
    expect(collectPdfFilesInDir(dir, 6, 1)).toHaveLength(1);
  });
});

describe('repaired cache source-stat binding', () => {
  it('never serves a stale repaired copy after the source file changed', () => {
    const dir = tempDir();
    const src = join(dir, 'fragile.pdf');
    const cache = join(dir, 'cache');
    const full = minimalPdf();
    writeFileSync(src, full.subarray(0, full.length - 40));
    const digest = createHash('sha256').update(full).digest('hex');
    const first = preparePdfSource({ cacheDir: cache, sourcePath: src, digest });
    expect(first.repaired).toBe(true);

    const okHit = peekPreparedCache(cache, digest);
    expect(okHit).not.toBeNull();

    const longerBytes = Buffer.concat([full.subarray(0, full.length - 20), Buffer.from('extra-tail-bytes')]);
    writeFileSync(src, longerBytes);
    expect(peekPreparedCache(cache, digest, { size: longerBytes.byteLength, mtimeMs: Date.now() + 10000 })).toBeNull();
  });
});
