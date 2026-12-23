import type {
  AnnotationInput,
  AnnotationKind,
  AnnotationRecord,
  AnnotationUpdateInput,
  DeepLinkTarget,
} from './types';
import { LibraryError } from './types';
import { StoreTaxonomy } from './store-taxonomy';
import { nowIso, type RawRow } from './store-core';
import { bindVal, rowToAnnotation, type AnnotationRow } from './mappers';
import { assertColor, assertId, assertText, newId, parseRects } from './util';
import { stringArray } from './store-papers';

const ANNOTATION_KINDS: ReadonlySet<string> = new Set(['highlight', 'underline', 'strikethrough', 'note', 'area']);
const ANCHOR_STATUSES: ReadonlySet<string> = new Set(['anchored', 'unanchored', 'orphaned']);
const ORIGINS: ReadonlySet<string> = new Set(['user', 'import', 'pdf', 'ai']);

function normalizeAnnotationInput(input: AnnotationInput): {
  pageIndex: number;
  kind: string;
  color: string;
  rectsJson: string;
  positionsJson: string | null;
  text: string;
  note: string;
  tagsJson: string;
  origin: string;
  pdfRefId: string | null;
  anchorStatus: string;
} {
  if (!Number.isInteger(input.pageIndex) || input.pageIndex < 0 || input.pageIndex > 100000) {
    throw new LibraryError('VALIDATION', '批注页码无效。');
  }
  if (!input.kind || !ANNOTATION_KINDS.has(input.kind)) throw new LibraryError('VALIDATION', '批注类型无效。');
  const color = assertColor(input.color, '批注颜色');
  const rects = input.rects.length === 0 && input.kind === 'note' ? [] : parseRects(input.rects);
  let positionsJson: string | null = null;
  if (input.positions !== undefined && input.positions !== null) {
    if (typeof input.positions !== 'object' || Array.isArray(input.positions)) {
      throw new LibraryError('VALIDATION', '批注锚点信息无效。');
    }
    const s = JSON.stringify(input.positions);
    if (s.length > 500000) throw new LibraryError('VALIDATION', '批注锚点信息过大。');
    positionsJson = s;
  }
  const text = input.text ? assertText(input.text, '引用文本', 200000) : '';
  const note = input.note ? assertText(input.note, '批注笔记', 200000) : '';
  const tags = input.tags ? stringArray(input.tags, '批注标签', 100, 100) : [];
  const origin = input.origin ?? 'user';
  if (!ORIGINS.has(origin)) throw new LibraryError('VALIDATION', '批注来源无效。');
  const anchorStatus = input.anchorStatus ?? 'anchored';
  if (!ANCHOR_STATUSES.has(anchorStatus)) throw new LibraryError('VALIDATION', '批注锚定状态无效。');
  const pdfRefId = input.pdfRefId ? assertText(input.pdfRefId, 'PDF 批注引用', 200) : null;

  return {
    pageIndex: input.pageIndex,
    kind: input.kind,
    color,
    rectsJson: JSON.stringify(rects),
    positionsJson,
    text,
    note,
    tagsJson: JSON.stringify(tags),
    origin,
    pdfRefId,
    anchorStatus,
  };
}

export class StoreAnnotations extends StoreTaxonomy {
  listAnnotations(paperId: string, opts: { includeDeleted?: boolean } = {}): AnnotationRecord[] {
    const resolved = this.resolveActivePaperId(paperId) ?? paperId;
    const where = opts.includeDeleted ? 'paper_id = ?' : 'paper_id = ? AND deleted_at IS NULL';
    const rows = this.db
      .prepare(`SELECT * FROM annotations WHERE ${where} ORDER BY page_index ASC, created_at ASC, rowid ASC`)
      .all(resolved) as unknown as AnnotationRow[];
    return rows.map(rowToAnnotation);
  }

  listAllAnnotations(opts: { includeTrashedPapers?: boolean } = {}): AnnotationRecord[] {
    const paperFilter = opts.includeTrashedPapers
      ? '1=1'
      : 'p.deleted_at IS NULL AND p.merged_into IS NULL';
    const rows = this.db.prepare(`
      SELECT a.* FROM annotations a
      JOIN papers p ON p.id = a.paper_id
      WHERE a.deleted_at IS NULL AND ${paperFilter}
      ORDER BY a.created_at DESC
    `).all() as unknown as AnnotationRow[];
    return rows.map(rowToAnnotation);
  }

  getAnnotation(id: string): AnnotationRecord | null {
    const row = this.db.prepare('SELECT * FROM annotations WHERE id = ?').get(id) as unknown as AnnotationRow | undefined;
    return row ? rowToAnnotation(row) : null;
  }

  createAnnotation(
    paperId: string,
    input: AnnotationInput,
    opts: { sourceWindowId?: number } = {},
  ): AnnotationRecord {
    const resolved = this.resolveActivePaperId(paperId);
    if (!resolved) throw new LibraryError('NOT_FOUND', '未找到批注所属文献。');
    const norm = normalizeAnnotationInput(input);
    const id = input.id ? assertId(input.id, '批注 ID') : newId();
    const batchId = newId();

    this.transaction(() => {
      const paper = this.requirePaperRow(resolved);
      if (paper.deleted_at !== null) throw new LibraryError('VALIDATION', '回收站中的文献不能新增批注。');
      const dup = this.db.prepare('SELECT id FROM annotations WHERE id = ?').get(id);
      if (dup) throw new LibraryError('VALIDATION', '批注 ID 已存在。');

      this.insertAnnotationRow(id, resolved, norm);
      this.logChange({
        batchId, entityType: 'annotation', entityId: id, paperId: resolved,
        action: 'annotation.create', summary: '新建批注', before: null, after: { id },
        sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: [resolved], collectionIds: [], tagsChanged: false,
        reason: 'annotation.create', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });

    return this.getAnnotation(id)!;
  }

  protected insertAnnotationRow(id: string, paperId: string, norm: ReturnType<typeof normalizeAnnotationInput>): void {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO annotations(id, paper_id, page_index, kind, color, rects_json, positions_json, text, note, tags_json, origin, pdf_ref_id, anchor_status, created_at, updated_at, deleted_at, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)
    `).run(
      id, paperId, norm.pageIndex, norm.kind, norm.color, norm.rectsJson, norm.positionsJson,
      norm.text, norm.note, norm.tagsJson, norm.origin, norm.pdfRefId, norm.anchorStatus, now, now,
    );
  }

  updateAnnotation(
    id: string,
    patch: AnnotationUpdateInput & { expectedVersion?: number; sourceWindowId?: number },
  ): AnnotationRecord {
    const batchId = newId();
    this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM annotations WHERE id = ? AND deleted_at IS NULL').get(id) as unknown as AnnotationRow | undefined;
      if (!row) throw new LibraryError('NOT_FOUND', '批注不存在或已被删除。');
      if (patch.expectedVersion !== undefined && row.version !== patch.expectedVersion) {
        throw new LibraryError('VERSION_CONFLICT', '该批注已在其他窗口中修改，请刷新后再编辑。', rowToAnnotation(row));
      }

      const after: Record<string, unknown> = {};
      if (patch.color !== undefined) after.color = assertColor(patch.color, '批注颜色');
      if (patch.note !== undefined) after.note = assertText(patch.note, '批注笔记', 200000);
      if (patch.text !== undefined) after.text = assertText(patch.text, '引用文本', 200000);
      if (patch.tags !== undefined) after.tags_json = JSON.stringify(stringArray(patch.tags, '批注标签', 100, 100));
      if (patch.rects !== undefined) {
        const kind = row.kind as AnnotationKind;
        after.rects_json = JSON.stringify(patch.rects.length === 0 && kind === 'note' ? [] : parseRects(patch.rects));
      }
      if (patch.positions !== undefined) {
        after.positions_json = patch.positions === null ? null : JSON.stringify(patch.positions);
      }
      if (patch.anchorStatus !== undefined) {
        if (!ANCHOR_STATUSES.has(patch.anchorStatus)) throw new LibraryError('VALIDATION', '批注锚定状态无效。');
        after.anchor_status = patch.anchorStatus;
      }

      const before: Record<string, unknown> = {};
      const sets: string[] = [];
      const vals: Array<string | number | null> = [];
      for (const [col, val] of Object.entries(after)) {
        const cur = (row as unknown as Record<string, unknown>)[col] ?? null;
        const bound = val === null ? null : String(val);
        if (cur !== bound) {
          before[col] = cur;
          sets.push(`${col} = ?`);
          vals.push(bound);
        }
      }
      if (sets.length === 0) return;
      sets.push('version = version + 1', 'updated_at = ?');
      vals.push(nowIso(), row.id);
      this.db.prepare(`UPDATE annotations SET ${sets.join(', ')} WHERE id = ?`).run(...vals);

      this.logChange({
        batchId, entityType: 'annotation', entityId: row.id, paperId: row.paper_id,
        action: 'annotation.update', summary: '修改批注', before, after,
        sourceWindowId: patch.sourceWindowId,
      });
      this.queueEvent({
        paperIds: [row.paper_id], collectionIds: [], tagsChanged: false,
        reason: 'annotation.update', sourceWindowId: patch.sourceWindowId, batchId,
      });
    });
    const updated = this.getAnnotation(id);
    if (!updated) throw new LibraryError('NOT_FOUND', '批注不存在。');
    return updated;
  }

  deleteAnnotations(ids: string[], opts: { sourceWindowId?: number } = {}): number {
    const unique = [...new Set(ids.map(i => assertId(i, '批注 ID')))].slice(0, 5000);
    if (unique.length === 0) return 0;
    const batchId = newId();
    const paperIds = new Set<string>();
    let count = 0;
    this.transaction(() => {
      const now = nowIso();
      const stmt = this.db.prepare('UPDATE annotations SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND deleted_at IS NULL');
      for (const id of unique) {
        const res = stmt.run(now, now, id);
        if (Number(res.changes) > 0) count += 1;
      }
      if (count === 0) return;
      const rows = this.db.prepare(`SELECT id, paper_id FROM annotations WHERE id IN (${unique.map(() => '?').join(',')})`).all(...unique) as unknown as Array<{ id: string; paper_id: string }>;
      for (const r of rows) paperIds.add(r.paper_id);
      this.logChange({
        batchId, entityType: 'annotation', entityId: unique[0], paperId: [...paperIds][0] ?? null,
        action: 'annotation.delete', summary: `删除 ${count} 条批注`, before: { ids: unique }, after: null,
        sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: [...paperIds], collectionIds: [], tagsChanged: false,
        reason: 'annotation.delete', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return count;
  }

  restoreAnnotations(ids: string[], opts: { sourceWindowId?: number } = {}): number {
    const unique = [...new Set(ids.map(i => assertId(i, '批注 ID')))].slice(0, 5000);
    if (unique.length === 0) return 0;
    const batchId = newId();
    const paperIds = new Set<string>();
    let count = 0;
    this.transaction(() => {
      const now = nowIso();
      const stmt = this.db.prepare('UPDATE annotations SET deleted_at = NULL, updated_at = ?, version = version + 1 WHERE id = ? AND deleted_at IS NOT NULL');
      const restoredIds: string[] = [];
      for (const id of unique) {
        const res = stmt.run(now, id);
        if (Number(res.changes) > 0) { count += 1; restoredIds.push(id); }
      }
      if (restoredIds.length === 0) return;
      const rows = this.db.prepare(`SELECT id, paper_id FROM annotations WHERE id IN (${restoredIds.map(() => '?').join(',')})`).all(...restoredIds) as unknown as Array<{ id: string; paper_id: string }>;
      for (const r of rows) paperIds.add(r.paper_id);
      this.logChange({
        batchId, entityType: 'annotation', entityId: restoredIds[0], paperId: [...paperIds][0] ?? null,
        action: 'annotation.restore', summary: `恢复 ${restoredIds.length} 条批注`, before: { ids: restoredIds }, after: null,
        sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: [...paperIds], collectionIds: [], tagsChanged: false,
        reason: 'annotation.restore', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return count;
  }

  upsertImportedPdfAnnotations(
    paperId: string,
    items: AnnotationInput[],
  ): { created: number; updated: number; skipped: number } {
    const resolved = this.resolveActivePaperId(paperId);
    if (!resolved) throw new LibraryError('NOT_FOUND', '未找到批注所属文献。');
    let created = 0;
    let updated = 0;
    let skipped = 0;

    this.transaction(() => {
      for (const raw of items.slice(0, 10000)) {
        if (!raw.pdfRefId) { skipped += 1; continue; }
        const norm = normalizeAnnotationInput({ ...raw, origin: raw.origin ?? 'pdf' });
        const existing = this.db.prepare(`
          SELECT * FROM annotations WHERE paper_id = ? AND pdf_ref_id = ?
          ORDER BY (deleted_at IS NULL) DESC, created_at DESC LIMIT 1
        `).get(resolved, norm.pdfRefId) as unknown as AnnotationRow | undefined;

        if (existing && existing.deleted_at !== null) {
          // Respect user deletion of imported PDF annotations; never resurrect on re-open.
          skipped += 1;
          continue;
        }
        if (existing) {
          const changed =
            existing.color !== norm.color ||
            existing.rects_json !== norm.rectsJson ||
            existing.text !== norm.text ||
            (existing.positions_json ?? null) !== (norm.positionsJson ?? null) ||
            existing.page_index !== norm.pageIndex;
          if (!changed) {
            skipped += 1;
            continue;
          }
          this.db.prepare(`
            UPDATE annotations SET color = ?, rects_json = ?, text = ?, positions_json = ?, page_index = ?, updated_at = ?, version = version + 1
            WHERE id = ?
          `).run(norm.color, norm.rectsJson, norm.text, norm.positionsJson, norm.pageIndex, nowIso(), existing.id);
          updated += 1;
        } else {
          const id = newId();
          this.insertAnnotationRow(id, resolved, norm);
          created += 1;
        }
      }
      if (created + updated > 0) {
        this.queueEvent({ paperIds: [resolved], collectionIds: [], tagsChanged: false, reason: 'annotation.pdfSync' });
      }
    });
    return { created, updated, skipped };
  }

  /**
   * Deep-link target resolution that survives merges (`merged_into` chain) and soft-deletes
   * (returns text snapshot + rects even when `deleted_at` is set).
   */
  getDeepLinkTarget(annotationId: string, requestedPaperId?: string | null): DeepLinkTarget {
    assertId(annotationId, '批注 ID');
    const row = this.db.prepare('SELECT * FROM annotations WHERE id = ?').get(annotationId) as unknown as AnnotationRow | undefined;
    if (!row) throw new LibraryError('NOT_FOUND', '该批注已被彻底删除，无法定位。');
    const fromRow = this.resolveActivePaperId(row.paper_id) ?? row.paper_id;
    const paperId = requestedPaperId ? (this.resolveActivePaperId(requestedPaperId) ?? fromRow) : fromRow;
    const ann = rowToAnnotation(row);
    return {
      paperId,
      requestedPaperId: requestedPaperId ?? row.paper_id,
      pageIndex: ann.pageIndex,
      annotationId: ann.id,
      annotationDeleted: ann.deletedAt !== null,
      annotation: ann,
      snapshotText: ann.text || null,
      rects: ann.rects,
    };
  }

  protected updateAnnotationColumns(id: string, columns: Record<string, unknown>): void {
    const keys = Object.keys(columns);
    if (keys.length === 0) return;
    const sets = keys.map(k => `${k} = ?`);
    const vals = keys.map(k => bindVal(columns[k]) as string | number | null);
    sets.push('version = version + 1', 'updated_at = ?');
    vals.push(nowIso(), id);
    this.db.prepare(`UPDATE annotations SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  }

  protected getRawAnnotationsByIds(ids: string[]): RawRow[] {
    if (ids.length === 0) return [];
    return this.db.prepare(`SELECT * FROM annotations WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as unknown as RawRow[];
  }
}
