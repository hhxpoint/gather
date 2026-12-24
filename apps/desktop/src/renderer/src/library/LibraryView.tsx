import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Download, FileText, FolderOpen, ListFilter, Plus, Search, Star } from 'lucide-react';
import type { PaperListItem, SearchScope, SmartView, SortField } from '../../../shared/ipc';
type SmartViewAlias = SmartView;
import { EmptyState, Segmented, useDebouncedCallback, useContextMenuApi } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { SnippetView } from '../lib/snippet';
import { paperSubtitle, sortLabel, titleOf } from '../lib/format';
import { useWorkspace } from '../store/workspace';
import { LeftPane, type LeftSelection } from './LeftPane';
import { DetailsPane } from './DetailsPane';
import { TagPickerModal, CollectionPickerModal } from './PickerModals';

interface LibraryFilter {
  query: string;
  scope: SearchScope;
  smartView: SmartView;
  collectionId: string | null;
  includeSubcollections: boolean;
  tagIds: string[];
  tagMode: 'and' | 'or';
  sortBy: SortField;
  sortDir: 'asc' | 'desc';
}

const DEFAULT_FILTER: LibraryFilter = {
  query: '',
  scope: 'title-author-year',
  smartView: 'all',
  collectionId: null,
  includeSubcollections: true,
  tagIds: [],
  tagMode: 'or',
  sortBy: 'dateAdded',
  sortDir: 'desc',
};

const SMART_ORDER: SmartView[] = ['all', 'starred', 'unread', 'recent', 'unfiled', 'trash'];
const SMART_LABEL: Record<SmartView, string> = {
  all: '全部文献',
  starred: '星标',
  unread: '未读',
  recent: '最近阅读',
  unfiled: '未分类',
  trash: '回收站',
};

function smartViewForSelection(sel: LeftSelection, current: LibraryFilter): LibraryFilter {
  if (sel.kind === 'smart') return { ...current, smartView: sel.id as SmartViewAlias, collectionId: null };
  return { ...current, collectionId: sel.id, smartView: 'all' };
}

export function LibraryView({ tabId, active }: { tabId: string; active: boolean }): ReactNode {
  const ws = useWorkspace();
  const menu = useContextMenuApi();
  const [filter, setFilter] = useState<LibraryFilter>(DEFAULT_FILTER);
  const [items, setItems] = useState<PaperListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [localFilter, setLocalFilter] = useState('');
  const [filterBarOpen, setFilterBarOpen] = useState(false);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [pickerTag, setPickerTag] = useState<{ ids: string[] } | null>(null);
  const [pickerCollection, setPickerCollection] = useState<{ ids: string[] } | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<number>(-1);
  const selectedRef = useRef<Set<string>>(selected);
  selectedRef.current = selected;

  const inTrash = filter.smartView === 'trash';

  const fetchList = useCallback(async (f: LibraryFilter) => {
    setLoading(true);
    try {
      const res = await window.gather.library.search({
        query: f.query.trim() || undefined,
        scope: f.scope,
        smartView: f.smartView,
        collectionId: f.collectionId,
        includeSubcollections: f.includeSubcollections,
        tagIds: f.tagIds.length > 0 ? f.tagIds : undefined,
        tagMode: f.tagMode,
        sortBy: f.sortBy,
        sortDir: f.sortDir,
        limit: 1000,
      });
      setItems(res.items);
      setTotal(res.total);
      setSelected(prev => {
        const valid = new Set(res.items.map(i => i.id));
        const next = new Set([...prev].filter(id => valid.has(id)));
        return next;
      });
    } catch (err) {
      ws.toast(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [ws]);

  const debouncedFetch = useDebouncedCallback((f: LibraryFilter) => {
    void fetchList(f);
  }, 260);

  useEffect(() => {
    if (!active) return;
    debouncedFetch(filter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, ws.libraryTick, active]);

  useEffect(() => {
    if (ws.searchFocusTick > 0 && active) searchRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.searchFocusTick]);

  const refreshCounts = useCallback(async () => {
    const entries = await Promise.all(SMART_ORDER.map(async sv => {
      const r = await window.gather.library.search({ smartView: sv, limit: 1 });
      return [sv, r.total] as const;
    }));
    setCounts(Object.fromEntries(entries));
  }, []);

  useEffect(() => {
    if (!active) return;
    void refreshCounts();
  }, [ws.libraryTick, active, refreshCounts]);

  useEffect(() => {
    if (!active) return;
    ws.setSelectedIdsProvider(() => [...selectedRef.current]);
    return () => ws.setSelectedIdsProvider(() => []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  /* ---------- selection helpers ---------- */

  const selectOnly = useCallback((id: string, index: number) => {
    setSelected(new Set([id]));
    setFocusedId(id);
    anchorRef.current = index;
  }, []);

  const clickRow = useCallback((id: string, index: number, e: React.MouseEvent) => {
    if (e.shiftKey && anchorRef.current >= 0) {
      const [a, b] = [Math.min(anchorRef.current, index), Math.max(anchorRef.current, index)];
      const range = items.slice(a, b + 1).map(i => i.id);
      setSelected(new Set(range));
      setFocusedId(id);
    } else if (e.ctrlKey || e.metaKey) {
      setSelected(prev => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setFocusedId(id);
      anchorRef.current = index;
    } else {
      selectOnly(id, index);
    }
  }, [items, selectOnly]);

  const selectedList = useMemo(
    () => items.filter(i => selected.has(i.id)),
    [items, selected],
  );

  const focusedItem = useMemo(
    () => items.find(i => i.id === focusedId) ?? selectedList[0] ?? items[0] ?? null,
    [items, focusedId, selectedList],
  );

  /* ---------- actions ---------- */

  const openPaperInTab = useCallback((id: string) => ws.openPaper(id), [ws]);

  const softDeleteSelected = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    try {
      const n = await window.gather.library.softDelete(ids);
      ws.undoToast(`已将 ${n} 篇文献移入回收站`);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [ws]);

  const restoreSelected = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    try {
      await window.gather.library.restoreTrash(ids);
      ws.toast(`已恢复 ${ids.length} 篇文献`);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [ws]);

  const permanentDeleteSelected = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return;
    const ok = await ws.confirm({
      title: `彻底删除 ${ids.length} 篇文献？`,
      message: '这些文献将从文库中永久移除，无法撤销。外部链接的原始 PDF 文件不会被删除；入库时被 Gather 管理的 PDF 会先移入库文件夹内的隔离区，尽量保留文件。',
      confirmLabel: '彻底删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await window.gather.library.permanentDelete(ids, true);
      ws.toast(`已彻底删除 ${ids.length} 篇文献`);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [ws]);

  const toggleStar = useCallback(async (id: string, starred: boolean) => {
    try {
      const p = await window.gather.library.getPaper(id);
      if (p) await window.gather.library.updatePaper(id, { starred: !starred }, p.version);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [ws]);

  /* Metadata-only entries: fetch the open-access PDF or bind a local file without opening the reader. */
  const acquirePdfFor = useCallback(async (paperId: string): Promise<void> => {
    ws.toast('正在搜索并下载开放获取 PDF…');
    try {
      const paper = await window.gather.meta.downloadPdf(paperId);
      ws.toast(`已下载并关联 PDF（${((paper.fileSize ?? 0) / 1024 / 1024).toFixed(1)} MB）：${paper.title.slice(0, 40)}`);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [ws]);

  const attachPdfFor = useCallback(async (paperId: string): Promise<void> => {
    try {
      const res = await window.gather.meta.attachPdfDialog(paperId);
      if (res.paper) ws.toast(`已关联 PDF：${res.paper.title.slice(0, 40)}`);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [ws]);

  const rowMenu = useCallback((item: PaperListItem, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedRef.current.has(item.id)) selectOnly(item.id, items.indexOf(item));
    const ids = [...selectedRef.current];
    const multi = ids.length > 1;
    const trashItems = inTrash
      ? [
          { label: '恢复所选文献', onSelect: () => void restoreSelected(ids) },
          { label: multi ? `彻底删除 ${ids.length} 篇…` : '彻底删除…', danger: true, onSelect: () => void permanentDeleteSelected(ids) },
        ]
      : [
          { label: '在当前标签打开', onSelect: () => openPaperInTab(item.id) },
          { label: '在新窗口打开', shortcut: 'Shift+Enter', onSelect: () => void window.gather.app.newWindow({ paperId: item.id }) },
          { label: '向右分屏对照阅读', onSelect: () => ws.openSplitWithPaper(item.id) },
          ...(item.hasPdf ? [] : [
            { label: '下载开放获取 PDF', onSelect: () => void acquirePdfFor(item.id) },
            { label: '关联本地 PDF…', onSelect: () => void attachPdfFor(item.id) },
          ]),
          { sep: true },
          { label: '复制书目引用', shortcut: 'Ctrl+Shift+C', onSelect: () => ws.runCommand('cite.copyBib') },
          { label: '复制文内引用', shortcut: 'Ctrl+Shift+A', onSelect: () => ws.runCommand('cite.copyInText') },
          { sep: true },
          { label: '添加标签…', onSelect: () => setPickerTag({ ids }) },
          { label: '移入集合…', onSelect: () => setPickerCollection({ ids }) },
          { label: item.starred ? '取消星标' : '设为星标', onSelect: () => void toggleStar(item.id, item.starred) },
          { sep: true },
          { label: multi ? `将 ${ids.length} 篇移入回收站` : '移入回收站', danger: true, shortcut: 'Delete', onSelect: () => void softDeleteSelected(ids) },
        ];
    menu.show({ x: e.clientX, y: e.clientY, items: trashItems });
  }, [inTrash, items, menu, openPaperInTab, permanentDeleteSelected, restoreSelected, selectOnly, softDeleteSelected, toggleStar, ws, acquirePdfFor, attachPdfFor]);

  /* ---------- command scope ---------- */

  const listRefFocusFilter = useCallback(() => {
    setFilterBarOpen(true);
    requestAnimationFrame(() => filterRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!active) return;
    const off = ws.registerCommandScope('library', id => {
      const ids = [...selectedRef.current];
      switch (id) {
        case 'library.open': {
          const target = focusedId ?? ids[0];
          if (target) {
            if (inTrash) void restoreSelected([target]);
            else openPaperInTab(target);
          }
          return true;
        }
        case 'library.openNewWindow': {
          const target = focusedId ?? ids[0];
          if (target && !inTrash) void window.gather.app.newWindow({ paperId: target });
          return true;
        }
        case 'library.openSplit': {
          const target = focusedId ?? ids[0];
          if (target && !inTrash) ws.openSplitWithPaper(target);
          return true;
        }
        case 'library.delete':
          if (inTrash) void permanentDeleteSelected(ids);
          else void softDeleteSelected(ids);
          return true;
        case 'library.findLocal':
          listRefFocusFilter();
          return true;
        case 'library.preview':
          ws.toggleDetails();
          return true;
        default:
          return false;
      }
    });
    return off;
  }, [active, focusedId, inTrash, listRefFocusFilter, permanentDeleteSelected, restoreSelected, openPaperInTab, softDeleteSelected, ws]);

  /* ---------- list keyboard ---------- */

  const onListKeyDown = useCallback((e: React.KeyboardEvent) => {
    const idx = items.findIndex(i => i.id === focusedId);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx <= 0 ? 0 : idx - 1);
      if (items[next]) selectOnly(items[next].id, next);
      return;
    }
    if (e.key === 'Enter') {
      const target = focusedId ?? selectedList[0]?.id;
      if (!target) return;
      e.preventDefault();
      if (inTrash) void restoreSelected([target]);
      else if (e.shiftKey) void window.gather.app.newWindow({ paperId: target });
      else if (e.ctrlKey || e.metaKey) ws.openSplitWithPaper(target);
      else openPaperInTab(target);
    }
  }, [focusedId, inTrash, items, openPaperInTab, restoreSelected, selectedList, selectOnly, ws]);

  const visibleItems = useMemo(() => {
    const q = localFilter.trim().toLowerCase();
    if (!q) return items;
    return items.filter(i =>
      i.title.toLowerCase().includes(q) || i.authors.join(' ').toLowerCase().includes(q) || (i.venue ?? '').toLowerCase().includes(q),
    );
  }, [items, localFilter]);

  const hasFulltextMatches = filter.scope === 'fulltext' && filter.query.trim().length > 0;

  return (
    <div className="lib-view">
      {!ws.leftCollapsed ? (
        <LeftPane
          active={active}
          counts={counts}
          selection={{ kind: filter.collectionId ? 'collection' : 'smart', id: filter.collectionId ?? filter.smartView }}
          includeSubcollections={filter.includeSubcollections}
          onIncludeSubcollectionsChange={v => setFilter(f => ({ ...f, includeSubcollections: v }))}
          onSmartSelect={id => {
            setFilter(f => smartViewForSelection({ kind: 'smart', id }, f));
            setSelected(new Set());
          }}
          onCollectionSelect={id => {
            setFilter(f => smartViewForSelection({ kind: 'collection', id }, f));
            setSelected(new Set());
          }}
          tagIds={filter.tagIds}
          tagMode={filter.tagMode}
          onTagsChange={(ids, mode) => setFilter(f => ({ ...f, tagIds: ids, tagMode: mode }))}
        />
      ) : null}
      <div
        className="splitter"
        role="separator"
        aria-orientation="vertical"
        onMouseDown={e => startDrag(e, 'left')}
      />
      <div className="lib-centre">
        <MigrationBanner />
        <div className="list-toolbar">
          <div className="search-input">
            <span className="icon"><Search size={16} strokeWidth={1.5} /></span>
            <input
              ref={searchRef}
              placeholder="搜索文献（标题 / 作者 / 年份…）"
              value={filter.query}
              onChange={e => setFilter(f => ({ ...f, query: e.target.value }))}
            />
          </div>
          <select
            className="select"
            value={filter.scope}
            onChange={e => setFilter(f => ({ ...f, scope: e.target.value as SearchScope }))}
            title="搜索范围"
          >
            <option value="title-author-year">标题·作者·年份</option>
            <option value="all-fields">全部字段</option>
            <option value="fulltext">全文</option>
            <option value="notes">笔记</option>
            <option value="tags">标签</option>
          </select>
          <select
            className="select"
            value={filter.sortBy}
            onChange={e => setFilter(f => ({ ...f, sortBy: e.target.value as SortField }))}
            title="排序"
          >
            {(['dateAdded', 'dateModified', 'lastRead', 'title', 'author', 'year'] as SortField[]).map(f => (
              <option key={f} value={f}>{sortLabel(f)}</option>
            ))}
          </select>
          <button
            className="icon-btn"
            title={filter.sortDir === 'desc' ? '降序' : '升序'}
            onClick={() => setFilter(f => ({ ...f, sortDir: f.sortDir === 'desc' ? 'asc' : 'desc' }))}
          >
            {filter.sortDir === 'desc' ? <ChevronDown size={16} strokeWidth={1.5} /> : <ChevronUp size={16} strokeWidth={1.5} />}
          </button>
          <div style={{ flex: 1 }} />
          <button className="icon-btn" title="页内快速筛选（Ctrl+F）" onClick={() => { setFilterBarOpen(v => !v); }}>
            <ListFilter size={16} strokeWidth={1.5} />
          </button>
          <button className="btn" onClick={() => ws.openImport('pdf')}>
            <Plus size={16} strokeWidth={1.5} />
            添加文献
          </button>
        </div>
        {filterBarOpen ? (
          <div className="filter-bar">
            <div className="search-input" style={{ maxWidth: 360 }}>
              <span className="icon"><Search size={16} strokeWidth={1.5} /></span>
              <input
                ref={filterRef}
                placeholder="在当前结果中筛选…"
                value={localFilter}
                onChange={e => setLocalFilter(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    if (localFilter) setLocalFilter('');
                    else setFilterBarOpen(false);
                  }
                }}
              />
            </div>
            <span className="hint-text">{localFilter ? `筛选出 ${visibleItems.length} / ${items.length} 条` : ''}</span>
          </div>
        ) : null}
        <div className="list-scroll" ref={listRef} tabIndex={0} onKeyDown={onListKeyDown}>
          <div className="list-header">
            <span style={{ width: 24, flex: 'none' }} />
            <button
              className={`hcell${filter.sortBy === 'title' ? ' sorted' : ''}`}
              style={{ flex: 1, minWidth: 0 }}
              onClick={() => setFilter(f => ({ ...f, sortBy: 'title', sortDir: f.sortBy === 'title' && f.sortDir === 'asc' ? 'desc' : 'asc' }))}
            >
              标题
            </button>
            <button
              className={`hcell${filter.sortBy === 'author' ? ' sorted' : ''}`}
              style={{ width: 150, flex: 'none' }}
              onClick={() => setFilter(f => ({ ...f, sortBy: 'author', sortDir: f.sortBy === 'author' && f.sortDir === 'asc' ? 'desc' : 'asc' }))}
            >
              作者
            </button>
            <button
              className={`hcell${filter.sortBy === 'year' ? ' sorted' : ''}`}
              style={{ width: 52, flex: 'none', justifyContent: 'flex-end' }}
              onClick={() => setFilter(f => ({ ...f, sortBy: 'year', sortDir: f.sortBy === 'year' && f.sortDir === 'asc' ? 'desc' : 'asc' }))}
            >
              年份
            </button>
            <span style={{ width: 96, flex: 'none', boxSizing: 'border-box', paddingLeft: 12 }}>状态</span>
            <span style={{ width: 88, flex: 'none' }}>标签</span>
          </div>
          {loading && items.length === 0 ? (
            <div style={{ padding: 16 }}>
              <div className="skeleton" style={{ height: 28, marginBottom: 8 }} />
              <div className="skeleton" style={{ height: 28, marginBottom: 8 }} />
              <div className="skeleton" style={{ height: 28 }} />
            </div>
          ) : visibleItems.length === 0 ? (
            <EmptyState big={inTrash ? '回收站是空的' : '这里还没有文献'}>
              {inTrash ? '移入回收站的文献会出现在这里，可恢复或彻底删除。' : (
                <>
                  <span>把 PDF 拖进窗口，或点右上角「添加文献」开始建立你的文库。</span>
                  <button className="btn" onClick={() => ws.openImport('pdf')}>
                    <Download size={16} strokeWidth={1.5} />
                    导入 PDF / 检索添加
                  </button>
                </>
              )}
            </EmptyState>
          ) : (
            visibleItems.map((item, index) => {
              const isSel = selected.has(item.id);
              return (
                <div
                  key={item.id}
                  className={`row${isSel ? ' selected' : ''}${item.deletedAt ? ' trashed' : ''}${hasFulltextMatches && item.matchedPages?.length ? ' has-snippet' : ''}`}
                  onClick={e => clickRow(item.id, index, e)}
                  onDoubleClick={() => { if (!inTrash) openPaperInTab(item.id); }}
                  onContextMenu={e => rowMenu(item, e)}
                  data-id={item.id}
                >
                  <span className="c-star">
                    <button
                      className={`star-btn${item.starred ? ' on' : ''}`}
                      title={item.starred ? '取消星标' : '设为星标'}
                      onClick={e => { e.stopPropagation(); void toggleStar(item.id, item.starred); }}
                    >
                      <Star size={14} strokeWidth={1.5} fill={item.starred ? 'currentColor' : 'none'} />
                    </button>
                  </span>
                  <span className="c-title">
                    <ReadDot state={item.readState} />
                    <FileText size={14} strokeWidth={1.5} style={{ flex: 'none', color: item.hasPdf ? 'var(--accent)' : 'var(--text-3)' }} />
                    <span className="title-text">{titleOf(item)}</span>
                    {!item.hasPdf && !item.deletedAt ? (
                      <span
                        className="hint-text"
                        style={{ fontSize: 11, border: '1px solid var(--border)', borderRadius: 4, padding: '0 5px', marginLeft: 6, lineHeight: '16px', flex: 'none' }}
                        title="只有元数据，没有 PDF：右键可下载开放获取版本或关联本地文件"
                      >
                        无 PDF
                      </span>
                    ) : null}
                    {hasFulltextMatches && item.matchedPages?.length ? (
                      <span className="snippet-text">
                        P.{(item.matchedPages[0].pageIndex ?? 0) + 1}：<SnippetView snippet={item.matchedPages[0].snippet} />
                      </span>
                    ) : null}
                  </span>
                  <span className="c-meta" style={{ width: 150 }}>
                    <span className="meta-author">{paperSubtitle(item)}</span>
                  </span>
                  <span className="meta-year" style={{ width: 52, flex: 'none', boxSizing: 'border-box', paddingRight: 8, textAlign: 'right', fontSize: 12 }}>
                    {item.year ?? '—'}
                  </span>
                  <span style={{ width: 96, flex: 'none', boxSizing: 'border-box', paddingLeft: 12, fontSize: 12, color: 'var(--text-3)' }}>
                    {item.readState === 'read' ? '已读' : item.readState === 'reading' ? '在读' : ''}
                  </span>
                  <span className="c-tags" style={{ width: 88, flex: 'none' }}>
                    <TagDots item={item} />
                  </span>
                </div>
              );
            })
          )}
        </div>
        <div className="status-bar" style={{ borderTop: 0, background: 'transparent' }}>
          <span className="tabular">{inTrash ? `回收站 ${total} 篇` : `共 ${total} 篇`}</span>
          {selected.size > 0 ? <span className="tabular">已选 {selected.size} 篇</span> : null}
          {filter.tagIds.length > 0 ? <span>标签筛选 {filter.tagIds.length} 个（{filter.tagMode === 'and' ? '与' : '或'}）</span> : null}
        </div>
      </div>
      <div
        className="splitter"
        role="separator"
        aria-orientation="vertical"
        onMouseDown={e => startDrag(e, 'right')}
      />
      <DetailsPane item={focusedItem} active={active} />
      {pickerTag ? (
        <TagPickerModal
          paperIds={pickerTag.ids}
          onClose={() => setPickerTag(null)}
          onDone={() => setPickerTag(null)}
        />
      ) : null}
      {pickerCollection ? (
        <CollectionPickerModal
          paperIds={pickerCollection.ids}
          onClose={() => setPickerCollection(null)}
          onDone={() => setPickerCollection(null)}
        />
      ) : null}
    </div>
  );

  function startDrag(e: React.MouseEvent, side: 'left' | 'right'): void {
    e.preventDefault();
    const container = document.querySelector('.lib-view');
    if (!(container instanceof HTMLElement)) return;
    const left = container.querySelector<HTMLElement>('.lib-left');
    const right = container.querySelector<HTMLElement>('.lib-right');
    const target = side === 'left' ? left : right;
    if (!target) return;
    const move = (ev: MouseEvent): void => {
      const rect = container.getBoundingClientRect();
      if (side === 'left') {
        const w = Math.min(320, Math.max(180, ev.clientX - rect.left));
        target.style.width = `${w}px`;
      } else {
        const w = Math.min(480, Math.max(260, rect.right - ev.clientX));
        target.style.width = `${w}px`;
      }
    };
    const up = (): void => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.style.userSelect = '';
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }
}

function ReadDot({ state }: { state: PaperListItem['readState'] }): ReactNode {
  const title = state === 'unread' ? '未读' : state === 'reading' ? '在读' : '已读';
  return <span className={`read-dot ${state}`} title={title} />;
}

function TagDots({ item }: { item: PaperListItem }): ReactNode {
  if (item.tags.length === 0) return null;
  return (
    <span className="tag-dots" title={item.tags.map(t => t.name).join('、')}>
      {item.tags.slice(0, 6).map(t => (
        <i key={t.id} style={{ background: t.color ?? 'var(--text-3)' }} />
      ))}
    </span>
  );
}

function MigrationBanner(): ReactNode {
  const ws = useWorkspace();
  const m = ws.bootstrap.migration;
  const [dismissed, setDismissed] = useState(() => localStorage.getItem('gather.migrationBanner') === '1');
  if (!m || dismissed) return null;
  const total = m.importedAnnotations + m.importedReadingStates + m.placeholdersCreated;
  if (total === 0 && !m.backupDir) return null;
  const dismiss = (): void => {
    localStorage.setItem('gather.migrationBanner', '1');
    setDismissed(true);
  };
  return (
    <div className="banner">
      <span className="grow">
        已从旧版 0.2 数据完成迁移：批注 {m.importedAnnotations} 条、阅读进度 {m.importedReadingStates} 条
        {m.placeholdersCreated > 0 ? `，为 ${m.placeholdersCreated} 个缺失 PDF 创建了占位条目` : ''}
        {m.backupDir ? `。原数据已备份至 ${m.backupDir}` : ''}。
      </span>
      <button className="link" onClick={dismiss}>知道了</button>
    </div>
  );
}
