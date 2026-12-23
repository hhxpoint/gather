import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { Merge } from 'lucide-react';
import type { DuplicateGroup } from '../../../shared/ipc';
import { Modal, Spinner } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { paperSubtitle, titleOf } from '../lib/format';
import { useWorkspace } from '../store/workspace';

const REASON_LABEL: Record<DuplicateGroup['reason'], string> = {
  digest: '同一 PDF 文件',
  doi: '相同 DOI',
  title: '相似标题',
};

export function DuplicatesModal(): ReactNode {
  const ws = useWorkspace();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await window.gather.duplicates.find();
        setGroups(res);
        const initTargets: Record<string, string> = {};
        for (const g of res) initTargets[g.key] = g.papers[0]?.id ?? '';
        setTargets(initTargets);
      } catch (err) {
        ws.toast(errorMessage(err));
        setGroups([]);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mergeGroup = async (g: DuplicateGroup): Promise<void> => {
    const targetId = targets[g.key];
    const sources = g.papers.filter(p => p.id !== targetId).map(p => p.id);
    if (!targetId || sources.length === 0) return;
    const target = g.papers.find(p => p.id === targetId)!;
    const ok = await ws.confirm({
      title: `合并 ${g.papers.length} 个重复条目`,
      message: `将保留《${titleOf(target)}》，其余 ${sources.length} 条的批注、笔记、标签与阅读进度会并入该条目后被移除。此操作可以通过 Ctrl+Z 撤销。`,
      confirmLabel: '合并',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await window.gather.duplicates.merge(targetId, sources);
      ws.toast('已合并重复条目');
      setGroups(prev => (prev ? prev.filter(x => x.key !== g.key) : prev));
    } catch (err) {
      ws.toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="查重与合并" onClose={() => ws.setDuplicatesOpen(false)}>
      {groups === null ? (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Spinner /> 正在扫描重复条目…</div>
      ) : groups.length === 0 ? (
        <div className="hint-text">未发现重复条目。Gather 会按文件指纹、DOI 与相似标题三个维度比对。</div>
      ) : (
        groups.map(g => (
          <div key={g.key} className="dup-group">
            <div className="hint-text" style={{ marginBottom: 6 }}>{REASON_LABEL[g.reason]} · {g.papers.length} 条</div>
            {g.papers.map(p => (
              <label key={p.id} className="dup-item">
                <input
                  type="radio"
                  name={g.key}
                  checked={targets[g.key] === p.id}
                  onChange={() => setTargets(prev => ({ ...prev, [g.key]: p.id }))}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ color: 'var(--text-1)' }}>{titleOf(p)}</span>
                  <span style={{ marginLeft: 8, color: 'var(--text-3)' }}>{paperSubtitle(p)}</span>
                </span>
              </label>
            ))}
            <div style={{ marginTop: 8 }}>
              <button className="btn small" disabled={busy} onClick={() => void mergeGroup(g)}>
                <Merge size={14} strokeWidth={1.5} /> 合并到所选条目
              </button>
            </div>
          </div>
        ))
      )}
    </Modal>
  );
}
