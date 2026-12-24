import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Copy, ExternalLink, Plus } from 'lucide-react';
import type { MetadataCandidate, PaperListItem, ParsedStructureCache } from '../../../shared/ipc';
import { Spinner } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { useWorkspace } from '../store/workspace';
import type { SchedulerLike } from './PdfPageView';

interface ReaderLeftPanelProps {
  doc: PDFDocumentProxy | null;
  numPages: number;
  pageSizes: Array<{ w: number; h: number }> | null;
  structure: ParsedStructureCache | null;
  currentPages: Set<number>;
  leftTab: 'outline' | 'thumbs' | 'figures' | 'refs';
  onLeftTab(tab: 'outline' | 'thumbs' | 'figures' | 'refs'): void;
  onJumpPage(pageIndex: number, ratio?: number): void;
  scheduler: SchedulerLike;
  paperId: string;
}

interface OutlineEntry {
  title: string;
  pageIndex: number | null;
  level: number;
}

export function ReaderLeftPanel(props: ReaderLeftPanelProps): ReactNode {
  const { leftTab, onLeftTab, doc, structure } = props;
  const tabs: Array<{ id: typeof leftTab; label: string }> = [
    { id: 'outline', label: '目录' },
    { id: 'thumbs', label: '页面' },
    { id: 'figures', label: '图表' },
    { id: 'refs', label: '文献' },
  ];
  return (
    <div className="rail-panel">
      <div className="rail-tabbar">
        {tabs.map(t => (
          <button key={t.id} className={`rail-tab${leftTab === t.id ? ' on' : ''}`} onClick={() => onLeftTab(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="rail-panel-scroll">
        {leftTab === 'outline' ? <OutlineView doc={doc} structure={structure} onJumpPage={props.onJumpPage} /> : null}
        {leftTab === 'thumbs' ? <ThumbsView {...props} /> : null}
        {leftTab === 'figures' ? <FiguresView structure={structure} onJumpPage={props.onJumpPage} /> : null}
        {leftTab === 'refs' ? <RefsView structure={structure} paperId={props.paperId} /> : null}
      </div>
    </div>
  );
}

function OutlineView({ doc, structure, onJumpPage }: {
  doc: PDFDocumentProxy | null;
  structure: ParsedStructureCache | null;
  onJumpPage(pageIndex: number, ratio?: number): void;
}): ReactNode {
  const ws = useWorkspace();
  const [entries, setEntries] = useState<OutlineEntry[] | null>(null);
  const [origin, setOrigin] = useState<'native' | 'smart' | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!doc) return;
    void (async () => {
      try {
        const raw = await doc.getOutline();
        if (cancelled) return;
        if (!raw || raw.length === 0) {
          if (structure?.outline?.length) {
            setEntries(structure.outline.map(o => ({ title: o.label || o.title, pageIndex: o.page, level: o.level })));
            setOrigin('smart');
          } else {
            setEntries([]);
            setOrigin(null);
          }
          return;
        }
        const flat: OutlineEntry[] = [];
        const walk = async (items: Awaited<ReturnType<PDFDocumentProxy['getOutline']>>, level: number): Promise<void> => {
          for (const item of items) {
            let pageIndex: number | null = null;
            try {
              let dest = item.dest;
              if (typeof dest === 'string') dest = await doc.getDestination(dest);
              if (Array.isArray(dest) && dest[0] && typeof dest[0] === 'object' && 'num' in dest[0]) {
                pageIndex = await doc.getPageIndex(dest[0] as { num: number; gen: number });
              }
            } catch { /* unresolvable */ }
            flat.push({ title: item.title || '未命名', pageIndex, level });
            if (item.items?.length) await walk(item.items, level + 1);
          }
        };
        await walk(raw, 0);
        if (cancelled) return;
        setEntries(flat);
        setOrigin('native');
      } catch {
        if (!cancelled && structure?.outline?.length) {
          setEntries(structure.outline.map(o => ({ title: o.label || o.title, pageIndex: o.page, level: o.level })));
          setOrigin('smart');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [doc, structure]);

  if (entries === null) return <div style={{ padding: 8 }}><Spinner /></div>;
  if (entries.length === 0) return <div className="hint-text" style={{ padding: 8 }}>这份 PDF 没有可识别的目录。</div>;

  const showToggle = origin === 'native' && (structure?.outline?.length ?? 0) > 0;
  const list = origin === 'smart'
    ? (structure?.outline ?? []).map(o => ({ title: o.label || o.title, pageIndex: o.page as number | null, level: o.level }))
    : entries;

  return (
    <div>
      {showToggle ? (
        <button
          className="btn small ghost"
          style={{ marginBottom: 6 }}
          onClick={() => setOrigin(origin === 'native' ? 'smart' : 'native')}
        >
          {origin === 'native' ? '切换到智能目录' : '切换到原生目录'}
        </button>
      ) : null}
      {list.map((e, i) => (
        <button
          key={i}
          className={`outline-item${e.level === 0 ? ' l1' : ''}`}
          style={{ paddingLeft: 6 + e.level * 12 }}
          title={e.title}
          onClick={() => {
            if (e.pageIndex === null) {
              ws.toast('这一项目标页码无法解析');
              return;
            }
            onJumpPage(e.pageIndex);
          }}
        >
          {e.title}
        </button>
      ))}
    </div>
  );
}

function ThumbsView({ doc, numPages, pageSizes, currentPages, onJumpPage, scheduler, paperId }: {
  doc: PDFDocumentProxy | null;
  numPages: number;
  pageSizes: Array<{ w: number; h: number }> | null;
  currentPages: Set<number>;
  onJumpPage(pageIndex: number): void;
  scheduler: SchedulerLike;
  paperId: string;
}): ReactNode {
  if (!doc || !pageSizes) return <div style={{ padding: 8 }}><Spinner /></div>;
  const width = 148;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {Array.from({ length: numPages }, (_, i) => (
        <Thumb
          key={i}
          doc={doc}
          pageNumber={i + 1}
          width={width}
          height={Math.round((pageSizes[i].h / pageSizes[i].w) * width)}
          active={currentPages.has(i)}
          scheduler={scheduler}
          schedulerKey={`thumb:${paperId}:${i}`}
          onClick={() => onJumpPage(i)}
        />
      ))}
    </div>
  );
}

function Thumb({ doc, pageNumber, width, height, active, scheduler, schedulerKey, onClick }: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  width: number;
  height: number;
  active: boolean;
  scheduler: SchedulerLike;
  schedulerKey: string;
  onClick(): void;
}): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hostRef = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const renderedRef = useRef(false);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) setVisible(true);
    }, { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || renderedRef.current) return;
    let disposed = false;
    scheduler.enqueue(schedulerKey, 5_000_000, async (flag, onCancel) => {
      const page = await doc.getPage(pageNumber);
      if (flag.cancelled || disposed) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const viewport = page.getViewport({ scale: (width / page.getViewport({ scale: 1 }).width) * dpr });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const task = page.render({ canvas, canvasContext: ctx, viewport });
      onCancel(() => {
        try {
          task.cancel();
        } catch { /* finished */ }
      });
      await task.promise;
      if (!flag.cancelled) renderedRef.current = true;
    });
    return () => {
      disposed = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  return (
    <button ref={hostRef} className={`thumb-wrap${active ? ' on' : ''}`} onClick={onClick}>
      <canvas
        ref={canvasRef}
        className="thumb"
        style={{ width, height, display: 'block' }}
        aria-label={`第 ${pageNumber} 页缩略图`}
      />
      <span className="hint-text tabular" style={{ display: 'block', textAlign: 'center', marginTop: 2 }}>{pageNumber}</span>
    </button>
  );
}

function FiguresView({ structure, onJumpPage }: {
  structure: ParsedStructureCache | null;
  onJumpPage(pageIndex: number): void;
}): ReactNode {
  const captions = structure?.captions ?? [];
  if (captions.length === 0) return <div className="hint-text" style={{ padding: 8 }}>还没解析出图表标题。首次解析完成后这里会列出全部 Figure / Table。</div>;
  return (
    <div>
      {captions.map((c, i) => {
        const esc = c.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const body = (c.text.replace(new RegExp(`^${esc}\\s*[:.]?\\s*`, 'i'), '').trim() || c.text).replace(/\s+/g, ' ');
        const short = body.length > 135 ? `${body.slice(0, 135).replace(/\s+\S*$/, '')}…` : body;
        return (
          <button
            key={i}
            className="outline-item"
            style={{ whiteSpace: 'normal', lineHeight: 1.5 }}
            onClick={() => onJumpPage(c.page)}
            title={c.text}
          >
            <span style={{ color: 'var(--accent)' }}>{c.label}</span> · {short}
            <span style={{ color: 'var(--text-3)', fontSize: 11 }}>（P.{c.page + 1}）</span>
          </button>
        );
      })}
    </div>
  );
}

type RefEntry = ParsedStructureCache['references'][number];

const normKey = (s: string | null | undefined): string => (s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const normDoi = (s: string | null | undefined): string => (s ?? '').trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
const normArxiv = (s: string | null | undefined): string => (s ?? '').toLowerCase().replace(/^(arxiv[:\s]*|https?:\/\/arxiv\.org\/abs\/)/i, '').replace(/v\d+$/, '');

/** Token-overlap similarity for reference titles (0..1), tolerant to punctuation and casing. */
function titleSim(a: string, b: string): number {
  const ta = new Set(normKey(a).match(/[\p{L}\p{N}]+/gu)?.filter(t => t.length > 1) ?? []);
  const tb = new Set(normKey(b).match(/[\p{L}\p{N}]+/gu)?.filter(t => t.length > 1) ?? []);
  if (ta.size === 0 || tb.size === 0) return normKey(a) === normKey(b) ? 1 : 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common += 1;
  return common / Math.max(ta.size, tb.size);
}

function paperMatchesRef(paper: { title: string; doi: string | null; arxivId: string | null }, ref: RefEntry): boolean {
  if (ref.doi && paper.doi && normDoi(paper.doi) === normDoi(ref.doi)) return true;
  if (ref.arxiv && paper.arxivId && normArxiv(paper.arxivId) === normArxiv(ref.arxiv)) return true;
  const refTitle = ref.title ?? '';
  return refTitle.length >= 12 && normKey(paper.title) === normKey(refTitle);
}

/** Pick the metadata candidate that really is the cited work; never a loosely similar title. */
function pickCandidate(candidates: MetadataCandidate[], ref: RefEntry): MetadataCandidate | null {
  if (candidates.length === 0) return null;
  if (ref.doi) {
    const byDoi = candidates.find(c => c.item.doi && normDoi(c.item.doi) === normDoi(ref.doi));
    if (byDoi) return byDoi;
  }
  if (ref.arxiv) {
    const byArxiv = candidates.find(c => c.item.arxivId && normArxiv(c.item.arxivId) === normArxiv(ref.arxiv));
    if (byArxiv) return byArxiv;
  }
  const refTitle = ref.title ?? '';
  if (refTitle.trim().length < 12) return candidates.find(c => c.confidence === 'high') ?? (ref.doi || ref.arxiv ? candidates[0] : null);
  const scored = candidates
    .map(c => ({ c, sim: titleSim(refTitle, c.item.title), yearOk: !ref.year || !c.item.year || Math.abs(ref.year - c.item.year) <= 1 }))
    .filter(x => x.yearOk && (x.sim >= 0.75 || (x.sim >= 0.6 && x.c.confidence === 'high')))
    .sort((a, b) => b.sim - a.sim);
  return scored[0]?.c ?? null;
}

function RefsView({ structure, paperId }: {
  structure: ParsedStructureCache | null;
  paperId: string;
}): ReactNode {
  const ws = useWorkspace();
  const refs = structure?.references ?? [];
  const [busy, setBusy] = useState<Map<number, string>>(new Map());
  const [inLibrary, setInLibrary] = useState<Set<number>>(new Set());
  const [checked, setChecked] = useState(false);

  const setBusyFor = (index: number, msg: string | null): void => {
    setBusy(prev => {
      const next = new Map(prev);
      if (msg) next.set(index, msg);
      else next.delete(index);
      return next;
    });
  };

  /** Local library check for one reference (DOI / arXiv / exact normalised title). */
  const findInLibrary = async (ref: RefEntry): Promise<PaperListItem | null> => {
    const query = ref.doi ?? ref.arxiv ?? ref.title ?? '';
    if (!query) return null;
    try {
      const res = await window.gather.library.search({ query, scope: 'all-fields', limit: 5 });
      return res.items.find(p => paperMatchesRef(p, ref)) ?? null;
    } catch {
      return null;
    }
  };

  /* Mark references already in the library without clicking 查库 (bounded concurrency, local SQLite only). */
  useEffect(() => {
    if (checked || refs.length === 0) return;
    let disposed = false;
    setChecked(true);
    const queue = refs.map((r, i) => ({ r, i }));
    const worker = async (): Promise<void> => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        if (disposed) return;
        const hit = await findInLibrary(entry.r);
        if (hit && !disposed) setInLibrary(prev => new Set(prev).add(entry.i));
      }
    };
    void Promise.all(Array.from({ length: Math.min(6, queue.length) }, worker));
    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refs.length, checked]);

  if (refs.length === 0) return <div className="hint-text" style={{ padding: 8 }}>尚未解析出参考文献列表。</div>;

  const importRef = async (index: number): Promise<void> => {
    const ref = refs[index];
    const query = ref.doi ?? ref.arxiv ?? ref.title ?? ref.raw.slice(0, 120);
    setBusyFor(index, '检查文库');
    try {
      const existing = await findInLibrary(ref);
      if (existing) {
        setInLibrary(prev => new Set(prev).add(index));
        ws.toast(`已在库中：《${existing.title.slice(0, 40)}》`);
        return;
      }
      setBusyFor(index, '检索元数据');
      const lookup = await window.gather.meta.lookup(query, { type: ref.doi ? 'doi' : ref.arxiv ? 'arxiv' : 'title' });
      const best = pickCandidate(lookup.candidates, ref);
      if (!best) {
        ws.toast(ref.title || ref.doi || ref.arxiv ? '没有找到足够匹配的元数据（标题/DOI 不一致），未入库' : '这条参考文献缺少标题与标识符，无法检索');
        return;
      }
      setBusyFor(index, best.openAccessPdfUrl || best.item.arxivId || best.item.doi ? '入库并下载 PDF' : '入库');
      const res = await window.gather.library.importCandidate(best, { downloadPdf: true });
      setInLibrary(prev => new Set(prev).add(index));
      const short = best.item.title.slice(0, 40);
      if (res.pdfDownloaded) ws.toast(`已入库并下载 PDF：《${short}》`);
      else ws.toast(`已入库（仅元数据）：《${short}》— PDF 未下载：${res.pdfError ?? '没有开放获取链接'}`);
    } catch (err) {
      ws.toast(errorMessage(err));
    } finally {
      setBusyFor(index, null);
    }
  };

  const checkLibrary = async (index: number): Promise<void> => {
    const ref = refs[index];
    setBusyFor(index, '查库');
    try {
      const hit = await findInLibrary(ref);
      if (hit) {
        setInLibrary(prev => new Set(prev).add(index));
        ws.toast(`已在库中：《${hit.title.slice(0, 50)}》`);
      } else {
        ws.toast('库中未找到该文献');
      }
    } catch (err) {
      ws.toast(errorMessage(err));
    } finally {
      setBusyFor(index, null);
    }
  };

  return (
    <div>
      {refs.map((r, i) => (
        <div key={i} className="ref-item">
          <div className="ref-title">
            [{r.index}] {r.title ?? r.raw.slice(0, 110)}
          </div>
          <div>
            {r.year ? `${r.year} · ` : ''}
            {r.doi ?? r.arxiv ?? ''}
          </div>
          <div className="ref-actions">
            {inLibrary.has(i) ? (
              <span style={{ color: 'var(--accent)', fontSize: 12 }}>已在库中</span>
            ) : (
              <>
                <button className="btn small ghost" disabled={busy.has(i)} onClick={() => void importRef(i)} title="检索元数据并尝试下载开放获取 PDF">
                  {busy.has(i) ? <Spinner /> : <Plus size={13} strokeWidth={1.5} />} {busy.get(i) ?? '入库'}
                </button>
                <button className="btn small ghost" disabled={busy.has(i)} onClick={() => void checkLibrary(i)}>查库</button>
              </>
            )}
            {r.doi ? (
              <button
                className="btn small ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(r.doi ?? '');
                }}
                title="复制 DOI"
              >
                <Copy size={13} strokeWidth={1.5} />
              </button>
            ) : null}
            {r.doi ? (
              <button
                className="btn small ghost"
                title="打开 DOI 页面"
                onClick={() => void window.gather.shell.openExternal(`https://doi.org/${r.doi}`)}
              >
                <ExternalLink size={13} strokeWidth={1.5} />
              </button>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}
