import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useContextMenuApi } from './components/primitives';
import { HelpModal } from './components/HelpModal';
import { errorMessage } from './lib/errors';
import { DuplicatesModal } from './library/DuplicatesModal';
import { ImportModal } from './library/ImportModal';
import { LibraryView } from './library/LibraryView';
import { QuickOpenPalette } from './library/QuickOpenPalette';
import { SettingsView } from './settings/SettingsView';
import { useWorkspace } from './store/workspace';
import { ReaderView } from './reader/ReaderView';

export default function AppShell(): ReactNode {
  const ws = useWorkspace();

  return (
    <div className="app-root">
      <TabBar />
      <div className="tab-content">
        {ws.tabs.map(t => (
          <div
            key={t.id}
            className="tab-content"
            style={{ display: t.id === ws.activeTabId ? 'flex' : 'none', flex: 1, minHeight: 0 }}
          >
            {t.kind === 'library' ? (
              <LibraryView tabId={t.id} active={t.id === ws.activeTabId} />
            ) : t.kind === 'settings' ? (
              <SettingsView />
            ) : t.paperId ? (
              <ReaderView
                tabId={t.id}
                paperId={t.paperId}
                splitPaperId={t.splitPaperId ?? null}
                mirrorToken={t.mirrorToken ?? 0}
                active={t.id === ws.activeTabId}
                onSplitChange={id => ws.setSplit(t.id, id)}
              />
            ) : null}
          </div>
        ))}
      </div>
      <StatusBar />
      {ws.importKind ? <ImportModal initialKind={ws.importKind} /> : null}
      {ws.quickOpen ? <QuickOpenPalette /> : null}
      {ws.duplicatesOpen ? <DuplicatesModal /> : null}
      {ws.helpOpen ? <HelpModal onClose={() => ws.setHelpOpen(false)} /> : null}
      <DragImportOverlay />
    </div>
  );
}

function TabBar(): ReactNode {
  const ws = useWorkspace();
  const menu = useContextMenuApi();

  return (
    <div className="tab-bar" role="tablist" aria-label="标签页">
      {ws.tabs.map(t => {
        const active = t.id === ws.activeTabId;
        return (
          <div
            key={t.id}
            role="tab"
            aria-selected={active}
            className={`tab${active ? ' active' : ''}${t.pinned ? ' pin' : ''}`}
            title={t.title}
            onClick={() => ws.setActiveTab(t.id)}
            onAuxClick={e => {
              if (e.button === 1 && !t.pinned) ws.closeTab(t.id);
            }}
            onContextMenu={e => {
              e.preventDefault();
              const items: Array<{ label?: string; sep?: boolean; danger?: boolean; shortcut?: string; onSelect?: () => void }> = [];
              if (!t.pinned) items.push({ label: '关闭标签页', shortcut: 'Ctrl+W', onSelect: () => ws.closeTab(t.id) });
              if (t.kind === 'paper' && t.splitPaperId) {
                items.push({ label: '取消分屏', onSelect: () => ws.setSplit(t.id, null) });
              }
              items.push({ sep: true });
              items.push({ label: '重新打开刚关闭的标签页', shortcut: 'Ctrl+Shift+T', onSelect: () => ws.reopenTab() });
              if (ws.tabs.length > 1) {
                items.push({
                  label: '关闭其他标签页',
                  danger: true,
                  onSelect: () => {
                    for (const other of ws.tabs) if (other.id !== t.id && !other.pinned) ws.closeTab(other.id);
                  },
                });
              }
              menu.show({ x: e.clientX, y: e.clientY, items });
            }}
          >
            <span className="tab-title">{t.title}</span>
            {!t.pinned ? (
              <button
                className="tab-close"
                title="关闭标签页"
                onClick={e => {
                  e.stopPropagation();
                  ws.closeTab(t.id);
                }}
              >
                <X size={13} strokeWidth={1.5} />
              </button>
            ) : null}
          </div>
        );
      })}
      <button className="tab-new-btn" title="新建文库标签页（Ctrl+T）" onClick={() => ws.runCommand('tab.new')}>
        <Plus size={15} strokeWidth={1.5} />
      </button>
    </div>
  );
}

function StatusBar(): ReactNode {
  const ws = useWorkspace();
  return (
    <div className="status-bar">
      <span className="tabular">{ws.stats ? `${ws.stats.activePapers} 篇文献` : ''}</span>
      {ws.stats && ws.stats.trashedPapers > 0 ? <span className="tabular">回收站 {ws.stats.trashedPapers}</span> : null}
      {ws.indexStatus.running ? (
        <>
          <span className="tabular" style={{ maxWidth: '40%', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            全文索引 {ws.indexStatus.done}/{ws.indexStatus.total}：{ws.indexStatus.currentTitle ?? ''}
          </span>
          <button className="status-btn" onClick={ws.cancelIndexer}>取消</button>
        </>
      ) : null}
      <span className="grow" />
      <span style={{ maxWidth: '36%', overflow: 'hidden', textOverflow: 'ellipsis' }} title={ws.bootstrap.libraryRoot}>
        {ws.bootstrap.libraryRoot}
      </span>
      <span className="tabular">v{ws.bootstrap.appVersion}</span>
    </div>
  );
}

function DragImportOverlay(): ReactNode {
  const ws = useWorkspace();
  const [dragging, setDragging] = useState(false);
  const depthRef = useRef(0);

  useEffect(() => {
    const hasFiles = (e: DragEvent): boolean => [...(e.dataTransfer?.types ?? [])].includes('Files');
    const onDragEnter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depthRef.current += 1;
      setDragging(true);
    };
    const onDragLeave = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setDragging(false);
    };
    const onDragOver = (e: DragEvent): void => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent): void => {
      depthRef.current = 0;
      setDragging(false);
      if (!hasFiles(e)) return;
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length === 0) return;
      void (async () => {
        try {
          const paths = files.map(f => window.gather.files.getPathForFile(f)).filter(Boolean);
          const pdfs = paths.filter(p => p.toLowerCase().endsWith('.pdf'));
          if (pdfs.length === 0) {
            ws.toast('请拖入 PDF 文件');
            return;
          }
          const res = await window.gather.library.importPaths(pdfs);
          ws.toast(`已导入 ${res.imported.length} 篇${res.already > 0 ? `，${res.already} 篇已在库` : ''}`);
        } catch (err) {
          ws.toast(errorMessage(err));
        }
      })();
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [ws]);

  if (!dragging) return null;
  return (
    <div className="drag-overlay">
      松开鼠标，导入 PDF 到当前文献库
    </div>
  );
}
