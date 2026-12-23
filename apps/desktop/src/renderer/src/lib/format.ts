import type { PaperListItem, PaperRecord, ReadState } from '../../../shared/ipc';

export function authorsShort(authors: string[], max = 3): string {
  const list = authors.filter(Boolean);
  if (list.length === 0) return '未知作者';
  if (list.length <= max) return list.join(', ');
  return `${list.slice(0, max).join(', ')} 等`;
}

export function yearLabel(year: number | null): string {
  return year === null ? '—' : String(year);
}

export function venueShort(venue: string | null): string {
  return venue || '';
}

const ITEM_TYPE_LABEL: Record<string, string> = {
  preprint: '预印本',
  journal: '期刊',
  conference: '会议',
  book: '图书',
  thesis: '学位论文',
  report: '报告',
  misc: '其他',
};

export function itemTypeLabel(t: string): string {
  return ITEM_TYPE_LABEL[t] ?? t;
}

export const READ_STATE_LABEL: Record<ReadState, string> = {
  unread: '未读',
  reading: '在读',
  read: '已读',
};

export function formatBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatTime(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function paperSubtitle(p: PaperListItem | PaperRecord): string {
  const bits = [authorsShort(p.authors, 2), yearLabel(p.year), venueShort(p.venue)].filter(v => v && v !== '—');
  return bits.join(' · ');
}

export function titleOf(p: PaperListItem | PaperRecord): string {
  return p.title?.trim() || '未命名文献';
}

export function doiUrl(doi: string | null): string | null {
  return doi ? `https://doi.org/${doi}` : null;
}

export function sortLabel(f: string): string {
  switch (f) {
    case 'title': return '标题';
    case 'author': return '作者';
    case 'year': return '年份';
    case 'dateAdded': return '添加时间';
    case 'dateModified': return '修改时间';
    case 'lastRead': return '最近阅读';
    case 'relevance': return '相关度';
    default: return f;
  }
}
