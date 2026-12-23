import type { ReactNode } from 'react';
import { useEffect, useMemo, useState } from 'react';
import {
  ChevronRight, Clock, FolderPlus, Inbox, Library, Pencil, Star, Tag, Trash2, BookOpen, Files,
} from 'lucide-react';
import type { CollectionRecord, TagRecord } from '../../../shared/ipc';
import { useContextMenuApi } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { useWorkspace } from '../store/workspace';

export type LeftSelection = { kind: 'smart'; id: string } | { kind: 'collection'; id: string };

interface LeftPaneProps {
  active: boolean;
  counts: Record<string, number>;
  selection: LeftSelection;
  includeSubcollections: boolean;
  onIncludeSubcollectionsChange(v: boolean): void;
  onSmartSelect(id: string): void;
  onCollectionSelect(id: string): void;
  tagIds: string[];
  tagMode: 'and' | 'or';
  onTagsChange(ids: string[], mode: 'and' | 'or'): void;
}

interface CollectionNode extends CollectionRecord {
  children: CollectionNode[];
}

function buildTree(rows: CollectionRecord[]): CollectionNode[] {
  const map = new Map<string, CollectionNode>();
  for (const r of rows) map.set(r.id, { ...r, children: [] });
  const roots: CollectionNode[] = [];
  for (const node of map.values()) {
    const parent = node.parentId ? map.get(node.parentId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sortRec = (nodes: CollectionNode[]): void => {
    nodes.sort((a, b) => a.sortIndex - b.sortIndex || a.name.localeCompare(b.name, 'zh-Hans-CN'));
    for (const n of nodes) sortRec(n.children);
  };
  sortRec(roots);
  return roots;
}

const SMART_ICONS: Record<string, ReactNode> = {
  all: <Library size={15} strokeWidth={1.5} />,
  starred: <Star size={15} strokeWidth={1.5} />,
  unread: <BookOpen size={15} strokeWidth={1.5} />,
  recent: <Clock size={15} strokeWidth={1.5} />,
  unfiled: <Inbox size={15} strokeWidth={1.5} />,
  trash: <Trash2 size={15} strokeWidth={1.5} />,
};

export function LeftPane(props: LeftPaneProps): ReactNode {
  const ws = useWorkspace();
  const menu = useContextMenuApi();
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [tagSearch, setTagSearch] = useState('');
  const [tags, setTags] = useState<TagRecord[]>([]);

  useEffect(() => {
    if (!props.active) return;
    void window.gather.collections.list(true).then(rows => {
      setCollections(rows);
      setExpanded(prev => {
        if (prev.size > 0) return prev;
        return new Set(rows.filter(r => r.parentId === '').slice(0, 12).map(r => r.id));
      });
    }).catch(() => undefined);
  }, [props.active, ws.libraryTick]);

  useEffect(() => {
    if (!props.active) return;
    void window.gather.tags
      .selector({
        smartView: 'all',
        collectionId: null,
        includeSubcollections: false,
        query: tagSearch.trim() || undefined,
      })
      .then(setTags)
      .catch(() => undefined);
  }, [props.active, ws.libraryTick, tagSearch]);

  const tree = useMemo(() => buildTree(collections), [collections]);

  const smartItems: Array<{ id: string; label: string }> = [
    { id: 'all', label: '全部文献' },
    { id: 'starred', label: '星标' },
    { id: 'unread', label: '未读' },
    { id: 'recent', label: '最近阅读' },
    { id: 'unfiled', label: '未分类' },
    { id: 'trash', label: '回收站' },
  ];

  const createCollection = async (parentId: string): Promise<void> => {
    const name = window.prompt('新集合名称：');
    if (!name || !name.trim()) return;
    try {
      await window.gather.collections.create({ name: name.trim(), parentId });
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  };

  const renameCollection = async (id: string, current: string): Promise<void> => {
    const name = window.prompt('重命名集合：', current);
    if (!name || !name.trim() || name.trim() === current) return;
    try {
      await window.gather.collections.update(id, { name: name.trim() });
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  };

  const removeCollection = async (id: string, name: string): Promise<void> => {
    const ok = await ws.confirm({
      title: '删除集合',
      message: `将删除集合「${name}」。集合里的文献不会被删除，只是移出该分类。`,
      confirmLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await window.gather.collections.remove(id);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  };

  const renderNode = (node: CollectionNode, depth: number): ReactNode => {
    const hasChildren = node.children.length > 0;
    const isOpen = expanded.has(node.id);
    const selected = props.selection.kind === 'collection' && props.selection.id === node.id;
    return (
      <div key={node.id}>
        <div style={{ display: 'flex', alignItems: 'center', paddingLeft: depth * 14 }}>
          <button
            className={`tree-caret${hasChildren ? '' : ' leaf'}`}
            title={hasChildren ? (isOpen ? '折叠' : '展开') : ''}
            onClick={() => {
              if (!hasChildren) return;
              setExpanded(prev => {
                const next = new Set(prev);
                if (next.has(node.id)) next.delete(node.id);
                else next.add(node.id);
                return next;
              });
            }}
          >
            <ChevronRight size={13} strokeWidth={1.5} style={{ transform: isOpen ? 'rotate(90deg)' : 'none', transition: 'transform 140ms ease' }} />
          </button>
          <button
            className={`tree-item${selected ? ' active' : ''}`}
            onClick={() => props.onCollectionSelect(node.id)}
            onContextMenu={e => {
              e.preventDefault();
              menu.show({
                x: e.clientX,
                y: e.clientY,
                items: [
                  { label: '新建子集合', onSelect: () => void createCollection(node.id) },
                  { label: '重命名', onSelect: () => void renameCollection(node.id, node.name) },
                  { sep: true },
                  { label: '删除集合', danger: true, onSelect: () => void removeCollection(node.id, node.name) },
                ],
              });
            }}
          >
            <Files size={15} strokeWidth={1.5} style={{ flex: 'none', color: 'var(--text-3)' }} />
            <span className="label">{node.name}</span>
            {typeof node.count === 'number' ? <span className="count">{node.count}</span> : null}
          </button>
        </div>
        {hasChildren && isOpen ? <div className="tree-children">{node.children.map(c => renderNode(c, depth + 1))}</div> : null}
      </div>
    );
  };

  return (
    <aside className="lib-left">
      <div className="left-scroll">
        <div className="left-section-title">文库视图</div>
        {smartItems.map(s => {
          const selected = props.selection.kind === 'smart' && props.selection.id === s.id;
          return (
            <button
              key={s.id}
              className={`tree-item${selected ? ' active' : ''}`}
              onClick={() => props.onSmartSelect(s.id)}
            >
              <span style={{ width: 18, display: 'inline-flex', color: 'var(--text-3)', flex: 'none' }}>{SMART_ICONS[s.id]}</span>
              <span className="label">{SMART_LABEL_LABEL[s.id] ?? s.label}</span>
              <span className="count">{props.counts[s.id] ?? ''}</span>
            </button>
          );
        })}

        <div className="left-section-title">
          集合
          <button
            className="act"
            title="新建顶层集合"
            onClick={() => void createCollection('')}
          >
            <FolderPlus size={14} strokeWidth={1.5} />
          </button>
        </div>
        {tree.length === 0 ? (
          <div className="hint-text" style={{ padding: '2px 10px 8px' }}>
            还没有集合。右键或点上方按钮创建，把文献拖拽归类。
          </div>
        ) : (
          tree.map(n => renderNode(n, 0))
        )}
        {props.selection.kind === 'collection' ? (
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 10px 2px', fontSize: 12, color: 'var(--text-3)' }}>
            <input
              type="checkbox"
              checked={props.includeSubcollections}
              onChange={e => props.onIncludeSubcollectionsChange(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            包含子集合
          </label>
        ) : null}

        <div className="left-section-title">
          <Tag size={14} strokeWidth={1.5} style={{ marginRight: 4 }} /> 标签
        </div>
        <div className="tag-search">
          <div className="search-input" style={{ height: 26 }}>
            <input
              placeholder="筛选标签…"
              value={tagSearch}
              onChange={e => setTagSearch(e.target.value)}
            />
          </div>
        </div>
        {tags.length === 0 ? (
          <div className="hint-text" style={{ padding: '0 10px 8px' }}>暂无标签</div>
        ) : (
          <div className="tag-list">
            {tags.map(t => {
              const on = props.tagIds.includes(t.id);
              return (
                <button
                  key={t.id}
                  className={`tag-chip${on ? ' on' : ''}`}
                  title={`${t.name}${t.count !== undefined ? `（${t.count}）` : ''}`}
                  onClick={() => {
                    const next = on ? props.tagIds.filter(id => id !== t.id) : [...props.tagIds, t.id];
                    props.onTagsChange(next, props.tagMode);
                  }}
                >
                  <span className="tag-dot" style={{ background: t.color ?? 'var(--text-3)' }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
                  {t.count !== undefined ? <span style={{ color: 'var(--text-3)' }}>{t.count}</span> : null}
                </button>
              );
            })}
          </div>
        )}
        {props.tagIds.length > 1 ? (
          <div style={{ padding: '2px 10px 10px' }}>
            <button
              className="btn small ghost"
              onClick={() => props.onTagsChange(props.tagIds, props.tagMode === 'and' ? 'or' : 'and')}
            >
              <Pencil size={13} strokeWidth={1.5} />
              {props.tagMode === 'and' ? '条件：与（AND）' : '条件：或（OR）'}
            </button>
          </div>
        ) : null}
      </div>
    </aside>
  );
}

const SMART_LABEL_LABEL: Record<string, string> = {
  all: '全部文献',
  starred: '星标',
  unread: '未读',
  recent: '最近阅读',
  unfiled: '未分类',
  trash: '回收站',
};
