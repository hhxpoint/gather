import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Copy, Download, FileDown, FileText, FolderOpen, Pencil, Search, Star, Trash2, Undo2, Languages, X } from 'lucide-react';
import { CITATION_STYLE_OPTIONS, type CitationStyleId } from '@gather/core';
import type { CollectionRecord, MetadataCandidate, PaperListItem, PaperRecord, TranslateResult } from '../../../shared/ipc';
import { Modal, Segmented, Spinner, copyText } from '../components/primitives';
import { errorMessage, isVersionConflict } from '../lib/errors';
import { itemTypeLabel, READ_STATE_LABEL, doiUrl, formatBytes, formatDateTime } from '../lib/format';
import { useWorkspace } from '../store/workspace';
import { TagPickerModal } from './PickerModals';

interface DetailsPaneProps {
  item: PaperListItem | null;
  active: boolean;
}

type SectionKey = 'meta' | 'abstract' | 'enrich' | 'collections' | 'cite' | 'file';

export function DetailsPane({ item, active }: DetailsPaneProps): ReactNode {
  const ws = useWorkspace();
  const [paper, setPaper] = useState<PaperRecord | null>(null);
  const [editing, setEditing] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<SectionKey>>(new Set());
  const [abstractTr, setAbstractTr] = useState<TranslateResult | null>(null);
  const [abstractTrBusy, setAbstractTrBusy] = useState(false);
  const [candidates, setCandidates] = useState<MetadataCandidate[] | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [style, setStyle] = useState<CitationStyleId>(ws.uiPrefs.citationStyle);
  const [citePreview, setCitePreview] = useState<string>('');
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [tagPicker, setTagPicker] = useState(false);
  const lookupTriedRef = useRef<Set<string>>(new Set());
  const paperIdRef = useRef<string | null>(null);

  const loadPaper = useCallback(async (id: string) => {
    try {
      const p = await window.gather.library.getPaper(id);
      setPaper(p);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [ws]);

  useEffect(() => {
    if (!item?.id) {
      setPaper(null);
      return;
    }
    paperIdRef.current = item.id;
    setEditing(false);
    setAbstractTr(null);
    setCandidates(null);
    lookupTriedRef.current.delete(item.id);
    void loadPaper(item.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  useEffect(() => {
    if (!item?.id || !active) return;
    void loadPaper(item.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.libraryTick]);

  useEffect(() => {
    if (!active) return;
    void window.gather.collections.list(false).then(setCollections).catch(() => undefined);
  }, [active, ws.libraryTick]);

  useEffect(() => {
    if (!paper || paper.deletedAt) return;
    const nextStyle = ws.uiPrefs.citationStyle;
    setStyle(nextStyle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.uiPrefs.citationStyle, paper?.id]);

  useEffect(() => {
    if (!paper || paper.deletedAt) {
      setCitePreview('');
      return;
    }
    let cancelled = false;
    void window.gather.cite.preview([paper.id], style).then(text => {
      if (!cancelled) setCitePreview(text);
    }).catch(() => setCitePreview(''));
    return () => {
      cancelled = true;
    };
  }, [paper?.id, style, paper?.deletedAt]);

  const autoLookup = useCallback(async (p: PaperRecord) => {
    if (!ws.uiPrefs.autoLookupMetadata || p.metadataManual) return;
    if (p.doi && p.abstract && p.keywords.length > 0) return;
    if (lookupTriedRef.current.has(p.id)) return;
    lookupTriedRef.current.add(p.id);
    setLookupBusy(true);
    try {
      const res = await window.gather.meta.lookupForPaper(p.id);
      setCandidates(res.candidates);
    } catch { /* offline is fine */ } finally {
      setLookupBusy(false);
    }
  }, [ws.uiPrefs.autoLookupMetadata]);

  useEffect(() => {
    if (paper && !paper.deletedAt) void autoLookup(paper);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper?.id, paper?.metadataManual]);

  const toggleSection = (key: SectionKey): void => {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const translateAbstract = async (): Promise<void> => {
    if (!paper?.abstract) return;
    setAbstractTrBusy(true);
    try {
      const res = await window.gather.translate.translate({ text: paper.abstract, skipTargetLanguage: true });
      setAbstractTr(res);
    } catch (err) {
      ws.toast(`翻译失败：${errorMessage(err)}`);
    } finally {
      setAbstractTrBusy(false);
    }
  };

  if (!item || !paper) {
    return (
      <aside className="lib-right">
        <div className="empty-state">
          <div className="big">未选择文献</div>
          <div>在中间列表点选一篇文献查看详情、批注与引用。</div>
        </div>
      </aside>
    );
  }

  const collectionNames = item.collectionIds
    .map(id => collections.find(c => c.id === id)?.name)
    .filter((v): v is string => Boolean(v));

  return (
    <aside className="lib-right">
      <div className="details-body">
        <div style={{ padding: '14px 0 10px' }}>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <h2 className="paper-title" style={{ flex: 1 }}>{paper.title || '未命名文献'}</h2>
            <button
              className={`star-btn${paper.starred ? ' on' : ''}`}
              title={paper.starred ? '取消星标' : '设为星标'}
              onClick={() => void updatePaper({ starred: !paper.starred })}
            >
              <Star size={16} strokeWidth={1.5} fill={paper.starred ? 'currentColor' : 'none'} />
            </button>
          </div>
          <div className="paper-sub">
            {itemTypeLabel(paper.itemType)}
            <span className="sep">·</span>
            {paper.authors.join(', ') || '未知作者'}
            {paper.year !== null ? <><span className="sep">·</span>{paper.year}</> : null}
            {paper.venue ? <><span className="sep">·</span>{paper.venue}</> : null}
          </div>
          <div style={{ display: 'flex', gap: 6, marginTop: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              className="select"
              value={paper.readState}
              onChange={e => void updatePaper({ readState: e.target.value as PaperRecord['readState'] })}
              title="阅读状态"
            >
              {(['unread', 'reading', 'read'] as const).map(s => <option key={s} value={s}>{READ_STATE_LABEL[s]}</option>)}
            </select>
            {paper.deletedAt ? (
              <>
                <button className="btn small" onClick={() => void restorePaper()}>
                  <Undo2 size={14} strokeWidth={1.5} /> 恢复
                </button>
                <button className="btn small danger" onClick={() => void permanentDeletePaper()}>
                  <Trash2 size={14} strokeWidth={1.5} /> 彻底删除
                </button>
              </>
            ) : (
              <button className="btn small" onClick={() => setEditing(v => !v)}>
                <Pencil size={14} strokeWidth={1.5} /> {editing ? '取消编辑' : '编辑信息'}
              </button>
            )}
          </div>
        </div>

        {editing ? (
          <EditForm paper={paper} onDone={async (patch) => {
            await updatePaper(patch);
          }} onCancel={() => setEditing(false)} />
        ) : null}

        <div className="details-section">
          <button className="details-h" onClick={() => toggleSection('meta')}>
            详细信息
            <ChevronRight size={14} strokeWidth={1.5} className={`chev${collapsed.has('meta') ? '' : ' open'}`} />
          </button>
          {!collapsed.has('meta') ? (
            <dl className="meta-grid">
              <dt>DOI</dt>
              <dd>{paper.doi ? <a className="doi-link" href={`https://doi.org/${paper.doi}`} onClick={e => { e.preventDefault(); void window.gather.shell.openExternal(doiUrl(paper.doi)!); }}>{paper.doi}</a> : '—'}</dd>
              <dt>arXiv</dt>
              <dd>{paper.arxivId ?? '—'}</dd>
              <dt>链接</dt>
              <dd>{paper.url ? <a className="doi-link" href={paper.url} onClick={e => { e.preventDefault(); void window.gather.shell.openExternal(paper.url!); }}>{paper.url}</a> : '—'}</dd>
              <dt>日期</dt>
              <dd>{paper.dateText ?? paper.year ?? '—'}</dd>
              <dt>出版者</dt>
              <dd>{paper.publisher ?? '—'}</dd>
              <dt>卷期页</dt>
              <dd>{[paper.volume, paper.issue, paper.pageRange].filter(Boolean).join(' · ') || '—'}</dd>
              <dt>语言</dt>
              <dd>{paper.language ?? '—'}</dd>
              <dt>页数</dt>
              <dd className="tabular">{paper.pageCount > 0 ? paper.pageCount : '—'}</dd>
              <dt>引用键</dt>
              <dd>{paper.citekey ?? '—'}</dd>
              <dt>添加于</dt>
              <dd className="tabular">{formatDateTime(paper.dateAdded)}</dd>
              <dt>最近阅读</dt>
              <dd className="tabular">{formatDateTime(paper.lastReadAt)}</dd>
            </dl>
          ) : null}
        </div>

        <div className="details-section">
          <button className="details-h" onClick={() => toggleSection('abstract')}>
            摘要
            <ChevronRight size={14} strokeWidth={1.5} className={`chev${collapsed.has('abstract') ? '' : ' open'}`} />
          </button>
          {!collapsed.has('abstract') ? (
            <>
              <div className="abstract-clip open reading-prose" style={{ fontSize: 13, lineHeight: 1.75 }}>
                {paper.abstract ?? '（无摘要，可通过下方「元数据补全」在线检索。）'}
              </div>
              {paper.abstract ? (
                <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                  <button className="btn small ghost" onClick={() => void translateAbstract()} disabled={abstractTrBusy}>
                    <Languages size={14} strokeWidth={1.5} /> 翻译摘要
                    {abstractTrBusy ? <Spinner /> : null}
                  </button>
                </div>
              ) : null}
              {abstractTr ? (
                <div style={{ marginTop: 8 }}>
                  <div className="reading-prose" style={{ fontSize: 13, lineHeight: 1.85 }}>{abstractTr.translatedText}</div>
                  <div className="tr-meta">
                    <span>引擎：{abstractTr.engine}</span>
                    {abstractTr.fromCache ? <span>缓存</span> : null}
                    {abstractTr.missingTerms.length > 0 ? <span className="tr-warn">术语表缺少：{abstractTr.missingTerms.join('、')}</span> : null}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}
        </div>

        {!paper.deletedAt ? (
          <div className="details-section">
            <button className="details-h" onClick={() => toggleSection('enrich')}>
              元数据补全
              <ChevronRight size={14} strokeWidth={1.5} className={`chev${collapsed.has('enrich') ? '' : ' open'}`} />
            </button>
            {!collapsed.has('enrich') ? (
              <>
                <div style={{ display: 'flex', gap: 6, marginBottom: 8 }}>
                  <button
                    className="btn small"
                    onClick={() => {
                      lookupTriedRef.current.delete(paper.id);
                      setCandidates(null);
                      void (async () => {
                        setLookupBusy(true);
                        try {
                          const res = await window.gather.meta.lookupForPaper(paper.id);
                          setCandidates(res.candidates);
                        } catch (err) {
                          ws.toast(`检索失败：${errorMessage(err)}`);
                        } finally {
                          setLookupBusy(false);
                        }
                      })();
                    }}
                    disabled={lookupBusy}
                  >
                    <Search size={14} strokeWidth={1.5} /> 检索候选
                    {lookupBusy ? <Spinner /> : null}
                  </button>
                  {!item.hasPdf ? (
                    <button
                      className="btn small"
                      onClick={() => void (async () => {
                        try {
                          await window.gather.meta.downloadPdf(paper.id);
                          ws.toast('已尝试下载开放获取 PDF');
                        } catch (err) {
                          ws.toast(`下载失败：${errorMessage(err)}`);
                        }
                      })()}
                    >
                      <Download size={14} strokeWidth={1.5} /> 下载 OA PDF
                    </button>
                  ) : null}
                </div>
                {candidates !== null && candidates.length === 0 ? <div className="hint-text">没有找到可信的候选记录。</div> : null}
                {candidates?.slice(0, 5).map((c, i) => (
                  <div key={i} style={{ borderBottom: '1px solid var(--border)', padding: '8px 0' }}>
                    <div style={{ fontSize: 12.5, color: 'var(--text-1)', lineHeight: 1.5 }}>{c.item.title}</div>
                    <div className="hint-text" style={{ marginTop: 2 }}>
                      {c.source} · {c.confidence === 'high' ? '高置信' : c.confidence === 'medium' ? '中置信' : '低置信'}
                      {c.item.year ? ` · ${c.item.year}` : ''}
                      {c.openAccessPdfUrl ? ' · 有 OA PDF' : ''}
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      <button
                        className="btn small ghost"
                        onClick={() => void applyCandidate(c, false)}
                      >
                        应用
                      </button>
                      {c.openAccessPdfUrl ? (
                        <button className="btn small ghost" onClick={() => void applyCandidate(c, true)}>
                          <FileDown size={14} strokeWidth={1.5} /> 应用并下载 PDF
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
                {paper.metadataManual ? <div className="hint-text" style={{ marginTop: 6 }}>该条目已手动编辑，自动补全不再覆盖字段。</div> : null}
              </>
            ) : null}
          </div>
        ) : null}

        <div className="details-section">
          <button className="details-h" onClick={() => toggleSection('collections')}>
            集合与标签
            <ChevronRight size={14} strokeWidth={1.5} className={`chev${collapsed.has('collections') ? '' : ' open'}`} />
          </button>
          {!collapsed.has('collections') ? (
            <>
              <div className="list-line" style={{ marginBottom: 6 }}>
                {collectionNames.length > 0 ? collectionNames.join('、') : '未归入集合'}
              </div>
              <div className="chip-row">
                {item.tags.map(t => (
                  <span key={t.id} className="tag-chip">
                    <span className="tag-dot" style={{ background: t.color ?? 'var(--text-3)' }} />
                    {t.name}
                    <button
                      className="icon-btn"
                      style={{ width: 16, height: 16, marginLeft: 2 }}
                      title="移除标签"
                      onClick={() => void removeTag(t.id)}
                    >
                      <X size={11} strokeWidth={1.5} />
                    </button>
                  </span>
                ))}
                <button className="tag-chip" onClick={() => setTagPicker(true)}>＋ 添加标签</button>
              </div>
            </>
          ) : null}
        </div>

        <div className="details-section">
          <button className="details-h" onClick={() => toggleSection('cite')}>
            引用与导出
            <ChevronRight size={14} strokeWidth={1.5} className={`chev${collapsed.has('cite') ? '' : ' open'}`} />
          </button>
          {!collapsed.has('cite') ? (
            <>
              <select
                className="select"
                value={style}
                onChange={e => {
                  const v = e.target.value as CitationStyleId;
                  setStyle(v);
                  ws.setUiPrefs({ citationStyle: v });
                }}
                style={{ marginBottom: 8, width: '100%' }}
              >
                {CITATION_STYLE_OPTIONS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select>
              {citePreview ? <div className="cite-preview">{citePreview}</div> : null}
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                <button className="btn small" onClick={() => void copyCite(false)}>
                  <Copy size={14} strokeWidth={1.5} /> 复制引用
                </button>
                <button className="btn small" onClick={() => void copyCite(true)}>复制文内</button>
                {(['bibtex', 'ris', 'csl-json'] as const).map(f => (
                  <button key={f} className="btn small ghost" onClick={() => void exportOne(f)}>
                    导出 {f === 'csl-json' ? 'CSL' : f === 'ris' ? 'RIS' : 'BibTeX'}
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>

        <div className="details-section">
          <button className="details-h" onClick={() => toggleSection('file')}>
            文件与笔记
            <ChevronRight size={14} strokeWidth={1.5} className={`chev${collapsed.has('file') ? '' : ' open'}`} />
          </button>
          {!collapsed.has('file') ? (
            <>
              <div className="file-line">
                {paper.storage === 'managed' ? '库内管理文件' : paper.storage === 'linked' ? '外部链接文件' : '暂无 PDF'}
                {paper.storage !== 'none' ? ` · ${formatBytes(paper.fileSize)} · ${paper.pageCount} 页` : ''}
              </div>
              <div className="file-line" style={{ marginTop: 4 }}>{paper.filePath ?? '—'}</div>
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                {!paper.deletedAt ? (
                  <button className="btn small" onClick={() => ws.openPaper(paper.id)}>
                    <FileText size={14} strokeWidth={1.5} /> 打开阅读
                  </button>
                ) : null}
                {paper.notePath ? (
                  <button className="btn small ghost" onClick={() => void window.gather.notes.reveal(paper.id)}>
                    <FolderOpen size={14} strokeWidth={1.5} /> 打开笔记位置
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      </div>
      {tagPicker ? (
        <TagPickerModal paperIds={[paper.id]} onClose={() => setTagPicker(false)} onDone={() => setTagPicker(false)} />
      ) : null}
    </aside>
  );

  async function updatePaper(patch: Partial<PaperRecord>): Promise<void> {
    if (!paper) return;
    try {
      const updated = await window.gather.library.updatePaper(paper.id, patch, paper.version);
      setPaper(updated);
    } catch (err) {
      if (isVersionConflict(err)) {
        ws.toast('该条目刚被其他窗口修改，已重新加载最新内容。');
        await loadPaper(paper.id);
      } else {
        ws.toast(errorMessage(err));
      }
    }
  }

  async function applyCandidate(candidate: MetadataCandidate, downloadPdf: boolean): Promise<void> {
    if (!paper) return;
    try {
      await window.gather.meta.applyCandidate(paper.id, candidate, { downloadPdf, expectedVersion: paper.version });
      ws.toast('已应用候选元数据');
      await loadPaper(paper.id);
    } catch (err) {
      if (isVersionConflict(err)) {
        ws.toast('条目已被其他窗口修改，请重新检索后再应用。');
        await loadPaper(paper.id);
      } else {
        ws.toast(errorMessage(err));
      }
    }
  }

  async function removeTag(tagId: string): Promise<void> {
    try {
      await window.gather.tags.remove([paper!.id], [tagId]);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }

  async function copyCite(inText: boolean): Promise<void> {
    try {
      const { text } = await window.gather.cite.copy({ paperIds: [paper!.id], style: inText ? undefined : style, inText });
      await copyText(text);
      ws.toast('已复制到剪贴板');
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }

  async function exportOne(format: 'bibtex' | 'ris' | 'csl-json'): Promise<void> {
    try {
      const { content, suggestedName } = await window.gather.library.exportFormats([paper!.id], format);
      const res = await window.gather.library.saveTextFile(content, suggestedName);
      ws.toast(res.saved ? `已导出到 ${res.path}` : '已取消导出');
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }

  async function restorePaper(): Promise<void> {
    try {
      await window.gather.library.restoreTrash([paper!.id]);
      ws.toast('已恢复');
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }

  async function permanentDeletePaper(): Promise<void> {
    const ok = await ws.confirm({
      title: '彻底删除该文献？',
      message: '将从文库中永久移除且无法撤销。外部链接的原始 PDF 不会被删除。',
      confirmLabel: '彻底删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await window.gather.library.permanentDelete([paper!.id], true);
      ws.toast('已彻底删除');
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }
}

type EditPatch = Partial<Pick<PaperRecord, 'title' | 'year' | 'venue' | 'itemType' | 'doi' | 'arxivId' | 'url' | 'language' | 'publisher' | 'volume' | 'issue' | 'pageRange' | 'starred'>> & {
  authors?: string[];
  abstract?: string | null;
  keywords?: string[];
};

function EditForm({ paper, onDone, onCancel }: {
  paper: PaperRecord;
  onDone(patch: EditPatch): Promise<void>;
  onCancel(): void;
}): ReactNode {
  const [title, setTitle] = useState(paper.title);
  const [authors, setAuthors] = useState(paper.authors.join(', '));
  const [year, setYear] = useState(paper.year === null ? '' : String(paper.year));
  const [venue, setVenue] = useState(paper.venue ?? '');
  const [itemType, setItemType] = useState(paper.itemType);
  const [doi, setDoi] = useState(paper.doi ?? '');
  const [arxivId, setArxivId] = useState(paper.arxivId ?? '');
  const [url, setUrl] = useState(paper.url ?? '');
  const [language, setLanguage] = useState(paper.language ?? '');
  const [publisher, setPublisher] = useState(paper.publisher ?? '');
  const [volume, setVolume] = useState(paper.volume ?? '');
  const [issue, setIssue] = useState(paper.issue ?? '');
  const [pageRange, setPageRange] = useState(paper.pageRange ?? '');
  const [abstract, setAbstract] = useState(paper.abstract ?? '');
  const [keywords, setKeywords] = useState(paper.keywords.join(', '));
  const [busy, setBusy] = useState(false);

  const splitList = (v: string): string[] => v.split(/[,，;；]+/).map(s => s.trim()).filter(Boolean);

  const submit = async (): Promise<void> => {
    setBusy(true);
    const patch: EditPatch = {
      title: title.trim() || paper.title,
      authors: splitList(authors),
      year: year.trim() ? Number(year) : null,
      venue: venue.trim() || null,
      itemType,
      doi: doi.trim() || null,
      arxivId: arxivId.trim() || null,
      url: url.trim() || null,
      language: language.trim() || null,
      publisher: publisher.trim() || null,
      volume: volume.trim() || null,
      issue: issue.trim() || null,
      pageRange: pageRange.trim() || null,
      abstract: abstract.trim() || null,
      keywords: splitList(keywords),
    };
    await onDone(patch);
    setBusy(false);
  };

  return (
    <div className="details-section field-edit">
      <label>
        标题
        <input className="text-input" value={title} onChange={e => setTitle(e.target.value)} style={{ width: '100%' }} />
      </label>
      <label>
        作者（逗号分隔）
        <input className="text-input" value={authors} onChange={e => setAuthors(e.target.value)} style={{ width: '100%' }} />
      </label>
      <div className="field-row">
        <label>年份
          <input className="text-input" value={year} onChange={e => setYear(e.target.value)} inputMode="numeric" />
        </label>
        <label>类型
          <select className="select" value={itemType} onChange={e => setItemType(e.target.value as PaperRecord['itemType'])} style={{ width: '100%' }}>
            {(['journal', 'conference', 'preprint', 'book', 'thesis', 'report', 'misc'] as const).map(t => (
              <option key={t} value={t}>{itemTypeLabel(t)}</option>
            ))}
          </select>
        </label>
        <label>发表处
          <input className="text-input" value={venue} onChange={e => setVenue(e.target.value)} />
        </label>
      </div>
      <div className="field-row">
        <label>DOI
          <input className="text-input" value={doi} onChange={e => setDoi(e.target.value)} />
        </label>
        <label>arXiv ID
          <input className="text-input" value={arxivId} onChange={e => setArxivId(e.target.value)} />
        </label>
      </div>
      <label>链接
        <input className="text-input" value={url} onChange={e => setUrl(e.target.value)} style={{ width: '100%' }} />
      </label>
      <div className="field-row">
        <label>出版者
          <input className="text-input" value={publisher} onChange={e => setPublisher(e.target.value)} />
        </label>
        <label>卷
          <input className="text-input" value={volume} onChange={e => setVolume(e.target.value)} />
        </label>
        <label>期
          <input className="text-input" value={issue} onChange={e => setIssue(e.target.value)} />
        </label>
        <label>页码
          <input className="text-input" value={pageRange} onChange={e => setPageRange(e.target.value)} />
        </label>
      </div>
      <label>摘要
        <textarea className="textarea" value={abstract} onChange={e => setAbstract(e.target.value)} rows={4} style={{ width: '100%' }} />
      </label>
      <label>关键词（逗号分隔）
        <input className="text-input" value={keywords} onChange={e => setKeywords(e.target.value)} style={{ width: '100%' }} />
      </label>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button className="btn" onClick={onCancel}>取消</button>
        <button className="btn primary" disabled={busy} onClick={() => void submit()}>保存</button>
      </div>
    </div>
  );
}
