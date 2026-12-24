import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Languages, RefreshCw, SquareDashed, X } from 'lucide-react';
import type { ParsedStructureCache, TranslateEngine, TranslateResult } from '../../../shared/ipc';
import { Spinner } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { useWorkspace } from '../store/workspace';

export interface SelectionHandoff {
  text: string;
  pageIndex: number;
  kind: 'translate' | 'explain';
  key: number;
}

interface TranslatePanelProps {
  paperId: string;
  currentPageIndex: number;
  structure: ParsedStructureCache | null;
  handoff: SelectionHandoff | null;
  mirrorSplitActive?: boolean;
  onToggleMirrorSplit?(): void;
}

interface BlockResult {
  id: number;
  source: string;
  label: string;
  result: TranslateResult | null;
  error: string | null;
  busy: boolean;
}

const ENGINES: Array<{ value: TranslateEngine; label: string }> = [
  { value: 'auto', label: '自动' },
  { value: 'edge', label: 'Edge' },
  { value: 'mymemory', label: 'MyMemory' },
  { value: 'openai', label: 'AI 模型' },
];

export function TranslatePanel(props: TranslatePanelProps): ReactNode {
  const ws = useWorkspace();
  const { handoff } = props;
  const [selection, setSelection] = useState<SelectionHandoff | null>(null);
  const [selResult, setSelResult] = useState<TranslateResult | null>(null);
  const [selError, setSelError] = useState<string | null>(null);
  const [selBusy, setSelBusy] = useState(false);
  const [engine, setEngine] = useState<TranslateEngine>('auto');
  const [blocks, setBlocks] = useState<BlockResult[]>([]);
  const [areaBusy, setAreaBusy] = useState(false);
  const activeRequestRef = useRef<string | null>(null);
  const blockSeqRef = useRef(1);

  const doTranslate = useCallback(async (text: string, eng: TranslateEngine, onDone: (r: TranslateResult | null, e: string | null) => void): Promise<void> => {
    const requestId = crypto.randomUUID();
    activeRequestRef.current = requestId;
    try {
      const res = await window.gather.translate.translate({
        requestId,
        text,
        engine: eng === 'auto' ? undefined : eng,
        skipTargetLanguage: true,
      });
      if (activeRequestRef.current === requestId) onDone(res, null);
    } catch (err) {
      if (activeRequestRef.current === requestId) onDone(null, errorMessage(err));
    }
  }, []);

  /* selection handoff */
  useEffect(() => {
    if (!handoff) return;
    setSelection(handoff);
    setSelResult(null);
    setSelError(null);
    setSelBusy(true);
    void doTranslate(handoff.text, engine, (r, e) => {
      setSelBusy(false);
      setSelResult(r);
      setSelError(e);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff?.key]);

  /* page sections for the current page */
  const pageSections = (props.structure?.sections ?? []).filter(s => s.page === props.currentPageIndex);

  const translateBlock = useCallback((sectionId: string, text: string, label: string) => {
    const id = blockSeqRef.current++;
    setBlocks(prev => [{ id, source: text, label, result: null, error: null, busy: true }, ...prev]);
    void doTranslate(text, engine, (r, e) => {
      setBlocks(prev => prev.map(b => (b.id === id ? { ...b, result: r, error: e, busy: false } : b)));
    });
  }, [doTranslate, engine]);

  const cancelAll = useCallback(() => {
    const id = activeRequestRef.current;
    if (id) void window.gather.translate.cancel(id);
    setSelBusy(false);
    setBlocks(prev => prev.map(b => (b.busy ? { ...b, busy: false, error: '已取消' } : b)));
  }, []);

  /* area extraction is handled by area annotations; re-translate via selection above. */

  return (
    <div className="rail-panel-scroll" style={{ padding: 0 }}>
      {props.onToggleMirrorSplit ? (
        <div className="tr-block" style={{ borderTop: 'none', borderBottom: '1px solid var(--border)' }} data-fulltext-mirror-panel>
          <div className="hint-text" style={{ marginBottom: 6, fontWeight: 500, color: 'var(--text-1)' }}>
            <Languages size={13} strokeWidth={1.5} style={{ verticalAlign: -2 }} /> 全文对照翻译（整篇逐段中文）
          </div>
          <button
            className={`btn${props.mirrorSplitActive ? '' : ' primary'}`}
            style={{ width: '100%', justifyContent: 'center' }}
            data-fulltext-mirror-panel-btn={props.mirrorSplitActive ? 'on' : 'off'}
            onClick={props.onToggleMirrorSplit}
          >
            {props.mirrorSplitActive ? '退出全文对照翻译' : '开启全文对照翻译'}
          </button>
          <div className="hint-text" style={{ marginTop: 6, lineHeight: 1.6 }}>
            {props.mirrorSplitActive
              ? '已在右侧开启：左原文、右译文并同步滚动。实时进度看右栏工具栏的「译 x/y」。'
              : '一键自动左右分屏：左边保留原文，右边在同页同位置显示中文译文，图表、公式原位不动。'}
          </div>
          <div className="hint-text" style={{ marginTop: 4, lineHeight: 1.6 }}>
            引擎用「设置 → 翻译」的默认引擎（默认自动，走 Edge 免费机翻）；后台会继续预翻后面的页。
          </div>
        </div>
      ) : null}
      <div style={{ padding: '8px 8px 0' }}>
        <div className="hint-text" style={{ marginBottom: 6 }}>引擎</div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <select className="select" value={engine} onChange={e => setEngine(e.target.value as TranslateEngine)}>
            {ENGINES.map(en => <option key={en.value} value={en.value}>{en.label}</option>)}
          </select>
          {(selBusy || blocks.some(b => b.busy)) ? (
            <button className="btn small" onClick={cancelAll}><X size={13} strokeWidth={1.5} /> 全部停止</button>
          ) : null}
        </div>
      </div>

      <div className="tr-block" style={{ marginTop: 8 }}>
        <div className="hint-text" style={{ marginBottom: 4 }}>
          <Languages size={13} strokeWidth={1.5} style={{ verticalAlign: -2 }} /> 划词翻译（选中文字后按 T）
        </div>
        {selection ? (
          <>
            <div className="tr-src">{selection.text.length > 600 ? `${selection.text.slice(0, 600)}…` : selection.text}</div>
            <div style={{ marginTop: 6, display: 'flex', gap: 6 }}>
              <button
                className="btn small"
                disabled={selBusy}
                onClick={() => {
                  setSelBusy(true);
                  setSelResult(null);
                  setSelError(null);
                  void doTranslate(selection.text, engine, (r, e) => {
                    setSelBusy(false);
                    setSelResult(r);
                    setSelError(e);
                  });
                }}
              >
                <RefreshCw size={13} strokeWidth={1.5} /> {selBusy ? <Spinner /> : '重新翻译'}
              </button>
            </div>
            {selBusy ? <div className="tr-meta"><Spinner /> 翻译中…</div> : null}
            {selError ? <div className="tr-meta tr-warn">失败：{selError}（离线不影响本地批注）</div> : null}
            {selResult ? (
              <>
                <div className="tr-dst reading-prose" style={{ fontSize: 13.5 }}>{selResult.translatedText}</div>
                <div className="tr-meta">
                  <span>引擎：{selResult.engine}</span>
                  {selResult.fromCache ? <span>缓存</span> : null}
                  {selResult.skipped ? <span>目标语言已是译文，跳过</span> : null}
                </div>
                {selResult.terms.length > 0 ? (
                  <div className="tr-meta">
                    <span className="tr-term">术语：</span>
                    {selResult.terms.map(([k, v]) => <span key={k} className="tr-term">{k}→{v}</span>)}
                  </div>
                ) : null}
                {selResult.missingTerms.length > 0 ? (
                  <div className="tr-meta tr-warn">术语表未覆盖：{selResult.missingTerms.join('、')}</div>
                ) : null}
              </>
            ) : null}
          </>
        ) : (
          <div className="hint-text">在 PDF 里选中一段文字，按 <b>T</b> 或点气泡里的「翻译」。</div>
        )}
      </div>

      <div className="tr-block">
        <div className="hint-text" style={{ marginBottom: 4 }}>
          <SquareDashed size={13} strokeWidth={1.5} style={{ verticalAlign: -2 }} /> 本页小节翻译（P.{props.currentPageIndex + 1}）
        </div>
        {pageSections.length === 0 ? (
          <div className="hint-text">当前页没有解析出小节结构。可以框选区域批注后使用划词翻译，或直接翻译整段选中文字。</div>
        ) : (
          pageSections.map(s => (
            <div key={s.id} style={{ borderBottom: '1px dashed var(--border)', padding: '6px 0' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="hint-text" style={{ fontWeight: 500 }}>{s.label || s.title}</span>
                <button
                  className="btn small ghost"
                  onClick={() => translateBlock(s.id, s.text, s.label || s.title)}
                >
                  译
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {blocks.map(b => (
        <div className="tr-block" key={b.id}>
          <div className="hint-text">{b.label}</div>
          <div className="tr-src" style={{ marginTop: 2 }}>{b.source.length > 300 ? `${b.source.slice(0, 300)}…` : b.source}</div>
          {b.busy ? <div className="tr-meta"><Spinner /> 翻译中…</div> : null}
          {b.error ? <div className="tr-meta tr-warn">{b.error}</div> : null}
          {b.result ? (
            <>
              <div className="tr-dst reading-prose" style={{ fontSize: 13.5 }}>{b.result.translatedText}</div>
              <div className="tr-meta">
                <span>引擎：{b.result.engine}</span>
                {b.result.fromCache ? <span>缓存</span> : null}
                {b.result.missingTerms.length > 0 ? <span className="tr-warn">缺术语：{b.result.missingTerms.join('、')}</span> : null}
              </div>
            </>
          ) : null}
        </div>
      ))}

      <div style={{ padding: '10px 8px' }}>
        <div className="hint-text">
          区域框选（Alt+4）会自动提取框内文字并保存为批注；随后在批注列表复制原文即可重新翻译，天然规避双栏串行。
        </div>
      </div>
    </div>
  );
}
