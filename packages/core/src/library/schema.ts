import type { DatabaseSync } from 'node:sqlite';

export const LIBRARY_SCHEMA_VERSION = 1;

const SCHEMA_V1 = `
CREATE TABLE IF NOT EXISTS papers (
  id TEXT PRIMARY KEY,
  digest TEXT,
  storage TEXT NOT NULL CHECK(storage IN ('managed','linked','none')),
  file_path TEXT,
  origin_path TEXT,
  file_size INTEGER,
  file_mtime_ms INTEGER,
  page_count INTEGER NOT NULL DEFAULT 0,
  item_type TEXT NOT NULL DEFAULT 'preprint',
  title TEXT NOT NULL DEFAULT '',
  authors_json TEXT NOT NULL DEFAULT '[]',
  author_sort TEXT NOT NULL DEFAULT '',
  year INTEGER,
  date_text TEXT,
  venue TEXT,
  publisher TEXT,
  volume TEXT,
  issue TEXT,
  page_range TEXT,
  doi TEXT,
  arxiv_id TEXT,
  url TEXT,
  isbn TEXT,
  language TEXT,
  abstract TEXT,
  keywords_json TEXT NOT NULL DEFAULT '[]',
  keywords_text TEXT NOT NULL DEFAULT '',
  citekey TEXT,
  starred INTEGER NOT NULL DEFAULT 0,
  read_state TEXT NOT NULL DEFAULT 'unread' CHECK(read_state IN ('unread','reading','read')),
  rating INTEGER,
  metadata_manual INTEGER NOT NULL DEFAULT 0,
  parser_revision TEXT,
  note_path TEXT,
  note_mtime_ms INTEGER,
  note_version INTEGER NOT NULL DEFAULT 1,
  note_plain_text TEXT NOT NULL DEFAULT '',
  extra_json TEXT NOT NULL DEFAULT '{}',
  merged_into TEXT,
  deleted_at TEXT,
  date_added TEXT NOT NULL,
  date_modified TEXT NOT NULL,
  last_read_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_papers_active_digest
  ON papers(digest) WHERE digest IS NOT NULL AND deleted_at IS NULL AND merged_into IS NULL;
CREATE INDEX IF NOT EXISTS idx_papers_deleted ON papers(deleted_at);
CREATE INDEX IF NOT EXISTS idx_papers_merged ON papers(merged_into) WHERE merged_into IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_papers_doi ON papers(doi) WHERE doi IS NOT NULL AND doi != '';
CREATE INDEX IF NOT EXISTS idx_papers_arxiv ON papers(arxiv_id) WHERE arxiv_id IS NOT NULL AND arxiv_id != '';
CREATE INDEX IF NOT EXISTS idx_papers_citekey ON papers(citekey) WHERE citekey IS NOT NULL AND citekey != '';
CREATE INDEX IF NOT EXISTS idx_papers_year ON papers(year);

CREATE VIRTUAL TABLE IF NOT EXISTS paper_fts USING fts5(
  title, authors, abstract, keywords, notes, venue, doi,
  tokenize='trigram'
);
CREATE VIRTUAL TABLE IF NOT EXISTS page_fts USING fts5(
  page_text,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS paper_pages (
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  page_index INTEGER NOT NULL,
  page_text TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(paper_id, page_index)
);
CREATE INDEX IF NOT EXISTS idx_paper_pages_paper ON paper_pages(paper_id);

-- Content-addressed parse cache: survives hard-deletes so undoing a delete restores
-- fulltext search instantly, and re-importing the same PDF reuses the parsed result.
CREATE TABLE IF NOT EXISTS paper_parse_cache (
  digest TEXT PRIMARY KEY,
  parser_revision TEXT NOT NULL,
  page_count INTEGER NOT NULL DEFAULT 0,
  json TEXT NOT NULL,
  page_texts_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY,
  parent_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  color TEXT,
  sort_index INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  date_added TEXT NOT NULL,
  date_modified TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_collections_parent_name
  ON collections(parent_id, name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS paper_collections (
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  date_added TEXT NOT NULL,
  PRIMARY KEY(paper_id, collection_id)
);
CREATE INDEX IF NOT EXISTS idx_pc_collection ON paper_collections(collection_id, paper_id);

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tags_name ON tags(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS paper_tags (
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY(paper_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_pt_tag ON paper_tags(tag_id, paper_id);

CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  page_index INTEGER NOT NULL,
  kind TEXT NOT NULL,
  color TEXT NOT NULL,
  rects_json TEXT NOT NULL DEFAULT '[]',
  positions_json TEXT,
  text TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  origin TEXT NOT NULL DEFAULT 'user',
  pdf_ref_id TEXT,
  anchor_status TEXT NOT NULL DEFAULT 'anchored',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_ann_paper ON annotations(paper_id, deleted_at, page_index, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ann_pdf_ref
  ON annotations(paper_id, pdf_ref_id) WHERE pdf_ref_id IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS reading_state (
  paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  page_index INTEGER NOT NULL DEFAULT 0,
  offset_ratio REAL NOT NULL DEFAULT 0,
  zoom REAL NOT NULL DEFAULT 1,
  layout TEXT NOT NULL DEFAULT 'continuous',
  scroll_top REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS metadata_cache (
  cache_key TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS translation_cache (
  cache_key TEXT PRIMARY KEY,
  source_text TEXT NOT NULL,
  translated_text TEXT NOT NULL,
  engine TEXT NOT NULL,
  terms_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  paper_id TEXT,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  engine TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_conv ON ai_messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ai_paper ON ai_messages(paper_id, created_at) WHERE paper_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Ciphertext only: main process encrypts values with Electron safeStorage before calling setSecret.
CREATE TABLE IF NOT EXISTS secrets (
  key TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS change_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  paper_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  before_json TEXT,
  after_json TEXT,
  source_window_id INTEGER,
  created_at TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_changelog_batch ON change_log(batch_id, id);
CREATE INDEX IF NOT EXISTS idx_changelog_pending ON change_log(undone_at, id DESC);
`;

/** Run migrations in a transaction-safe way. Returns previous schema version. */
export function migrateSchema(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number } | undefined;
  const current = Number(row?.user_version ?? 0);
  if (current > LIBRARY_SCHEMA_VERSION) {
    throw new Error(`文献库版本（${current}）高于当前程序支持的版本（${LIBRARY_SCHEMA_VERSION}），请升级 Gather。`);
  }
  if (current === 0) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(SCHEMA_V1);
      db.exec(`PRAGMA user_version = ${LIBRARY_SCHEMA_VERSION}`);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }
  return current;
}
