import type { DuplicateGroup, PaperRecord } from './types';
import { LibraryError } from './types';
import { StorePapers } from './store-papers';
import { bindVal, type PaperRow, type ReadingStateRow } from './mappers';
import { syncPaperFts } from './fts';
import { nowIso } from './store-core';
import { hydrateListItems } from './search';
import { makeBaseCitekey, newId, normalizeDoi, normalizeTitleKey } from './util';
import { safeJsonArray } from './mappers';

const MERGE_FILL_COLUMNS = [
  'title', 'year', 'venue', 'publisher', 'volume', 'issue', 'page_range',
  'doi', 'arxiv_id', 'url', 'isbn', 'language', 'abstract', 'keywords_json', 'keywords_text',
] as const;

function isBlank(v: unknown): boolean {
  return v === null || v === undefined || v === '' || v === '[]';
}

export interface MergePapersResult {
  target: PaperRecord;
  mergedSourceIds: string[];
  batchId: string;
}

export class StoreMerge extends StorePapers {
  findDuplicates(): DuplicateGroup[] {
    const rows = this.db
      .prepare('SELECT * FROM papers WHERE deleted_at IS NULL AND merged_into IS NULL ORDER BY date_added ASC')
      .all() as unknown as PaperRow[];

    const byDigest = new Map<string, PaperRow[]>();
    const byDoi = new Map<string, PaperRow[]>();
    const byTitle = new Map<string, PaperRow[]>();

    for (const r of rows) {
      if (r.digest) {
        const list = byDigest.get(r.digest) ?? [];
        list.push(r);
        byDigest.set(r.digest, list);
      }
      const doi = normalizeDoi(r.doi);
      if (doi) {
        const list = byDoi.get(doi) ?? [];
        list.push(r);
        byDoi.set(doi, list);
      }
      const tk = normalizeTitleKey(r.title);
      if (tk.length >= 20) {
        const list = byTitle.get(tk) ?? [];
        list.push(r);
        byTitle.set(tk, list);
      }
    }

    const out: DuplicateGroup[] = [];
    const seenSets = new Set<string>();
    const pushGroup = (reason: DuplicateGroup['reason'], key: string, members: PaperRow[]) => {
      if (members.length < 2) return;
      const sig = members.map(m => m.id).sort().join('|');
      if (seenSets.has(sig)) return;
      seenSets.add(sig);
      out.push({ reason, key, papers: hydrateListItems(this.db, members) });
    };

    for (const [key, members] of byDigest) pushGroup('digest', key, members);
    for (const [key, members] of byDoi) pushGroup('doi', key, members);
    for (const [key, members] of byTitle) pushGroup('title', key, members);
    return out;
  }

  mergePapers(
    targetId: string,
    sourceIds: string[],
    opts: { sourceWindowId?: number } = {},
  ): MergePapersResult {
    const resolvedTargetId = this.resolveActivePaperId(targetId);
    if (!resolvedTargetId) throw new LibraryError('NOT_FOUND', '未找到合并目标条目。');
    const orderedSources = [...new Set(sourceIds)].filter(id => id && id !== targetId && id !== resolvedTargetId);
    const batchId = newId();
    let mergedSourceIds: string[] = [];

    this.transaction(() => {
      const target = this.requirePaperRow(resolvedTargetId);
      if (target.merged_into || target.deleted_at !== null) {
        throw new LibraryError('VALIDATION', '目标条目不在正常文献库中（已删除或已合并）。');
      }
      const sources: PaperRow[] = [];
      for (const sid of orderedSources) {
        const row = this.getPaperRow(sid);
        if (!row || row.merged_into !== null || row.deleted_at !== null) continue;
        sources.push(row);
      }
      if (sources.length === 0) return;
      mergedSourceIds = sources.map(s => s.id);
      const now = nowIso();

      const targetUpdates: Record<string, unknown> = {};
      for (const col of MERGE_FILL_COLUMNS) {
        if (!isBlank((target as unknown as Record<string, unknown>)[col])) continue;
        for (const s of sources) {
          const v = (s as unknown as Record<string, unknown>)[col];
          if (!isBlank(v)) {
            targetUpdates[col] = v;
            break;
          }
        }
      }
      if (targetUpdates.title !== undefined && isBlank(target.title) === false) {
        // Target already had a real title; never overwrite it.
        delete targetUpdates.title;
      }
      if (isBlank(target.authors_json)) {
        const donor = sources.find(s => !isBlank(s.authors_json));
        if (donor) {
          targetUpdates.authors_json = donor.authors_json;
          targetUpdates.author_sort = donor.author_sort;
        }
      }
      if (isBlank(target.citekey)) {
        const donor = sources.find(s => !isBlank(s.citekey));
        const base = donor?.citekey
          || makeBaseCitekey(
            safeJsonArray((targetUpdates.authors_json as string | undefined) ?? target.authors_json),
            ((targetUpdates.year as number | null | undefined) ?? target.year),
            ((targetUpdates.title as string | undefined) ?? target.title),
          );
        targetUpdates.citekey = this.ensureUniqueCitekey(base, target.id);
      }

      // Notes: inherit note file pointer if target has none; never touch files on disk.
      const extra = JSON.parse(target.extra_json || '{}') as Record<string, unknown>;
      const beforeNoteFields: Record<string, unknown> = {};
      let inheritedNote = false;
      const mergedNotePaths: string[] = [];
      if (target.note_path) {
        mergedNotePaths.push(target.note_path);
      }
      for (const s of sources) {
        if (!s.note_path) continue;
        if (isBlank(target.note_path) && !inheritedNote) {
          beforeNoteFields.note_path = target.note_path;
          beforeNoteFields.note_mtime_ms = target.note_mtime_ms;
          beforeNoteFields.note_version = target.note_version;
          beforeNoteFields.note_plain_text = target.note_plain_text;
          targetUpdates.note_path = s.note_path;
          targetUpdates.note_mtime_ms = s.note_mtime_ms;
          targetUpdates.note_version = s.note_version;
          targetUpdates.note_plain_text = s.note_plain_text;
          inheritedNote = true;
          if (!mergedNotePaths.includes(s.note_path)) mergedNotePaths.push(s.note_path);
        } else if (s.note_path !== target.note_path) {
          mergedNotePaths.push(s.note_path);
        }
      }
      if (mergedNotePaths.length > 0) {
        const unique = [...new Set(mergedNotePaths)];
        if (JSON.stringify(unique) !== JSON.stringify(extra.merged_note_paths ?? [])) {
          extra.merged_note_paths = unique;
          targetUpdates.extra_json = JSON.stringify(extra);
        }
      }

      const beforeFields: Record<string, unknown> = {};
      const sets: string[] = [];
      const vals: Array<string | number | null> = [];
      for (const [col, val] of Object.entries(targetUpdates)) {
        beforeFields[col] = (target as unknown as Record<string, unknown>)[col] ?? null;
        sets.push(`${col} = ?`);
        vals.push(bindVal(val) as string | number | null);
      }
      sets.push('version = version + 1', 'date_modified = ?');
      vals.push(now, target.id);
      this.db.prepare(`UPDATE papers SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
      syncPaperFts(this.db, target.id);

      // Membership & tag union (record exact inserted deltas for undo).
      const addedCollections: Array<{ paperId: string; collectionId: string }> = [];
      const addedTags: Array<{ paperId: string; tagId: string }> = [];
      for (const s of sources) {
        const colRows = this.db.prepare('SELECT collection_id FROM paper_collections WHERE paper_id = ?').all(s.id) as unknown as Array<{ collection_id: string }>;
        for (const c of colRows) {
          const res = this.db.prepare('INSERT OR IGNORE INTO paper_collections(paper_id, collection_id, date_added) VALUES (?, ?, ?)').run(target.id, c.collection_id, now);
          if (Number(res.changes) > 0) addedCollections.push({ paperId: target.id, collectionId: c.collection_id });
        }
        const tagRows = this.db.prepare('SELECT tag_id FROM paper_tags WHERE paper_id = ?').all(s.id) as unknown as Array<{ tag_id: string }>;
        for (const t of tagRows) {
          const res = this.db.prepare('INSERT OR IGNORE INTO paper_tags(paper_id, tag_id) VALUES (?, ?)').run(target.id, t.tag_id);
          if (Number(res.changes) > 0) addedTags.push({ paperId: target.id, tagId: t.tag_id });
        }
      }

      // Move annotations; avoid idx_ann_pdf_ref partial-unique collisions with target's imported PDF annotations.
      const targetPdfRefs = new Set(
        (this.db.prepare('SELECT pdf_ref_id FROM annotations WHERE paper_id = ? AND pdf_ref_id IS NOT NULL AND deleted_at IS NULL').all(target.id) as unknown as Array<{ pdf_ref_id: string }>)
          .map(r => r.pdf_ref_id),
      );
      const movedAnnotations: Array<{ id: string; sourcePaperId: string; clearedPdfRef: string | null }> = [];
      for (const s of sources) {
        const anns = this.db.prepare('SELECT id, pdf_ref_id, deleted_at FROM annotations WHERE paper_id = ?').all(s.id) as unknown as Array<{ id: string; pdf_ref_id: string | null; deleted_at: string | null }>;
        for (const a of anns) {
          let clearedPdfRef: string | null = null;
          if (a.pdf_ref_id && a.deleted_at === null) {
            if (targetPdfRefs.has(a.pdf_ref_id)) clearedPdfRef = a.pdf_ref_id;
            else targetPdfRefs.add(a.pdf_ref_id);
          }
          if (clearedPdfRef) {
            this.db.prepare('UPDATE annotations SET paper_id = ?, pdf_ref_id = NULL, updated_at = ? WHERE id = ?').run(target.id, now, a.id);
          } else {
            this.db.prepare('UPDATE annotations SET paper_id = ?, updated_at = ? WHERE id = ?').run(target.id, now, a.id);
          }
          movedAnnotations.push({ id: a.id, sourcePaperId: s.id, clearedPdfRef });
        }
      }

      // Reading state: keep the most recently updated row.
      const stateRows: ReadingStateRow[] = [];
      const tState = this.db.prepare('SELECT * FROM reading_state WHERE paper_id = ?').get(target.id) as unknown as ReadingStateRow | undefined;
      if (tState) stateRows.push(tState);
      for (const s of sources) {
        const rs = this.db.prepare('SELECT * FROM reading_state WHERE paper_id = ?').get(s.id) as unknown as ReadingStateRow | undefined;
        if (rs) stateRows.push(rs);
      }
      let replacedReadingState = false;
      const previousReadingState: ReadingStateRow | null = tState ?? null;
      if (stateRows.length > 0) {
        stateRows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        const winner = stateRows[0];
        if (!tState || winner.updated_at > tState.updated_at) {
          replacedReadingState = true;
          this.db.prepare(`
            INSERT INTO reading_state(paper_id, page_index, offset_ratio, zoom, layout, scroll_top, updated_at, version)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1)
            ON CONFLICT(paper_id) DO UPDATE SET
              page_index = excluded.page_index, offset_ratio = excluded.offset_ratio, zoom = excluded.zoom,
              layout = excluded.layout, scroll_top = excluded.scroll_top, updated_at = excluded.updated_at,
              version = reading_state.version + 1
          `).run(target.id, winner.page_index, winner.offset_ratio, winner.zoom, winner.layout, winner.scroll_top, winner.updated_at);
        }
      }

      const sourceSnapshots = sources.map(s => ({ id: s.id, deletedAt: s.deleted_at as string | null }));
      for (const s of sources) {
        this.db.prepare('UPDATE papers SET merged_into = ?, deleted_at = ?, version = version + 1, date_modified = ? WHERE id = ?')
          .run(target.id, now, now, s.id);
      }

      this.logChange({
        batchId,
        entityType: 'merge',
        entityId: target.id,
        paperId: target.id,
        action: 'merge',
        summary: `合并 ${sources.length} 个重复条目到《${(targetUpdates.title as string | undefined) || target.title || '未命名条目'}》`,
        before: {
          targetFields: beforeFields,
          targetExtraJson: target.extra_json,
          targetNoteFields: beforeNoteFields,
        },
        after: {
          targetId: target.id,
          sources: sourceSnapshots,
          movedAnnotations,
          addedCollections,
          addedTags,
          replacedReadingState,
          previousReadingState,
          inheritedNote,
        },
        sourceWindowId: opts.sourceWindowId,
      });
      this.queueEvent({
        paperIds: [target.id, ...mergedSourceIds],
        collectionIds: addedCollections.map(a => a.collectionId),
        tagsChanged: addedTags.length > 0,
        reason: 'paper.merge',
        sourceWindowId: opts.sourceWindowId,
        batchId,
      });
    });

    const fresh = this.getPaper(resolvedTargetId);
    if (!fresh) throw new LibraryError('INTERNAL', '合并后未能读取目标条目。');
    return { target: fresh, mergedSourceIds, batchId };
  }
}
