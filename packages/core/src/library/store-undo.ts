import type { UndoResult } from './types';
import { LibraryError } from './types';
import { StoreAnnotations } from './store-annotations';
import { PAPER_COLUMN_NAMES, nowIso, parseJsonOr, type ChangeLogRow, type RawRow } from './store-core';
import { restoreQuarantinedFileSync } from './files';
import { bindVal } from './mappers';
import { syncPaperFts } from './fts';
import { assertColor, assertId, newId } from './util';

interface UndoContext {
  paperIds: Set<string>;
  collectionIds: Set<string>;
  tagsChanged: boolean;
}

const PAPER_COL_SET = new Set<string>(PAPER_COLUMN_NAMES as readonly string[]);
const SAFE_ANNOTATION_COLS = new Set(['color', 'note', 'text', 'tags_json', 'rects_json', 'positions_json', 'anchor_status']);
const SAFE_COLLECTION_COLS = new Set(['name', 'parent_id', 'color', 'sort_index']);

interface PaperRestoreItem {
  id: string;
  deletedAt: string | null;
  storage?: string;
  filePath?: string | null;
}

interface MembershipDelta {
  paperId: string;
  collectionId: string;
}

interface TagDelta {
  paperId: string;
  tagId: string;
}

interface HardDeleteSnapshot {
  row: RawRow;
  annotations: RawRow[];
  memberships: Array<{ paper_id: string; collection_id: string; date_added: string }>;
  tagIds: string[];
  tagRows: RawRow[];
  readingState: RawRow | null;
  quarantine?: { from: string; to: string };
}

export class StoreUndo extends StoreAnnotations {
  canUndo(): boolean {
    return this.getUndoSummary() !== null;
  }

  getUndoSummary(): string | null {
    const row = this.db
      .prepare("SELECT summary FROM change_log WHERE undone_at IS NULL AND entity_type != 'audit' ORDER BY id DESC LIMIT 1")
      .get() as { summary: string } | undefined;
    return row ? row.summary : null;
  }

  undoLastBatch(opts: { sourceWindowId?: number } = {}): UndoResult {
    this.assertOpen();
    const row = this.db
      .prepare("SELECT batch_id FROM change_log WHERE undone_at IS NULL AND entity_type != 'audit' ORDER BY id DESC LIMIT 1")
      .get() as { batch_id: string } | undefined;
    if (!row) return { undone: false, batchId: null, summary: null, affectedPaperIds: [] };
    return this.undoBatch(row.batch_id, opts);
  }

  undoBatch(batchId: string, opts: { sourceWindowId?: number } = {}): UndoResult {
    assertId(batchId, '批次 ID');
    return this.transaction(() => {
      const rows = this.db
        .prepare("SELECT * FROM change_log WHERE batch_id = ? AND undone_at IS NULL AND entity_type != 'audit' ORDER BY id DESC")
        .all(batchId) as unknown as ChangeLogRow[];
      if (rows.length === 0) return { undone: false, batchId, summary: null, affectedPaperIds: [] };

      const ctx: UndoContext = { paperIds: new Set<string>(), collectionIds: new Set<string>(), tagsChanged: false };
      for (const row of rows) {
        this.applyInverse(row, ctx);
      }

      const now = nowIso();
      this.db.prepare('UPDATE change_log SET undone_at = ? WHERE batch_id = ? AND undone_at IS NULL').run(now, batchId);
      const summary = rows[0]?.summary ?? '';
      this.logChange({
        batchId: newId(),
        entityType: 'audit',
        entityId: batchId,
        action: 'undo',
        paperId: null,
        summary: `撤销：${summary}`,
        before: null,
        after: { undoneBatchId: batchId },
        sourceWindowId: opts.sourceWindowId ?? null,
        undoneAt: now,
      });
      this.queueEvent({
        paperIds: [...ctx.paperIds],
        collectionIds: [...ctx.collectionIds],
        tagsChanged: ctx.tagsChanged,
        reason: 'undo',
        sourceWindowId: opts.sourceWindowId,
        batchId,
      });

      return { undone: true, batchId, summary, affectedPaperIds: [...ctx.paperIds] };
    });
  }

  private applyInverse(row: ChangeLogRow, ctx: UndoContext): void {
    const before = parseJsonOr<Record<string, unknown> | null>(row.before_json, null);
    const after = parseJsonOr<Record<string, unknown> | null>(row.after_json, null);
    const now = nowIso();

    switch (row.action) {
      case 'paper.import': {
        const id = String(after?.id ?? row.paper_id ?? '');
        if (id) {
          this.db.prepare('UPDATE papers SET deleted_at = COALESCE(deleted_at, ?), version = version + 1, date_modified = ? WHERE id = ?')
            .run(now, now, id);
          ctx.paperIds.add(id);
        }
        return;
      }
      case 'paper.importExisting': {
        const p = after as unknown as { paperId: string; addedCollections?: MembershipDelta[]; addedTags?: TagDelta[]; createdTagIds?: string[] };
        this.removeDeltaMemberships(p.addedCollections ?? [], p.addedTags ?? [], ctx);
        this.deleteUnusedTags(p.createdTagIds ?? []);
        return;
      }
      case 'paper.restoreFromTrash': {
        const b = before as unknown as { items?: PaperRestoreItem[]; delta?: { addedCollections?: MembershipDelta[]; addedTags?: TagDelta[] } } | null;
        for (const item of b?.items ?? []) {
          this.restoreTrashedPaperRow(item, now);
          ctx.paperIds.add(item.id);
        }
        if (b?.delta) {
          this.removeDeltaMemberships(b.delta.addedCollections ?? [], b.delta.addedTags ?? [], ctx);
          ctx.tagsChanged = true;
        }
        return;
      }
      case 'paper.importPlaceholder': {
        const b = before as unknown as { columns?: Record<string, unknown>; delta?: { addedCollections?: MembershipDelta[]; addedTags?: TagDelta[] } } | null;
        if (row.paper_id && b?.columns) {
          this.restorePaperColumns(row.paper_id, b.columns, now, false);
          ctx.paperIds.add(row.paper_id);
        }
        if (b?.delta) {
          this.removeDeltaMemberships(b.delta.addedCollections ?? [], b.delta.addedTags ?? [], ctx);
          ctx.tagsChanged = true;
        }
        return;
      }
      case 'paper.attachPdf': {
        if (row.paper_id && before) {
          this.restorePaperColumns(row.paper_id, before, now, false);
          syncPaperFts(this.db, row.paper_id);
          ctx.paperIds.add(row.paper_id);
        }
        return;
      }
      case 'paper.update': {
        if (row.paper_id && before) {
          this.restorePaperColumns(row.paper_id, before, now, false);
          syncPaperFts(this.db, row.paper_id);
          ctx.paperIds.add(row.paper_id);
        }
        return;
      }
      case 'paper.softDelete': {
        const items = (before?.items as PaperRestoreItem[] | undefined) ?? [];
        for (const item of items) {
          this.restoreTrashedPaperRow({ id: item.id, deletedAt: null }, now);
          ctx.paperIds.add(item.id);
        }
        return;
      }
      case 'paper.permanentlyDelete': {
        const snapshots = (before?.snapshots as HardDeleteSnapshot[] | undefined) ?? [];
        const res = this.restoreDeletedPapersFromSnapshots(snapshots);
        for (const pid of res.paperIds) ctx.paperIds.add(pid);
        ctx.tagsChanged = true;
        this.scheduleAfterCommit(() => {
          for (const m of res.quarantineMoves) restoreQuarantinedFileSync(m);
        });
        return;
      }
      case 'paper.collections.add': {
        const added = (after?.added as MembershipDelta[] | undefined) ?? [];
        const del = this.db.prepare('DELETE FROM paper_collections WHERE paper_id = ? AND collection_id = ?');
        for (const a of added) {
          del.run(a.paperId, a.collectionId);
          ctx.paperIds.add(a.paperId);
          ctx.collectionIds.add(a.collectionId);
        }
        return;
      }
      case 'paper.collections.remove': {
        const removed = (before?.removed as Array<MembershipDelta & { dateAdded?: string }> | undefined) ?? [];
        const ins = this.db.prepare(`
          INSERT OR IGNORE INTO paper_collections(paper_id, collection_id, date_added)
          SELECT ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM papers p WHERE p.id = ?)
            AND EXISTS (SELECT 1 FROM collections c WHERE c.id = ?)
        `);
        for (const r of removed) {
          ins.run(r.paperId, r.collectionId, r.dateAdded ?? now, r.paperId, r.collectionId);
          ctx.paperIds.add(r.paperId);
          ctx.collectionIds.add(r.collectionId);
        }
        return;
      }
      case 'paper.tags.add': {
        const p = after as unknown as { addedTags?: TagDelta[]; createdTagIds?: string[] } | null;
        this.removeDeltaTags(p?.addedTags ?? [], ctx);
        this.deleteUnusedTags(p?.createdTagIds ?? []);
        ctx.tagsChanged = true;
        return;
      }
      case 'paper.tags.remove': {
        const removed = (before?.removed as TagDelta[] | undefined) ?? [];
        this.restoreRemovedTags(removed, now, ctx);
        return;
      }
      case 'collection.create': {
        const id = String(after?.id ?? row.entity_id);
        this.undoCollectionCreate(id, ctx);
        return;
      }
      case 'collection.update': {
        if (before) {
          const safe: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(before)) {
            if (SAFE_COLLECTION_COLS.has(k)) safe[k] = v;
          }
          if (safe.parent_id !== undefined) {
            this.assertNoCollectionCycle(row.entity_id, String(safe.parent_id ?? ''));
          }
          if (safe.name !== undefined || safe.parent_id !== undefined) {
            const cur = this.db.prepare('SELECT parent_id, name FROM collections WHERE id = ?').get(row.entity_id) as { parent_id: string; name: string } | undefined;
            if (cur) {
              const p = safe.parent_id !== undefined ? String(safe.parent_id) : cur.parent_id;
              const n = safe.name !== undefined ? String(safe.name) : cur.name;
              this.assertCollectionNameFree(p, n, row.entity_id);
            }
          }
          const keys = Object.keys(safe);
          if (keys.length > 0) {
            this.db.prepare(`UPDATE collections SET ${keys.map(k => `${k} = ?`).join(', ')}, version = version + 1, date_modified = ? WHERE id = ?`)
              .run(...keys.map(k => (safe[k] === null ? null : String(safe[k])) as string | number | null), now, row.entity_id);
          }
          ctx.collectionIds.add(row.entity_id);
        }
        return;
      }
      case 'collection.delete': {
        const b = before as unknown as { collections?: RawRow[]; memberships?: Array<{ paper_id: string; collection_id: string; date_added: string }> } | null;
        const cols = this.db.prepare(`
          INSERT OR IGNORE INTO collections(id, parent_id, name, color, sort_index, version, date_added, date_modified)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const c of b?.collections ?? []) {
          cols.run(
            String(c.id), String(c.parent_id ?? ''), String(c.name), (c.color as string | null) ?? null,
            Number(c.sort_index ?? 0), Number(c.version ?? 1) + 1, String(c.date_added ?? now), String(c.date_modified ?? now),
          );
          ctx.collectionIds.add(String(c.id));
        }
        const mem = this.db.prepare(`
          INSERT OR IGNORE INTO paper_collections(paper_id, collection_id, date_added)
          SELECT ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM papers p WHERE p.id = ?)
            AND EXISTS (SELECT 1 FROM collections c WHERE c.id = ?)
        `);
        for (const m of b?.memberships ?? []) {
          mem.run(m.paper_id, m.collection_id, m.date_added, m.paper_id, m.collection_id);
          ctx.paperIds.add(m.paper_id);
          ctx.collectionIds.add(m.collection_id);
        }
        return;
      }
      case 'tag.update': {
        const tagRow = this.db.prepare('SELECT id, name, color FROM tags WHERE id = ?').get(row.entity_id) as { id: string; name: string; color: string | null } | undefined;
        if (tagRow && before) {
          if (typeof before.name === 'string') {
            const dup = this.db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE AND id != ?').get(before.name, row.entity_id);
            if (dup) throw new LibraryError('VALIDATION', `无法撤销标签重命名：名称「${before.name}」已被其他标签使用。`);
            this.db.prepare('UPDATE tags SET name = ? WHERE id = ?').run(before.name, row.entity_id);
          }
          if (Object.prototype.hasOwnProperty.call(before, 'color')) {
            const c = before.color === null ? null : assertColor(before.color, '标签颜色');
            this.db.prepare('UPDATE tags SET color = ? WHERE id = ?').run(c, row.entity_id);
          }
          ctx.tagsChanged = true;
        }
        return;
      }
      case 'tag.delete': {
        const b = before as unknown as { tag?: { id: string; name: string; color: string | null }; paperIds?: string[] } | null;
        const t = b?.tag;
        if (t) {
          const dup = this.db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE AND id != ?').get(t.name, t.id);
          if (dup) throw new LibraryError('VALIDATION', `无法撤销删除标签：名称「${t.name}」已被新标签占用。`);
          this.db.prepare('INSERT OR IGNORE INTO tags(id, name, color) VALUES (?, ?, ?)').run(t.id, t.name, t.color);
          const ins = this.db.prepare(`
            INSERT OR IGNORE INTO paper_tags(paper_id, tag_id)
            SELECT ?, ? WHERE EXISTS (SELECT 1 FROM papers p WHERE p.id = ?)
          `);
          for (const pid of b.paperIds ?? []) {
            ins.run(pid, t.id, pid);
            ctx.paperIds.add(pid);
          }
          ctx.tagsChanged = true;
        }
        return;
      }
      case 'annotation.create': {
        const id = String(after?.id ?? row.entity_id);
        this.db.prepare('UPDATE annotations SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?, version = version + 1 WHERE id = ?').run(now, now, id);
        if (row.paper_id) ctx.paperIds.add(row.paper_id);
        return;
      }
      case 'annotation.update': {
        if (before) {
          const safe: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(before)) {
            if (SAFE_ANNOTATION_COLS.has(k)) safe[k] = v;
          }
          this.updateAnnotationColumns(row.entity_id, safe);
        }
        if (row.paper_id) ctx.paperIds.add(row.paper_id);
        return;
      }
      case 'annotation.delete': {
        const ids = (before?.ids as string[] | undefined) ?? [];
        const stmt = this.db.prepare('UPDATE annotations SET deleted_at = NULL, updated_at = ?, version = version + 1 WHERE id = ? AND deleted_at IS NOT NULL');
        for (const id of ids) stmt.run(now, id);
        if (row.paper_id) ctx.paperIds.add(row.paper_id);
        this.addPaperIdsFromAnnotations(ids, ctx);
        return;
      }
      case 'annotation.restore': {
        const ids = (before?.ids as string[] | undefined) ?? [];
        const stmt = this.db.prepare('UPDATE annotations SET deleted_at = COALESCE(deleted_at, ?), updated_at = ?, version = version + 1 WHERE id = ?');
        for (const id of ids) stmt.run(now, now, id);
        this.addPaperIdsFromAnnotations(ids, ctx);
        return;
      }
      case 'merge': {
        this.applyMergeInverse(row, before, after, ctx, now);
        return;
      }
      default:
        return;
    }
  }

  private restoreTrashedPaperRow(item: PaperRestoreItem, now: string): void {
    const row = this.getPaperRow(item.id);
    if (!row) return;
    let nextDigest = row.digest;
    if (item.deletedAt === null && row.digest) {
      const conflict = this.db.prepare('SELECT id FROM papers WHERE digest = ? AND id != ? AND deleted_at IS NULL AND merged_into IS NULL LIMIT 1')
        .get(row.digest, row.id);
      if (conflict) nextDigest = null; // Keep restored metadata/annotations without colliding with active duplicate digest.
    }
    const assignments = ['deleted_at = ?', 'digest = ?', 'version = version + 1', 'date_modified = ?'];
    const vals: Array<string | number | null> = [item.deletedAt, nextDigest, now];
    if (item.storage !== undefined) {
      assignments.push('storage = ?');
      vals.push(item.storage);
    }
    if (item.filePath !== undefined) {
      assignments.push('file_path = ?');
      vals.push(item.filePath);
    }
    vals.push(item.id);
    this.db.prepare(`UPDATE papers SET ${assignments.join(', ')} WHERE id = ?`).run(...vals);
    syncPaperFts(this.db, item.id);
  }

  private restorePaperColumns(id: string, before: Record<string, unknown>, now: string, allowDeletedAt: boolean): void {
    if (!this.getPaperRow(id)) return;
    const safe: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(before)) {
      if (!PAPER_COL_SET.has(k) || k === 'id' || k === 'version' || k === 'date_modified') continue;
      if (k === 'deleted_at' && !allowDeletedAt) continue;
      safe[k] = v;
    }
    const keys = Object.keys(safe);
    if (keys.length === 0) return;
    const vals = keys.map(k => safe[k] === null || safe[k] === undefined ? null : (safe[k] as string | number));
    this.db.prepare(`UPDATE papers SET ${keys.map(k => `${k} = ?`).join(', ')}, version = version + 1, date_modified = ? WHERE id = ?`)
      .run(...vals, now, id);
  }

  private removeDeltaMemberships(added: MembershipDelta[], _removedTags: TagDelta[], ctx: UndoContext): void {
    const del = this.db.prepare('DELETE FROM paper_collections WHERE paper_id = ? AND collection_id = ?');
    for (const a of added) {
      del.run(a.paperId, a.collectionId);
      ctx.paperIds.add(a.paperId);
      ctx.collectionIds.add(a.collectionId);
    }
    this.removeDeltaTags(_removedTags, ctx);
  }

  private removeDeltaTags(added: TagDelta[], ctx: UndoContext): void {
    const del = this.db.prepare('DELETE FROM paper_tags WHERE paper_id = ? AND tag_id = ?');
    for (const a of added) {
      del.run(a.paperId, a.tagId);
      ctx.paperIds.add(a.paperId);
    }
    ctx.tagsChanged = true;
  }

  private restoreRemovedTags(removed: TagDelta[], _now: string, ctx: UndoContext): void {
    const ins = this.db.prepare(`
      INSERT OR IGNORE INTO paper_tags(paper_id, tag_id)
      SELECT ?, ?
      WHERE EXISTS (SELECT 1 FROM papers p WHERE p.id = ?)
        AND EXISTS (SELECT 1 FROM tags t WHERE t.id = ?)
    `);
    for (const r of removed) {
      ins.run(r.paperId, r.tagId, r.paperId, r.tagId);
      ctx.paperIds.add(r.paperId);
    }
    ctx.tagsChanged = true;
  }

  private undoCollectionCreate(id: string, ctx: UndoContext): void {
    const row = this.db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as { id: string; parent_id: string; name: string } | undefined;
    if (!row) return;
    const children = this.db.prepare('SELECT id, name FROM collections WHERE parent_id = ?').all(id) as unknown as Array<{ id: string; name: string }>;
    for (const child of children) {
      let targetName = child.name;
      for (let n = 2; n < 500; n += 1) {
        const dup = this.db.prepare('SELECT id FROM collections WHERE parent_id = ? AND name = ? COLLATE NOCASE AND id != ?')
          .get(row.parent_id, targetName, child.id);
        if (!dup) break;
        targetName = `${child.name} (${n})`;
      }
      this.db.prepare('UPDATE collections SET parent_id = ?, name = ?, version = version + 1, date_modified = ? WHERE id = ?')
        .run(row.parent_id, targetName, nowIso(), child.id);
      ctx.collectionIds.add(child.id);
    }
    const affected = this.db.prepare('SELECT paper_id FROM paper_collections WHERE collection_id = ?').all(id) as unknown as Array<{ paper_id: string }>;
    for (const a of affected) ctx.paperIds.add(a.paper_id);
    this.db.prepare('DELETE FROM collections WHERE id = ?').run(id);
    ctx.collectionIds.add(id);
  }

  private addPaperIdsFromAnnotations(ids: string[], ctx: UndoContext): void {
    if (ids.length === 0) return;
    const rows = this.db.prepare(`SELECT DISTINCT paper_id FROM annotations WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) as unknown as Array<{ paper_id: string }>;
    for (const r of rows) ctx.paperIds.add(r.paper_id);
  }

  private applyMergeInverse(
    _row: ChangeLogRow,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
    ctx: UndoContext,
    now: string,
  ): void {
    if (!after) return;
    const a = after as unknown as {
      targetId: string;
      sources: Array<{ id: string; deletedAt: string | null }>;
      movedAnnotations: Array<{ id: string; sourcePaperId: string; clearedPdfRef: string | null }>;
      addedCollections: MembershipDelta[];
      addedTags: TagDelta[];
      replacedReadingState: boolean;
      previousReadingState: RawRow | null;
    };
    const targetId = a.targetId;

    // 1. Move annotations back to their original source papers.
    for (const m of a.movedAnnotations ?? []) {
      const cur = this.db.prepare('SELECT paper_id FROM annotations WHERE id = ?').get(m.id) as { paper_id: string } | undefined;
      if (!cur || cur.paper_id !== targetId) continue;
      const srcExists = this.getPaperRow(m.sourcePaperId);
      if (!srcExists) continue;
      let restoredPdfRef: string | null = null;
      if (m.clearedPdfRef !== null) {
        const clash = this.db
          .prepare('SELECT id FROM annotations WHERE paper_id = ? AND pdf_ref_id = ? AND deleted_at IS NULL AND id != ? LIMIT 1')
          .get(m.sourcePaperId, m.clearedPdfRef, m.id);
        restoredPdfRef = clash ? null : m.clearedPdfRef;
        this.db.prepare('UPDATE annotations SET paper_id = ?, pdf_ref_id = ?, version = version + 1 WHERE id = ? AND paper_id = ?')
          .run(m.sourcePaperId, restoredPdfRef, m.id, targetId);
      } else {
        this.db.prepare('UPDATE annotations SET paper_id = ?, version = version + 1 WHERE id = ? AND paper_id = ?')
          .run(m.sourcePaperId, m.id, targetId);
      }
      ctx.paperIds.add(m.sourcePaperId);
    }

    // 2. Remove only the memberships/tags this merge added to target.
    const delCol = this.db.prepare('DELETE FROM paper_collections WHERE paper_id = ? AND collection_id = ?');
    for (const mc of a.addedCollections ?? []) {
      delCol.run(mc.paperId, mc.collectionId);
      ctx.collectionIds.add(mc.collectionId);
    }
    const delTag = this.db.prepare('DELETE FROM paper_tags WHERE paper_id = ? AND tag_id = ?');
    for (const mt of a.addedTags ?? []) delTag.run(mt.paperId, mt.tagId);
    if ((a.addedTags ?? []).length > 0) ctx.tagsChanged = true;

    // 3. Restore target fields that merge filled (never touching fields edited since).
    if (before) {
      const tf = (before.targetFields as Record<string, unknown> | undefined) ?? {};
      this.restorePaperColumns(targetId, tf, now, false);
      if (typeof before.targetExtraJson === 'string') {
        this.db.prepare('UPDATE papers SET extra_json = ? WHERE id = ?').run(before.targetExtraJson, targetId);
      }
      const tnf = (before.targetNoteFields as Record<string, unknown> | undefined) ?? {};
      if (Object.keys(tnf).length > 0) {
        this.restorePaperColumns(targetId, tnf, now, false);
      }
      syncPaperFts(this.db, targetId);
    }

    // 4. Restore reading_state if merge replaced target's row.
    if (a.replacedReadingState) {
      if (a.previousReadingState) {
        const r = a.previousReadingState;
        this.db.prepare(`
          INSERT INTO reading_state(paper_id, page_index, offset_ratio, zoom, layout, scroll_top, updated_at, version)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1)
          ON CONFLICT(paper_id) DO UPDATE SET
            page_index = excluded.page_index, offset_ratio = excluded.offset_ratio, zoom = excluded.zoom,
            layout = excluded.layout, scroll_top = excluded.scroll_top, updated_at = excluded.updated_at,
            version = reading_state.version + 1
        `).run(targetId, bindVal(r.page_index), bindVal(r.offset_ratio), bindVal(r.zoom), bindVal(r.layout), bindVal(r.scroll_top), bindVal(r.updated_at));
      } else {
        this.db.prepare('DELETE FROM reading_state WHERE paper_id = ?').run(targetId);
      }
    }

    // 5. Un-merge source rows (guarded by merged_into = targetId and digest uniqueness).
    for (const s of a.sources ?? []) {
      this.restoreMergedSource(s.id, targetId, s.deletedAt ?? null, now);
      ctx.paperIds.add(s.id);
    }
    ctx.paperIds.add(targetId);
  }

  private restoreMergedSource(sourceId: string, targetId: string, deletedAt: string | null, now: string): void {
    const row = this.getPaperRow(sourceId);
    if (!row || row.merged_into !== targetId) return;
    let nextDigest = row.digest;
    if (deletedAt === null && row.digest) {
      const conflict = this.db
        .prepare('SELECT id FROM papers WHERE digest = ? AND id != ? AND deleted_at IS NULL AND merged_into IS NULL LIMIT 1')
        .get(row.digest, row.id);
      if (conflict) nextDigest = null;
    }
    this.db.prepare('UPDATE papers SET merged_into = NULL, deleted_at = ?, digest = ?, version = version + 1, date_modified = ? WHERE id = ? AND merged_into = ?')
      .run(deletedAt, nextDigest, now, sourceId, targetId);
    syncPaperFts(this.db, sourceId);
  }
}
