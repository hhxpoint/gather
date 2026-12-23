import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type {
  LibraryChangeEvent,
  PaperListItem,
  PaperRecord,
} from './types';
import { LibraryError } from './types';
import { migrateSchema } from './schema';
import { bindVal, rowToPaperRecord, type PaperRow } from './mappers';
import { hydrateListItems } from './search';
import { detectCloudSyncPath, newId } from './util';

export const PAPER_COLUMN_NAMES = [
  'id', 'digest', 'storage', 'file_path', 'origin_path', 'file_size', 'file_mtime_ms',
  'page_count', 'item_type', 'title', 'authors_json', 'author_sort', 'year', 'date_text',
  'venue', 'publisher', 'volume', 'issue', 'page_range', 'doi', 'arxiv_id', 'url', 'isbn',
  'language', 'abstract', 'keywords_json', 'keywords_text', 'citekey', 'starred', 'read_state',
  'rating', 'metadata_manual', 'parser_revision', 'note_path', 'note_mtime_ms', 'note_version',
  'note_plain_text', 'extra_json', 'merged_into', 'deleted_at', 'date_added', 'date_modified',
  'last_read_at', 'version',
] as const;

export type RawRow = Record<string, unknown>;

export interface LibraryStoreOptions {
  libraryRoot: string;
  dbPath?: string;
  allowCloudPath?: boolean;
  extraCloudHints?: string[];
  onChange?: (ev: LibraryChangeEvent) => void;
  sourceWindowId?: number;
}

export interface ChangeLogInput {
  batchId: string;
  entityType: string;
  entityId: string;
  action: string;
  paperId?: string | null;
  summary: string;
  before?: unknown;
  after?: unknown;
  sourceWindowId?: number | null;
  undoneAt?: string | null;
}

export interface ChangeLogRow {
  id: number;
  batch_id: string;
  entity_type: string;
  entity_id: string;
  action: string;
  paper_id: string | null;
  summary: string;
  before_json: string | null;
  after_json: string | null;
  source_window_id: number | null;
  created_at: string;
  undone_at: string | null;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function parseJsonOr<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function isCorruptionError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return /malformed|not a database|database disk image is malformed|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(msg);
}

export function checkLibraryRootSafety(libraryRoot: string, allowCloudPath = false, extraCloudHints: string[] = []): void {
  const check = detectCloudSyncPath(libraryRoot, extraCloudHints);
  if (check.cloud && !allowCloudPath) {
    throw new LibraryError(
      'CLOUD_PATH',
      `文献库目录位于 ${check.provider} 同步文件夹内。网盘实时同步 SQLite WAL 数据库极易造成库损坏；请改用本地非同步目录，或确认风险后开启强制允许。`,
    );
  }
}

export class StoreCore {
  readonly libraryRoot: string;
  readonly dbPath: string;
  readonly recoveredFromCorruption: boolean;
  db: DatabaseSync;

  protected txDepth = 0;
  protected closed = false;
  protected defaultSourceWindowId: number | undefined;
  private pendingEvents: LibraryChangeEvent[] = [];
  private afterCommitFns: Array<() => void> = [];
  private listeners = new Set<(ev: LibraryChangeEvent) => void>();

  constructor(options: LibraryStoreOptions) {
    this.libraryRoot = resolve(options.libraryRoot);
    this.dbPath = options.dbPath ? resolve(options.dbPath) : join(this.libraryRoot, 'gather.sqlite');
    this.defaultSourceWindowId = options.sourceWindowId;
    if (options.onChange) this.listeners.add(options.onChange);
    checkLibraryRootSafety(this.libraryRoot, Boolean(options.allowCloudPath), options.extraCloudHints ?? []);

    mkdirSync(this.libraryRoot, { recursive: true });
    mkdirSync(join(this.libraryRoot, 'files'), { recursive: true });
    mkdirSync(join(this.libraryRoot, 'notes'), { recursive: true });
    mkdirSync(join(this.libraryRoot, 'backups'), { recursive: true });

    let recovered = false;
    let handle = this.openAndCheck(this.dbPath, false);
    if (handle instanceof Error) {
      const stamp = nowIso().replace(/[:.]/g, '-');
      const quarantineDir = join(this.libraryRoot, 'backups', `corrupt-${stamp}`);
      mkdirSync(quarantineDir, { recursive: true });
      for (const suffix of ['', '-wal', '-shm']) {
        const p = `${this.dbPath}${suffix}`;
        if (existsSync(p)) {
          try { renameSync(p, join(quarantineDir, `gather.sqlite${suffix}`)); } catch { /* best effort */ }
        }
      }
      handle = this.openAndCheck(this.dbPath, true);
      if (handle instanceof Error) throw handle;
      recovered = true;
    }
    this.db = handle;
    this.recoveredFromCorruption = recovered;
    migrateSchema(this.db);
  }

  private openAndCheck(dbPath: string, forceFresh: boolean): DatabaseSync | Error {
    let handle: DatabaseSync | null = null;
    try {
      handle = new DatabaseSync(dbPath);
      this.applyPragmas(handle);
      const check = handle.prepare('PRAGMA quick_check(1)').get() as Record<string, unknown> | undefined;
      const result = check ? String(Object.values(check)[0]) : 'ok';
      if (result !== 'ok') {
        try { handle.close(); } catch { /* ignore */ }
        return new Error(`数据库完整性检查未通过：${result}`);
      }
      handle.exec('SELECT count(*) FROM sqlite_master');
      void forceFresh;
      return handle;
    } catch (error) {
      if (handle) {
        try { handle.close(); } catch { /* ignore */ }
      }
      return error instanceof Error ? error : new Error(String(error));
    }
  }

  private applyPragmas(handle: DatabaseSync): void {
    handle.exec('PRAGMA journal_mode = WAL;');
    handle.exec('PRAGMA synchronous = NORMAL;');
    handle.exec('PRAGMA foreign_keys = ON;');
    handle.exec('PRAGMA busy_timeout = 5000;');
    handle.exec('PRAGMA temp_store = MEMORY;');
  }

  onChange(listener: (ev: LibraryChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  assertOpen(): void {
    if (this.closed) throw new LibraryError('INTERNAL', '文献库已关闭。');
  }

  transaction<T>(fn: () => T): T {
    this.assertOpen();
    const isRoot = this.txDepth === 0;
    const spName = `sp_${this.txDepth}`;
    const eventsLen = this.pendingEvents.length;
    const callbacksLen = this.afterCommitFns.length;

    if (isRoot) this.db.exec('BEGIN IMMEDIATE');
    else this.db.exec(`SAVEPOINT ${spName}`);
    this.txDepth += 1;

    try {
      const result = fn();
      this.txDepth -= 1;
      if (isRoot) {
        this.db.exec('COMMIT');
        this.flushAfterCommit();
      } else {
        this.db.exec(`RELEASE ${spName}`);
      }
      return result;
    } catch (error) {
      this.txDepth -= 1;
      if (isRoot) {
        try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
        this.pendingEvents.length = 0;
        this.afterCommitFns.length = 0;
      } else {
        try {
          this.db.exec(`ROLLBACK TO ${spName}`);
          this.db.exec(`RELEASE ${spName}`);
        } catch { /* savepoint already gone */ }
        this.pendingEvents.length = eventsLen;
        this.afterCommitFns.length = callbacksLen;
      }
      throw error;
    }
  }

  queueEvent(ev: LibraryChangeEvent): void {
    this.pendingEvents.push(ev);
    if (this.txDepth === 0) this.flushAfterCommit();
  }

  protected scheduleAfterCommit(fn: () => void): void {
    this.afterCommitFns.push(fn);
    if (this.txDepth === 0) this.flushAfterCommit();
  }

  private flushAfterCommit(): void {
    if (this.afterCommitFns.length > 0) {
      const fns = this.afterCommitFns.splice(0, this.afterCommitFns.length);
      for (const fn of fns) {
        try { fn(); } catch { /* file post-actions are best-effort */ }
      }
    }
    if (this.pendingEvents.length === 0) return;
    const events = this.pendingEvents.splice(0, this.pendingEvents.length);
    for (const ev of events) {
      for (const listener of [...this.listeners]) {
        try { listener(ev); } catch { /* listener errors must never break commits */ }
      }
    }
  }

  protected logChange(entry: ChangeLogInput): void {
    this.db.prepare(`
      INSERT INTO change_log(batch_id, entity_type, entity_id, action, paper_id, summary, before_json, after_json, source_window_id, created_at, undone_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.batchId,
      entry.entityType,
      entry.entityId,
      entry.action,
      entry.paperId ?? null,
      entry.summary,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.sourceWindowId ?? this.defaultSourceWindowId ?? null,
      nowIso(),
      entry.undoneAt ?? null,
    );
  }

  protected getPaperRow(id: string): PaperRow | null {
    const row = this.db.prepare('SELECT * FROM papers WHERE id = ?').get(bindVal(id)) as unknown as PaperRow | undefined;
    return row ?? null;
  }

  protected requirePaperRow(id: string): PaperRow {
    const row = this.getPaperRow(id);
    if (!row) throw new LibraryError('NOT_FOUND', '未找到该文献条目。');
    return row;
  }

  /** Follow merged_into pointers to the canonical surviving paper id. */
  resolveActivePaperId(id: string): string | null {
    let current: string | null = id;
    const seen = new Set<string>();
    for (let hop = 0; hop < 16 && current; hop += 1) {
      if (seen.has(current)) break;
      seen.add(current);
      const row = this.db.prepare('SELECT id, merged_into FROM papers WHERE id = ?').get(bindVal(current)) as
        | { id: string; merged_into: string | null }
        | undefined;
      if (!row) return null;
      if (!row.merged_into) return row.id;
      current = row.merged_into;
    }
    return current;
  }

  getPaper(id: string): PaperRecord | null {
    const resolved = this.resolveActivePaperId(id) ?? id;
    const row = this.getPaperRow(resolved);
    return row ? rowToPaperRecord(row) : null;
  }

  getPaperListItem(id: string): PaperListItem | null {
    const resolved = this.resolveActivePaperId(id) ?? id;
    const row = this.getPaperRow(resolved);
    if (!row) return null;
    return hydrateListItems(this.db, [row])[0] ?? null;
  }

  listPapersByIds(ids: string[]): PaperRecord[] {
    const unique = [...new Set(ids)].slice(0, 5000);
    if (unique.length === 0) return [];
    const rows = this.db
      .prepare(`SELECT * FROM papers WHERE id IN (${unique.map(() => '?').join(',')})`)
      .all(...unique) as unknown as PaperRow[];
    const byId = new Map(rows.map(r => [r.id, r]));
    return unique.map(id => byId.get(id)).filter((r): r is PaperRow => Boolean(r)).map(rowToPaperRecord);
  }

  getPaperByDigest(digest: string, opts: { includeTrashed?: boolean } = {}): PaperRecord | null {
    if (!/^[a-f0-9]{64}$/.test(digest)) return null;
    const where = opts.includeTrashed
      ? 'digest = ? AND merged_into IS NULL ORDER BY (deleted_at IS NULL) DESC, (storage = ?) ASC, date_added ASC'
      : 'digest = ? AND deleted_at IS NULL AND merged_into IS NULL ORDER BY (storage = ?) ASC, date_added ASC';
    const row = this.db.prepare(`SELECT * FROM papers WHERE ${where} LIMIT 1`).get(digest, 'none') as unknown as PaperRow | undefined;
    return row ? rowToPaperRecord(row) : null;
  }

  protected ensureUniqueCitekey(base: string, excludeId?: string): string {
    const clean = base || 'anon-nd';
    let candidate = clean;
    let suffix = 0;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const row = this.db
        .prepare('SELECT id FROM papers WHERE citekey = ? AND deleted_at IS NULL LIMIT 1')
        .get(candidate) as { id: string } | undefined;
      if (!row || (excludeId && row.id === excludeId)) return candidate;
      suffix += 1;
      candidate = `${clean}${String.fromCharCode(97 + ((suffix - 1) % 26))}${suffix > 26 ? Math.floor((suffix - 1) / 26) : ''}`;
    }
    return `${clean}-${newId().slice(0, 6)}`;
  }

  protected assertExpectedVersion(row: PaperRow, expectedVersion: number | undefined): void {
    if (expectedVersion !== undefined && row.version !== expectedVersion) {
      throw new LibraryError('VERSION_CONFLICT', '该条目已在其他窗口中被修改，请刷新后重试。', rowToPaperRecord(row));
    }
  }

  backupTo(destDir: string): string {
    this.assertOpen();
    if (this.txDepth > 0) throw new LibraryError('INTERNAL', '不能在事务内执行数据库备份。');
    mkdirSync(destDir, { recursive: true });
    const stamp = nowIso().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19);
    let dest = join(resolve(destDir), `gather-backup-${stamp}.sqlite`);
    let n = 1;
    while (existsSync(dest)) {
      dest = join(resolve(destDir), `gather-backup-${stamp}-${n}.sqlite`);
      n += 1;
    }
    const escaped = dest.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
    return dest;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try { this.db.exec('PRAGMA optimize'); } catch { /* best effort */ }
    try { this.db.close(); } catch { /* best effort */ }
  }

  protected fileSizeOrZero(path: string): number {
    try { return statSync(path).size; } catch { return 0; }
  }
}
