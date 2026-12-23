import type { ReactNode } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { BookMarked, ClipboardCopy, Languages, Lightbulb, MessageSquareText, SquareDashed, Underline, Strikethrough } from 'lucide-react';
import type { AnnotationKind } from '../../../shared/ipc';
import { useOpenOverlay } from '../components/primitives';
import { ANNOTATION_COLORS } from '../lib/rects';

export interface SelectionDraft {
  groups: Array<{ pageIndex: number; rects: Array<{ x: number; y: number; w: number; h: number }> }>;
  text: string;
  anchorX: number;
  anchorY: number;
}

interface SelectionBubbleProps {
  draft: SelectionDraft;
  color: string;
  onColorChange(color: string): void;
  onClose(): void;
  onCreate(kind: AnnotationKind, note: string): void;
  onAddToNote(): void;
  onCopyQuote(): void;
  onTranslate(): void;
  onExplain(): void;
  onAreaMode(): void;
}

export function SelectionBubble(props: SelectionBubbleProps): ReactNode {
  const { draft, color, onColorChange, onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [note, setNote] = useState('');
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useOpenOverlay(onClose, true);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    let left = draft.anchorX - r.width / 2;
    let top = draft.anchorY + 8;
    left = Math.min(Math.max(8, left), window.innerWidth - r.width - 8);
    if (top + r.height > window.innerHeight - 8) top = Math.max(8, draft.anchorY - r.height - 12);
    setPos({ left, top });
    inputRef.current?.focus();
  }, [draft.anchorX, draft.anchorY]);

  const act = (fn: () => void) => (): void => {
    onClose();
    fn();
  };

  return (
    <div className="selection-bubble" ref={ref} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999 }} onMouseDown={e => e.stopPropagation()}>
      <div className="bubble-row">
        {ANNOTATION_COLORS.map(c => (
          <button
            key={c}
            className={`bubble-color${c === color ? ' on' : ''}`}
            style={{ background: c }}
            title="批注颜色"
            onClick={() => onColorChange(c)}
          />
        ))}
        <span style={{ flex: 1 }} />
        <button className="icon-btn" title="高亮（Alt+1）" onClick={() => props.onCreate('highlight', note)}>
          <BookMarked size={15} strokeWidth={1.5} />
        </button>
        <button className="icon-btn" title="下划线（Alt+2）" onClick={() => props.onCreate('underline', note)}>
          <Underline size={15} strokeWidth={1.5} />
        </button>
        <button className="icon-btn" title="删除线" onClick={() => props.onCreate('strikethrough', note)}>
          <Strikethrough size={15} strokeWidth={1.5} />
        </button>
        <button className="icon-btn" title="便签（Alt+3）" onClick={() => props.onCreate('note', note || ' ')} >
          <MessageSquareText size={15} strokeWidth={1.5} />
        </button>
        <button className="icon-btn" title="框选区域批注（Alt+4）" onClick={act(props.onAreaMode)}>
          <SquareDashed size={15} strokeWidth={1.5} />
        </button>
      </div>
      <textarea
        ref={inputRef}
        className="bubble-input"
        placeholder="写点想法（可选，会随批注保存）…"
        value={note}
        onChange={e => setNote(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            props.onCreate('highlight', note);
            onClose();
          }
        }}
      />
      <div className="bubble-row">
        <button className="btn small ghost" onClick={act(props.onAddToNote)}>
          <MessageSquareText size={14} strokeWidth={1.5} /> 加入笔记
        </button>
        <button className="btn small ghost" onClick={act(props.onCopyQuote)}>
          <ClipboardCopy size={14} strokeWidth={1.5} /> 复制引用
        </button>
        <button className="btn small ghost" onClick={act(props.onTranslate)}>
          <Languages size={14} strokeWidth={1.5} /> 翻译（T）
        </button>
        <button className="btn small ghost" onClick={act(props.onExplain)}>
          <Lightbulb size={14} strokeWidth={1.5} /> 解释
        </button>
      </div>
    </div>
  );
}
