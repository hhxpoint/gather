import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Settings, Copy, Merge, Keyboard } from 'lucide-react';
import type { PaperListItem } from '../../../shared/ipc';
import { useOpenOverlay } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { paperSubtitle, titleOf } from '../lib/format';
import { matchSegments } from '../lib/match-ranges';
import { useWorkspace } from '../store/workspace';

interface PaletteRow {
  key: string;
  title: string;
  subtitle: string;
  run: () => void;
}

function Matched({ text, query }: { text: string; query: string }): ReactNode {
  return matchSegments(text, query).map((s, i) => (s.hit ? <mark key={i}>{s.text}</mark> : <span key={i}>{s.text}</span>));
}

export function QuickOpenPalette(): ReactNode {
  const ws = useWorkspace();
  const [query, setQuery] = useState('');
  const [hot, setHot] = useState(0);
  const [items, setItems] = useState<PaperListItem[]>([]);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useOpenOverlay(() => ws.setQuickOpen(false), true);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const q = query.trim().replace(/^>\s*/, '');
    const t = setTimeout(() => {
      void window.gather.library
        .search({
          query: q || undefined,
          scope: 'title-author-year',
          smartView: 'all',
          sortBy: q ? 'relevance' : 'lastRead',
          sortDir: 'desc',
          limit: 12,
        })
        .then(res => {
          if (!cancelled) setItems(res.items);
        })
        .catch(() => undefined);
    }, 160);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [query]);

  const rows: PaletteRow[] = useMemo(() => {
    const commandMode = query.trim().startsWith('>');
    const out: PaletteRow[] = [];
    if (!commandMode) {
      for (const it of items) {
        out.push({
          key: `p:${it.id}`,
          title: titleOf(it),
          subtitle: paperSubtitle(it),
          run: () => ws.openPaper(it.id),
        });
      }
    }
    const commands: PaletteRow[] = [
      { key: 'c:settings', title: '打开设置', subtitle: '主题、翻译、AI 与存储', run: () => ws.openSettingsTab() },
      { key: 'c:import', title: '添加文献…', subtitle: '导入 PDF / 检索 / 粘贴书目', run: () => ws.openImport('pdf') },
      { key: 'c:duplicates', title: '查重与合并', subtitle: '找出重复条目', run: () => ws.setDuplicatesOpen(true) },
      { key: 'c:help', title: '快捷键速查', subtitle: '?', run: () => ws.setHelpOpen(true) },
      { key: 'c:theme', title: '切换深色 / 浅色主题', subtitle: '视图', run: () => ws.runCommand('view.toggleTheme') },
    ];
    if (commandMode) {
      const q = query.trim().slice(1).trim().toLowerCase();
      return commands.filter(c => !q || c.title.toLowerCase().includes(q));
    }
    return [...out, ...commands];
  }, [items, query, ws]);

  useEffect(() => {
    setHot(0);
  }, [query]);

  // Keyboard selection must never leave the visible part of the list.
  useEffect(() => {
    listRef.current?.children[hot]?.scrollIntoView({ block: 'nearest' });
  }, [hot]);

  const highlight = query.trim().replace(/^>\s*/, '');

  const runAt = (i: number): void => {
    const row = rows[i];
    if (!row) return;
    ws.setQuickOpen(false);
    row.run();
  };

  return (
    <div className="overlay-backdrop" style={{ alignItems: 'flex-start', paddingTop: '12vh' }} onMouseDown={e => {
      if (e.target === e.currentTarget) ws.setQuickOpen(false);
    }}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="快速打开">
        <div className="palette-input">
          <Search size={16} strokeWidth={1.5} style={{ color: 'var(--text-3)' }} />
          <input
            ref={inputRef}
            value={query}
            placeholder="搜索论文标题 / 作者…（输入 > 查看命令）"
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => {
              // Enter / arrows belong to the IME while it is composing.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setHot(h => Math.min(rows.length - 1, h + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setHot(h => Math.max(0, h - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runAt(hot);
              }
            }}
          />
        </div>
        <div className="palette-list" ref={listRef}>
          {busy ? null : rows.length === 0 ? (
            <div className="hint-text" style={{ padding: 12 }}>没有匹配结果</div>
          ) : rows.map((r, i) => (
            <button key={r.key} className={`palette-item${i === hot ? ' hot' : ''}`} onClick={() => runAt(i)} onMouseEnter={() => setHot(i)}>
              <span className="t"><Matched text={r.title} query={highlight} /></span>
              <span className="s"><Matched text={r.subtitle} query={highlight} /></span>
            </button>
          ))}
        </div>
        <div className="palette-foot">
          <span>↑↓ 选择</span>
          <span>Enter 打开</span>
          <span>Esc 关闭</span>
          <span>&gt; 命令</span>
        </div>
      </div>
    </div>
  );
}
