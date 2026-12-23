import type { LibraryStats } from './types';
import { LibraryError } from './types';
import { StoreUndo } from './store-undo';
import { nowIso } from './store-core';
import { bindVal } from './mappers';
import { assertText, newId } from './util';

export interface AiMessageRecord {
  id: string;
  paperId: string | null;
  conversationId: string;
  role: string;
  content: string;
  citations: unknown[];
  model: string | null;
  engine: string | null;
  createdAt: string;
}

export interface AiConversationSummary {
  conversationId: string;
  paperId: string | null;
  title: string;
  updatedAt: string;
  messageCount: number;
}

export class LibraryStore extends StoreUndo {
  getSetting<T = unknown>(key: string): T | undefined {
    assertText(key, '设置键', 200);
    const row = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as { value_json: string } | undefined;
    if (!row) return undefined;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return undefined;
    }
  }

  setSetting(key: string, value: unknown): void {
    assertText(key, '设置键', 200);
    const json = JSON.stringify(value ?? null);
    this.db.prepare(`
      INSERT INTO settings(key, value_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
    `).run(key, json, nowIso());
  }

  deleteSetting(key: string): void {
    assertText(key, '设置键', 200);
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }

  /** Values must already be encrypted by Electron main safeStorage. Plaintext never touches disk here. */
  setSecret(key: string, ciphertext: Uint8Array): void {
    assertText(key, '密钥名称', 200);
    if (!(ciphertext instanceof Uint8Array)) throw new LibraryError('VALIDATION', '密文必须是字节数组。');
    this.db.prepare(`
      INSERT INTO secrets(key, ciphertext, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = excluded.updated_at
    `).run(key, bindVal(ciphertext), nowIso());
  }

  getSecret(key: string): Uint8Array | null {
    assertText(key, '密钥名称', 200);
    const row = this.db.prepare('SELECT ciphertext FROM secrets WHERE key = ?').get(key) as { ciphertext: Uint8Array } | undefined;
    return row ? new Uint8Array(row.ciphertext) : null;
  }

  deleteSecret(key: string): void {
    assertText(key, '密钥名称', 200);
    this.db.prepare('DELETE FROM secrets WHERE key = ?').run(key);
  }

  getCachedMetadata(key: string): { payload: unknown; stale: boolean; source: string; fetchedAt: string; expiresAt: number } | null {
    const row = this.db.prepare('SELECT source, payload_json, fetched_at, expires_at FROM metadata_cache WHERE cache_key = ?').get(key) as
      | { source: string; payload_json: string; fetched_at: string; expires_at: number }
      | undefined;
    if (!row) return null;
    try {
      return {
        payload: JSON.parse(row.payload_json) as unknown,
        stale: Date.now() > Number(row.expires_at),
        source: row.source,
        fetchedAt: row.fetched_at,
        expiresAt: Number(row.expires_at),
      };
    } catch {
      return null;
    }
  }

  putCachedMetadata(key: string, source: string, payload: unknown, ttlMs: number): void {
    const now = Date.now();
    this.db.prepare(`
      INSERT INTO metadata_cache(cache_key, source, payload_json, fetched_at, expires_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        source = excluded.source, payload_json = excluded.payload_json,
        fetched_at = excluded.fetched_at, expires_at = excluded.expires_at
    `).run(key, source, JSON.stringify(payload ?? null), new Date(now).toISOString(), now + Math.max(1000, ttlMs));
  }

  getCachedTranslation(key: string): { translatedText: string; terms: Array<[string, string]>; engine: string } | null {
    const row = this.db
      .prepare('SELECT translated_text, terms_json, engine, last_used_at FROM translation_cache WHERE cache_key = ?')
      .get(key) as { translated_text: string; terms_json: string; engine: string; last_used_at: string } | undefined;
    if (!row) return null;
    const lastUsed = Date.parse(row.last_used_at);
    if (Number.isFinite(lastUsed) && Date.now() - lastUsed > 60_000) {
      this.db.prepare('UPDATE translation_cache SET last_used_at = ? WHERE cache_key = ?').run(nowIso(), key);
    }
    let terms: Array<[string, string]> = [];
    try {
      const parsed: unknown = JSON.parse(row.terms_json);
      if (Array.isArray(parsed)) {
        terms = parsed.filter((t): t is [string, string] => Array.isArray(t) && t.length === 2 && typeof t[0] === 'string' && typeof t[1] === 'string');
      }
    } catch { /* ignore malformed terms */ }
    return { translatedText: row.translated_text, terms, engine: row.engine };
  }

  putCachedTranslation(
    key: string,
    sourceText: string,
    translatedText: string,
    engine: string,
    terms: Array<[string, string]> = [],
  ): void {
    const now = nowIso();
    this.db.prepare(`
      INSERT INTO translation_cache(cache_key, source_text, translated_text, engine, terms_json, created_at, last_used_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET
        source_text = excluded.source_text, translated_text = excluded.translated_text,
        engine = excluded.engine, terms_json = excluded.terms_json, last_used_at = excluded.last_used_at
    `).run(key, sourceText, translatedText, engine, JSON.stringify(terms), now, now);
  }

  pruneTranslationCache(maxEntries = 50000): number {
    const cap = Math.max(100, Math.trunc(maxEntries));
    const res = this.db.prepare(`
      DELETE FROM translation_cache WHERE cache_key IN (
        SELECT cache_key FROM translation_cache ORDER BY last_used_at DESC LIMIT -1 OFFSET ?
      )
    `).run(cap);
    return Number(res.changes);
  }

  addAiMessage(input: {
    id?: string;
    paperId?: string | null;
    conversationId: string;
    role: 'user' | 'assistant' | 'system';
    content: string;
    citations?: unknown[];
    model?: string | null;
    engine?: string | null;
  }): AiMessageRecord {
    assertText(input.conversationId, '会话 ID', 128);
    assertText(input.content, '消息内容', 2_000_000);
    if (!['user', 'assistant', 'system'].includes(input.role)) throw new LibraryError('VALIDATION', '消息角色无效。');
    const id = input.id ?? newId();
    const now = nowIso();
    const paperId = input.paperId ?? null;
    this.db.prepare(`
      INSERT INTO ai_messages(id, paper_id, conversation_id, role, content, citations_json, model, engine, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, paperId, input.conversationId, input.role, input.content, JSON.stringify(input.citations ?? []), input.model ?? null, input.engine ?? null, now);
    return {
      id, paperId, conversationId: input.conversationId, role: input.role, content: input.content,
      citations: input.citations ?? [], model: input.model ?? null, engine: input.engine ?? null, createdAt: now,
    };
  }

  listAiMessages(conversationId: string, limit = 500): AiMessageRecord[] {
    assertText(conversationId, '会话 ID', 128);
    const rows = this.db
      .prepare('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?')
      .all(conversationId, Math.min(5000, Math.max(1, limit))) as unknown as Array<Record<string, unknown>>;
    return rows.map(r => ({
      id: String(r.id),
      paperId: (r.paper_id as string | null) ?? null,
      conversationId: String(r.conversation_id),
      role: String(r.role),
      content: String(r.content),
      citations: safeParseArray(r.citations_json),
      model: (r.model as string | null) ?? null,
      engine: (r.engine as string | null) ?? null,
      createdAt: String(r.created_at),
    }));
  }

  listAiConversations(paperId?: string | null): AiConversationSummary[] {
    const where = paperId === undefined ? '1=1' : paperId === null ? 'paper_id IS NULL' : 'paper_id = ?';
    const params = typeof paperId === 'string' ? [paperId] : [];
    const groups = this.db.prepare(`
      SELECT conversation_id, MAX(paper_id) AS paper_id, MAX(created_at) AS updated_at, COUNT(*) AS message_count
        FROM ai_messages WHERE ${where}
       GROUP BY conversation_id
       ORDER BY MAX(created_at) DESC
       LIMIT 300
    `).all(...params) as unknown as Array<{ conversation_id: string; paper_id: string | null; updated_at: string; message_count: number }>;

    return groups.map(g => {
      const first = this.db
        .prepare("SELECT content FROM ai_messages WHERE conversation_id = ? AND role = 'user' ORDER BY created_at ASC, rowid ASC LIMIT 1")
        .get(g.conversation_id) as { content: string } | undefined;
      const raw = (first?.content ?? '空会话').replace(/\s+/g, ' ').trim();
      return {
        conversationId: g.conversation_id,
        paperId: g.paper_id ?? null,
        title: raw.length > 40 ? `${raw.slice(0, 40)}…` : raw || '空会话',
        updatedAt: g.updated_at,
        messageCount: Number(g.message_count),
      };
    });
  }

  deleteAiConversation(conversationId: string): number {
    assertText(conversationId, '会话 ID', 128);
    return Number(this.db.prepare('DELETE FROM ai_messages WHERE conversation_id = ?').run(conversationId).changes);
  }

  getCachedParse(digest: string): { parserRevision: string; pageCount: number; pageTexts: string[] } | null {
    if (!/^[a-f0-9]{64}$/.test(digest)) return null;
    const row = this.db
      .prepare('SELECT parser_revision, page_count, page_texts_json FROM paper_parse_cache WHERE digest = ?')
      .get(digest) as { parser_revision: string; page_count: number; page_texts_json: string } | undefined;
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.page_texts_json) as unknown;
      if (!Array.isArray(parsed)) return null;
      return {
        parserRevision: row.parser_revision,
        pageCount: Number(row.page_count),
        pageTexts: parsed.map(t => (typeof t === 'string' ? t : '')),
      };
    } catch {
      return null;
    }
  }

  stats(): LibraryStats {
    const one = (sql: string): number => Number((this.db.prepare(sql).get() as { c: number }).c);
    const dbSizeBytes = this.fileSizeOrZero(this.dbPath) + this.fileSizeOrZero(`${this.dbPath}-wal`);
    return {
      activePapers: one('SELECT COUNT(*) AS c FROM papers WHERE deleted_at IS NULL AND merged_into IS NULL'),
      trashedPapers: one('SELECT COUNT(*) AS c FROM papers WHERE deleted_at IS NOT NULL AND merged_into IS NULL'),
      collections: one('SELECT COUNT(*) AS c FROM collections'),
      tags: one('SELECT COUNT(*) AS c FROM tags'),
      annotations: one('SELECT COUNT(*) AS c FROM annotations WHERE deleted_at IS NULL'),
      dbSizeBytes,
      libraryRoot: this.libraryRoot,
    };
  }
}

function safeParseArray(raw: unknown): unknown[] {
  if (typeof raw !== 'string') return [];
  try {
    const p: unknown = JSON.parse(raw);
    return Array.isArray(p) ? p : [];
  } catch {
    return [];
  }
}
