import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  LEGACY_MIGRATION_SETTING_KEY,
  LibraryError,
  LibraryStore,
  migrateLegacyJsonStores,
  resolveManagedFile,
} from '../src/library';

const roots: string[] = [];
const stores: LibraryStore[] = [];

function makeTempDir(prefix = 'gather-lib-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function openStore(libraryRoot: string, opts: ConstructorParameters<typeof LibraryStore>[0] extends infer O ? Partial<O> : never = {}): LibraryStore {
  const s = new LibraryStore({ libraryRoot, ...opts });
  stores.push(s);
  return s;
}

afterEach(() => {
  while (stores.length > 0) {
    try { stores.pop()!.close(); } catch { /* ignore */ }
  }
  while (roots.length > 0) {
    const dir = roots.pop()!;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function pdfBytes(tag: string): Uint8Array {
  return new TextEncoder().encode(`%PDF-1.4\n% binary marker ${tag}\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< >>\n%%EOF\n`);
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function expectCode(fn: () => unknown, code: string): unknown {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(LibraryError);
    expect((err as LibraryError).code).toBe(code);
    return (err as LibraryError).current;
  }
  throw new Error(`Expected LibraryError(${code}) to be thrown`);
}

const rect = [{ x: 0.1, y: 0.2, w: 0.3, h: 0.04 }];

describe('LibraryStore core CRUD, versioning & concurrency', () => {
  it('enforces optimistic version conflicts with `current` payload and keeps undo versions monotonic', async () => {
    const root = makeTempDir();
    const store = openStore(root);

    const created = await store.importPdf({ bytes: pdfBytes('crud-1'), fileName: 'Attention Is All You Need.pdf' });
    expect(created.paper.title).toBe('Attention Is All You Need');
    expect(created.paper.version).toBe(1);

    const updated = store.updatePaper(created.paper.id, { title: 'Manual Title', authors: ['Ashish Vaswani'], expectedVersion: 1 });
    expect(updated.version).toBe(2);
    expect(updated.metadataManual).toBe(true);

    const conflictCurrent = expectCode(
      () => store.updatePaper(created.paper.id, { title: 'Stale Overwrite', expectedVersion: 1 }),
      'VERSION_CONFLICT',
    ) as { version: number };
    expect(conflictCurrent.version).toBe(2);

    const v2 = store.getPaper(created.paper.id)!;
    store.undoLastBatch();
    const afterUndo = store.getPaper(created.paper.id)!;
    expect(afterUndo.title).toBe('Attention Is All You Need');
    expect(afterUndo.version).toBeGreaterThan(v2.version);
  });

  it('keeps tags/collections/starred incremental without bumping papers.version or losing concurrent additions', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const { paper } = await store.importPdf({ bytes: pdfBytes('inc'), fileName: 'paper.pdf', tags: ['alpha'] });
    const v0 = store.getPaper(paper.id)!.version;

    store.addTagsToPapers([paper.id], ['beta', 'gamma']);
    store.updatePaper(paper.id, { starred: true });
    expect(store.getPaper(paper.id)!.version).toBe(v0);
    expect(store.getPaperListItem(paper.id)!.tags.map(t => t.name).sort()).toEqual(['alpha', 'beta', 'gamma']);

    const otherHandle = openStore(root);
    otherHandle.addTagsToPapers([paper.id], ['delta']);
    store.addTagsToPapers([paper.id], ['epsilon']);

    const tagsAfter = store.getPaperListItem(paper.id)!.tags.map(t => t.name).sort();
    expect(tagsAfter).toEqual(['alpha', 'beta', 'delta', 'epsilon', 'gamma']);

    const tagDelta = store.listTags().find(t => t.name === 'delta')!;
    store.removeTagsFromPapers([paper.id], [tagDelta.id]);
    expect(store.getPaperListItem(paper.id)!.tags.map(t => t.name).sort()).toEqual(['alpha', 'beta', 'epsilon', 'gamma']);
    store.undoLastBatch();
    expect(store.getPaperListItem(paper.id)!.tags.map(t => t.name).sort()).toContain('delta');
  });

  it('supports two LibraryStore handles writing concurrently in WAL mode without data loss', async () => {
    const root = makeTempDir();
    const s1 = openStore(root);
    const { paper } = await s1.importPdf({ bytes: pdfBytes('wal'), fileName: 'wal.pdf' });
    const s2 = openStore(root);

    const events1: string[] = [];
    const events2: string[] = [];
    s1.onChange(ev => events1.push(ev.reason));
    s2.onChange(ev => events2.push(ev.reason));

    s1.addTagsToPapers([paper.id], ['from-w1']);
    s2.addTagsToPapers([paper.id], ['from-w2']);
    s1.createAnnotation(paper.id, { pageIndex: 0, kind: 'highlight', color: 'yellow', rects: rect, text: 'from s1' });
    s2.createAnnotation(paper.id, { pageIndex: 1, kind: 'note', color: 'blue', rects: rect, text: 'from s2', note: 'n2' });

    expect(s1.getPaperListItem(paper.id)!.tags.map(t => t.name).sort()).toEqual(['from-w1', 'from-w2']);
    expect(s2.listAnnotations(paper.id)).toHaveLength(2);
    expect(events1.length).toBeGreaterThan(0);
    expect(events2.length).toBeGreaterThan(0);
  });
});

describe('FTS5 fulltext search, CJK trigram, snippets & query safety', () => {
  it('finds Chinese trigram phrases with exact pageIndex and clean ranges, and falls back for 1–2 char terms', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const { paper } = await store.importPdf({
      bytes: pdfBytes('zh'),
      fileName: 'zh.pdf',
      metadata: { title: '大语言模型综述' },
      pageTexts: [
        '第一章 绪论。人工智能发展迅速，AI 正在改变科研。',
        '本章介绍深度学习模型的训练方法，Transformer 架构是核心。',
        '最后一页讨论光学显微镜与量子纠缠现象。',
      ],
    });

    const zh = store.searchPapers({ query: '深度学习模型', scope: 'fulltext' });
    expect(zh.total).toBe(1);
    expect(zh.items[0].id).toBe(paper.id);
    const mp = zh.items[0].matchedPages!;
    expect(mp).toHaveLength(1);
    expect(mp[0].pageIndex).toBe(1);
    expect(mp[0].snippet.text).not.toContain('<mark>');
    expect(mp[0].snippet.ranges.length).toBeGreaterThan(0);
    const joined = mp[0].snippet.ranges.map(([s, e]) => mp[0].snippet.text.slice(s, e)).join('');
    expect(joined).toContain('深度学习模型');

    const shortAi = store.searchPapers({ query: 'AI', scope: 'fulltext' });
    expect(shortAi.total).toBe(1);
    expect(shortAi.items[0].matchedPages![0].pageIndex).toBe(0);

    const singleChar = store.searchPapers({ query: '光', scope: 'fulltext' });
    expect(singleChar.total).toBe(1);
    expect(singleChar.items[0].matchedPages![0].pageIndex).toBe(2);
  });

  it('builds exact English phrase ranges and never treats HTML/SQL/FTS metacharacters as executable syntax', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const { paper } = await store.importPdf({
      bytes: pdfBytes('en'),
      fileName: 'en.pdf',
      metadata: { title: 'Quantum Notes 100%_exact <script>alert(1)</script>' },
      pageTexts: [
        'a'.repeat(220) + ' The quantum entanglement of C++ particles <mark>bad</mark> is real. ' + 'b'.repeat(220),
        'plain body with 50%_off discount only',
      ],
    });

    const phrase = store.searchPapers({ query: '"quantum entanglement"', scope: 'fulltext' });
    expect(phrase.total).toBe(1);
    const snip = phrase.items[0].matchedPages![0].snippet;
    expect(snip.ranges.length).toBeGreaterThan(0);
    for (const [s, e] of snip.ranges) {
      expect(snip.text.slice(s, e).toLowerCase()).toBe('quantum entanglement');
      expect(snip.text[s - 1]).not.toBe('…');
      expect(snip.text[e]).not.toBe('…');
    }

    expect(store.searchPapers({ query: 'quantum transformer', scope: 'fulltext' }).total).toBe(0);

    const specials = ['C++', '"quoted"', 'foo-bar', 'OR 1=1 --', '*', 'NEAR/0', '"', '%%%___', '<script>alert(1)</script>'];
    for (const q of specials) {
      const res = store.searchPapers({ query: q, scope: 'fulltext' });
      expect(res.items.every(i => typeof i.title === 'string')).toBe(true);
    }

    const literalPercent = store.searchPapers({ query: '100%_exact', scope: 'title-author-year' });
    expect(literalPercent.total).toBe(1);
    expect(store.searchPapers({ query: '100%_XXX', scope: 'title-author-year' }).total).toBe(0);

    const inj = store.searchPapers({ query: `' ; DROP TABLE papers; --`, scope: 'title-author-year' });
    expect(inj.total).toBe(0);
    expect(store.stats().activePapers).toBe(1);

    const tagScope = store.searchPapers({ query: 'Foo%', scope: 'tags' });
    expect(tagScope.total).toBe(0);
    expect(paper.id).toBeTruthy();
  });

  it('executes all-fields scope against SQLite with matching placeholder and parameter counts', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    await store.importPdf({
      bytes: pdfBytes('af1'),
      fileName: 'af1.pdf',
      metadata: {
        title: 'Attention Is All You Need',
        authors: ['Ashish Vaswani', 'Noam Shazeer'],
        year: 2017,
        doi: '10.48550/arXiv.1706.03762',
        venue: 'NeurIPS',
      },
      pageTexts: ['attention mechanisms replace recurrence entirely'],
    });

    expect(store.searchPapers({ query: 'Attention is all you need', scope: 'all-fields', limit: 5 }).total).toBe(1);
    expect(store.searchPapers({ query: '10.48550/arXiv.1706.03762', scope: 'all-fields' }).total).toBe(1);
    expect(store.searchPapers({ query: 'Vaswani 2017 NeurIPS', scope: 'all-fields' }).total).toBe(1);
    expect(store.searchPapers({ query: 'Attention BERT', scope: 'all-fields' }).total).toBe(0);
  });
});

describe('Trash, permanent deletion safety, FTS cleanup & undo restore', () => {
  it('never touches linked originals, quarantines managed files only after confirmed hard delete, and undo restores everything', async () => {
    const root = makeTempDir();
    const externalDir = makeTempDir('gather-ext-');
    const extPdfPath = path.join(externalDir, 'original-paper.pdf');
    fs.writeFileSync(extPdfPath, pdfBytes('linked-orig'));

    const store = openStore(root);
    const linked = await store.importPdf({ sourcePath: extPdfPath, mode: 'linked', pageTexts: ['zirconium quasar linked'] });
    const managed = await store.importPdf({ bytes: pdfBytes('managed-orig'), fileName: 'managed.pdf', tags: ['keep-me'], pageTexts: ['zirconium quasar managed'] });

    const col = store.createCollection({ name: '项目 A' });
    store.addPapersToCollections([managed.paper.id], [col.id]);
    const ann = store.createAnnotation(managed.paper.id, { pageIndex: 0, kind: 'highlight', color: 'green', rects: rect, text: 'zirconium quote' });
    store.saveReadingState(managed.paper.id, { pageIndex: 4, offsetRatio: 0.5, zoom: 1.5 });

    const linkedAbs = resolveManagedFile(root, managed.paper.filePath!);
    expect(fs.existsSync(linkedAbs)).toBe(true);
    expect(store.searchPapers({ query: 'zirconium', scope: 'fulltext' }).total).toBe(2);

    store.softDeletePapers([linked.paper.id, managed.paper.id]);
    expect(fs.existsSync(extPdfPath)).toBe(true);
    expect(fs.existsSync(linkedAbs)).toBe(true);
    expect(store.searchPapers({ query: 'zirconium', scope: 'fulltext' }).total).toBe(0);
    expect(store.searchPapers({ smartView: 'trash' }).total).toBe(2);

    expectCode(() => store.permanentlyDeletePapers([managed.paper.id], { confirmed: false }), 'VALIDATION');
    expectCode(() => store.permanentlyDeletePapers([managed.paper.id], { confirmed: undefined as unknown as boolean }), 'VALIDATION');
    expect(fs.existsSync(linkedAbs)).toBe(true);

    const hard = store.permanentlyDeletePapers([managed.paper.id], { confirmed: true });
    expect(hard.deletedIds).toEqual([managed.paper.id]);
    expect(hard.quarantinedCount).toBe(1);
    expect(fs.existsSync(linkedAbs)).toBe(false);
    expect(fs.existsSync(extPdfPath)).toBe(true);
    expect(store.getPaper(managed.paper.id)).toBeNull();

    const orphanFts = store.db.prepare('SELECT COUNT(*) AS c FROM page_fts WHERE rowid NOT IN (SELECT rowid FROM paper_pages)').get() as { c: number };
    expect(Number(orphanFts.c)).toBe(0);
    expect(store.db.prepare('SELECT COUNT(*) AS c FROM paper_pages WHERE paper_id = ?').get(managed.paper.id)).toMatchObject({ c: 0 });

    const undone = store.undoLastBatch();
    expect(undone.undone).toBe(true);
    const restoredTrashed = store.getPaper(managed.paper.id)!;
    expect(restoredTrashed).not.toBeNull();
    expect(restoredTrashed.deletedAt).not.toBeNull();
    expect(fs.existsSync(linkedAbs)).toBe(true);
    expect(store.listAnnotations(managed.paper.id).map(a => a.id)).toContain(ann.id);
    expect(store.getPaperListItem(managed.paper.id)!.tags.map(t => t.name)).toContain('keep-me');
    expect(store.getPaperListItem(managed.paper.id)!.collectionIds).toContain(col.id);
    expect(store.getReadingState(managed.paper.id)!.pageIndex).toBe(4);

    store.restoreFromTrash([managed.paper.id]);
    expect(store.searchPapers({ query: 'zirconium', scope: 'fulltext' }).total).toBe(1);
    expect(store.permanentlyDeletePapers([linked.paper.id], { confirmed: true }).deletedIds).toEqual([linked.paper.id]);
    expect(fs.existsSync(extPdfPath)).toBe(true);
  });

  it('soft delete and restore round-trip preserves annotations and external files', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const { paper } = await store.importPdf({ bytes: pdfBytes('soft'), fileName: 's.pdf' });
    store.createAnnotation(paper.id, { pageIndex: 2, kind: 'highlight', color: 'pink', rects: rect, text: 'kept' });
    store.softDeletePapers([paper.id]);
    expect(store.getPaper(paper.id)!.deletedAt).not.toBeNull();
    store.restoreFromTrash([paper.id]);
    expect(store.getPaper(paper.id)!.deletedAt).toBeNull();
    expect(store.listAnnotations(paper.id)).toHaveLength(1);
  });
});

describe('Legacy 0.2.0 JSON migration', () => {
  it('backs up raw JSON before touching DB, is idempotent, creates orphan placeholders, and upgrades in place on importPdf', async () => {
    const root = makeTempDir();
    const userData = makeTempDir('gather-ud-');
    const bytes = pdfBytes('legacy-orphan');
    const digest = sha256Hex(bytes);

    const annPayload = {
      version: 1,
      papers: {
        [digest]: [
          { id: 'legacy-ann-1', page: 3, kind: 'highlight', color: 'green', rects: rect, text: 'legacy highlighted text', note: 'old note', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-02T11:00:00.000Z' },
          { id: 'legacy-ann-dup', page: 3, kind: 'highlight', color: 'green', rects: rect, text: 'legacy highlighted text', note: 'duplicate', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-02T11:00:00.000Z' },
          { id: 'bad-page', page: -1, kind: 'highlight', color: 'yellow', rects: rect, text: 'bad', note: '' },
        ],
        'not-a-hex-digest': [
          { id: 'bad-digest', page: 0, kind: 'note', color: 'yellow', rects: rect, text: 'x', note: '' },
        ],
      },
    };
    const rsPayload = {
      version: 1,
      papers: {
        [digest]: { page: 2, offset: 0.4, zoom: 1.25 },
      },
    };
    fs.writeFileSync(path.join(userData, 'paper-annotations.json'), JSON.stringify(annPayload), 'utf8');
    fs.writeFileSync(path.join(userData, 'paper-reading-state.json'), JSON.stringify(rsPayload), 'utf8');

    const store = openStore(root);
    const r1 = migrateLegacyJsonStores(store, userData);
    expect(r1.migrated).toBe(true);
    expect(r1.importedAnnotations).toBe(1);
    expect(r1.importedReadingStates).toBe(1);
    expect(r1.placeholdersCreated).toBe(1);
    expect(r1.skippedInvalid).toBe(2);
    expect(r1.warnings).toEqual([]);

    const backupAnn = path.join(userData, 'backups', 'pre-0.3.0', 'paper-annotations.json');
    expect(fs.existsSync(backupAnn)).toBe(true);
    expect(fs.readFileSync(backupAnn, 'utf8')).toBe(JSON.stringify(annPayload));

    const r2 = migrateLegacyJsonStores(store, userData);
    expect(r2.migrated).toBe(false);
    expect(store.listAllAnnotations()).toHaveLength(1);
    expect(fs.readdirSync(path.join(userData, 'backups', 'pre-0.3.0')).filter(f => f.startsWith('paper-annotations.json'))).toHaveLength(1);

    const placeholder = store.getPaperByDigest(digest)!;
    expect(placeholder.storage).toBe('none');
    expect(placeholder.title).toContain('未关联 PDF 的历史批注');

    const migratedAnn = store.listAnnotations(placeholder.id)[0];
    expect(migratedAnn.id).toBe('legacy-ann-1');
    expect(migratedAnn.pageIndex).toBe(3);
    expect(migratedAnn.note).toBe('old note');
    expect(migratedAnn.createdAt).toBe('2026-11-01T10:00:00.000Z');

    const rs = store.getReadingState(placeholder.id)!;
    expect(rs.pageIndex).toBe(2);
    expect(rs.offsetRatio).toBeCloseTo(0.4);
    expect(rs.zoom).toBeCloseTo(1.25);

    const imported = await store.importPdf({ bytes, fileName: 'real-paper.pdf', metadata: { title: 'Recovered Paper Title' }, pageTexts: ['p0', 'p1', 'p2', 'p3'] });
    expect(imported.upgradedPlaceholder).toBe(true);
    expect(imported.paper.id).toBe(placeholder.id);
    expect(imported.paper.storage).toBe('managed');
    expect(imported.paper.title).toBe('Recovered Paper Title');
    expect(store.listAnnotations(imported.paper.id).map(a => a.id)).toContain('legacy-ann-1');
  });

  it('binds a PDF that arrives later to the metadata-only entry with the same DOI or title (no twin entry)', async () => {
    const store = new LibraryStore({ libraryRoot: makeTempDir() });
    const meta = store.createPaper({
      title: 'LIBERO: Benchmarking Knowledge Transfer for Lifelong Robot Learning',
      authors: ['Bo Liu', 'Yifeng Zhu'],
      year: 2023,
      doi: '10.48550/arXiv.2306.03310',
      arxivId: '2306.03310',
      itemType: 'preprint',
    });
    const byDoi = await store.importPdf({
      bytes: pdfBytes('libero'),
      fileName: '2306.03310v3.pdf',
      metadata: { title: 'Some wrong title from the filename', doi: 'https://doi.org/10.48550/arXiv.2306.03310' },
    });
    expect(byDoi.upgradedPlaceholder).toBe(true);
    expect(byDoi.paper.id).toBe(meta.id);
    expect(byDoi.paper.storage).toBe('managed');
    /* Manually curated metadata must survive the binding. */
    expect(byDoi.paper.title).toBe('LIBERO: Benchmarking Knowledge Transfer for Lifelong Robot Learning');
    expect(byDoi.paper.authors).toEqual(['Bo Liu', 'Yifeng Zhu']);

    const byTitle = store.createPaper({ title: 'Attention Is All You Need!', authors: ['Vaswani'] });
    const imported = await store.importPdf({
      bytes: pdfBytes('attn'),
      fileName: '1706.03762.pdf',
      metadata: { title: 'attention is all you need', authors: ['Vaswani, A.'] },
    });
    expect(imported.paper.id).toBe(byTitle.id);
    expect(store.stats().activePapers).toBe(2);
  });

  it('never overwrites existing real reading state and survives malformed JSON with backup and warning', async () => {
    const root = makeTempDir();
    const userData = makeTempDir('gather-ud2-');
    const store = openStore(root);
    const { paper } = await store.importPdf({ bytes: pdfBytes('existing-rs'), fileName: 'e.pdf' });
    store.saveReadingState(paper.id, { pageIndex: 7, offsetRatio: 0.8, zoom: 2 });

    const digest = sha256Hex(pdfBytes('existing-rs'));
    fs.writeFileSync(path.join(userData, 'paper-annotations.json'), '{ broken json {{{', 'utf8');
    fs.writeFileSync(path.join(userData, 'paper-reading-state.json'), JSON.stringify({
      version: 1,
      papers: { [digest]: { page: 1, offset: 0.1, zoom: 1 } },
    }), 'utf8');

    const r = migrateLegacyJsonStores(store, userData);
    expect(r.migrated).toBe(true);
    expect(r.warnings.length).toBe(1);
    expect(r.importedReadingStates).toBe(0);
    expect(store.getReadingState(paper.id)!.pageIndex).toBe(7);
    expect(store.getSetting(LEGACY_MIGRATION_SETTING_KEY)).toBeTruthy();
    expect(fs.readFileSync(path.join(userData, 'backups', 'pre-0.3.0', 'paper-annotations.json'), 'utf8')).toBe('{ broken json {{{');
  });
});

describe('Merge, deep links, taxonomy cycles & cloud path safety', () => {
  it('merges duplicates with delta-only undo and keeps deep links working across merge and soft-delete', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const target = (await store.importPdf({ bytes: pdfBytes('merge-t'), fileName: 't.pdf', metadata: { title: 'Target', authors: ['A'] } })).paper;
    const source = (await store.importPdf({
      bytes: pdfBytes('merge-s'), fileName: 's.pdf',
      metadata: { title: 'Source Title', doi: '10.1234/abcd.567', authors: ['B'], year: 2024 },
      tags: ['source-only'],
    })).paper;

    store.createAnnotation(source.id, { pageIndex: 1, kind: 'highlight', color: 'yellow', rects: rect, text: 'source quote', pdfRefId: 'pdf-1' });
    store.createAnnotation(target.id, { pageIndex: 2, kind: 'highlight', color: 'yellow', rects: rect, text: 'target quote', pdfRefId: 'pdf-1' });
    const sourceAnns = store.listAnnotations(source.id);
    store.addTagsToPapers([target.id], ['target-tag']);

    const merged = store.mergePapers(target.id, [source.id]);
    expect(merged.mergedSourceIds).toEqual([source.id]);
    expect(store.getPaper(source.id)!.id).toBe(target.id);
    expect(store.listPapersByIds([source.id])[0].mergedInto).toBe(target.id);
    expect(store.getPaper(target.id)!.doi).toBe('10.1234/abcd.567');
    expect(store.listAnnotations(target.id)).toHaveLength(2);

    const dl = store.getDeepLinkTarget(sourceAnns[0].id, source.id);
    expect(dl.paperId).toBe(target.id);
    expect(dl.requestedPaperId).toBe(source.id);
    expect(store.getDeepLinkTarget(sourceAnns[0].id).paperId).toBe(target.id);

    const annToSoftDelete = store.listAnnotations(target.id).find(a => a.text === 'source quote')!;
    store.deleteAnnotations([annToSoftDelete.id]);
    const dlDeleted = store.getDeepLinkTarget(annToSoftDelete.id);
    expect(dlDeleted.annotationDeleted).toBe(true);
    expect(dlDeleted.snapshotText).toBe('source quote');
    store.undoLastBatch();
    expect(store.getDeepLinkTarget(annToSoftDelete.id).annotationDeleted).toBe(false);

    store.undoBatch(merged.batchId);
    const restoredSource = store.getPaper(source.id)!;
    expect(restoredSource.mergedInto).toBeNull();
    expect(restoredSource.deletedAt).toBeNull();
    expect(store.listAnnotations(source.id).map(a => a.text)).toEqual(['source quote']);
    expect(store.listAnnotations(target.id).map(a => a.text)).toEqual(['target quote']);
    expect(store.getPaper(target.id)!.doi).toBeNull();
    expect(store.getPaperListItem(target.id)!.tags.map(t => t.name)).toEqual(['target-tag']);
    expect(store.getPaperListItem(source.id)!.tags.map(t => t.name)).toContain('source-only');
  });

  it('handles pdfRefId collision during merge without dropping annotations and restores on undo', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const target = (await store.importPdf({ bytes: pdfBytes('cref-t'), fileName: 't.pdf' })).paper;
    const source = (await store.importPdf({ bytes: pdfBytes('cref-s'), fileName: 's.pdf' })).paper;
    store.createAnnotation(target.id, { pageIndex: 0, kind: 'highlight', color: 'yellow', rects: rect, text: 't', pdfRefId: 'same-ref' });
    const sAnn = store.createAnnotation(source.id, { pageIndex: 0, kind: 'highlight', color: 'blue', rects: rect, text: 's', pdfRefId: 'same-ref' });

    const m = store.mergePapers(target.id, [source.id]);
    expect(store.listAnnotations(target.id)).toHaveLength(2);

    store.undoBatch(m.batchId);
    expect(store.listPapersByIds([source.id])[0].mergedInto).toBeNull();
    const back = store.listAnnotations(source.id);
    expect(back).toHaveLength(1);
    expect(back[0].id).toBe(sAnn.id);
    expect(back[0].pdfRefId).toBe('same-ref');
  });

  it('prevents collection cycles, undo restores deleted collections without deleting papers', () => {
    const root = makeTempDir();
    const store = openStore(root);
    const parent = store.createCollection({ name: 'Parent' });
    const child = store.createCollection({ name: 'Child', parentId: parent.id });
    expectCode(() => store.updateCollection(parent.id, { parentId: child.id }), 'VALIDATION');

    const p = store.createPaper({ title: 'Keep paper even when collection deleted' });
    store.addPapersToCollections([p.id], [child.id]);
    store.deleteCollection(parent.id);
    expect(store.getPaper(p.id)).not.toBeNull();
    expect(store.getPaperListItem(p.id)!.collectionIds).toEqual([]);

    store.undoLastBatch();
    expect(store.listCollections().map(c => c.name).sort()).toEqual(['Child', 'Parent']);
    expect(store.getPaperListItem(p.id)!.collectionIds).toContain(child.id);
  });

  it('refuses cloud-sync folders unless explicitly allowed', () => {
    const base = makeTempDir('gather-cloud-test-');
    const cloudDir = path.join(base, 'OneDrive - Personal', 'library');
    const err = expectCode(() => openStore(cloudDir), 'CLOUD_PATH');
    void err;
    const ok = openStore(cloudDir, { allowCloudPath: true });
    expect(ok.stats().activePapers).toBe(0);
  });
});

describe('Import dedup, metadata protection, note locking, DB corruption & backup', () => {
  it('dedups repeated imports by digest and restores trashed items on re-import', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const bytes = pdfBytes('dedup');
    const c1 = store.createCollection({ name: 'C1' });
    const first = await store.importPdf({ bytes, fileName: 'a.pdf', tags: ['t1'] });
    const again = await store.importPdf({ bytes, fileName: 'a.pdf', collectionIds: [c1.id] });
    expect(again.alreadyInLibrary).toBe(true);
    expect(again.paper.id).toBe(first.paper.id);
    expect(store.getPaperListItem(first.paper.id)!.collectionIds).toContain(c1.id);
    expect(store.stats().activePapers).toBe(1);

    store.softDeletePapers([first.paper.id]);
    const restored = await store.importPdf({ bytes, fileName: 'a.pdf' });
    expect(restored.restoredFromTrash).toBe(true);
    expect(restored.paper.id).toBe(first.paper.id);
    expect(restored.paper.deletedAt).toBeNull();
  });

  it('stops overwriting manual metadata and enforces noteVersion optimistic lock without bumping papers.version', async () => {
    const root = makeTempDir();
    const store = openStore(root);
    const { paper } = await store.importPdf({ bytes: pdfBytes('meta'), fileName: 'filename-title.pdf', pageTexts: ['v1 text'] });
    const autoFilled = store.saveParsedStructure(paper.id, { metadata: { title: 'Auto Title', venue: 'NeurIPS' } });
    expect(autoFilled.title).toBe('Auto Title');
    expect(autoFilled.venue).toBe('NeurIPS');
    expect(autoFilled.version).toBe(1);

    const manual = store.updatePaper(paper.id, { title: 'My Edited Title' });
    const afterManual = store.saveParsedStructure(paper.id, { metadata: { title: 'Auto Should Not Win', venue: 'ICML' } });
    expect(afterManual.title).toBe('My Edited Title');
    expect(afterManual.venue).toBe('NeurIPS');
    expect(afterManual.version).toBe(manual.version);

    const pv = afterManual.version;
    const n1 = store.saveNoteIndex(paper.id, { notePath: 'notes/a.md', plainText: 'hello note uniqueword', mtimeMs: 1000, expectedNoteVersion: 1 });
    expect(n1).toBe(2);
    expect(store.getPaper(paper.id)!.version).toBe(pv);
    expectCode(
      () => store.saveNoteIndex(paper.id, { notePath: 'notes/a.md', plainText: 'stale write', mtimeMs: 1001, expectedNoteVersion: 1 }),
      'VERSION_CONFLICT',
    );
    expect(store.getPaper(paper.id)!.notePlainText).toBe('hello note uniqueword');
  });

  it('quarantines a corrupt SQLite database, recovers cleanly and produces working VACUUM INTO backups', async () => {
    const root = makeTempDir();
    const s = openStore(root);
    const { paper } = await s.importPdf({ bytes: pdfBytes('corrupt'), fileName: 'c.pdf' });
    const backupPath = s.backupTo(path.join(root, 'manual-backup'));
    expect(fs.existsSync(backupPath)).toBe(true);
    s.close();

    fs.writeFileSync(path.join(root, 'gather.sqlite'), Buffer.from('this is definitely not a sqlite database'.repeat(200)));
    for (const ext of ['-wal', '-shm']) {
      try { fs.rmSync(path.join(root, `gather.sqlite${ext}`), { force: true }); } catch { /* ignore */ }
    }

    const recovered = openStore(root);
    expect(recovered.recoveredFromCorruption).toBe(true);
    expect(recovered.stats().activePapers).toBe(0);
    const quarantineDirs = fs.readdirSync(path.join(root, 'backups')).filter(n => n.startsWith('corrupt-'));
    expect(quarantineDirs.length).toBe(1);

    const backupStore = openStore(path.join(root, 'from-backup'), { dbPath: backupPath });
    expect(backupStore.getPaper(paper.id)?.title).toContain('c');
  });
});
