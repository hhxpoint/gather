import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryError, LibraryStore } from '@gather/core/library';
import { buildPaperDeepLink, isGatherDeepLink, parseGatherDeepLink } from '../src/shared/deep-link';
import { safeExternalUrl } from '../src/shared/external-links';
import {
  isEditableTarget,
  isImeComposing,
  SHORTCUT_DEFS,
  ShortcutRegistry,
  shouldIgnoreEnterAfterComposition,
} from '../src/shared/shortcuts';
import { contentRangeHeader, parseByteRange } from '../src/main/pdf-range';
import { extractPdfInfoMetadata } from '../src/main/pdf-info';
import { peekPreparedCache, preparePdfSource } from '../src/main/pdf-prepare';
import {
  buildNoteCitationMarkdown,
  noteAbsPath,
  readPaperNote,
  writePaperNote,
} from '../src/main/note-files';
import { loadBootstrapConfig, saveBootstrapConfig } from '../src/main/bootstrap-settings';

const dirs: string[] = [];
const stores: LibraryStore[] = [];

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'gather-03-test-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const s of stores.splice(0)) {
    try { s.close(); } catch { /* ignore */ }
  }
  for (const d of dirs.splice(0)) {
    try { rmSync(d, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function makeMinimalPdf(extraInfo = ''): Buffer {
  const objs: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n',
    '4 0 obj\n<< /Length 35 >>\nstream\nBT /F1 12 Tf (Hello PDF) Tj ET\nendstream\nendobj\n',
    `5 0 obj\n<< /Producer (Gather Test) ${extraInfo} >>\nendobj\n`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += o;
  }
  const xrefPos = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('deep links and external URL boundary', () => {
  it('round-trips paper deep links with 1-based page and annotation id', () => {
    const url = buildPaperDeepLink({ paperId: 'abc-123', pageIndex: 4, annotationId: 'ann-9' });
    expect(url).toBe('https://gather.internal/paper/abc-123?page=5&ann=ann-9');
    expect(parseGatherDeepLink(url)).toEqual({ paperId: 'abc-123', pageIndex: 4, annotationId: 'ann-9' });
    expect(parseGatherDeepLink('https://gather.internal/paper/abc-123')).toEqual({ paperId: 'abc-123', pageIndex: null, annotationId: null });
    expect(isGatherDeepLink(url)).toBe(true);
  });

  it('rejects spoofed hosts, credentials, ports and bad pages', () => {
    expect(parseGatherDeepLink('https://gather.internal.evil.com/paper/abc')).toBeNull();
    expect(parseGatherDeepLink('http://gather.internal/paper/abc')).toBeNull();
    expect(parseGatherDeepLink('https://user:pass@gather.internal/paper/abc')).toBeNull();
    expect(parseGatherDeepLink('https://gather.internal:8443/paper/abc')).toBeNull();
    expect(parseGatherDeepLink('https://gather.internal/paper/')).toBeNull();
    expect(parseGatherDeepLink('https://gather.internal/other/abc')).toBeNull();
    expect(parseGatherDeepLink('https://gather.internal/paper/abc?page=0')).toEqual({ paperId: 'abc', pageIndex: null, annotationId: null });
    expect(() => safeExternalUrl('https://gather.internal/paper/abc')).toThrow(/只能在 Gather 内打开/);
    expect(safeExternalUrl('https://doi.org/10.1038/nature14539')).toContain('doi.org');
  });
});

describe('shortcut registry & IME guards', () => {
  const inputTarget = { tagName: 'INPUT', type: 'text' };
  const cmTarget = { tagName: 'DIV', isContentEditable: true, closest: () => ({}) };

  it('ships a conflict-free default table with no Ctrl+Space', () => {
    const reg = new ShortcutRegistry(SHORTCUT_DEFS);
    expect(reg.defs.length).toBe(SHORTCUT_DEFS.length);
    expect(() => new ShortcutRegistry([
      { id: 'a', combo: 'Mod+Space', scope: 'global', group: 'x', description: '' },
    ])).toThrow(/输入法/);
    expect(() => new ShortcutRegistry([
      { id: 'a', combo: 'Mod+K', scope: 'global', group: 'x', description: '' },
      { id: 'b', combo: 'Ctrl+K', scope: 'global', group: 'x', description: '' },
    ])).toThrow(/冲突/);
  });

  it('ignores composing events and keyCode 229 and Enter within 10ms after compositionend', () => {
    const reg = new ShortcutRegistry();
    expect(isImeComposing({ isComposing: true, key: 't' })).toBe(true);
    expect(isImeComposing({ keyCode: 229, key: 't' })).toBe(true);
    expect(isImeComposing({ key: 'Process' })).toBe(true);
    expect(reg.resolve({ key: 't', isComposing: true }, ['reader'])).toBeNull();
    expect(reg.resolve({ key: '1', altKey: true, keyCode: 229 }, ['reader'])).toBeNull();
    expect(reg.resolve({ key: 't' }, ['reader'])?.id).toBe('reader.translate');
    expect(shouldIgnoreEnterAfterComposition('Enter', 1005, 1000)).toBe(true);
    expect(shouldIgnoreEnterAfterComposition('Enter', 1011, 1000)).toBe(false);
    expect(shouldIgnoreEnterAfterComposition('a', 1002, 1000)).toBe(false);
  });

  it('guards editable targets and scope priority', () => {
    const reg = new ShortcutRegistry();
    expect(isEditableTarget(inputTarget)).toBe(true);
    expect(isEditableTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isEditableTarget(cmTarget)).toBe(true);
    expect(reg.resolve({ key: 't', target: inputTarget }, ['reader'])).toBeNull();
    expect(reg.resolve({ key: 'f', ctrlKey: true, target: inputTarget }, ['reader'])?.id).toBe('reader.find');
    expect(reg.resolve({ key: 'f', ctrlKey: true }, ['library'])?.id).toBe('library.findLocal');
    expect(reg.resolve({ key: 'f', ctrlKey: true }, ['reader', 'library'])?.id).toBe('reader.find');
    expect(reg.resolve({ key: 'n', ctrlKey: true }, ['reader'])).toBeNull();
    expect(reg.resolve({ key: 'n', ctrlKey: true }, ['reader', 'global'], { fromMenu: true })?.id).toBe('window.new');
    expect(reg.resolve({ key: 'Escape', target: cmTarget }, ['overlay'])?.id).toBe('overlay.escape');
  });
});

describe('HTTP byte ranges for gather-pdf protocol', () => {
  it('computes full, partial, open-ended and suffix ranges and rejects invalid ones', () => {
    expect(parseByteRange(null, 1000)).toBeNull();
    expect(parseByteRange('', 1000)).toBeNull();
    expect(parseByteRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseByteRange('bytes=900-', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseByteRange('bytes=-50', 1000)).toEqual({ start: 950, end: 999 });
    expect(parseByteRange('bytes=-5000', 1000)).toEqual({ start: 0, end: 999 });
    expect(parseByteRange('bytes=0-5000', 1000)).toEqual({ start: 0, end: 999 });
    expect(parseByteRange('bytes=1000-', 1000)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=50-10', 1000)).toBe('unsatisfiable');
    expect(parseByteRange('bytes=-0', 1000)).toBe('unsatisfiable');
    expect(parseByteRange('items=0-5', 1000)).toBe('unsatisfiable');
    expect(contentRangeHeader(0, 99, 1000)).toBe('bytes 0-99/1000');
  });
});

describe('PDF /Info + XMP fallback metadata', () => {
  it('decodes literal strings, octal escapes, UTF-16BE hex strings and XMP DOI/arXiv', () => {
    const titleHex = `<FEFF${Buffer.from('深度学习综述', 'utf16le').swap16().toString('hex').toUpperCase()}>`;
    const pdf = makeMinimalPdf(`/Title ${titleHex} /Author (Zhang San; Li Si)`);
    const info = extractPdfInfoMetadata(new Uint8Array(pdf));
    expect(info.title).toBe('深度学习综述');
    expect(info.authors).toEqual(['Zhang San', 'Li Si']);

    const xmpPdf = makeMinimalPdf('/Title (Attention Is All You Need \\(draft\\)) /Author (Ashish Vaswani)');
    const withXmp = Buffer.concat([
      xmpPdf,
      Buffer.from('<?xpacket begin="﻿"?><x:xmpmeta><rdf:RDF><prism:doi>10.5555/Attention.123</prism:doi><prism:arxivId>1706.03762v7</prism:arxivId></rdf:RDF></x:xmpmeta><?xpacket end="w"?>', 'utf8'),
    ]);
    const info2 = extractPdfInfoMetadata(new Uint8Array(withXmp));
    expect(info2.title).toBe('Attention Is All You Need (draft)');
    expect(info2.authors).toEqual(['Ashish Vaswani']);
    expect(info2.doi).toBe('10.5555/attention.123');
    expect(info2.arxivId).toBe('1706.03762');
  });
});

describe('PDF xref repair preparation cache', () => {
  it('serves originals when intact, repairs truncated PDFs non-destructively and caches result', () => {
    const dir = tempDir();
    const cacheDir = join(dir, 'repaired-cache');
    const srcPath = join(dir, 'paper.pdf');
    const full = makeMinimalPdf('/Title (Repair Me)');
    writeFileSync(srcPath, full);
    const digest = createHash('sha256').update(full).digest('hex');

    const ok = preparePdfSource({ cacheDir, sourcePath: srcPath, digest });
    expect(ok.repaired).toBe(false);
    expect(ok.servedPath).toBe(srcPath);
    expect(ok.info.title).toBe('Repair Me');

    const truncated = full.subarray(0, full.length - 60);
    writeFileSync(srcPath, truncated);
    const before = readFileSync(srcPath);
    const repaired = preparePdfSource({ cacheDir, sourcePath: srcPath, digest, forceRepair: false });
    expect(repaired.repaired).toBe(true);
    expect(repaired.servedPath).not.toBe(srcPath);
    expect(existsSync(repaired.servedPath)).toBe(true);
    expect(Buffer.compare(readFileSync(srcPath), before)).toBe(0);
    expect(repaired.servedPath && readFileSync(repaired.servedPath).subarray(0, 5).toString('latin1')).toBe('%PDF-');

    const cached = preparePdfSource({ cacheDir, sourcePath: srcPath, digest, forceRepair: false });
    expect(cached.repaired).toBe(true);
    expect(peekPreparedCache(cacheDir, digest)).not.toBeNull();
  });
});

describe('Markdown notes with optimistic locking and FTS sync', () => {
  it('saves atomically, rejects stale writes, syncs external edits to FTS and blocks traversal', () => {
    const root = tempDir();
    const store = new LibraryStore({ libraryRoot: root });
    stores.push(store);
    const paper = store.createPaper({ title: 'Deep Learning', authors: ['Yann LeCun'] });

    const first = readPaperNote(store, root, paper.id);
    expect(first.content).toBe('');
    expect(first.noteVersion).toBe(paper.noteVersion);

    const saved = writePaperNote(store, root, paper.id, { content: '# 精读笔记\n\n注意力机制很关键。', expectedNoteVersion: first.noteVersion });
    expect(saved.noteVersion).toBe(first.noteVersion + 1);
    expect(existsSync(noteAbsPath(root, paper.id))).toBe(true);

    expect(() => writePaperNote(store, root, paper.id, { content: '过期窗口覆盖', expectedNoteVersion: first.noteVersion }))
      .toThrowError(LibraryError);
    try {
      writePaperNote(store, root, paper.id, { content: 'x', expectedNoteVersion: first.noteVersion });
    } catch (e) {
      expect((e as LibraryError).code).toBe('VERSION_CONFLICT');
      expect(((e as LibraryError).current as { content: string }).content).toContain('注意力机制');
    }

    writeFileSync(noteAbsPath(root, paper.id), 'Obsidian 外部补充：梯度消失与残差连接\n', 'utf8');
    const external = readPaperNote(store, root, paper.id);
    expect(external.content).toContain('残差连接');
    expect(external.noteVersion).toBe(saved.noteVersion + 1);
    expect(store.searchPapers({ query: '残差连接', scope: 'notes' }).total).toBe(1);

    expect(() => noteAbsPath(root, '../../evil')).toThrow(/无效/);

    const link = buildPaperDeepLink({ paperId: paper.id, pageIndex: 2, annotationId: 'a1' });
    const md = buildNoteCitationMarkdown({ paperTitle: 'Deep Learning', deepLink: link, pageIndex: 2, quote: 'Attention maps', comment: '重点' });
    expect(md).toContain('P.3');
    expect(md).toContain(`](${link})`);
    expect(md).toContain('> Attention maps');
  });

  it('detects rapid external edits within the 2ms mtime window and keeps version and search in sync', () => {
    const root = tempDir();
    const store = new LibraryStore({ libraryRoot: root });
    stores.push(store);
    const paper = store.createPaper({ title: 'Rapid External Note', authors: ['Tester'] });
    const notePath = noteAbsPath(root, paper.id);

    const saved = writePaperNote(store, root, paper.id, { content: '# 初稿\n\n注意力机制很关键。' });

    writeFileSync(notePath, '外部快速补充：稀疏路由与残差连接\n', 'utf8');
    utimesSync(notePath, new Date(saved.mtimeMs), new Date(saved.mtimeMs));
    expect(Math.abs(statSync(notePath).mtimeMs - saved.mtimeMs)).toBeLessThan(2);

    const external = readPaperNote(store, root, paper.id);
    expect(external.content).toContain('稀疏路由');
    expect(external.noteVersion).toBe(saved.noteVersion + 1);
    expect(store.searchPapers({ query: '稀疏路由', scope: 'notes' }).total).toBe(1);

    writeFileSync(notePath, '第二次快速修改：混合精度训练技巧\n', 'utf8');
    utimesSync(notePath, new Date(external.mtimeMs + 1), new Date(external.mtimeMs + 1));
    expect(Math.abs(statSync(notePath).mtimeMs - external.mtimeMs)).toBeLessThan(2);

    const second = readPaperNote(store, root, paper.id);
    expect(second.noteVersion).toBe(external.noteVersion + 1);
    expect(store.searchPapers({ query: '混合精度训练技巧', scope: 'notes' }).total).toBe(1);
    expect(store.searchPapers({ query: '稀疏路由', scope: 'notes' }).total).toBe(0);

    const unchanged = readPaperNote(store, root, paper.id);
    expect(unchanged.noteVersion).toBe(second.noteVersion);
  });

  it('blocks stale writes when an external disk edit lands before save, then allows explicit override', () => {
    const root = tempDir();
    const store = new LibraryStore({ libraryRoot: root });
    stores.push(store);
    const paper = store.createPaper({ title: 'Optimistic Lock Race', authors: ['Tester'] });
    const notePath = noteAbsPath(root, paper.id);

    const first = readPaperNote(store, root, paper.id);
    const saved = writePaperNote(store, root, paper.id, { content: '窗口里的原稿。', expectedNoteVersion: first.noteVersion });

    writeFileSync(notePath, 'Obsidian 抢先写入的防覆盖标记句\n', 'utf8');
    utimesSync(notePath, new Date(saved.mtimeMs), new Date(saved.mtimeMs));
    expect(Math.abs(statSync(notePath).mtimeMs - saved.mtimeMs)).toBeLessThan(2);

    let caught: unknown;
    try {
      writePaperNote(store, root, paper.id, { content: '窗口迟到的自动保存', expectedNoteVersion: saved.noteVersion });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LibraryError);
    expect((caught as LibraryError).code).toBe('VERSION_CONFLICT');
    const current = (caught as LibraryError).current as { content: string; noteVersion: number };
    expect(current.content).toContain('防覆盖标记句');
    expect(current.noteVersion).toBe(saved.noteVersion + 1);
    expect(readFileSync(notePath, 'utf8')).toContain('防覆盖标记句');
    expect(store.searchPapers({ query: '防覆盖标记句', scope: 'notes' }).total).toBe(1);

    const kept = writePaperNote(store, root, paper.id, { content: '用户确认保留我的版本。', expectedNoteVersion: current.noteVersion });
    expect(kept.noteVersion).toBe(current.noteVersion + 1);
    expect(readFileSync(notePath, 'utf8')).toBe('用户确认保留我的版本。');
  });
});

describe('bootstrap app-settings persistence', () => {
  it('persists library root override and session tabs, tolerates corrupt JSON', () => {
    const dir = tempDir();
    expect(loadBootstrapConfig(dir).libraryRootOverride).toBeNull();
    saveBootstrapConfig(dir, {
      version: 1,
      libraryRootOverride: join(dir, 'lib'),
      allowCloudLibrary: false,
      importMode: 'linked',
      sessionTabs: {
        tabs: [{ id: 't0', kind: 'library' }, { id: 't1', kind: 'paper', paperId: 'p1' }],
        activeIndex: 5,
        updatedAt: '2026-12-23T00:00:00.000Z',
      },
    });
    const loaded = loadBootstrapConfig(dir);
    expect(loaded.libraryRootOverride).toBe(join(dir, 'lib'));
    expect(loaded.importMode).toBe('linked');
    expect(loaded.sessionTabs?.activeIndex).toBe(1);
    writeFileSync(join(dir, 'app-settings.json'), '{broken');
    expect(loadBootstrapConfig(dir).importMode).toBe('managed');
  });
});
