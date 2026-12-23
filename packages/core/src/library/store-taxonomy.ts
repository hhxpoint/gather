import type {
  CollectionRecord,
  SearchScope,
  SmartView,
  TagRecord,
} from './types';
import { LibraryError } from './types';
import { StoreMerge } from './store-merge';
import { nowIso, type RawRow } from './store-core';
import { rowToCollection, rowToTag, type CollectionRow, type TagRow } from './mappers';
import { buildBaseWhere, buildQueryWhere, expandCollectionIds } from './search';
import { assertColor, assertId, assertText, newId, optionalTagColor, splitSearchTerms } from './util';

function cleanCollectionName(name: unknown): string {
  const s = assertText(name, '文件夹名称', 200).trim();
  if (!s) throw new LibraryError('VALIDATION', '文件夹名称不能为空。');
  if (/[\u0000-\u001f]/.test(s)) throw new LibraryError('VALIDATION', '文件夹名称包含无效字符。');
  return s;
}

export interface CollectionPatch {
  name?: string;
  parentId?: string;
  color?: string | null;
  sortIndex?: number;
  expectedVersion?: number;
  sourceWindowId?: number;
}

export interface TagSelectorFilter {
  collectionId?: string | null;
  includeSubcollections?: boolean;
  smartView?: SmartView;
  query?: string;
  scope?: SearchScope;
}

export class StoreTaxonomy extends StoreMerge {
  listCollections(withCounts = false): CollectionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM collections ORDER BY sort_index ASC, name COLLATE NOCASE ASC')
      .all() as unknown as CollectionRow[];
    if (!withCounts) return rows.map(r => rowToCollection(r));
    const counts = this.db.prepare(`
      SELECT pc.collection_id AS cid, COUNT(DISTINCT pc.paper_id) AS c
        FROM paper_collections pc
        JOIN papers p ON p.id = pc.paper_id AND p.deleted_at IS NULL AND p.merged_into IS NULL
       GROUP BY pc.collection_id
    `).all() as unknown as Array<{ cid: string; c: number }>;
    const map = new Map(counts.map(r => [r.cid, Number(r.c)]));
    return rows.map(r => rowToCollection(r, map.get(r.id) ?? 0));
  }

  getCollection(id: string): CollectionRecord | null {
    const row = this.db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as unknown as CollectionRow | undefined;
    return row ? rowToCollection(row) : null;
  }

  createCollection(
    input: { name: string; parentId?: string; color?: string | null; sortIndex?: number; sourceWindowId?: number },
  ): CollectionRecord {
    const name = cleanCollectionName(input.name);
    const parentId = input.parentId ?? '';
    if (typeof parentId !== 'string') throw new LibraryError('VALIDATION', '父级文件夹无效。');
    const color = optionalTagColor(input.color);
    const batchId = newId();
    let id = '';

    this.transaction(() => {
      if (parentId !== '') {
        const parent = this.db.prepare('SELECT id FROM collections WHERE id = ?').get(parentId);
        if (!parent) throw new LibraryError('NOT_FOUND', '父级文件夹不存在。');
      }
      this.assertCollectionNameFree(parentId, name, null);
      const maxRow = this.db.prepare('SELECT COALESCE(MAX(sort_index), 0) AS m FROM collections WHERE parent_id = ?').get(parentId) as { m: number };
      const sortIndex = input.sortIndex !== undefined ? Math.trunc(input.sortIndex) : Number(maxRow.m) + 1;
      id = newId();
      const now = nowIso();
      this.db.prepare(`
        INSERT INTO collections(id, parent_id, name, color, sort_index, version, date_added, date_modified)
        VALUES (?, ?, ?, ?, ?, 1, ?, ?)
      `).run(id, parentId, name, color, sortIndex, now, now);
      this.logChange({
        batchId, entityType: 'collection', entityId: id,
        action: 'collection.create', summary: `新建文件夹「${name}」`,
        before: null, after: { id, parentId }, sourceWindowId: input.sourceWindowId,
      });
      this.queueEvent({ paperIds: [], collectionIds: [id], tagsChanged: false, reason: 'collection.create', sourceWindowId: input.sourceWindowId, batchId });
    });

    return this.getCollection(id)!;
  }

  updateCollection(id: string, patch: CollectionPatch): CollectionRecord {
    const batchId = newId();
    this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as unknown as CollectionRow | undefined;
      if (!row) throw new LibraryError('NOT_FOUND', '文件夹不存在。');
      if (patch.expectedVersion !== undefined && row.version !== patch.expectedVersion) {
        throw new LibraryError('VERSION_CONFLICT', '该文件夹已在其他窗口中被修改。', rowToCollection(row));
      }

      const updates: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      if (patch.name !== undefined) updates.name = cleanCollectionName(patch.name);
      if (patch.parentId !== undefined) {
        const np = patch.parentId ?? '';
        if (np !== '') {
          const p = this.db.prepare('SELECT id FROM collections WHERE id = ?').get(np);
          if (!p) throw new LibraryError('NOT_FOUND', '目标父级文件夹不存在。');
        }
        updates.parent_id = np;
      }
      if (patch.color !== undefined) updates.color = optionalTagColor(patch.color);
      if (patch.sortIndex !== undefined) {
        if (!Number.isFinite(patch.sortIndex)) throw new LibraryError('VALIDATION', '排序值无效。');
        updates.sort_index = Math.trunc(patch.sortIndex);
      }

      const finalParent = (updates.parent_id as string | undefined) ?? row.parent_id;
      const finalName = (updates.name as string | undefined) ?? row.name;
      if (finalParent !== row.parent_id) {
        this.assertNoCollectionCycle(row.id, finalParent);
      }
      if (finalParent !== row.parent_id || finalName !== row.name) {
        this.assertCollectionNameFree(finalParent, finalName, row.id);
      }

      const sets: string[] = [];
      const vals: Array<string | number | null> = [];
      for (const [col, val] of Object.entries(updates)) {
        if ((row as unknown as Record<string, unknown>)[col] === val) continue;
        before[col] = (row as unknown as Record<string, unknown>)[col];
        sets.push(`${col} = ?`);
        vals.push(val === null ? null : (val as string | number));
      }
      if (sets.length === 0) return;
      sets.push('version = version + 1', 'date_modified = ?');
      vals.push(nowIso(), row.id);
      this.db.prepare(`UPDATE collections SET ${sets.join(', ')} WHERE id = ?`).run(...vals);

      this.logChange({
        batchId, entityType: 'collection', entityId: row.id,
        action: 'collection.update', summary: `修改文件夹「${finalName}」`,
        before, after: updates, sourceWindowId: patch.sourceWindowId,
      });
      this.queueEvent({ paperIds: [], collectionIds: [row.id], tagsChanged: false, reason: 'collection.update', sourceWindowId: patch.sourceWindowId, batchId });
    });
    return this.getCollection(id)!;
  }

  deleteCollection(id: string, opts: { sourceWindowId?: number } = {}): void {
    const batchId = newId();
    this.transaction(() => {
      const root = this.db.prepare('SELECT * FROM collections WHERE id = ?').get(id) as unknown as CollectionRow | undefined;
      if (!root) return;
      const subtreeIds = expandCollectionIds(this.db, id, true);
      const placeholders = subtreeIds.map(() => '?').join(',');
      const collections = this.db.prepare(`SELECT * FROM collections WHERE id IN (${placeholders})`).all(...subtreeIds) as unknown as RawRow[];
      const memberships = this.db
        .prepare(`SELECT paper_id, collection_id, date_added FROM paper_collections WHERE collection_id IN (${placeholders})`)
        .all(...subtreeIds) as unknown as Array<{ paper_id: string; collection_id: string; date_added: string }>;

      this.db.prepare(`DELETE FROM collections WHERE id IN (${placeholders})`).run(...subtreeIds);
      this.logChange({
        batchId, entityType: 'collection', entityId: id,
        action: 'collection.delete', summary: `删除文件夹「${root.name}」（保留文献条目）`,
        before: { collections, memberships }, after: null, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({ paperIds: memberships.map(m => m.paper_id), collectionIds: subtreeIds, tagsChanged: false, reason: 'collection.delete', sourceWindowId: opts.sourceWindowId, batchId });
    });
  }

  addPapersToCollections(
    paperIds: string[],
    collectionIds: string[],
    opts: { sourceWindowId?: number } = {},
  ): number {
    const validPapers = this.filterExistingPaperIds(paperIds);
    const uniqueCols = [...new Set(collectionIds.filter(Boolean))];
    if (validPapers.length === 0 || uniqueCols.length === 0) return 0;
    const batchId = newId();
    let addedCount = 0;
    this.transaction(() => {
      const delta = this.applyMembershipAndTagDeltas(validPapers, uniqueCols, []);
      addedCount = delta.addedCollections.length;
      if (addedCount === 0) return;
      this.logChange({
        batchId, entityType: 'paper', entityId: validPapers[0], paperId: validPapers[0],
        action: 'paper.collections.add', summary: `将 ${validPapers.length} 个条目加入文件夹`,
        before: null, after: { added: delta.addedCollections }, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: validPapers, collectionIds: uniqueCols, tagsChanged: false,
        reason: 'paper.collections.add', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return addedCount;
  }

  removePapersFromCollections(
    paperIds: string[],
    collectionIds: string[],
    opts: { sourceWindowId?: number } = {},
  ): number {
    const validPapers = [...new Set(paperIds.map(p => assertId(p, '条目 ID')))].slice(0, 5000);
    const uniqueCols = [...new Set(collectionIds.map(c => assertId(c, '文件夹 ID')))] ;
    if (validPapers.length === 0 || uniqueCols.length === 0) return 0;
    const batchId = newId();
    const removed: Array<{ paperId: string; collectionId: string; dateAdded: string }> = [];
    this.transaction(() => {
      const sel = this.db.prepare('SELECT date_added FROM paper_collections WHERE paper_id = ? AND collection_id = ?');
      const del = this.db.prepare('DELETE FROM paper_collections WHERE paper_id = ? AND collection_id = ?');
      for (const pid of validPapers) {
        for (const cid of uniqueCols) {
          const row = sel.get(pid, cid) as { date_added: string } | undefined;
          if (!row) continue;
          del.run(pid, cid);
          removed.push({ paperId: pid, collectionId: cid, dateAdded: row.date_added });
        }
      }
      if (removed.length === 0) return;
      this.logChange({
        batchId, entityType: 'paper', entityId: validPapers[0], paperId: validPapers[0],
        action: 'paper.collections.remove', summary: `从文件夹移出 ${removed.length} 项归类`,
        before: { removed }, after: null, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: validPapers, collectionIds: uniqueCols, tagsChanged: false,
        reason: 'paper.collections.remove', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return removed.length;
  }

  listTags(): TagRecord[] {
    const rows = this.db.prepare(`
      SELECT t.id, t.name, t.color, COUNT(p.id) AS count
        FROM tags t
        LEFT JOIN paper_tags pt ON pt.tag_id = t.id
        LEFT JOIN papers p ON p.id = pt.paper_id AND p.deleted_at IS NULL AND p.merged_into IS NULL
       GROUP BY t.id
       ORDER BY t.name COLLATE NOCASE ASC
    `).all() as unknown as Array<TagRow & { count: number }>;
    return rows.map(r => rowToTag(r, Number(r.count)));
  }

  listTagSelector(filter: TagSelectorFilter = {}): TagRecord[] {
    const base = buildBaseWhere(this.db, {
      smartView: filter.smartView ?? 'all',
      collectionId: filter.collectionId ?? null,
      includeSubcollections: filter.includeSubcollections ?? false,
    });
    const terms = splitSearchTerms(filter.query);
    const q = filter.scope === 'fulltext' || terms.length === 0
      ? { sql: '1=1', params: [] as Array<string | number> }
      : buildQueryWhere(terms, filter.scope ?? 'title-author-year');
    const rows = this.db.prepare(`
      SELECT t.id, t.name, t.color, COUNT(DISTINCT pt.paper_id) AS count
        FROM tags t
        JOIN paper_tags pt ON pt.tag_id = t.id
       WHERE pt.paper_id IN (SELECT p.id FROM papers p WHERE ${base.sql} AND ${q.sql})
       GROUP BY t.id
       HAVING COUNT(DISTINCT pt.paper_id) > 0
       ORDER BY COUNT(DISTINCT pt.paper_id) DESC, t.name COLLATE NOCASE ASC
    `).all(...base.params, ...q.params) as unknown as Array<TagRow & { count: number }>;
    return rows.map(r => rowToTag(r, Number(r.count)));
  }

  addTagsToPapers(paperIds: string[], tagNames: string[], opts: { sourceWindowId?: number } = {}): number {
    const validPapers = this.filterExistingPaperIds(paperIds);
    if (validPapers.length === 0 || tagNames.length === 0) return 0;
    const batchId = newId();
    let addedCount = 0;
    this.transaction(() => {
      const delta = this.applyMembershipAndTagDeltas(validPapers, [], tagNames);
      addedCount = delta.addedTags.length;
      if (addedCount === 0 && delta.createdTagIds.length === 0) return;
      this.logChange({
        batchId, entityType: 'paper', entityId: validPapers[0], paperId: validPapers[0],
        action: 'paper.tags.add', summary: `为 ${validPapers.length} 个条目添加标签`,
        before: null,
        after: { addedTags: delta.addedTags, createdTagIds: delta.createdTagIds },
        sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: validPapers, collectionIds: [], tagsChanged: true,
        reason: 'paper.tags.add', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return addedCount;
  }

  removeTagsFromPapers(paperIds: string[], tagIds: string[], opts: { sourceWindowId?: number } = {}): number {
    const validPapers = [...new Set(paperIds.map(p => assertId(p, '条目 ID')))].slice(0, 5000);
    const uniqueTags = [...new Set(tagIds.map(t => assertId(t, '标签 ID')))].slice(0, 500);
    if (validPapers.length === 0 || uniqueTags.length === 0) return 0;
    const batchId = newId();
    const removed: Array<{ paperId: string; tagId: string }> = [];
    this.transaction(() => {
      const del = this.db.prepare('DELETE FROM paper_tags WHERE paper_id = ? AND tag_id = ?');
      const has = this.db.prepare('SELECT 1 FROM paper_tags WHERE paper_id = ? AND tag_id = ?');
      for (const pid of validPapers) {
        for (const tid of uniqueTags) {
          if (!has.get(pid, tid)) continue;
          del.run(pid, tid);
          removed.push({ paperId: pid, tagId: tid });
        }
      }
      if (removed.length === 0) return;
      this.logChange({
        batchId, entityType: 'paper', entityId: validPapers[0], paperId: validPapers[0],
        action: 'paper.tags.remove', summary: `移除标签`,
        before: { removed }, after: null, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: validPapers, collectionIds: [], tagsChanged: true,
        reason: 'paper.tags.remove', sourceWindowId: opts.sourceWindowId, batchId,
      });
    });
    return removed.length;
  }

  setTagColor(tagId: string, color: string | null, opts: { sourceWindowId?: number } = {}): TagRecord {
    const c = color === null || color === undefined || color === '' ? null : assertColor(color, '标签颜色');
    const batchId = newId();
    this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM tags WHERE id = ?').get(tagId) as unknown as TagRow | undefined;
      if (!row) throw new LibraryError('NOT_FOUND', '标签不存在。');
      if (row.color === c) return;
      this.db.prepare('UPDATE tags SET color = ? WHERE id = ?').run(c, tagId);
      this.logChange({
        batchId, entityType: 'tag', entityId: tagId, action: 'tag.update',
        summary: '修改标签颜色', before: { color: row.color }, after: { color: c }, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({ paperIds: [], collectionIds: [], tagsChanged: true, reason: 'tag.update', sourceWindowId: opts.sourceWindowId, batchId });
    });
    return rowToTag(this.db.prepare('SELECT * FROM tags WHERE id = ?').get(tagId) as unknown as TagRow);
  }

  renameTag(tagId: string, name: string, opts: { sourceWindowId?: number } = {}): TagRecord {
    const clean = assertText(name, '标签名称', 100).trim();
    if (!clean) throw new LibraryError('VALIDATION', '标签名称不能为空。');
    const batchId = newId();
    this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM tags WHERE id = ?').get(tagId) as unknown as TagRow | undefined;
      if (!row) throw new LibraryError('NOT_FOUND', '标签不存在。');
      if (row.name === clean) return;
      const dup = this.db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE AND id != ?').get(clean, tagId);
      if (dup) throw new LibraryError('VALIDATION', '已存在同名标签，请直接为该条目添加该标签。');
      this.db.prepare('UPDATE tags SET name = ? WHERE id = ?').run(clean, tagId);
      this.logChange({
        batchId, entityType: 'tag', entityId: tagId, action: 'tag.update',
        summary: `重命名标签为「${clean}」`, before: { name: row.name }, after: { name: clean }, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({ paperIds: [], collectionIds: [], tagsChanged: true, reason: 'tag.rename', sourceWindowId: opts.sourceWindowId, batchId });
    });
    return rowToTag(this.db.prepare('SELECT * FROM tags WHERE id = ?').get(tagId) as unknown as TagRow);
  }

  deleteTag(tagId: string, opts: { sourceWindowId?: number } = {}): void {
    const batchId = newId();
    this.transaction(() => {
      const row = this.db.prepare('SELECT * FROM tags WHERE id = ?').get(tagId) as unknown as TagRow | undefined;
      if (!row) return;
      const paperIds = (this.db.prepare('SELECT paper_id FROM paper_tags WHERE tag_id = ?').all(tagId) as unknown as Array<{ paper_id: string }>).map(r => r.paper_id);
      this.db.prepare('DELETE FROM tags WHERE id = ?').run(tagId);
      this.logChange({
        batchId, entityType: 'tag', entityId: tagId, action: 'tag.delete',
        summary: `删除标签「${row.name}」`, before: { tag: row, paperIds }, after: null, sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({ paperIds, collectionIds: [], tagsChanged: true, reason: 'tag.delete', sourceWindowId: opts.sourceWindowId, batchId });
    });
  }

  protected filterExistingPaperIds(ids: string[]): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of ids.slice(0, 5000)) {
      const id = assertId(raw, '条目 ID');
      const resolved = this.resolveActivePaperId(id) ?? id;
      if (seen.has(resolved)) continue;
      if (this.getPaperRow(resolved)) {
        seen.add(resolved);
        out.push(resolved);
      }
    }
    return out;
  }

  protected assertCollectionNameFree(parentId: string, name: string, excludeId: string | null): void {
    const row = excludeId
      ? this.db.prepare('SELECT id FROM collections WHERE parent_id = ? AND name = ? COLLATE NOCASE AND id != ?').get(parentId, name, excludeId)
      : this.db.prepare('SELECT id FROM collections WHERE parent_id = ? AND name = ? COLLATE NOCASE').get(parentId, name);
    if (row) throw new LibraryError('VALIDATION', `同级下已存在同名文件夹「${name}」。`);
  }

  protected assertNoCollectionCycle(collectionId: string, newParentId: string): void {
    if (newParentId === collectionId) throw new LibraryError('VALIDATION', '不能把文件夹移动到它自身内部。');
    let cur = newParentId;
    const seen = new Set<string>();
    for (let hop = 0; hop < 1000 && cur !== ''; hop += 1) {
      if (cur === collectionId) throw new LibraryError('VALIDATION', '不能把文件夹移动到它自己的子文件夹中。');
      if (seen.has(cur)) throw new LibraryError('VALIDATION', '文件夹层级存在循环引用。');
      seen.add(cur);
      const row = this.db.prepare('SELECT parent_id FROM collections WHERE id = ?').get(cur) as { parent_id: string } | undefined;
      if (!row) break;
      cur = row.parent_id;
    }
  }
}
