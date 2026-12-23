export const GATHER_DEEP_LINK_HOST = 'gather.internal';

export interface PaperDeepLinkTarget {
  paperId: string;
  /** 0-based page index, or null when unspecified. */
  pageIndex: number | null;
  annotationId: string | null;
}

function cleanId(value: string | null | undefined): string | null {
  if (!value || typeof value !== 'string') return null;
  const t = value.trim();
  if (!t || t.length > 128 || /[\s\u0000-\u001f]/.test(t)) return null;
  return t;
}

export function buildPaperDeepLink(input: {
  paperId: string;
  pageIndex?: number | null;
  annotationId?: string | null;
}): string {
  const paperId = cleanId(input.paperId);
  if (!paperId) throw new Error('文献 ID 无效，无法生成回跳链接。');
  const params = new URLSearchParams();
  if (input.pageIndex !== undefined && input.pageIndex !== null && Number.isInteger(input.pageIndex) && input.pageIndex >= 0) {
    params.set('page', String(input.pageIndex + 1));
  }
  const ann = cleanId(input.annotationId);
  if (ann) params.set('ann', ann);
  const qs = params.toString();
  return `https://${GATHER_DEEP_LINK_HOST}/paper/${encodeURIComponent(paperId)}${qs ? `?${qs}` : ''}`;
}

export function parseGatherDeepLink(value: unknown): PaperDeepLinkTarget | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.hostname !== GATHER_DEEP_LINK_HOST || u.username || u.password || u.port) return null;
  const m = /^\/paper\/([^/]+)\/?$/.exec(u.pathname);
  if (!m) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  const paperId = cleanId(decoded);
  if (!paperId) return null;

  let pageIndex: number | null = null;
  const pageRaw = u.searchParams.get('page');
  if (pageRaw && /^\d{1,5}$/.test(pageRaw)) {
    const n = Number(pageRaw);
    if (n >= 1) pageIndex = n - 1;
  }
  const annotationId = cleanId(u.searchParams.get('ann'));
  return { paperId, pageIndex, annotationId };
}

export function isGatherDeepLink(value: unknown): boolean {
  return parseGatherDeepLink(value) !== null;
}
