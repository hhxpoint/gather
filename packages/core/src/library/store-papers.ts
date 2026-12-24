import { readFile, stat } from 'node:fs/promises';
import { existsSync, mkdirSync, renameSync, statSync, readdirSync, unlinkSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type {
  PaperLayout,
  PaperMetadataInput,
  PaperRecord,
  PaperUpdateInput,
  ReadingStateRecord,
  SearchPapersOptions,
  SearchPapersResult,
} from './types';
import { LibraryError } from './types';
import {
  PAPER_COLUMN_NAMES,
  StoreCore,
  nowIso,
  type RawRow,
} from './store-core';
import { bindVal, rowToReadingState, type PaperRow, type ReadingStateRow } from './mappers';
import { removePaperFts, removePaperPages, replacePaperPages, restorePaperPagesFromCache, syncPaperFts } from './fts';
import { runSearchPapers } from './search';
import { storeManagedPdfSync } from './files';
import { normalizeTitleKey } from '../identifiers';
import {
  assertId,
  assertText,
  authorSortKey,
  cleanPdfBaseName,
  makeBaseCitekey,
  newId,
  normalizeArxivId,
  normalizeDoi,
  optionalText,
  sha256Hex,
} from './util';

const ITEM_TYPES: ReadonlySet<string> = new Set(['preprint', 'journal', 'conference', 'book', 'thesis', 'report', 'misc']);
const READ_STATES: ReadonlySet<string> = new Set(['unread', 'reading', 'read']);
const LAYOUTS: ReadonlySet<string> = new Set(['continuous', 'single', 'two-page']);

export function stringArray(value: unknown, label: string, maxItems: number, maxItemLen: number): string[] {
  if (!Array.isArray(value) || value.length > maxItems) throw new LibraryError('VALIDATION', `${label}格式无效。`);
  const out: string[] = [];
  for (const item of value) {
    const s = assertText(item, label, maxItemLen).trim();
    if (s) out.push(s);
  }
  return [...new Set(out)];
}

export function metadataPatchToColumns(patch: PaperMetadataInput): Record<string, unknown> {
  const cols: Record<string, unknown> = {};
  const has = (k: keyof PaperMetadataInput) => Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined;

  if (has('itemType')) {
    if (!patch.itemType || !ITEM_TYPES.has(patch.itemType)) throw new LibraryError('VALIDATION', '文献类型无效。');
    cols.item_type = patch.itemType;
  }
  if (has('title')) cols.title = assertText(patch.title ?? '', '标题', 4000).trim();
  if (has('authors')) {
    const authors = stringArray(patch.authors, '作者', 1000, 300);
    cols.authors_json = JSON.stringify(authors);
    cols.author_sort = authorSortKey(authors);
  }
  if (has('year')) {
    const y = patch.year ?? null;
    if (y !== null && (!Number.isInteger(y) || y < 1 || y > 9999)) throw new LibraryError('VALIDATION', '年份无效。');
    cols.year = y;
  }
  if (has('dateText')) cols.date_text = optionalText(patch.dateText, '日期', 200);
  if (has('venue')) cols.venue = optionalText(patch.venue, '期刊/会议', 1000);
  if (has('publisher')) cols.publisher = optionalText(patch.publisher, '出版社', 1000);
  if (has('volume')) cols.volume = optionalText(patch.volume, '卷', 100);
  if (has('issue')) cols.issue = optionalText(patch.issue, '期', 100);
  if (has('pageRange')) cols.page_range = optionalText(patch.pageRange, '页码', 100);
  if (has('doi')) {
    const raw = optionalText(patch.doi, 'DOI', 500);
    cols.doi = raw ? (normalizeDoi(raw) ?? raw.toLowerCase()) : null;
  }
  if (has('arxivId')) {
    const raw = optionalText(patch.arxivId, 'arXiv ID', 100);
    cols.arxiv_id = raw ? (normalizeArxivId(raw) ?? raw) : null;
  }
  if (has('url')) cols.url = optionalText(patch.url, '链接', 4000);
  if (has('isbn')) cols.isbn = optionalText(patch.isbn, 'ISBN', 100);
  if (has('language')) cols.language = optionalText(patch.language, '语言', 50);
  if (has('abstract')) cols.abstract = optionalText(patch.abstract, '摘要', 200000);
  if (has('keywords')) {
    const kws = stringArray(patch.keywords, '关键词', 200, 200);
    cols.keywords_json = JSON.stringify(kws);
    cols.keywords_text = kws.join(' ');
  }
  if (has('citekey')) cols.citekey = optionalText(patch.citekey, '引用键', 200);
  return cols;
}

function isBlankColumnValue(v: unknown): boolean {
  return v === null || v === undefined || v === '' || v === '[]';
}

export interface ImportPdfInput {
  sourcePath?: string;
  bytes?: Uint8Array;
  fileName?: string;
  mode?: 'managed' | 'linked';
  collectionIds?: string[];
  tags?: string[];
  metadata?: PaperMetadataInput;
  pageCount?: number;
  parserRevision?: string;
  pageTexts?: string[];
  sourceWindowId?: number;
}

export interface ImportPdfResult {
  paper: PaperRecord;
  alreadyInLibrary: boolean;
  restoredFromTrash: boolean;
  upgradedPlaceholder: boolean;
}

export class StorePapers extends StoreCore {
  searchPapers(opts: SearchPapersOptions): SearchPapersResult {
    return runSearchPapers(this.db, opts);
  }

  /** Metadata-only entry (storage = none) matching an incoming PDF's DOI or normalised title. */
  private findMetadataOnlyCounterpart(metaCols: Record<string, unknown>): PaperRow | undefined {
    const doi = typeof metaCols.doi === 'string' ? normalizeDoi(metaCols.doi) : null;
    const titleKey = typeof metaCols.title === 'string' ? normalizeTitleKey(metaCols.title) : '';
    if (!doi && titleKey.length < 12) return undefined;
    const rows = this.db
      .prepare("SELECT * FROM papers WHERE storage = 'none' AND deleted_at IS NULL AND merged_into IS NULL ORDER BY date_added ASC")
      .all() as unknown as PaperRow[];
    if (doi) {
      const byDoi = rows.find(r => typeof r.doi === 'string' && normalizeDoi(r.doi) === doi);
      if (byDoi) return byDoi;
    }
    if (titleKey) return rows.find(r => normalizeTitleKey(String(r.title ?? '')) === titleKey);
    return undefined;
  }

  async importPdf(input: ImportPdfInput): Promise<ImportPdfResult> {
    const mode = input.mode ?? 'managed';
    if (mode !== 'managed' && mode !== 'linked') throw new LibraryError('VALIDATION', '存储方式无效。');
    if (mode === 'linked' && !input.sourcePath) throw new LibraryError('VALIDATION', '链接模式需要提供本地文件路径。');
    if (!input.bytes && !input.sourcePath) throw new LibraryError('VALIDATION', '缺少 PDF 来源。');

    const sourcePath = input.sourcePath ? resolve(input.sourcePath) : null;
    const data = input.bytes ?? new Uint8Array(await readFile(sourcePath!));
    if (!Buffer.from(data.subarray(0, 1024)).includes('%PDF-')) {
      throw new LibraryError('VALIDATION', '所选文件不是有效的 PDF。');
    }
    const digest = sha256Hex(data);
    const fileName = input.fileName ?? (sourcePath ? basename(sourcePath) : 'document.pdf');

    let filePath: string;
    let fileSize: number;
    let fileMtimeMs: number | null;
    if (mode === 'managed') {
      const stored = storeManagedPdfSync(this.libraryRoot, digest, input.bytes ? { bytes: data } : { path: sourcePath! });
      filePath = stored.relPath;
      fileSize = stored.size;
      fileMtimeMs = Date.now();
    } else {
      const st = await stat(sourcePath!);
      filePath = sourcePath!;
      fileSize = st.size;
      fileMtimeMs = st.mtimeMs;
    }

    const batchId = newId();
    let paperId = '';
    let alreadyInLibrary = false;
    let restoredFromTrash = false;
    let upgradedPlaceholder = false;

    this.transaction(() => {
      const metaCols = metadataPatchToColumns(input.metadata ?? {});
      const titleFromFile = !input.metadata?.title || !input.metadata.title.trim();

      const active = this.db
        .prepare("SELECT * FROM papers WHERE digest = ? AND storage != 'none' AND deleted_at IS NULL AND merged_into IS NULL LIMIT 1")
        .get(digest) as unknown as PaperRow | undefined;
      if (active) {
        paperId = active.id;
        alreadyInLibrary = true;
        const delta = this.applyMembershipAndTagDeltas([active.id], input.collectionIds ?? [], input.tags ?? []);
        if (input.pageTexts && input.pageTexts.length > 0 && active.page_count === 0) {
          this.indexPaperPagesUnlogged(active, input.pageTexts, input.pageCount, input.parserRevision);
        }
        if (delta.addedCollections.length > 0 || delta.addedTags.length > 0) {
          this.logChange({
            batchId,
            entityType: 'paper',
            entityId: active.id,
            paperId: active.id,
            action: 'paper.importExisting',
            summary: `向已有条目《${active.title}》添加归类`,
            before: null,
            after: { paperId: active.id, ...delta },
            sourceWindowId: input.sourceWindowId,
          });
          this.queueEvent({ paperIds: [active.id], collectionIds: input.collectionIds ?? [], tagsChanged: delta.addedTags.length > 0, reason: 'paper.importExisting', sourceWindowId: input.sourceWindowId, batchId });
        }
        return;
      }

      const trashed = this.db
        .prepare('SELECT * FROM papers WHERE digest = ? AND deleted_at IS NOT NULL AND merged_into IS NULL ORDER BY date_modified DESC LIMIT 1')
        .get(digest) as unknown as PaperRow | undefined;
      if (trashed) {
        paperId = trashed.id;
        restoredFromTrash = true;
        const sets: string[] = ['deleted_at = NULL', 'storage = ?', 'file_path = ?', 'origin_path = ?', 'file_size = ?', 'file_mtime_ms = ?', 'version = version + 1', 'date_modified = ?'];
        const vals: Array<string | number | null> = [mode, filePath, sourcePath, fileSize, fileMtimeMs, nowIso()];
        if (trashed.metadata_manual === 0) {
          for (const [col, val] of Object.entries(metaCols)) {
            if (isBlankColumnValue((trashed as unknown as Record<string, unknown>)[col])) {
              sets.push(`${col} = ?`);
              vals.push(bindVal(val) as string | number | null);
            }
          }
          if (trashed.title.startsWith('未关联 PDF 的历史批注') && metaCols.title) {
            sets.push('title = ?');
            vals.push(String(metaCols.title));
          }
        }
        vals.push(trashed.id);
        this.db.prepare(`UPDATE papers SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
        const delta = this.applyMembershipAndTagDeltas([trashed.id], input.collectionIds ?? [], input.tags ?? []);
        syncPaperFts(this.db, trashed.id);
        this.logChange({
          batchId,
          entityType: 'paper',
          entityId: trashed.id,
          paperId: trashed.id,
          action: 'paper.restoreFromTrash',
          summary: `从回收站恢复《${trashed.title}》`,
          before: {
            items: [{ id: trashed.id, deletedAt: trashed.deleted_at, storage: trashed.storage, filePath: trashed.file_path }],
            delta,
          },
          after: null,
          sourceWindowId: input.sourceWindowId,
        });
        this.queueEvent({ paperIds: [trashed.id], collectionIds: input.collectionIds ?? [], tagsChanged: delta.addedTags.length > 0, reason: 'paper.restoreFromTrash', sourceWindowId: input.sourceWindowId, batchId });
        return;
      }

      /* A PDF arriving later should bind to the metadata-only entry it belongs to (same DOI or
         normalised title), e.g. a reference imported without its PDF, instead of creating a twin. */
      const placeholder = (this.db
        .prepare("SELECT * FROM papers WHERE digest = ? AND storage = 'none' AND deleted_at IS NULL AND merged_into IS NULL ORDER BY date_added ASC LIMIT 1")
        .get(digest) as unknown as PaperRow | undefined)
        ?? this.findMetadataOnlyCounterpart(metaCols);
      if (placeholder) {
        paperId = placeholder.id;
        upgradedPlaceholder = true;
        const nextValues: Record<string, unknown> = {
          storage: mode,
          file_path: filePath,
          origin_path: sourcePath,
          file_size: fileSize,
          file_mtime_ms: fileMtimeMs,
          page_count: input.pageCount ?? input.pageTexts?.length ?? placeholder.page_count,
        };
        if (placeholder.metadata_manual === 0) {
          for (const [col, val] of Object.entries(metaCols)) {
            if (isBlankColumnValue((placeholder as unknown as Record<string, unknown>)[col])) nextValues[col] = val;
          }
          if (placeholder.title.startsWith('未关联 PDF 的历史批注') || placeholder.title === '') {
            nextValues.title = (metaCols.title as string | undefined) || cleanPdfBaseName(fileName);
          }
        }
        const beforeSnap: Record<string, unknown> = {};
        const sets: string[] = [];
        const vals: Array<string | number | null> = [];
        for (const [col, val] of Object.entries(nextValues)) {
          const current = (placeholder as unknown as Record<string, unknown>)[col];
          if (current !== val) {
            beforeSnap[col] = current;
            sets.push(`${col} = ?`);
            vals.push(bindVal(val) as string | number | null);
          }
        }
        sets.push('version = version + 1', 'date_modified = ?');
        vals.push(nowIso(), placeholder.id);
        this.db.prepare(`UPDATE papers SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
        const delta = this.applyMembershipAndTagDeltas([placeholder.id], input.collectionIds ?? [], input.tags ?? []);
        if (input.pageTexts && input.pageTexts.length > 0) {
          const refreshed = this.requirePaperRow(placeholder.id);
          this.indexPaperPagesUnlogged(refreshed, input.pageTexts, input.pageCount, input.parserRevision);
        }
        syncPaperFts(this.db, placeholder.id);
        this.logChange({
          batchId,
          entityType: 'paper',
          entityId: placeholder.id,
          paperId: placeholder.id,
          action: 'paper.importPlaceholder',
          summary: `绑定 PDF 到历史批注条目`,
          before: { columns: beforeSnap, delta },
          after: null,
          sourceWindowId: input.sourceWindowId,
        });
        this.queueEvent({ paperIds: [placeholder.id], collectionIds: input.collectionIds ?? [], tagsChanged: delta.addedTags.length > 0, reason: 'paper.import', sourceWindowId: input.sourceWindowId, batchId });
        return;
      }

      // Brand-new paper.
      const id = newId();
      paperId = id;
      const title = (metaCols.title as string | undefined) || cleanPdfBaseName(fileName);
      const now = nowIso();
      const cols: Record<string, unknown> = {
        id,
        digest,
        storage: mode,
        file_path: filePath,
        origin_path: sourcePath,
        file_size: fileSize,
        file_mtime_ms: fileMtimeMs,
        page_count: input.pageCount ?? input.pageTexts?.length ?? 0,
        item_type: metaCols.item_type ?? 'preprint',
        title,
        authors_json: metaCols.authors_json ?? '[]',
        author_sort: metaCols.author_sort ?? '',
        year: metaCols.year ?? null,
        date_text: metaCols.date_text ?? null,
        venue: metaCols.venue ?? null,
        publisher: metaCols.publisher ?? null,
        volume: metaCols.volume ?? null,
        issue: metaCols.issue ?? null,
        page_range: metaCols.page_range ?? null,
        doi: metaCols.doi ?? null,
        arxiv_id: metaCols.arxiv_id ?? null,
        url: metaCols.url ?? null,
        isbn: metaCols.isbn ?? null,
        language: metaCols.language ?? null,
        abstract: metaCols.abstract ?? null,
        keywords_json: metaCols.keywords_json ?? '[]',
        keywords_text: metaCols.keywords_text ?? '',
        citekey: this.ensureUniqueCitekey((metaCols.citekey as string | undefined) || makeBaseCitekey(JSON.parse(String(metaCols.authors_json ?? '[]')), (metaCols.year as number | null) ?? null, title), id),
        starred: 0,
        read_state: 'unread',
        rating: null,
        metadata_manual: 0,
        parser_revision: input.parserRevision ?? null,
        note_path: null,
        note_mtime_ms: null,
        note_version: 1,
        note_plain_text: '',
        extra_json: JSON.stringify({ titleFromFileName: titleFromFile }),
        merged_into: null,
        deleted_at: null,
        date_added: now,
        date_modified: now,
        last_read_at: null,
        version: 1,
      };
      this.insertPaperColumns(cols);
      const delta = this.applyMembershipAndTagDeltas([id], input.collectionIds ?? [], input.tags ?? []);
      if (input.pageTexts && input.pageTexts.length > 0) {
        this.indexPaperPagesUnlogged(cols as unknown as PaperRow, input.pageTexts, input.pageCount, input.parserRevision);
      }
      syncPaperFts(this.db, id);
      this.logChange({
        batchId,
        entityType: 'paper',
        entityId: id,
        paperId: id,
        action: 'paper.import',
        summary: `导入《${title}》`,
        before: null,
        after: { id },
        sourceWindowId: input.sourceWindowId,
      });
      this.queueEvent({ paperIds: [id], collectionIds: input.collectionIds ?? [], tagsChanged: delta.addedTags.length > 0, reason: 'paper.import', sourceWindowId: input.sourceWindowId, batchId });
    });

    const paper = this.getPaper(paperId);
    if (!paper) throw new LibraryError('INTERNAL', '导入后未能读取条目。');
    return { paper, alreadyInLibrary, restoredFromTrash, upgradedPlaceholder };
  }

  createPaper(
    input: PaperMetadataInput & {
      digest?: string | null;
      collectionIds?: string[];
      tags?: string[];
      starred?: boolean;
      sourceWindowId?: number;
    },
  ): PaperRecord {
    const batchId = newId();
    const id = newId();
    this.transaction(() => {
      const digest = input.digest && /^[a-f0-9]{64}$/.test(input.digest) ? input.digest : null;
      if (digest) {
        const dup = this.db.prepare('SELECT id FROM papers WHERE digest = ? AND deleted_at IS NULL AND merged_into IS NULL').get(digest);
        if (dup) throw new LibraryError('VALIDATION', '相同文件的条目已存在于文献库中。');
      }
      const metaCols = metadataPatchToColumns(input);
      const now = nowIso();
      const authors = JSON.parse(String(metaCols.authors_json ?? '[]')) as string[];
      const cols: Record<string, unknown> = {
        id,
        digest,
        storage: 'none',
        file_path: null,
        origin_path: null,
        file_size: null,
        file_mtime_ms: null,
        page_count: 0,
        item_type: metaCols.item_type ?? 'preprint',
        title: (metaCols.title as string | undefined) ?? '',
        authors_json: metaCols.authors_json ?? '[]',
        author_sort: metaCols.author_sort ?? authorSortKey(authors),
        year: metaCols.year ?? null,
        date_text: metaCols.date_text ?? null,
        venue: metaCols.venue ?? null,
        publisher: metaCols.publisher ?? null,
        volume: metaCols.volume ?? null,
        issue: metaCols.issue ?? null,
        page_range: metaCols.page_range ?? null,
        doi: metaCols.doi ?? null,
        arxiv_id: metaCols.arxiv_id ?? null,
        url: metaCols.url ?? null,
        isbn: metaCols.isbn ?? null,
        language: metaCols.language ?? null,
        abstract: metaCols.abstract ?? null,
        keywords_json: metaCols.keywords_json ?? '[]',
        keywords_text: metaCols.keywords_text ?? '',
        citekey: this.ensureUniqueCitekey((metaCols.citekey as string | undefined) || makeBaseCitekey(authors, (metaCols.year as number | null) ?? null, String(metaCols.title ?? '')), id),
        starred: input.starred ? 1 : 0,
        read_state: 'unread',
        rating: null,
        metadata_manual: 1,
        parser_revision: null,
        note_path: null,
        note_mtime_ms: null,
        note_version: 1,
        note_plain_text: '',
        extra_json: '{}',
        merged_into: null,
        deleted_at: null,
        date_added: now,
        date_modified: now,
        last_read_at: null,
        version: 1,
      };
      this.insertPaperColumns(cols);
      const delta = this.applyMembershipAndTagDeltas([id], input.collectionIds ?? [], input.tags ?? []);
      syncPaperFts(this.db, id);
      this.logChange({
        batchId,
        entityType: 'paper',
        entityId: id,
        paperId: id,
        action: 'paper.import',
        summary: `新建条目${cols.title ? `《${cols.title}》` : ''}`,
        before: null,
        after: { id },
        sourceWindowId: input.sourceWindowId,
      });
      this.queueEvent({ paperIds: [id], collectionIds: input.collectionIds ?? [], tagsChanged: delta.addedTags.length > 0, reason: 'paper.create', sourceWindowId: input.sourceWindowId, batchId });
    });
    return this.getPaper(id)!;
  }

  protected insertPaperColumns(cols: Record<string, unknown>): void {
    const placeholders = PAPER_COLUMN_NAMES.map(() => '?').join(',');
    const values = PAPER_COLUMN_NAMES.map(name => bindVal(cols[name]));
    this.db.prepare(`INSERT INTO papers(${PAPER_COLUMN_NAMES.join(', ')}) VALUES (${placeholders})`).run(...values);
  }

  protected indexPaperPagesUnlogged(row: Pick<PaperRow, 'id' | 'digest'>, pageTexts: string[], pageCount?: number, parserRevision?: string): void {
    const clean = pageTexts.map(t => (typeof t === 'string' ? t : ''));
    replacePaperPages(this.db, row.id, clean);
    const count = pageCount ?? clean.length;
    this.db.prepare('UPDATE papers SET page_count = ?, parser_revision = COALESCE(?, parser_revision) WHERE id = ?')
      .run(count, parserRevision ?? null, row.id);
    if (row.digest) {
      const now = nowIso();
      this.db.prepare(`
        INSERT INTO paper_parse_cache(digest, parser_revision, page_count, json, page_texts_json, updated_at)
        VALUES (?, ?, ?, '{}', ?, ?)
        ON CONFLICT(digest) DO UPDATE SET
          parser_revision = excluded.parser_revision,
          page_count = excluded.page_count,
          page_texts_json = excluded.page_texts_json,
          updated_at = excluded.updated_at
      `).run(row.digest, parserRevision ?? 'unknown', count, JSON.stringify(clean), now);
    }
  }

  async attachPdfToPaper(
    paperId: string,
    input: { sourcePath?: string; bytes?: Uint8Array; mode?: 'managed' | 'linked'; expectedVersion?: number; sourceWindowId?: number },
  ): Promise<PaperRecord> {
    const mode = input.mode ?? 'managed';
    if (!input.bytes && !input.sourcePath) throw new LibraryError('VALIDATION', '缺少 PDF 来源。');
    const sourcePath = input.sourcePath ? resolve(input.sourcePath) : null;
    const data = input.bytes ?? new Uint8Array(await readFile(sourcePath!));
    if (!Buffer.from(data.subarray(0, 1024)).includes('%PDF-')) throw new LibraryError('VALIDATION', '所选文件不是有效的 PDF。');
    const digest = sha256Hex(data);
    let filePath: string;
    let fileSize: number;
    if (mode === 'managed') {
      const stored = storeManagedPdfSync(this.libraryRoot, digest, input.bytes ? { bytes: data } : { path: sourcePath! });
      filePath = stored.relPath;
      fileSize = stored.size;
    } else {
      filePath = sourcePath!;
      fileSize = (await stat(sourcePath!)).size;
    }

    const batchId = newId();
    const resolvedId = this.resolveActivePaperId(paperId);
    if (!resolvedId) throw new LibraryError('NOT_FOUND', '未找到该文献条目。');

    this.transaction(() => {
      const row = this.requirePaperRow(resolvedId);
      if (row.deleted_at !== null) throw new LibraryError('VALIDATION', '请先恢复回收站中的条目再关联 PDF。');
      this.assertExpectedVersion(row, input.expectedVersion);
      const dup = this.db
        .prepare('SELECT id FROM papers WHERE digest = ? AND id != ? AND deleted_at IS NULL AND merged_into IS NULL')
        .get(digest, row.id) as { id: string } | undefined;
      if (dup) throw new LibraryError('VALIDATION', '该 PDF 已存在于文献库的另一条目中，请使用合并功能。');

      const before = {
        storage: row.storage, file_path: row.file_path, origin_path: row.origin_path,
        file_size: row.file_size, digest: row.digest,
      };
      const after = {
        storage: mode, file_path: filePath, origin_path: sourcePath,
        file_size: fileSize, digest,
      };
      this.db.prepare(`
        UPDATE papers SET storage = ?, file_path = ?, origin_path = ?, file_size = ?, digest = ?, version = version + 1, date_modified = ? WHERE id = ?
      `).run(mode, filePath, sourcePath, fileSize, digest, nowIso(), row.id);
      this.logChange({
        batchId, entityType: 'paper', entityId: row.id, paperId: row.id, action: 'paper.attachPdf',
        summary: `关联 PDF 到《${row.title}》`, before, after, sourceWindowId: input.sourceWindowId,
      });
      this.queueEvent({ paperIds: [row.id], collectionIds: [], tagsChanged: false, reason: 'paper.attachPdf', sourceWindowId: input.sourceWindowId, batchId });
    });
    return this.getPaper(resolvedId)!;
  }

  saveParsedStructure(
    paperId: string,
    data: {
      pageTexts?: string[];
      pageCount?: number;
      metadata?: PaperMetadataInput;
      parserRevision?: string;
      pageCountOnly?: boolean;
      forceMetadata?: boolean;
    },
  ): PaperRecord {
    const resolvedId = this.resolveActivePaperId(paperId);
    if (!resolvedId) throw new LibraryError('NOT_FOUND', '未找到该文献条目。');
    let changedFields = false;
    this.transaction(() => {
      const row = this.requirePaperRow(resolvedId);
      if (row.merged_into) return;
      if (data.pageTexts && data.pageTexts.length > 0) {
        this.indexPaperPagesUnlogged(row, data.pageTexts, data.pageCount, data.parserRevision);
      } else if (typeof data.pageCount === 'number') {
        this.db.prepare('UPDATE papers SET page_count = ? WHERE id = ?').run(data.pageCount, row.id);
      }

      const extra = parseJsonObjectLocal(row.extra_json);
      let titleAutoReplace = row.metadata_manual === 0 && extra.titleFromFileName === true && Boolean(data.metadata?.title?.trim());

      if (data.metadata && row.metadata_manual === 0) {
        const metaCols = metadataPatchToColumns(data.metadata);
        const sets: string[] = [];
        const vals: Array<string | number | null> = [];
        for (const [col, val] of Object.entries(metaCols)) {
          const blank = isBlankColumnValue((row as unknown as Record<string, unknown>)[col]);
          const canWrite = data.forceMetadata || blank || (col === 'title' && titleAutoReplace);
          if (canWrite) {
            if (val !== (row as unknown as Record<string, unknown>)[col]) {
              sets.push(`${col} = ?`);
              vals.push(bindVal(val) as string | number | null);
            }
          }
        }
        if (titleAutoReplace) {
          extra.titleFromFileName = false;
          sets.push('extra_json = ?');
          vals.push(JSON.stringify(extra));
        }
        if (sets.length > 0) {
          vals.push(row.id);
          this.db.prepare(`UPDATE papers SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
          syncPaperFts(this.db, row.id);
          changedFields = true;
        }
      }
      this.queueEvent({
        paperIds: [row.id],
        collectionIds: [],
        tagsChanged: false,
        reason: changedFields ? 'paper.metadata.autofill' : 'paper.indexed',
      });
    });
    return this.getPaper(resolvedId)!;
  }

  updatePaper(id: string, patch: PaperUpdateInput & { expectedVersion?: number; sourceWindowId?: number }): PaperRecord {
    const resolvedId = this.resolveActivePaperId(id);
    if (!resolvedId) throw new LibraryError('NOT_FOUND', '未找到该文献条目。');
    const batchId = newId();

    this.transaction(() => {
      const row = this.requirePaperRow(resolvedId);
      if (row.deleted_at !== null) throw new LibraryError('VALIDATION', '回收站中的条目不能编辑，请先恢复。');
      if (row.merged_into) throw new LibraryError('NOT_FOUND', '该条目已被合并到其他条目。');
      this.assertExpectedVersion(row, patch.expectedVersion);

      const metaCols = metadataPatchToColumns(patch);
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      for (const [col, val] of Object.entries(metaCols)) {
        const bound = bindVal(val);
        const current = (row as unknown as Record<string, unknown>)[col];
        if (current !== bound) {
          before[col] = current;
          after[col] = bound;
        }
      }
      const hasBiblioChange = Object.keys(after).length > 0;
      if (hasBiblioChange) {
        before.metadata_manual = row.metadata_manual;
        after.metadata_manual = 1;
      }

      let nonVersionBump = false;
      if (Object.prototype.hasOwnProperty.call(patch, 'starred') && patch.starred !== undefined) {
        const sv = patch.starred ? 1 : 0;
        if (sv !== row.starred) { after.starred = sv; nonVersionBump = true; }
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'rating') && patch.rating !== undefined) {
        const rv = patch.rating ?? null;
        if (rv !== null && (!Number.isInteger(rv) || rv < 0 || rv > 5)) throw new LibraryError('VALIDATION', '评分无效。');
        if (rv !== row.rating) { after.rating = rv; nonVersionBump = true; }
      }
      let readStateChanged = false;
      if (Object.prototype.hasOwnProperty.call(patch, 'readState') && patch.readState !== undefined) {
        if (!READ_STATES.has(patch.readState)) throw new LibraryError('VALIDATION', '阅读状态无效。');
        if (patch.readState !== row.read_state) {
          before.read_state = row.read_state;
          after.read_state = patch.readState;
          readStateChanged = true;
        }
      }

      const changedKeys = Object.keys(after);
      if (changedKeys.length === 0) return;

      const bumpVersion = hasBiblioChange || readStateChanged;
      const assignments = changedKeys.map(k => `${k} = ?`);
      const values: Array<string | number | null> = changedKeys.map(k => bindVal(after[k]) as string | number | null);
      assignments.push('date_modified = ?');
      values.push(nowIso());
      if (bumpVersion) assignments.push('version = version + 1');
      values.push(row.id);
      this.db.prepare(`UPDATE papers SET ${assignments.join(', ')} WHERE id = ?`).run(...values);
      if (hasBiblioChange) syncPaperFts(this.db, row.id);

      this.logChange({
        batchId,
        entityType: 'paper',
        entityId: row.id,
        paperId: row.id,
        action: 'paper.update',
        summary: `修改《${(after.title as string) ?? row.title}》的资料`,
        before,
        after,
        sourceWindowId: patch.sourceWindowId,
      });
      this.queueEvent({
        paperIds: [row.id],
        collectionIds: [],
        tagsChanged: false,
        reason: 'paper.update',
        sourceWindowId: patch.sourceWindowId,
        batchId,
      });
      void nonVersionBump;
    });
    return this.getPaper(resolvedId)!;
  }

  softDeletePapers(ids: string[], opts: { sourceWindowId?: number } = {}): number {
    const unique = [...new Set(ids)].slice(0, 5000).map(i => assertId(i, '条目 ID'));
    if (unique.length === 0) return 0;
    const batchId = newId();
    const affected: Array<{ id: string; deletedAt: string | null; version: number }> = [];
    this.transaction(() => {
      const now = nowIso();
      for (const id of unique) {
        const row = this.getPaperRow(id);
        if (!row || row.deleted_at !== null || row.merged_into !== null) continue;
        this.db.prepare('UPDATE papers SET deleted_at = ?, version = version + 1, date_modified = ? WHERE id = ?').run(now, now, id);
        affected.push({ id, deletedAt: row.deleted_at, version: row.version });
      }
      if (affected.length === 0) return;
      this.logChange({
        batchId, entityType: 'paper', entityId: affected[0].id, paperId: affected[0].id,
        action: 'paper.softDelete', summary: `移入回收站 ${affected.length} 个条目`,
        before: { items: affected }, after: null, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: affected.map(a => a.id), collectionIds: [], tagsChanged: false,
        reason: 'paper.softDelete', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return affected.length;
  }

  restoreFromTrash(ids: string[], opts: { sourceWindowId?: number } = {}): PaperRecord[] {
    const unique = [...new Set(ids)].slice(0, 5000).map(i => assertId(i, '条目 ID'));
    if (unique.length === 0) return [];
    const batchId = newId();
    const restoredIds: string[] = [];
    this.transaction(() => {
      const beforeItems: Array<{ id: string; deletedAt: string | null; storage: string; filePath: string | null }> = [];
      const now = nowIso();
      for (const id of unique) {
        const row = this.getPaperRow(id);
        if (!row || row.deleted_at === null || row.merged_into !== null) continue;
        if (row.digest) {
          const conflict = this.db
            .prepare('SELECT id FROM papers WHERE digest = ? AND id != ? AND deleted_at IS NULL AND merged_into IS NULL LIMIT 1')
            .get(row.digest, row.id);
          if (conflict) {
            throw new LibraryError('VALIDATION', `无法恢复《${row.title}》：文献库中已存在相同 PDF 的条目。`);
          }
        }
        this.db.prepare('UPDATE papers SET deleted_at = NULL, version = version + 1, date_modified = ? WHERE id = ?').run(now, row.id);
        syncPaperFts(this.db, row.id);
        restoredIds.push(row.id);
        beforeItems.push({ id: row.id, deletedAt: row.deleted_at, storage: row.storage, filePath: row.file_path });
      }
      if (restoredIds.length === 0) return;
      this.logChange({
        batchId, entityType: 'paper', entityId: restoredIds[0], paperId: restoredIds[0],
        action: 'paper.restoreFromTrash', summary: `从回收站恢复 ${restoredIds.length} 个条目`,
        before: { items: beforeItems, delta: { addedCollections: [], addedTags: [] } }, after: null,
        sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: restoredIds, collectionIds: [], tagsChanged: false,
        reason: 'paper.restoreFromTrash', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return restoredIds.map(id => this.getPaper(id)!).filter(Boolean);
  }

  permanentlyDeletePapers(
    ids: string[],
    options: { confirmed: boolean; sourceWindowId?: number },
  ): { deletedIds: string[]; quarantinedCount: number } {
    if (!options || options.confirmed !== true) {
      throw new LibraryError('VALIDATION', '彻底删除不可直接恢复，必须显式传入 confirmed: true 确认。');
    }
    const unique = [...new Set(ids)].slice(0, 5000).map(i => assertId(i, '条目 ID'));
    const snapshots: Array<{ row: RawRow; annotations: RawRow[]; memberships: Array<{ paper_id: string; collection_id: string; date_added: string }>; tagIds: string[]; tagRows: RawRow[]; readingState: RawRow | null; quarantine?: { from: string; to: string } }> = [];
    const movesToRun: Array<{ from: string; to: string }> = [];
    const batchId = newId();

    this.transaction(() => {
      for (const id of unique) {
        const row = this.getPaperRow(id);
        // Only trash items can be hard-deleted; linked originals are never touched.
        if (!row || row.deleted_at === null || row.merged_into !== null) continue;
        const annotations = this.db.prepare('SELECT * FROM annotations WHERE paper_id = ?').all(row.id) as unknown as RawRow[];
        const memberships = this.db.prepare('SELECT paper_id, collection_id, date_added FROM paper_collections WHERE paper_id = ?').all(row.id) as unknown as Array<{ paper_id: string; collection_id: string; date_added: string }>;
        const tagIds = (this.db.prepare('SELECT tag_id FROM paper_tags WHERE paper_id = ?').all(row.id) as unknown as Array<{ tag_id: string }>).map(r => r.tag_id);
        const tagRows = tagIds.length > 0
          ? (this.db.prepare(`SELECT * FROM tags WHERE id IN (${tagIds.map(() => '?').join(',')})`).all(...tagIds) as unknown as RawRow[])
          : [];
        const readingState = (this.db.prepare('SELECT * FROM reading_state WHERE paper_id = ?').get(row.id) as RawRow | undefined) ?? null;

        snapshots.push({
          row: { ...row } as unknown as RawRow,
          annotations: annotations.map(a => ({ ...a })),
          memberships,
          tagIds,
          tagRows,
          readingState: readingState ? { ...readingState } : null,
        });

        // Explicit FTS cleanup: virtual tables do NOT participate in FK cascades.
        removePaperFts(this.db, row.id);
        removePaperPages(this.db, row.id);
        this.db.prepare('DELETE FROM papers WHERE id = ?').run(row.id);
      }

      // Compute planned quarantine destinations (files moved only after COMMIT succeeds).
      for (const snap of snapshots) {
        const p = snap.row.file_path as string | null;
        if (snap.row.storage !== 'managed' || !p) continue;
        const stillReferenced = this.db.prepare('SELECT 1 AS x FROM papers WHERE file_path = ? LIMIT 1').get(p);
        if (stillReferenced) continue;
        let abs: string;
        try {
          abs = resolve(p.startsWith('files/') || p.startsWith('files\\') ? join(this.libraryRoot, p) : p);
        } catch {
          continue;
        }
        const managedDir = join(this.libraryRoot, 'files');
        if (!abs.startsWith(`${managedDir}\\`) && !abs.startsWith(`${managedDir}/`)) continue;
        if (!existsSync(abs)) continue;
        const to = join(this.libraryRoot, '.trash-files', `${snap.row.id}-${basename(abs)}`);
        snap.quarantine = { from: abs, to };
        movesToRun.push({ from: abs, to });
      }

      if (snapshots.length === 0) return;
      this.logChange({
        batchId,
        entityType: 'paper',
        entityId: snapshots[0].row.id as string,
        paperId: snapshots[0].row.id as string,
        action: 'paper.permanentlyDelete',
        summary: `彻底删除 ${snapshots.length} 个条目（可撤销恢复）`,
        before: { snapshots },
        after: null,
        sourceWindowId: options.sourceWindowId,
      });
      this.queueEvent({
        paperIds: snapshots.map(s => s.row.id as string), collectionIds: [], tagsChanged: false,
        reason: 'paper.permanentlyDelete', sourceWindowId: options.sourceWindowId, batchId,
      });
    });

    // Runs only if transaction committed (throw above skips this).
    this.scheduleAfterCommit(() => {
      const dir = join(this.libraryRoot, '.trash-files');
      for (const move of movesToRun) {
        try {
          if (!existsSync(move.from) || existsSync(move.to)) continue;
          mkdirSync(dir, { recursive: true });
          renameSync(move.from, move.to);
        } catch { /* best effort quarantine */ }
      }
    });

    return {
      deletedIds: snapshots.map(s => s.row.id as string),
      quarantinedCount: movesToRun.length,
    };
  }

  purgeTrashQuarantine(olderThanDays = 30): number {
    const qDir = join(this.libraryRoot, '.trash-files');
    if (!existsSync(qDir)) return 0;
    const cutoff = Date.now() - Math.max(0, olderThanDays) * 86400_000;
    let removed = 0;
    try {
      for (const name of readdirSync(qDir)) {
        const p = join(qDir, name);
        try {
          if (statSync(p).isFile() && statSync(p).mtimeMs < cutoff) {
            unlinkSync(p);
            removed += 1;
          }
        } catch { /* ignore locked files */ }
      }
    } catch { /* ignore */ }
    return removed;
  }

  findDuplicateIdsByDigest(digest: string): string[] {
    const rows = this.db.prepare('SELECT id FROM papers WHERE digest = ? AND merged_into IS NULL').all(digest) as unknown as Array<{ id: string }>;
    return rows.map(r => r.id);
  }

  getReadingState(paperId: string): ReadingStateRecord | null {
    const resolved = this.resolveActivePaperId(paperId) ?? paperId;
    const row = this.db.prepare('SELECT * FROM reading_state WHERE paper_id = ?').get(resolved) as unknown as ReadingStateRow | undefined;
    return row ? rowToReadingState(row) : null;
  }

  saveReadingState(
    paperId: string,
    state: { pageIndex?: number; offsetRatio?: number; zoom?: number; layout?: PaperLayout; scrollTop?: number },
  ): ReadingStateRecord {
    const resolved = this.resolveActivePaperId(paperId) ?? paperId;
    const existing = this.db.prepare('SELECT * FROM reading_state WHERE paper_id = ?').get(resolved) as unknown as ReadingStateRow | undefined;
    const now = nowIso();
    const pageIndex = Math.max(0, Math.trunc(state.pageIndex ?? existing?.page_index ?? 0));
    const offsetRatio = clamp01(state.offsetRatio ?? existing?.offset_ratio ?? 0);
    const zoom = Math.min(5, Math.max(0.25, Number(state.zoom ?? existing?.zoom ?? 1)));
    const layout = state.layout && LAYOUTS.has(state.layout) ? state.layout : ((existing?.layout as PaperLayout) ?? 'continuous');
    const scrollTop = Math.max(0, Number(state.scrollTop ?? existing?.scroll_top ?? 0));

    this.db.prepare(`
      INSERT INTO reading_state(paper_id, page_index, offset_ratio, zoom, layout, scroll_top, updated_at, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      ON CONFLICT(paper_id) DO UPDATE SET
        page_index = excluded.page_index,
        offset_ratio = excluded.offset_ratio,
        zoom = excluded.zoom,
        layout = excluded.layout,
        scroll_top = excluded.scroll_top,
        updated_at = excluded.updated_at,
        version = reading_state.version + 1
    `).run(resolved, pageIndex, offsetRatio, zoom, layout, scrollTop, now);
    this.db.prepare('UPDATE papers SET last_read_at = ? WHERE id = ?').run(now, resolved);
    const row = this.db.prepare('SELECT * FROM reading_state WHERE paper_id = ?').get(resolved) as unknown as ReadingStateRow;
    return rowToReadingState(row);
  }

  saveNoteIndex(
    paperId: string,
    input: { notePath: string; plainText: string; mtimeMs: number; expectedNoteVersion?: number },
  ): number {
    const resolved = this.resolveActivePaperId(paperId) ?? paperId;
    let nextVersion = 1;
    this.transaction(() => {
      const row = this.requirePaperRow(resolved);
      if (input.expectedNoteVersion !== undefined && row.note_version !== input.expectedNoteVersion) {
        throw new LibraryError('VERSION_CONFLICT', '笔记已在其他窗口中修改，请重新加载后再保存。', {
          noteVersion: row.note_version,
          noteMtimeMs: row.note_mtime_ms,
        });
      }
      nextVersion = row.note_version + 1;
      this.db.prepare(`
        UPDATE papers SET note_path = ?, note_plain_text = ?, note_mtime_ms = ?, note_version = ? WHERE id = ?
      `).run(input.notePath, input.plainText.slice(0, 2_000_000), input.mtimeMs, nextVersion, resolved);
      syncPaperFts(this.db, resolved);
      this.queueEvent({
        paperIds: [resolved], collectionIds: [], tagsChanged: false, reason: 'note.index',
      });
    });
    return nextVersion;
  }

  protected applyMembershipAndTagDeltas(
    paperIds: string[],
    collectionIds: string[],
    tagNames: string[],
  ): { addedCollections: Array<{ paperId: string; collectionId: string }>; addedTags: Array<{ paperId: string; tagId: string }>; createdTagIds: string[] } {
    const addedCollections: Array<{ paperId: string; collectionId: string }> = [];
    const addedTags: Array<{ paperId: string; tagId: string }> = [];
    const createdTagIds: string[] = [];
    const uniqueColIds = [...new Set(collectionIds)].filter(Boolean);

    for (const cid of uniqueColIds) {
      const exists = this.db.prepare('SELECT id FROM collections WHERE id = ?').get(cid);
      if (!exists) throw new LibraryError('VALIDATION', '目标文件夹不存在或已被删除。');
    }
    const colStmt = this.db.prepare('INSERT OR IGNORE INTO paper_collections(paper_id, collection_id, date_added) VALUES (?, ?, ?)');
    for (const pid of paperIds) {
      for (const cid of uniqueColIds) {
        const res = colStmt.run(pid, cid, nowIso());
        if (Number(res.changes) > 0) addedCollections.push({ paperId: pid, collectionId: cid });
      }
    }

    const tagIds = this.resolveTagIdsByNames(tagNames, createdTagIds);
    const tagStmt = this.db.prepare('INSERT OR IGNORE INTO paper_tags(paper_id, tag_id) VALUES (?, ?)');
    for (const pid of paperIds) {
      for (const tid of tagIds) {
        const res = tagStmt.run(pid, tid);
        if (Number(res.changes) > 0) addedTags.push({ paperId: pid, tagId: tid });
      }
    }
    return { addedCollections, addedTags, createdTagIds };
  }

  protected resolveTagIdsByNames(names: string[], createdTagIds?: string[]): string[] {
    const cleanNames = [...new Set(names.map(n => n.trim()).filter(Boolean))].slice(0, 200);
    const ids: string[] = [];
    for (const name of cleanNames) {
      if (name.length > 100) throw new LibraryError('VALIDATION', '标签名称过长（上限 100 字符）。');
      const existing = this.db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE').get(name) as { id: string } | undefined;
      if (existing) {
        ids.push(existing.id);
      } else {
        const id = newId();
        this.db.prepare('INSERT INTO tags(id, name, color) VALUES (?, ?, NULL)').run(id, name);
        ids.push(id);
        createdTagIds?.push(id);
      }
    }
    return ids;
  }

  protected deleteUnusedTags(tagIds: string[]): void {
    for (const tid of new Set(tagIds)) {
      this.db.prepare('DELETE FROM tags WHERE id = ? AND NOT EXISTS (SELECT 1 FROM paper_tags pt WHERE pt.tag_id = ?)').run(tid, tid);
    }
  }

  protected restoreDeletedPapersFromSnapshots(snapshots: Array<{
    row: RawRow;
    annotations: RawRow[];
    memberships: Array<{ paper_id: string; collection_id: string; date_added: string }>;
    tagIds: string[];
    tagRows: RawRow[];
    readingState: RawRow | null;
    quarantine?: { from: string; to: string };
  }>): { paperIds: string[]; quarantineMoves: Array<{ from: string; to: string }> } {
    const paperIds: string[] = [];
    const quarantineMoves: Array<{ from: string; to: string }> = [];
    for (const snap of snapshots) {
      const id = String(snap.row.id);
      const existing = this.getPaperRow(id);
      if (existing) continue; // Never overwrite an existing row.

      for (const t of snap.tagRows) {
        this.db.prepare('INSERT OR IGNORE INTO tags(id, name, color) VALUES (?, ?, ?)').run(
          String(t.id), String(t.name), t.color === null || t.color === undefined ? null : String(t.color),
        );
      }

      const cols = PAPER_COLUMN_NAMES.map(n => n);
      const vals = cols.map(n => {
        if (n === 'version') return Number(snap.row.version ?? 1) + 1;
        return bindVal(snap.row[n]);
      });
      this.db.prepare(`INSERT INTO papers(${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`).run(...vals);

      const annStmt = this.db.prepare(`
        INSERT OR IGNORE INTO annotations(id, paper_id, page_index, kind, color, rects_json, positions_json, text, note, tags_json, origin, pdf_ref_id, anchor_status, created_at, updated_at, deleted_at, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const a of snap.annotations) {
        annStmt.run(
          bindVal(a.id), bindVal(id), bindVal(a.page_index), bindVal(a.kind), bindVal(a.color),
          bindVal(a.rects_json), bindVal(a.positions_json), bindVal(a.text), bindVal(a.note),
          bindVal(a.tags_json), bindVal(a.origin), bindVal(a.pdf_ref_id), bindVal(a.anchor_status),
          bindVal(a.created_at), bindVal(a.updated_at), bindVal(a.deleted_at), bindVal(a.version ?? 1),
        );
      }

      const memStmt = this.db.prepare(`
        INSERT OR IGNORE INTO paper_collections(paper_id, collection_id, date_added)
        SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM collections c WHERE c.id = ?)
      `);
      for (const m of snap.memberships) {
        memStmt.run(m.paper_id, m.collection_id, m.date_added, m.collection_id);
      }

      const ptStmt = this.db.prepare(`
        INSERT OR IGNORE INTO paper_tags(paper_id, tag_id)
        SELECT ?, ? WHERE EXISTS (SELECT 1 FROM tags t WHERE t.id = ?)
      `);
      for (const tid of snap.tagIds) ptStmt.run(id, tid, tid);

      if (snap.readingState) {
        const r = snap.readingState;
        this.db.prepare(`
          INSERT OR IGNORE INTO reading_state(paper_id, page_index, offset_ratio, zoom, layout, scroll_top, updated_at, version)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, bindVal(r.page_index), bindVal(r.offset_ratio), bindVal(r.zoom), bindVal(r.layout), bindVal(r.scroll_top), bindVal(r.updated_at), bindVal(r.version ?? 1));
      }

      syncPaperFts(this.db, id);
      restorePaperPagesFromCache(this.db, id, snap.row.digest as string | null);
      paperIds.push(id);
      if (snap.quarantine) {
        const move = snap.quarantine;
        quarantineMoves.push(move);
      }
    }
    return { paperIds, quarantineMoves };
  }
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function parseJsonObjectLocal(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

