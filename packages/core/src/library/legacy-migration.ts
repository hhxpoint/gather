import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LibraryStore } from './library-store';
import { nowIso } from './store-core';
import { syncPaperFts } from './fts';
import { assertColor, isHexDigest, newId, parseRects, sha256Hex } from './util';

export const LEGACY_MIGRATION_SETTING_KEY = 'legacy_json_migration_v1';

export interface LegacyMigrationResult {
  migrated: boolean;
  importedAnnotations: number;
  importedReadingStates: number;
  placeholdersCreated: number;
  skippedInvalid: number;
  backupDir: string | null;
  warnings: string[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function nonOverwriteCopy(src: string, destDir: string): string {
  let dest = join(destDir, src.split(/[\\/]/).pop()!);
  if (existsSync(dest)) {
    const hash = sha256Hex(readFileSync(src)).slice(0, 8);
    dest = join(destDir, `${src.split(/[\\/]/).pop()!}.${hash}`);
  }
  let n = 2;
  const baseDest = dest;
  while (existsSync(dest)) {
    dest = `${baseDest}.${n}`;
    n += 1;
  }
  copyFileSync(src, dest);
  return dest;
}

function readJsonSafe(path: string, warnings: string[]): Record<string, unknown> | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isRecord(raw) ? raw : null;
  } catch {
    warnings.push(`${path} 内容损坏无法解析；原文件已完整备份，未向数据库写入其中的数据。`);
    return null;
  }
}

function papersMapOf(raw: Record<string, unknown> | null): Record<string, unknown> {
  if (!raw || raw.version !== 1 || !isRecord(raw.papers)) return {};
  return raw.papers;
}

/**
 * One-shot, idempotent migration of Gather 0.2.0 JSON stores into SQLite.
 * - Raw files are backed up (never overwritten) before any DB write.
 * - A consistent SQLite backup (VACUUM INTO) is taken when the DB is non-empty.
 * - Orphan digests get storage='none' placeholder rows so zero annotations are lost.
 * - Marker + imported rows commit in one transaction.
 */
export function migrateLegacyJsonStores(store: LibraryStore, userDataDir: string): LegacyMigrationResult {
  const result: LegacyMigrationResult = {
    migrated: false,
    importedAnnotations: 0,
    importedReadingStates: 0,
    placeholdersCreated: 0,
    skippedInvalid: 0,
    backupDir: null,
    warnings: [],
  };

  if (store.getSetting(LEGACY_MIGRATION_SETTING_KEY)) return result;

  const annPath = join(userDataDir, 'paper-annotations.json');
  const rsPath = join(userDataDir, 'paper-reading-state.json');
  const hasAnn = existsSync(annPath);
  const hasRs = existsSync(rsPath);

  if (!hasAnn && !hasRs) {
    store.setSetting(LEGACY_MIGRATION_SETTING_KEY, { migratedAt: nowIso(), found: false });
    return result;
  }

  // Backups happen BEFORE any database write, outside the transaction.
  const backupDir = join(userDataDir, 'backups', 'pre-0.3.0');
  mkdirSync(backupDir, { recursive: true });
  if (hasAnn) nonOverwriteCopy(annPath, backupDir);
  if (hasRs) nonOverwriteCopy(rsPath, backupDir);
  result.backupDir = backupDir;

  const s = store.stats();
  if (s.activePapers + s.trashedPapers > 0) {
    store.backupTo(backupDir);
  }

  const annRaw = hasAnn ? papersMapOf(readJsonSafe(annPath, result.warnings)) : {};
  const rsRaw = hasRs ? papersMapOf(readJsonSafe(rsPath, result.warnings)) : {};

  store.transaction(() => {
    const paperIdByDigest = new Map<string, string>();
    const affectedPaperIds = new Set<string>();

    const resolveOrCreatePlaceholder = (digest: string, needsPlaceholder: boolean): string | null => {
      const cached = paperIdByDigest.get(digest);
      if (cached) return cached;
      const existing = store.db
        .prepare('SELECT id FROM papers WHERE digest = ? AND merged_into IS NULL ORDER BY (deleted_at IS NULL) DESC, date_added ASC LIMIT 1')
        .get(digest) as { id: string } | undefined;
      if (existing) {
        paperIdByDigest.set(digest, existing.id);
        return existing.id;
      }
      if (!needsPlaceholder) return null;
      const id = newId();
      const now = nowIso();
      store.db.prepare(`
        INSERT INTO papers(id, digest, storage, item_type, title, authors_json, author_sort, keywords_json, keywords_text, starred, read_state, metadata_manual, note_version, note_plain_text, extra_json, date_added, date_modified, version)
        VALUES (?, ?, 'none', 'preprint', ?, '[]', '', '[]', '', 0, 'unread', 0, 1, '', '{}', ?, ?, 1)
      `).run(id, digest, `未关联 PDF 的历史批注 (${digest.slice(0, 8)}…)`, now, now);
      syncPaperFts(store.db, id);
      paperIdByDigest.set(digest, id);
      result.placeholdersCreated += 1;
      affectedPaperIds.add(id);
      return id;
    };

    const seenComposite = new Set<string>();
    const dedupStmt = store.db.prepare(`
      SELECT id FROM annotations
      WHERE paper_id = ? AND page_index = ? AND kind = ? AND color = ? AND rects_json = ? AND text = ? AND deleted_at IS NULL
      LIMIT 1
    `);
    const idStmt = store.db.prepare('SELECT paper_id FROM annotations WHERE id = ?');

    for (const [digest, listRaw] of Object.entries(annRaw)) {
      if (!isHexDigest(digest)) {
        if (Array.isArray(listRaw) && listRaw.length > 0) result.skippedInvalid += listRaw.length;
        continue;
      }
      if (!Array.isArray(listRaw) || listRaw.length === 0) continue;

      // Parse first so an all-invalid digest does not create an empty placeholder.
      const validItems: Array<{
        id: string;
        pageIndex: number;
        kind: string;
        color: string;
        rectsJson: string;
        text: string;
        note: string;
        createdAt: string;
        updatedAt: string;
        dedupKey: string;
      }> = [];
      for (const item of listRaw.slice(0, 5000)) {
        if (!isRecord(item)) { result.skippedInvalid += 1; continue; }
        const page = item.page;
        const kind = item.kind;
        if (!Number.isInteger(page) || (page as number) < 0) { result.skippedInvalid += 1; continue; }
        if (kind !== 'highlight' && kind !== 'note' && kind !== 'underline' && kind !== 'strikethrough') { result.skippedInvalid += 1; continue; }
        let color = 'yellow';
        try { color = assertColor(item.color, '批注颜色'); } catch { result.skippedInvalid += 1; continue; }
        let rectsJson: string;
        try { rectsJson = JSON.stringify(parseRects(item.rects)); } catch { result.skippedInvalid += 1; continue; }
        const text = typeof item.text === 'string' && item.text.length <= 20000 ? item.text : '';
        const note = typeof item.note === 'string' && item.note.length <= 20000 ? item.note : '';
        const createdAt = typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt)) ? item.createdAt : nowIso();
        const updatedAt = typeof item.updatedAt === 'string' && Number.isFinite(Date.parse(item.updatedAt)) ? item.updatedAt : createdAt;
        const rawId = typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 128 && !/[\u0000-\u001f]/.test(item.id) ? item.id : newId();
        const dedupKey = `${page}|${kind}|${color}|${rectsJson}|${text}`;
        validItems.push({ id: rawId, pageIndex: page as number, kind, color, rectsJson, text, note, createdAt, updatedAt, dedupKey });
      }
      if (validItems.length === 0) continue;

      const paperId = resolveOrCreatePlaceholder(digest, true)!;
      const insert = store.db.prepare(`
        INSERT INTO annotations(id, paper_id, page_index, kind, color, rects_json, positions_json, text, note, tags_json, origin, pdf_ref_id, anchor_status, created_at, updated_at, deleted_at, version)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, '[]', 'user', NULL, 'anchored', ?, ?, NULL, 1)
      `);
      for (const v of validItems) {
        const compositeKey = `${paperId}|${v.dedupKey}`;
        if (seenComposite.has(compositeKey)) continue;
        seenComposite.add(compositeKey);
        if (dedupStmt.get(paperId, v.pageIndex, v.kind, v.color, v.rectsJson, v.text)) continue;
        let finalId = v.id;
        const clash = idStmt.get(finalId) as { paper_id: string } | undefined;
        if (clash) {
          if (clash.paper_id === paperId) continue;
          finalId = newId();
        }
        insert.run(finalId, paperId, v.pageIndex, v.kind, v.color, v.rectsJson, v.text, v.note, v.createdAt, v.updatedAt);
        result.importedAnnotations += 1;
        affectedPaperIds.add(paperId);
      }
    }

    for (const [digest, stRaw] of Object.entries(rsRaw)) {
      if (!isHexDigest(digest) || !isRecord(stRaw)) { result.skippedInvalid += 1; continue; }
      const { page, offset, zoom } = stRaw;
      if (!Number.isInteger(page) || (page as number) < 0 || !finite(offset) || offset < 0 || offset > 1 || !finite(zoom) || zoom < 0.25 || zoom > 6) {
        result.skippedInvalid += 1;
        continue;
      }
      const paperId = resolveOrCreatePlaceholder(digest, true)!;
      const res = store.db.prepare(`
        INSERT OR IGNORE INTO reading_state(paper_id, page_index, offset_ratio, zoom, layout, scroll_top, updated_at, version)
        VALUES (?, ?, ?, ?, 'continuous', 0, ?, 1)
      `).run(paperId, page as number, offset, zoom, nowIso());
      if (Number(res.changes) > 0) {
        store.db.prepare('UPDATE papers SET last_read_at = COALESCE(last_read_at, ?) WHERE id = ?').run(nowIso(), paperId);
        result.importedReadingStates += 1;
        affectedPaperIds.add(paperId);
      }
    }

    store.setSetting(LEGACY_MIGRATION_SETTING_KEY, {
      migratedAt: nowIso(),
      importedAnnotations: result.importedAnnotations,
      importedReadingStates: result.importedReadingStates,
      placeholdersCreated: result.placeholdersCreated,
      skippedInvalid: result.skippedInvalid,
      backupDir,
    });
    if (affectedPaperIds.size > 0) {
      store.queueEvent({ paperIds: [...affectedPaperIds], collectionIds: [], tagsChanged: false, reason: 'legacy.migration' });
    }
  });

  result.migrated = true;
  return result;
}
