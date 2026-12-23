import type { DatabaseSync } from 'node:sqlite';

/**
 * Synchronise the `paper_fts` metadata row for one paper using papers.rowid.
 * Call inside a transaction (callers are responsible for transactions).
 */
export function syncPaperFts(db: DatabaseSync, paperId: string): void {
  db.prepare('DELETE FROM paper_fts WHERE rowid IN (SELECT rowid FROM papers WHERE id = ?)').run(paperId);
  db.prepare(`
    INSERT INTO paper_fts(rowid, title, authors, abstract, keywords, notes, venue, doi)
    SELECT rowid,
           title,
           COALESCE((SELECT group_concat(value, ' ') FROM json_each(authors_json)), ''),
           COALESCE(abstract, ''),
           COALESCE(keywords_text, ''),
           COALESCE(note_plain_text, ''),
           COALESCE(venue, ''),
           COALESCE(doi, '')
      FROM papers
     WHERE id = ?
  `).run(paperId);
}

export function removePaperFts(db: DatabaseSync, paperId: string): void {
  db.prepare('DELETE FROM paper_fts WHERE rowid IN (SELECT rowid FROM papers WHERE id = ?)').run(paperId);
}

/** Replace per-page texts and their FTS rows atomically (call inside a transaction). */
export function replacePaperPages(db: DatabaseSync, paperId: string, pageTexts: string[]): void {
  db.prepare('DELETE FROM page_fts WHERE rowid IN (SELECT rowid FROM paper_pages WHERE paper_id = ?)').run(paperId);
  db.prepare('DELETE FROM paper_pages WHERE paper_id = ?').run(paperId);
  const insert = db.prepare('INSERT INTO paper_pages(paper_id, page_index, page_text) VALUES (?, ?, ?)');
  pageTexts.forEach((text, index) => {
    insert.run(paperId, index, text ?? '');
  });
  db.prepare('INSERT INTO page_fts(rowid, page_text) SELECT rowid, page_text FROM paper_pages WHERE paper_id = ?').run(paperId);
}

export function removePaperPages(db: DatabaseSync, paperId: string): void {
  db.prepare('DELETE FROM page_fts WHERE rowid IN (SELECT rowid FROM paper_pages WHERE paper_id = ?)').run(paperId);
  db.prepare('DELETE FROM paper_pages WHERE paper_id = ?').run(paperId);
}

/** Restore `paper_pages` from a cached parse by digest (used by undo of hard deletes). */
export function restorePaperPagesFromCache(db: DatabaseSync, paperId: string, digest: string | null): void {
  if (!digest) return;
  const row = db.prepare('SELECT page_texts_json FROM paper_parse_cache WHERE digest = ?').get(digest) as
    | { page_texts_json: string }
    | undefined;
  if (!row) return;
  try {
    const texts = JSON.parse(row.page_texts_json) as unknown;
    if (!Array.isArray(texts)) return;
    replacePaperPages(db, paperId, texts.map(t => (typeof t === 'string' ? t : '')));
  } catch {
    // Malformed cache: leave unindexed; background re-parse will refill.
  }
}

export function rebuildAllFts(db: DatabaseSync): void {
  db.exec('DELETE FROM paper_fts');
  db.exec(`
    INSERT INTO paper_fts(rowid, title, authors, abstract, keywords, notes, venue, doi)
    SELECT rowid,
           title,
           COALESCE((SELECT group_concat(value, ' ') FROM json_each(authors_json)), ''),
           COALESCE(abstract, ''),
           COALESCE(keywords_text, ''),
           COALESCE(note_plain_text, ''),
           COALESCE(venue, ''),
           COALESCE(doi, '')
      FROM papers
  `);
  db.exec('DELETE FROM page_fts');
  db.exec('INSERT INTO page_fts(rowid, page_text) SELECT rowid, page_text FROM paper_pages');
}
