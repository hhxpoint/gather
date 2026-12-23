import { deflateSync, inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rebuildPdfXref } from '../src/pdf-repair';

const inflate = (u8: Uint8Array): Uint8Array => new Uint8Array(inflateSync(u8));

function latin1(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i += 1) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function toLatin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 0x8000)));
  }
  return s;
}

class PdfWriter {
  private chunks: Uint8Array[] = [];
  offset = 0;
  readonly offsets = new Map<number, number>();

  raw(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.offset += bytes.length;
  }

  text(s: string): void {
    this.raw(latin1(s));
  }

  obj(num: number, body: string): void {
    this.offsets.set(num, this.offset);
    this.text(`${num} 0 obj\n${body}\nendobj\n`);
  }

  stream(num: number, dictExtra: string, data: Uint8Array | string, dictOpen = true): void {
    this.offsets.set(num, this.offset);
    const bytes = typeof data === 'string' ? latin1(data) : data;
    this.text(`${num} 0 obj\n${dictOpen ? '<< ' : ''}${dictExtra}${dictOpen ? ' >>' : ''}\nstream\n`);
    this.raw(bytes);
    this.text('\nendstream\nendobj\n');
  }

  concat(): Uint8Array {
    const out = new Uint8Array(this.offset);
    let pos = 0;
    for (const c of this.chunks) {
      out.set(c, pos);
      pos += c.length;
    }
    return out;
  }

  finishWithXref(rootNum: number, corrupt = false): Uint8Array {
    const xrefPos = this.offset;
    if (corrupt) {
      this.text('xref\n0 1\n0000000000 65535 f\r\n');
    } else {
      const maxNum = Math.max(...this.offsets.keys());
      let body = `xref\n0 ${maxNum + 1}\n0000000000 65535 f\r\n`;
      for (let n = 1; n <= maxNum; n += 1) {
        const off = this.offsets.get(n);
        body += off !== undefined ? `${String(off).padStart(10, '0')} 00000 n\r\n` : '0000000000 00000 f\r\n';
      }
      this.text(body);
    }
    this.text(`trailer\n<< /Size 200 /Root ${rootNum} 0 R >>\nstartxref\n${corrupt ? '9999999' : xrefPos}\n%%EOF\n`);
    return this.concat();
  }
}

function buildObjStmPdf(truncateAfterObj: number): { bytes: Uint8Array; cutLength: number } {
  const w = new PdfWriter();
  w.text('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n');

  const innerBodies = new Map<number, string>([
    [101, '<< /Type /Catalog /Pages 102 0 R >>'],
    [102, '<< /Type /Pages /Kids [103 0 R 104 0 R 105 0 R 106 0 R] /Count 4 >>'],
    [103, '<< /Type /Page /Parent 102 0 R /MediaBox [0 0 612 792] /Contents 201 0 R /Resources << /Font << /F1 303 0 R >> >> /Annots [401 0 R 499 0 R] >>'],
    [104, '<< /Type /Page /Parent 102 0 R /MediaBox [0 0 612 792] /Contents [202 0 R 998 0 R] /Resources << /Font << /F1 303 0 R >> /XObject << /Fm1 203 0 R /Bad 888 0 R >> /ExtGState << /GS1 302 0 R /BadGS 999 0 R >> >> >>'],
    [105, '<< /Type /Page /Parent 102 0 R /MediaBox [0 0 612 792] /Contents 297 0 R >>'],
    [106, '<< /Type /Page /Parent 102 0 R /MediaBox [0 0 612 792] >>'],
  ]);
  const ids = [...innerBodies.keys()];
  let bodyCursor = 0;
  const finalHeader: string[] = [];
  const bodyChunks: string[] = [];
  for (const id of ids) {
    finalHeader.push(`${id} ${bodyCursor}`);
    const b = innerBodies.get(id)!;
    bodyChunks.push(b);
    bodyCursor += b.length + 1;
  }
  const exactHeader = finalHeader.join(' ') + ' ';
  const bodiesJoined = bodyChunks.join(' ') + ' ';
  expect(bodiesJoined.length).toBe(bodyCursor);
  const packed = deflateSync(latin1(exactHeader + bodiesJoined));
  w.stream(100, `/Type /ObjStm /N ${ids.length} /First ${exactHeader.length} /Filter /FlateDecode /Length ${packed.length}`, packed);

  const p1Text = 'BT /F1 12 Tf 72 720 Td (Page One Alive) Tj ET';
  w.stream(201, `/Length ${latin1(p1Text).length}`, p1Text);
  const p2Text = 'BT /F1 12 Tf 72 700 Td (Page Two Alive) Tj ET /GS1 gs /BadGS gs q 100 0 0 100 50 560 cm /Fm1 Do Q q 10 0 0 10 0 0 cm /Bad Do Q';
  w.stream(202, `/Length ${latin1(p2Text).length}`, p2Text);
  w.obj(303, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  w.obj(401, '<< /Type /Annot /Subtype /Text /Rect [10 10 20 20] /Contents (Keep me) >>');

  const formBody = '/InnerMissing Do /InnerGS gs';
  w.stream(203, `/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /XObject << /InnerMissing 777 0 R >> /ExtGState << /InnerGS 888 0 R >> >> /Length ${latin1(formBody).length}`, formBody);
  w.stream(302, '/Length 5', '12345');

  const cutBytes = w.concat().length;
  w.obj(truncateAfterObj + 1000, '<< /Note (this tail is beyond the physical cut) >>');
  const full = w.finishWithXref(101);
  return { bytes: full, cutLength: cutBytes };
}

async function loadPdfjs() {
  const spec = 'pdfjs-dist/legacy/build/pdf.mjs';
  return (await import(spec)) as any;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rebuildPdfXref', () => {
  it('returns null for non-PDF inputs and never mutates input bytes', () => {
    expect(rebuildPdfXref(new Uint8Array(32))).toBeNull();
    expect(rebuildPdfXref(latin1('plain text, definitely not a portable document format at all'.repeat(4)))).toBeNull();
  });

  it('recovers truncated ObjStm PDFs, reports missing content pages and opens cleanly in pdf.js', async () => {
    const { bytes, cutLength } = buildObjStmPdf(401);
    const truncated = new Uint8Array(bytes.subarray(0, cutLength));
    const snapshot = new Uint8Array(truncated);
    const pdfjs = await loadPdfjs();

    const rawTask = pdfjs.getDocument({ data: new Uint8Array(truncated), isEvalSupported: false });
    await expect(rawTask.promise).rejects.toBeTruthy();
    await rawTask.destroy().catch(() => undefined);

    const fixed = rebuildPdfXref(truncated, { inflate });
    expect(fixed).not.toBeNull();
    expect(truncated).toEqual(snapshot);
    expect(fixed!.rootObject).toBe(101);
    expect(fixed!.missingContentPages).toEqual([3, 4]);
    expect(fixed!.recoveredObjects).toBeGreaterThanOrEqual(6);

    const outText = toLatin1(fixed!.bytes);
    const sxMatch = /startxref\s+(\d+)\s*%%EOF\s*$/.exec(outText);
    expect(sxMatch).not.toBeNull();
    const xrefPos = Number(sxMatch![1]);
    expect(outText.slice(xrefPos, xrefPos + 5)).toBe('xref\n');
    const afterHeader = xrefPos + 5;
    const subMatch = /^(\d+)\s+(\d+)\n/.exec(outText.slice(afterHeader, afterHeader + 32));
    expect(subMatch).not.toBeNull();
    const startNum = Number(subMatch![1]);
    const count = Number(subMatch![2]);
    expect(startNum).toBe(0);
    const entriesStart = afterHeader + subMatch![0].length;

    const xrefOffsets = new Map<number, number>();
    for (let n = 0; n < count; n += 1) {
      const entry = outText.slice(entriesStart + n * 20, entriesStart + (n + 1) * 20);
      expect(entry).toMatch(/^\d{10} \d{5} [nf]\r\n$/);
      if (entry.endsWith('n\r\n')) {
        const m = /^(\d{10}) (\d{5}) n/.exec(entry)!;
        const objNum = n;
        const off = Number(m[1]);
        xrefOffsets.set(objNum, off);
        expect(outText.slice(off, off + 32)).toMatch(new RegExp(`^${objNum} ${Number(m[2])} obj\\b`));
      }
    }
    expect(xrefOffsets.get(101)).toBeDefined();
    expect(xrefOffsets.get(106)).toBeDefined();
    expect(xrefOffsets.get(401)).toBeDefined();

    const warnings: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => { warnings.push(args.map(String).join(' ')); });
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { warnings.push(args.map(String).join(' ')); });

    const task = pdfjs.getDocument({ data: new Uint8Array(fixed!.bytes), isEvalSupported: false, useSystemFonts: true, disableFontFace: true });
    const doc = await task.promise;
    try {
      expect(doc.numPages).toBe(4);
      const p1 = await doc.getPage(1);
      const tc1 = await p1.getTextContent();
      expect(tc1.items.map((it: any) => it.str ?? '').join(' ')).toContain('Page One Alive');
      const annots = await p1.getAnnotations();
      expect(annots).toHaveLength(1);
      expect(JSON.stringify(annots[0])).toContain('Keep me');

      const p2 = await doc.getPage(2);
      const tc2 = await p2.getTextContent();
      expect(tc2.items.map((it: any) => it.str ?? '').join(' ')).toContain('Page Two Alive');

      for (let p = 1; p <= 4; p += 1) {
        const page = await doc.getPage(p);
        await page.getTextContent();
        await page.getOperatorList();
      }
      expect(warnings.filter(w => w.includes('FormatError'))).toEqual([]);
    } finally {
      await task.destroy();
      warnSpy.mockRestore();
      errSpy.mockRestore();
    }
  }, 30000);

  it('recovers broken classic xref tables without needing inflate for uncompressed PDFs', async () => {
    const w = new PdfWriter();
    w.text('%PDF-1.4\n');
    w.obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    w.obj(2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>');
    w.obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 5 0 R /Resources << /Font << /F1 6 0 R >> >> >>');
    w.obj(4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>');
    w.obj(6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    const c1 = 'BT /F1 12 Tf 72 720 Td (Alpha page text) Tj ET';
    w.stream(5, `/Length ${c1.length}`, c1);
    const corrupt = w.finishWithXref(1, true);

    const fixed = rebuildPdfXref(new Uint8Array(corrupt));
    expect(fixed).not.toBeNull();
    expect(fixed!.missingContentPages).toEqual([2]);

    const pdfjs = await loadPdfjs();
    const task = pdfjs.getDocument({ data: new Uint8Array(fixed!.bytes), isEvalSupported: false, useSystemFonts: true, disableFontFace: true });
    const doc = await task.promise;
    try {
      expect(doc.numPages).toBe(2);
      const p1 = await doc.getPage(1);
      const tc = await p1.getTextContent();
      expect(tc.items.map((it: any) => it.str ?? '').join(' ')).toContain('Alpha page text');
    } finally {
      await task.destroy();
    }
  }, 30000);
});
