import type { DatabaseSync } from 'node:sqlite';
import type {
  PaperListItem,
  PaperTagRef,
  SearchPapersOptions,
  SearchPapersResult,
  Snippet,
} from './types';
import { rowToListItemBase, type PaperRow } from './mappers';
import {
  allTermsPresent,
  buildSnippet,
  codePointLength,
  ftsMatchExpression,
  likePattern,
  splitSearchTerms,
} from './util';

const MAX_FTS_CANDIDATES = 8000;

interface WhereClause {
  sql: string;
  params: Array<string | number>;
}

/** Expand a collection id to itself + all descendants (cycle-safe BFS). */
export function expandCollectionIds(db: DatabaseSync, rootId: string, includeSubcollections: boolean): string[] {
  if (!includeSubcollections) return [rootId];
  const rows = db.prepare('SELECT id, parent_id FROM collections').all() as unknown as Array<{ id: string; parent_id: string }>;
  const children = new Map<string, string[]>();
  for (const r of rows) {
    const list = children.get(r.parent_id) ?? [];
    list.push(r.id);
    children.set(r.parent_id, list);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const queue = [rootId];
  seen.add(rootId);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    out.push(cur);
    for (const child of children.get(cur) ?? []) {
      if (!seen.has(child)) {
        seen.add(child);
        queue.push(child);
      }
    }
  }
  return out;
}

export function buildBaseWhere(db: DatabaseSync, opts: SearchPapersOptions): WhereClause {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  const smartView = opts.smartView ?? 'all';
  if (smartView === 'trash') {
    clauses.push('p.deleted_at IS NOT NULL', 'p.merged_into IS NULL');
  } else {
    clauses.push('p.deleted_at IS NULL', 'p.merged_into IS NULL');
    if (smartView === 'starred') clauses.push('p.starred = 1');
    else if (smartView === 'unread') clauses.push("p.read_state = 'unread'");
    else if (smartView === 'recent') clauses.push('p.last_read_at IS NOT NULL');
    else if (smartView === 'unfiled') {
      clauses.push('NOT EXISTS (SELECT 1 FROM paper_collections pc WHERE pc.paper_id = p.id)');
    }
  }

  if (opts.collectionId) {
    const ids = expandCollectionIds(db, opts.collectionId, Boolean(opts.includeSubcollections));
    if (ids.length > 0) {
      clauses.push(`p.id IN (SELECT paper_id FROM paper_collections WHERE collection_id IN (${ids.map(() => '?').join(',')}))`);
      params.push(...ids);
    }
  }

  if (opts.tagIds && opts.tagIds.length > 0) {
    const tagIds = opts.tagIds.slice(0, 100);
    if (opts.tagMode === 'or') {
      clauses.push(`p.id IN (SELECT paper_id FROM paper_tags WHERE tag_id IN (${tagIds.map(() => '?').join(',')}))`);
      params.push(...tagIds);
    } else {
      for (const tid of tagIds) {
        clauses.push('EXISTS (SELECT 1 FROM paper_tags pt WHERE pt.paper_id = p.id AND pt.tag_id = ?)');
        params.push(tid);
      }
    }
  }

  if (typeof opts.yearFrom === 'number' && Number.isFinite(opts.yearFrom)) {
    clauses.push('p.year >= ?');
    params.push(Math.trunc(opts.yearFrom));
  }
  if (typeof opts.yearTo === 'number' && Number.isFinite(opts.yearTo)) {
    clauses.push('p.year <= ?');
    params.push(Math.trunc(opts.yearTo));
  }
  if (opts.itemType) {
    clauses.push('p.item_type = ?');
    params.push(opts.itemType);
  }
  if (opts.readState) {
    clauses.push('p.read_state = ?');
    params.push(opts.readState);
  }
  if (typeof opts.hasPdf === 'boolean') {
    clauses.push(opts.hasPdf ? "p.storage != 'none' AND p.file_path IS NOT NULL" : "(p.storage = 'none' OR p.file_path IS NULL)");
  }

  return { sql: clauses.length > 0 ? clauses.join(' AND ') : '1=1', params };
}

export function buildQueryWhere(terms: string[], scope: SearchPapersOptions['scope']): WhereClause {
  if (terms.length === 0) return { sql: '1=1', params: [] };
  const effectiveScope = scope ?? 'title-author-year';
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  for (const term of terms) {
    const pat = likePattern(term);
    if (effectiveScope === 'title-author-year') {
      clauses.push("(p.title LIKE ? ESCAPE '\\' OR p.authors_json LIKE ? ESCAPE '\\' OR CAST(p.year AS TEXT) LIKE ? ESCAPE '\\' OR COALESCE(p.citekey, '') LIKE ? ESCAPE '\\')");
      params.push(pat, pat, pat, pat);
    } else if (effectiveScope === 'all-fields') {
      const allFieldsSql = `(
        p.title LIKE ? ESCAPE '\\' OR p.authors_json LIKE ? ESCAPE '\\' OR CAST(p.year AS TEXT) LIKE ? ESCAPE '\\'
        OR COALESCE(p.venue, '') LIKE ? ESCAPE '\\' OR COALESCE(p.abstract, '') LIKE ? ESCAPE '\\'
        OR COALESCE(p.doi, '') LIKE ? ESCAPE '\\' OR COALESCE(p.arxiv_id, '') LIKE ? ESCAPE '\\'
        OR p.keywords_text LIKE ? ESCAPE '\\' OR COALESCE(p.publisher, '') LIKE ? ESCAPE '\\'
        OR COALESCE(p.citekey, '') LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM paper_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.paper_id = p.id AND t.name LIKE ? ESCAPE '\\')
      )`;
      clauses.push(allFieldsSql);
      for (let i = 0, n = (allFieldsSql.match(/\?/g) ?? []).length; i < n; i += 1) params.push(pat);
    } else if (effectiveScope === 'tags') {
      clauses.push(`EXISTS (SELECT 1 FROM paper_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.paper_id = p.id AND t.name LIKE ? ESCAPE '\\')`);
      params.push(pat);
    } else if (effectiveScope === 'notes') {
      clauses.push(`(
        p.note_plain_text LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM annotations a WHERE a.paper_id = p.id AND a.deleted_at IS NULL AND (a.text LIKE ? ESCAPE '\\' OR a.note LIKE ? ESCAPE '\\'))
      )`);
      params.push(pat, pat, pat);
    } else {
      clauses.push(`p.title LIKE ? ESCAPE '\\'`);
      params.push(pat);
    }
  }
  return { sql: clauses.map(c => `(${c})`).join(' AND '), params };
}

const SORT_COLUMNS: Record<string, string> = {
  title: 'p.title COLLATE NOCASE',
  author: "COALESCE(NULLIF(p.author_sort, ''), '~')",
  year: 'p.year',
  dateAdded: 'p.date_added',
  dateModified: 'p.date_modified',
  lastRead: "COALESCE(p.last_read_at, '')",
};

function resolveOrderBy(opts: SearchPapersOptions): string {
  const dir = opts.sortDir === 'asc' ? 'ASC' : opts.sortDir === 'desc' ? 'DESC' : defaultSortDir(opts);
  if (opts.sortBy === 'relevance') return 'p.date_modified DESC, p.id';
  const col = (opts.sortBy && SORT_COLUMNS[opts.sortBy]) || SORT_COLUMNS.dateAdded;
  const nulls = opts.sortBy === 'year' ? ' NULLS LAST' : '';
  return `${col} ${dir}${nulls}, p.rowid ${dir}`;
}

function defaultSortDir(opts: SearchPapersOptions): 'ASC' | 'DESC' {
  if (opts.sortBy) return opts.sortBy === 'title' || opts.sortBy === 'author' ? 'ASC' : 'DESC';
  return 'DESC';
}

export function runSearchPapers(db: DatabaseSync, opts: SearchPapersOptions): SearchPapersResult {
  const limit = Math.min(1000, Math.max(1, Math.trunc(opts.limit ?? 200)));
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));
  const terms = splitSearchTerms(opts.query);
  const base = buildBaseWhere(db, opts);
  const scope = opts.scope ?? (terms.length > 0 ? 'title-author-year' : 'all-fields');

  if (scope === 'fulltext' && terms.length > 0) {
    return runFulltextSearch(db, opts, terms, base, limit, offset);
  }

  const q = buildQueryWhere(terms, scope);
  const where = `${base.sql} AND ${q.sql}`;
  const params = [...base.params, ...q.params];
  const totalRow = db.prepare(`SELECT COUNT(*) AS c FROM papers p WHERE ${where}`).get(...params) as { c: number };
  const rows = db
    .prepare(`SELECT p.* FROM papers p WHERE ${where} ORDER BY ${resolveOrderBy(opts)} LIMIT ? OFFSET ?`)
    .all(...params, limit, offset) as unknown as PaperRow[];
  return {
    items: hydrateListItems(db, rows),
    total: Number(totalRow.c),
  };
}

function runFulltextSearch(
  db: DatabaseSync,
  opts: SearchPapersOptions,
  terms: string[],
  base: WhereClause,
  limit: number,
  offset: number,
): SearchPapersResult {
  const ftsTerms = terms.filter(t => codePointLength(t) >= 3);
  const loweredTerms = terms.map(t => t.toLowerCase());

  interface Hit {
    paperId: string;
    rank: number;
    pages: Array<{ pageIndex: number; snippet: Snippet }>;
  }
  const hitsByPaper = new Map<string, Hit>();

  if (ftsTerms.length > 0) {
    const matchExpr = ftsMatchExpression(ftsTerms);
    const rows = db
      .prepare(`
        SELECT p.id AS paper_id, pp.page_index AS page_index, pp.page_text AS page_text, f.rank AS rank
          FROM page_fts f
          JOIN paper_pages pp ON pp.rowid = f.rowid
          JOIN papers p ON p.id = pp.paper_id
         WHERE page_fts MATCH ? AND ${base.sql}
         ORDER BY f.rank
         LIMIT ${MAX_FTS_CANDIDATES}
      `)
      .all(matchExpr, ...base.params) as unknown as Array<{ paper_id: string; page_index: number; page_text: string; rank: number }>;

    for (const r of rows) {
      if (!allTermsPresent(r.page_text, terms)) continue;
      let hit = hitsByPaper.get(r.paper_id);
      if (!hit) {
        hit = { paperId: r.paper_id, rank: r.rank, pages: [] };
        hitsByPaper.set(r.paper_id, hit);
      }
      if (hit.pages.length < 5) {
        hit.pages.push({ pageIndex: r.page_index, snippet: buildSnippet(r.page_text, loweredTerms, 80) });
      }
    }
  } else {
    // Short terms (1–2 code points, e.g. "AI", "光") have no trigrams; use parameterized LIKE + JS verification.
    const likeClauses: string[] = [];
    const likeParams: string[] = [];
    for (const t of terms) {
      likeClauses.push("pp.page_text LIKE ? ESCAPE '\\'");
      likeParams.push(likePattern(t));
    }
    const rows = db
      .prepare(`
        SELECT p.id AS paper_id, pp.page_index AS page_index, pp.page_text AS page_text, 0 AS rank
          FROM paper_pages pp
          JOIN papers p ON p.id = pp.paper_id
         WHERE ${base.sql} AND ${likeClauses.join(' AND ')}
         ORDER BY pp.rowid
         LIMIT ${MAX_FTS_CANDIDATES}
      `)
      .all(...base.params, ...likeParams) as unknown as Array<{ paper_id: string; page_index: number; page_text: string; rank: number }>;

    for (const r of rows) {
      if (!allTermsPresent(r.page_text, terms)) continue;
      let hit = hitsByPaper.get(r.paper_id);
      if (!hit) {
        hit = { paperId: r.paper_id, rank: r.rank, pages: [] };
        hitsByPaper.set(r.paper_id, hit);
      }
      if (hit.pages.length < 5) {
        hit.pages.push({ pageIndex: r.page_index, snippet: buildSnippet(r.page_text, loweredTerms, 80) });
      }
    }
  }

  const allHits = [...hitsByPaper.values()];
  let byId = new Map<string, PaperRow>();
  if (opts.sortBy && opts.sortBy !== 'relevance') {
    const allIds = allHits.map(h => h.paperId);
    if (allIds.length > 0) {
      const rows = db
        .prepare(`SELECT * FROM papers WHERE id IN (${allIds.map(() => '?').join(',')})`)
        .all(...allIds) as unknown as PaperRow[];
      byId = new Map(rows.map(r => [r.id, r]));
    }
    const dir = opts.sortDir === 'asc' ? 1 : opts.sortDir === 'desc' ? -1 : defaultSortDir(opts) === 'ASC' ? 1 : -1;
    const sortBy = opts.sortBy;
    allHits.sort((a, b) => {
      const ra = byId.get(a.paperId);
      const rb = byId.get(b.paperId);
      if (!ra && !rb) return 0;
      if (!ra) return 1;
      if (!rb) return -1;
      return comparePaperRows(ra, rb, sortBy) * dir || a.paperId.localeCompare(b.paperId);
    });
  } else {
    allHits.sort((a, b) => a.rank - b.rank || a.paperId.localeCompare(b.paperId));
  }

  const total = allHits.length;
  const pageHits = allHits.slice(offset, offset + limit);
  if (pageHits.length === 0) return { items: [], total };

  const ids = pageHits.map(h => h.paperId);
  const rows = db
    .prepare(`SELECT * FROM papers WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids) as unknown as PaperRow[];
  if (byId.size === 0) byId = new Map(rows.map(r => [r.id, r]));
  const matchedMap = new Map<string, Array<{ pageIndex: number; snippet: Snippet }>>();
  for (const h of pageHits) {
    h.pages.sort((a, b) => a.pageIndex - b.pageIndex);
    matchedMap.set(h.paperId, h.pages);
  }
  const orderedRows = ids.map(id => byId.get(id)).filter((r): r is PaperRow => Boolean(r));
  const items = hydrateListItems(db, orderedRows, matchedMap);
  const order = new Map(ids.map((id, i) => [id, i]));
  items.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  return { items, total };
}

function comparePaperRows(a: PaperRow, b: PaperRow, sortBy: NonNullable<SearchPapersOptions['sortBy']>): number {
  switch (sortBy) {
    case 'title': return a.title.localeCompare(b.title);
    case 'author': return (a.author_sort || '~').localeCompare(b.author_sort || '~');
    case 'year': {
      if (a.year === null && b.year === null) return 0;
      if (a.year === null) return 1;
      if (b.year === null) return -1;
      return a.year - b.year;
    }
    case 'dateAdded': return a.date_added.localeCompare(b.date_added);
    case 'dateModified': return a.date_modified.localeCompare(b.date_modified);
    case 'lastRead': return (a.last_read_at ?? '').localeCompare(b.last_read_at ?? '');
    default: return a.date_added.localeCompare(b.date_added);
  }
}

export function hydrateListItems(
  db: DatabaseSync,
  rows: PaperRow[],
  matchedPages?: Map<string, Array<{ pageIndex: number; snippet: Snippet }>>,
): PaperListItem[] {
  if (rows.length === 0) return [];
  const ids = rows.map(r => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const tagRows = db
    .prepare(`
      SELECT pt.paper_id AS paper_id, t.id AS id, t.name AS name, t.color AS color
        FROM paper_tags pt JOIN tags t ON t.id = pt.tag_id
       WHERE pt.paper_id IN (${placeholders})
       ORDER BY t.name COLLATE NOCASE
    `)
    .all(...ids) as unknown as Array<{ paper_id: string; id: string; name: string; color: string | null }>;
  const colRows = db
    .prepare(`SELECT paper_id, collection_id FROM paper_collections WHERE paper_id IN (${placeholders})`)
    .all(...ids) as unknown as Array<{ paper_id: string; collection_id: string }>;

  const tagsByPaper = new Map<string, PaperTagRef[]>();
  for (const tr of tagRows) {
    const list = tagsByPaper.get(tr.paper_id) ?? [];
    list.push({ id: tr.id, name: tr.name, color: tr.color });
    tagsByPaper.set(tr.paper_id, list);
  }
  const colsByPaper = new Map<string, string[]>();
  for (const cr of colRows) {
    const list = colsByPaper.get(cr.paper_id) ?? [];
    list.push(cr.collection_id);
    colsByPaper.set(cr.paper_id, list);
  }

  return rows.map(row => {
    const item = rowToListItemBase(row, {
      tags: tagsByPaper.get(row.id) ?? [],
      collectionIds: colsByPaper.get(row.id) ?? [],
    });
    const pages = matchedPages?.get(row.id);
    return pages ? { ...item, matchedPages: pages } : item;
  });
}
