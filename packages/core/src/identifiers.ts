/**
 * Pure identifier / author helpers (no node:* imports — safe for renderer bundles).
 */

export function normalizeDoi(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim();
  s = s.replace(/^doi:\s*/i, '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '').trim();
  s = s.replace(/[.,;\s]+$/g, '');
  if (!/^10\.\d{4,9}\/\S+$/i.test(s)) return null;
  return s.toLowerCase();
}

export function normalizeArxivId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw.trim().replace(/^arxiv:\s*/i, '');
  const absMatch = s.match(/arxiv\.org\/(?:abs|pdf)\/([^\s?#]+)/i);
  if (absMatch) s = absMatch[1];
  s = s.replace(/\.pdf$/i, '').replace(/v\d+$/i, '').trim();
  if (/^\d{4}\.\d{4,5}$/.test(s)) return s;
  if (/^[a-z-]+(?:\.[A-Z]{2})?\/\d{7}$/i.test(s)) return s;
  return null;
}

/** Extract DOI or arXiv identifier from the first pages of text (title page header/footer). */
export function extractIdentifiersFromText(text: string): { doi: string | null; arxivId: string | null } {
  const head = text.slice(0, 12000);
  const arxivPatterns = [
    /arxiv\.org\/(?:abs|pdf)\/([a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i,
    /arXiv:\s*([a-z-]+(?:\.[A-Z]{2})?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?/i,
  ];
  let arxivId: string | null = null;
  for (const re of arxivPatterns) {
    const m = re.exec(head);
    if (m) {
      arxivId = normalizeArxivId(m[1]);
      if (arxivId) break;
    }
  }
  let doi: string | null = null;
  const doiRe = /\b10\.\d{4,9}\/[^\s"'<>)\]]+/g;
  let dm: RegExpExecArray | null;
  while ((dm = doiRe.exec(head)) !== null) {
    const candidate = dm[0].replace(/[.,;]+$/, '');
    const norm = normalizeDoi(candidate);
    if (!norm) continue;
    if (norm.startsWith('10.48550/arxiv.')) {
      if (!arxivId) arxivId = normalizeArxivId(norm.slice('10.48550/arxiv.'.length));
      continue;
    }
    doi = norm;
    break;
  }
  return { doi, arxivId };
}

export function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

export function hasCjk(text: string): boolean {
  return /[㐀-鿿豈-﫿]/.test(text);
}

export function lastNameOf(author: string): string {
  const clean = author.trim();
  if (!clean) return '';
  if (clean.includes(',')) return clean.split(',')[0].trim();
  if (hasCjk(clean) && !clean.includes(' ')) return clean;
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  const cleaned = parts.map(p => p.replace(/\d+$/g, '')).filter(Boolean);
  const list = cleaned.length ? cleaned : parts;
  return list[list.length - 1];
}

export function authorSortKey(authors: string[]): string {
  return authors.length ? lastNameOf(authors[0]).toLowerCase() : '';
}

export function makeBaseCitekey(authors: string[], year: number | null | undefined, title: string): string {
  const surname = lastNameOf(authors[0] ?? '')
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]/gu, '')
    .toLowerCase();
  const stop = new Set(['a', 'an', 'the', 'on', 'of', 'for', 'and', 'with', 'to', 'in', 'from', 'towards', 'toward', 'via']);
  const word = title
    .toLowerCase()
    .replace(/[^a-z0-9\p{L}]+/gu, ' ')
    .split(/\s+/)
    .find(w => w && !stop.has(w)) ?? '';
  return `${surname || 'anon'}${year ?? 'nd'}${word}`;
}

export function cleanPdfBaseName(fileName: string): string {
  return fileName.replace(/\.pdf$/i, '').trim() || fileName;
}

/** Split "Family, Given" or "Given Family" into BibTeX/CSL parts. */
export function splitAuthorName(name: string): { given: string; family: string } {
  const clean = name.trim().replace(/\s+/g, ' ');
  if (!clean) return { given: '', family: '' };
  if (clean.includes(',')) {
    const idx = clean.indexOf(',');
    return { family: clean.slice(0, idx).trim(), given: clean.slice(idx + 1).trim() };
  }
  if (hasCjk(clean) && !clean.includes(' ')) {
    return { family: clean.slice(0, 1), given: clean.slice(1) };
  }
  const parts = clean.split(' ');
  if (parts.length === 1) return { family: parts[0], given: '' };
  return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') };
}

export function joinAuthorName(family: string, given: string): string {
  const f = family.trim();
  const g = given.trim();
  if (!f) return g;
  if (!g) return f;
  if (hasCjk(f) && hasCjk(g) && !f.includes(' ') && !g.includes(' ')) return `${f}${g}`;
  return `${g} ${f}`;
}
