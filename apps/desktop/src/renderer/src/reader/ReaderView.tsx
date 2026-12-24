import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { errorMessage } from '../lib/errors';
import { useWorkspace } from '../store/workspace';
import { ReaderPane, type ReaderPaneHandle } from './ReaderPane';

interface ReaderViewProps {
  tabId: string;
  paperId: string;
  splitPaperId: string | null;
  mirrorToken: number;
  active: boolean;
  onSplitChange(splitPaperId: string | null): void;
}

export function ReaderView(props: ReaderViewProps): ReactNode {
  const ws = useWorkspace();
  const { paperId, splitPaperId, active } = props;
  const [mainTitle, setMainTitle] = useState(ws.titleForPaper(paperId) ?? '文献');
  const [sideTitle, setSideTitle] = useState(ws.titleForPaper(splitPaperId ?? '') ?? '文献');
  const [syncScroll, setSyncScroll] = useState(() => localStorage.getItem('gather.syncScroll') === '1');
  const [syncZoom, setSyncZoom] = useState(() => localStorage.getItem('gather.syncZoom') === '1');
  const mainRef = useRef<ReaderPaneHandle>(null);
  const sideRef = useRef<ReaderPaneHandle>(null);
  /* Echo guard: scroll events caused by our own applyScrollRatio arrive within a frame or two. Timestamps
     (not rAF) are used because an occluded window pauses rAF and would otherwise lock the guard forever. */
  const lastMainSyncRef = useRef(0);
  const lastSideSyncRef = useRef(0);

  useEffect(() => {
    void window.gather.library.getPaper(paperId).then(p => {
      if (p?.title) setMainTitle(p.title);
    }).catch(() => undefined);
  }, [paperId]);

  useEffect(() => {
    if (!splitPaperId) return;
    void window.gather.library.getPaper(splitPaperId).then(p => {
      if (p?.title) setSideTitle(p.title);
    }).catch(() => undefined);
  }, [splitPaperId]);

  const mirrorSplitActive = splitPaperId === paperId;

  useEffect(() => {
    if (!props.mirrorToken) return;
    setSyncScroll(true);
    localStorage.setItem('gather.syncScroll', '1');
  }, [props.mirrorToken]);

  const toggleMirrorSplit = (): void => {
    if (splitPaperId === paperId) props.onSplitChange(null);
    else ws.startMirrorSplit(props.tabId, paperId);
  };

  const mirror = (dir: 'main' | 'side', ratio: number): void => {
    if (!syncScroll) return;
    const now = performance.now();
    if (dir === 'main') {
      if (now - lastSideSyncRef.current < 150) return;
      lastMainSyncRef.current = now;
      sideRef.current?.applyScrollRatio(ratio);
    } else {
      if (now - lastMainSyncRef.current < 150) return;
      lastSideSyncRef.current = now;
      mainRef.current?.applyScrollRatio(ratio);
    }
  };

  const mirrorZoom = (dir: 'main' | 'side', zoom: number): void => {
    if (!syncZoom) return;
    const target = dir === 'main' ? sideRef.current : mainRef.current;
    target?.applyZoom(zoom);
  };

  return (
    <div className="reader-view">
      <ReaderPane
        ref={mainRef}
        paperId={paperId}
        active={active}
        registerFocus
        registerScope
        paperTitle={mainTitle}
        mirrorSplitActive={mirrorSplitActive}
        onToggleMirrorSplit={toggleMirrorSplit}
        onSyncScroll={ratio => mirror('main', ratio)}
        onSyncZoom={zoom => mirrorZoom('main', zoom)}
      />
      {splitPaperId ? (
        <div className="reader-pane side" data-mirror-split={mirrorSplitActive ? '1' : '0'}>
          <div className="reader-toolbar" style={{ gap: 10 }}>
            <label className="hint-text" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={syncScroll}
                onChange={e => {
                  setSyncScroll(e.target.checked);
                  localStorage.setItem('gather.syncScroll', e.target.checked ? '1' : '0');
                }}
                style={{ accentColor: 'var(--accent)' }}
              />
              同步滚动
            </label>
            <label className="hint-text" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <input
                type="checkbox"
                checked={syncZoom}
                onChange={e => {
                  setSyncZoom(e.target.checked);
                  localStorage.setItem('gather.syncZoom', e.target.checked ? '1' : '0');
                }}
                style={{ accentColor: 'var(--accent)' }}
              />
              同步缩放
            </label>
            <span className="doc-title">{mirrorSplitActive ? '中文对照（左原文 · 右译文）' : sideTitle}</span>
            <button
              className="btn small ghost"
              title="关闭分屏"
              onClick={() => props.onSplitChange(null)}
            >
              <X size={14} strokeWidth={1.5} /> 关闭分屏
            </button>
          </div>
          <ReaderPane
            ref={sideRef}
            paperId={splitPaperId}
            active={active}
            compactSide
            enableMirror
            autoMirrorToken={props.mirrorToken}
            paperTitle={sideTitle}
            onSyncScroll={ratio => mirror('side', ratio)}
            onSyncZoom={zoom => mirrorZoom('side', zoom)}
          />
        </div>
      ) : null}
    </div>
  );
}

export function ReaderLoadingHint(): ReactNode {
  return <div className="empty-state">文献加载中…</div>;
}

export function readerErrorMessage(err: unknown): string {
  return errorMessage(err);
}
