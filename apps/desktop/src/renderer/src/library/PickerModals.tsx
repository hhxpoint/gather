import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { CollectionRecord, TagRecord } from '../../../shared/ipc';
import { Modal } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { useWorkspace } from '../store/workspace';

export function TagPickerModal({ paperIds, onClose, onDone }: {
  paperIds: string[];
  onClose: () => void;
  onDone: () => void;
}): ReactNode {
  const ws = useWorkspace();
  const [tags, setTags] = useState<TagRecord[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [newNames, setNewNames] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.gather.tags.list().then(setTags).catch(() => undefined);
  }, []);

  const submit = async (): Promise<void> => {
    const names = newNames.split(/[,，;；\s]+/).map(s => s.trim()).filter(Boolean);
    if (checked.size === 0 && names.length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      if (names.length > 0) await window.gather.tags.add(paperIds, names);
      if (checked.size > 0) await window.gather.tags.add(paperIds, tags.filter(t => checked.has(t.id)).map(t => t.name));
      ws.toast(`已为 ${paperIds.length} 篇文献添加标签`);
      onDone();
    } catch (err) {
      ws.toast(errorMessage(err));
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`为 ${paperIds.length} 篇文献添加标签`} onClose={onClose} narrow
      footer={(
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>添加</button>
        </>
      )}
    >
      <label className="setting-col">
        <span className="hint-text">输入新标签（逗号分隔可一次加多个）</span>
        <input className="text-input" value={newNames} onChange={e => setNewNames(e.target.value)} placeholder="例如：精读待办, 复现实验" />
      </label>
      {tags.length > 0 ? (
        <div className="setting-col" style={{ marginTop: 12 }}>
          <span className="hint-text">或选择已有标签</span>
          <div className="chip-row">
            {tags.map(t => {
              const on = checked.has(t.id);
              return (
                <button
                  key={t.id}
                  className={`tag-chip${on ? ' on' : ''}`}
                  onClick={() => setChecked(prev => {
                    const next = new Set(prev);
                    if (next.has(t.id)) next.delete(t.id);
                    else next.add(t.id);
                    return next;
                  })}
                >
                  <span className="tag-dot" style={{ background: t.color ?? 'var(--text-3)' }} />
                  {t.name}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

export function CollectionPickerModal({ paperIds, onClose, onDone }: {
  paperIds: string[];
  onClose: () => void;
  onDone: () => void;
}): ReactNode {
  const ws = useWorkspace();
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.gather.collections.list(false).then(setCollections).catch(() => undefined);
  }, []);

  const pathOf = (c: CollectionRecord): string => {
    const byId = new Map(collections.map(x => [x.id, x]));
    const parts: string[] = [c.name];
    let cur = c;
    while (cur.parentId) {
      const p = byId.get(cur.parentId);
      if (!p) break;
      parts.unshift(p.name);
      cur = p;
    }
    return parts.join(' / ');
  };

  const submit = async (): Promise<void> => {
    if (checked.size === 0) {
      onClose();
      return;
    }
    setBusy(true);
    try {
      await window.gather.collections.addPapers(paperIds, [...checked]);
      ws.toast(`已移入 ${checked.size} 个集合`);
      onDone();
    } catch (err) {
      ws.toast(errorMessage(err));
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`把 ${paperIds.length} 篇文献移入集合`} onClose={onClose} narrow
      footer={(
        <>
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy || checked.size === 0} onClick={() => void submit()}>移入</button>
        </>
      )}
    >
      {collections.length === 0 ? (
        <div className="hint-text">还没有集合，先在左侧栏创建一个。</div>
      ) : (
        <div className="kv-list">
          {collections.map(c => {
            const on = checked.has(c.id);
            return (
              <label key={c.id} className="kv-item" style={{ cursor: 'default' }}>
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() => setChecked(prev => {
                    const next = new Set(prev);
                    if (next.has(c.id)) next.delete(c.id);
                    else next.add(c.id);
                    return next;
                  })}
                  style={{ accentColor: 'var(--accent)' }}
                />
                {pathOf(c)}
              </label>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
