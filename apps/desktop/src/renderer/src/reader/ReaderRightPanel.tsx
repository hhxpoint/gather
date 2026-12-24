import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { AnnotationRecord, ParsedStructureCache } from '../../../shared/ipc';
import { useWorkspace } from '../store/workspace';
import { errorMessage } from '../lib/errors';
import { NotePanel } from './NotePanel';
import { TranslatePanel, type SelectionHandoff } from './TranslatePanel';
import { AiPanel } from './AiPanel';

export type ReaderRightTab = 'annotations' | 'note' | 'translate' | 'ai';

interface ReaderRightPanelProps {
  paperId: string;
  paperTitle: string;
  annotations: AnnotationRecord[];
  structure: ParsedStructureCache | null;
  tab: ReaderRightTab;
  onTab(tab: ReaderRightTab): void;
  docRef: { current: PDFDocumentProxy | null };
  currentPageIndex: number;
  handoff: SelectionHandoff | null;
  onJumpPage(pageIndex: number, ratio?: number): void;
  onAnnotationsChanged(): Promise<void> | void;
  onActionToast(t: { message: string; undo?: () => Promise<void> }): void;
  mirrorSplitActive?: boolean;
  onToggleMirrorSplit?(): void;
}

const KIND_LABEL: Record<AnnotationRecord['kind'], string> = {
  highlight: '高亮',
  underline: '下划线',
  strikethrough: '删除线',
  note: '便签',
  area: '区域',
};

export function ReaderRightPanel(props: ReaderRightPanelProps): ReactNode {
  const ws = useWorkspace();
  const tabs: Array<{ id: ReaderRightTab; label: string }> = [
    { id: 'annotations', label: '批注' },
    { id: 'note', label: '笔记' },
    { id: 'translate', label: '翻译' },
    { id: 'ai', label: 'AI' },
  ];
  return (
    <div className="rail-panel wide right">
      <div className="rail-tabbar">
        {tabs.map(t => (
          <button key={t.id} className={`rail-tab${props.tab === t.id ? ' on' : ''}`} onClick={() => props.onTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {props.tab === 'annotations' ? <AnnotationList {...props} /> : null}
      {props.tab === 'note' ? (
        <NotePanel
          paperId={props.paperId}
          onJumpPaper={(targetPaperId, pageIndex, annotationId) => {
            ws.openPaper(targetPaperId, { focus: { pageIndex, annotationId } });
          }}
        />
      ) : null}
      {props.tab === 'translate' ? (
        <TranslatePanel
          paperId={props.paperId}
          currentPageIndex={props.currentPageIndex}
          structure={props.structure}
          handoff={props.handoff}
          mirrorSplitActive={props.mirrorSplitActive}
          onToggleMirrorSplit={props.onToggleMirrorSplit}
        />
      ) : null}
      {props.tab === 'ai' ? (
        <AiPanel
          paperId={props.paperId}
          paperTitle={props.paperTitle}
          structure={props.structure}
          handoff={props.handoff}
          onJumpPage={idx => props.onJumpPage(idx)}
          onOpenSettings={() => ws.openSettingsTab()}
        />
      ) : null}
    </div>
  );
}

function AnnotationList(props: ReaderRightPanelProps): ReactNode {
  const ws = useWorkspace();
  const [filter, setFilter] = useState<'all' | AnnotationRecord['kind']>('all');

  const groups = useMemo(() => {
    const filtered = props.annotations.filter(a => filter === 'all' || a.kind === filter);
    const byPage = new Map<number, AnnotationRecord[]>();
    for (const a of filtered) {
      const arr = byPage.get(a.pageIndex) ?? [];
      arr.push(a);
      byPage.set(a.pageIndex, arr);
    }
    return [...byPage.entries()].sort((x, y) => x[0] - y[0]);
  }, [props.annotations, filter]);

  const removeAnnotation = async (ann: AnnotationRecord): Promise<void> => {
    try {
      await window.gather.annotations.remove([ann.id]);
      await props.onAnnotationsChanged();
      props.onActionToast({
        message: '已删除批注',
        undo: async () => {
          await window.gather.annotations.restore([ann.id]);
          await props.onAnnotationsChanged();
        },
      });
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  };

  return (
    <div className="rail-panel-scroll fade-edges">
      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
        {(['all', 'highlight', 'underline', 'strikethrough', 'note', 'area'] as const).map(k => (
          <button
            key={k}
            className={`tag-chip${filter === k ? ' on' : ''}`}
            onClick={() => setFilter(k)}
          >
            {k === 'all' ? '全部' : KIND_LABEL[k]}
          </button>
        ))}
      </div>
      {props.annotations.length === 0 ? (
        <div className="hint-text" style={{ padding: 8 }}>
          还没有批注。在 PDF 里选中文字会弹出批注气泡；Alt+4 可以框选区域。
        </div>
      ) : null}
      {groups.map(([page, list]) => (
        <div key={page}>
          <div className="left-section-title" style={{ padding: '6px 4px 2px' }}>第 {page + 1} 页</div>
          {list.map(a => (
            <div key={a.id} style={{ borderBottom: '1px solid var(--border)', padding: '6px 4px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className="tag-dot" style={{ background: a.color }} />
                <span className="hint-text">{KIND_LABEL[a.kind]}</span>
                <span style={{ flex: 1 }} />
                <button className="icon-btn" title="定位到批注" onClick={() => props.onJumpPage(a.pageIndex, Math.max(0, (a.rects[0]?.y ?? 0) - 0.05))}>
                  ↗
                </button>
                <button className="icon-btn" title="删除批注" onClick={() => void removeAnnotation(a)}>
                  <Trash2 size={13} strokeWidth={1.5} />
                </button>
              </div>
              {a.text ? (
                <div className="reading-prose" style={{ fontSize: 12.5, lineHeight: 1.7, marginTop: 2 }}>
                  {a.text.length > 220 ? `${a.text.slice(0, 220).replace(/\s+\S*$/, '')}…` : a.text}
                </div>
              ) : null}
              {a.note ? <div style={{ fontSize: 12.5, color: 'var(--text-1)', marginTop: 2 }}>{a.note}</div> : null}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
