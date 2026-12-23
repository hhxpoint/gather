import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { FilePlus2, FolderOpen, Search, ClipboardPaste } from 'lucide-react';
import type { ImportSummary, ImportTextSummary, MetadataCandidate } from '../../../shared/ipc';
import { Modal, Segmented, Spinner } from '../components/primitives';
import { errorMessage } from '../lib/errors';
import { titleOf } from '../lib/format';
import { useWorkspace, type ImportKind } from '../store/workspace';

type Mode = 'pdf' | 'folder' | 'identifier' | 'text';

const MODE_OPTIONS: Array<{ value: Mode; label: string; icon: React.ReactNode }> = [
  { value: 'pdf', label: 'PDF 文件', icon: <FilePlus2 size={14} strokeWidth={1.5} /> },
  { value: 'folder', label: '文件夹', icon: <FolderOpen size={14} strokeWidth={1.5} /> },
  { value: 'identifier', label: 'DOI / arXiv / 标题', icon: <Search size={14} strokeWidth={1.5} /> },
  { value: 'text', label: 'BibTeX / RIS / CSL', icon: <ClipboardPaste size={14} strokeWidth={1.5} /> },
];

export function ImportModal({ initialKind }: { initialKind: ImportKind }): ReactNode {
  const ws = useWorkspace();
  const [mode, setMode] = useState<Mode>(initialKind);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [textSummary, setTextSummary] = useState<ImportTextSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [queryType, setQueryType] = useState<'auto' | 'doi' | 'arxiv' | 'title'>('auto');
  const [candidates, setCandidates] = useState<MetadataCandidate[] | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [downloadPdf, setDownloadPdf] = useState(true);
  const [textPayload, setTextPayload] = useState('');
  const [textFormat, setTextFormat] = useState<'bibtex' | 'ris' | 'csl-json'>('bibtex');
  const startedRef = useRef(false);

  const runDialog = async (kind: 'pdf' | 'folder'): Promise<void> => {
    setBusy(true);
    try {
      const res = kind === 'pdf'
        ? await window.gather.library.importDialog()
        : await window.gather.library.importFolderDialog();
      setSummary(res);
      if (res.imported.length > 0 || res.restored > 0) ws.toast(`已导入 ${res.imported.length} 篇${res.restored > 0 ? `，恢复 ${res.restored} 篇` : ''}`);
    } catch (err) {
      ws.toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    if (mode === 'pdf' || mode === 'folder') void runDialog(mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lookup = async (): Promise<void> => {
    const q = query.trim();
    if (!q) return;
    setLookupBusy(true);
    try {
      const res = await window.gather.meta.lookup(q, { type: queryType });
      setCandidates(res.candidates);
    } catch (err) {
      ws.toast(`检索失败：${errorMessage(err)}`);
    } finally {
      setLookupBusy(false);
    }
  };

  const importCandidate = async (candidate: MetadataCandidate): Promise<void> => {
    try {
      const res = await window.gather.library.importCandidate(candidate, { downloadPdf });
      ws.toast(res.pdfDownloaded
        ? `已添加《${titleOf(res.paper)}》并下载 PDF`
        : res.pdfError
          ? `已添加《${titleOf(res.paper)}》，PDF 下载失败：${res.pdfError}`
          : `已添加《${titleOf(res.paper)}》`);
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  };

  const importText = async (): Promise<void> => {
    const payload = textPayload.trim();
    if (!payload) return;
    setBusy(true);
    try {
      const res = await window.gather.library.importText(payload, textFormat);
      setTextSummary(res);
      ws.toast(`解析 ${res.total} 条，新建 ${res.created.length} 篇，跳过重复 ${res.duplicates} 条`);
    } catch (err) {
      ws.toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="添加文献"
      onClose={ws.closeImport}
      footer={(
        <>
          <div className="left hint-text">
            支持把 PDF 直接拖进窗口导入；联网检索与下载遵循 SSRF 安全校验。
          </div>
          <button className="btn" onClick={ws.closeImport}>关闭</button>
        </>
      )}
    >
      <div style={{ marginBottom: 14 }}>
        <Segmented value={mode} options={MODE_OPTIONS} onChange={m => setMode(m)} />
      </div>

      {(mode === 'pdf' || mode === 'folder') ? (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <button className="btn primary" disabled={busy} onClick={() => void runDialog('pdf')}>
              {busy ? <Spinner /> : <FilePlus2 size={15} strokeWidth={1.5} />} 选择 PDF 文件…
            </button>
            <button className="btn" disabled={busy} onClick={() => void runDialog('folder')}>
              <FolderOpen size={15} strokeWidth={1.5} /> 选择文件夹…
            </button>
          </div>
          {summary ? (
            <div className="kv-list">
              <div className="hint-text">
                新导入 {summary.imported.length} 篇 · 已在库 {summary.already} 篇 · 从回收站恢复 {summary.restored} 篇
                {summary.errors.length > 0 ? ` · 失败 ${summary.errors.length} 个` : ''}
              </div>
              {summary.imported.slice(0, 8).map(p => (
                <div key={p.id} className="kv-item"><FilePlus2 size={13} strokeWidth={1.5} /> {p.title || p.filePath}</div>
              ))}
              {summary.errors.slice(0, 5).map((e, i) => (
                <div key={i} className="kv-item" style={{ color: 'var(--danger)' }}>{e.path}：{e.error}</div>
              ))}
            </div>
          ) : (
            <div className="hint-text">选择文件后 Gather 会读取 PDF 元数据，尝试联网补全标题、作者与摘要（可在设置中关闭）。</div>
          )}
        </div>
      ) : null}

      {mode === 'identifier' ? (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <input
              className="text-input"
              style={{ flex: 1 }}
              placeholder="输入 DOI、arXiv ID 或论文标题"
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') void lookup();
              }}
            />
            <select className="select" value={queryType} onChange={e => setQueryType(e.target.value as typeof queryType)}>
              <option value="auto">自动识别</option>
              <option value="doi">DOI</option>
              <option value="arxiv">arXiv</option>
              <option value="title">标题</option>
            </select>
            <button className="btn primary" onClick={() => void lookup()} disabled={lookupBusy}>
              {lookupBusy ? <Spinner /> : <Search size={14} strokeWidth={1.5} />} 检索
            </button>
          </div>
          <label className="kv-item" style={{ marginBottom: 10 }}>
            <input
              type="checkbox"
              checked={downloadPdf}
              onChange={e => setDownloadPdf(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            有开放获取 PDF 时自动下载
          </label>
          {candidates === null ? (
            <div className="hint-text">支持 Crossref、arXiv、Semantic Scholar、OpenAlex 多源检索，高置信结果会合并字段。</div>
          ) : candidates.length === 0 ? (
            <div className="hint-text">没有找到候选，可换关键词或标题模式重试。</div>
          ) : (
            <div>
              {candidates.map((c, i) => (
                <div key={i} style={{ borderBottom: '1px solid var(--border)', padding: '10px 0' }}>
                  <div style={{ fontSize: 13, color: 'var(--text-1)' }}>{c.item.title}</div>
                  <div className="hint-text" style={{ marginTop: 2 }}>
                    {c.item.authors.slice(0, 4).join(', ')}{c.item.authors.length > 4 ? ' 等' : ''}
                    {c.item.year ? ` · ${c.item.year}` : ''}
                    {c.item.venue ? ` · ${c.item.venue}` : ''}
                    {' · '}{c.source}{c.confidence === 'high' ? ' · 高置信' : c.confidence === 'medium' ? ' · 中置信' : ' · 低置信'}
                    {c.openAccessPdfUrl ? ' · 有 OA PDF' : ''}
                  </div>
                  <div style={{ marginTop: 6 }}>
                    <button className="btn small" onClick={() => void importCandidate(c)}>添加到文库</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}

      {mode === 'text' ? (
        <div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <select className="select" value={textFormat} onChange={e => setTextFormat(e.target.value as typeof textFormat)}>
              <option value="bibtex">BibTeX</option>
              <option value="ris">RIS</option>
              <option value="csl-json">CSL JSON</option>
            </select>
            <button
              className="btn"
              onClick={() => {
                void navigator.clipboard.readText().then(t => setTextPayload(t)).catch(() => ws.toast('读取剪贴板失败'));
              }}
            >
              <ClipboardPaste size={14} strokeWidth={1.5} /> 从剪贴板粘贴
            </button>
            <button
              className="btn"
              onClick={() => {
                void window.gather.library.importTextDialog().then(res => {
                  ws.toast(`从文件导入：新建 ${res.created.length} 篇，跳过重复 ${res.duplicates} 条`);
                  ws.closeImport();
                }).catch(err => ws.toast(errorMessage(err)));
              }}
            >
              从文件导入…
            </button>
          </div>
          <textarea
            className="textarea"
            style={{ width: '100%', minHeight: 180, fontFamily: 'var(--font-mono)', fontSize: 12 }}
            placeholder={`@article{...\n  title = {Attention Is All You Need},\n  ...`}
            value={textPayload}
            onChange={e => setTextPayload(e.target.value)}
          />
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button className="btn primary" disabled={busy || !textPayload.trim()} onClick={() => void importText()}>
              {busy ? <Spinner /> : null} 解析并导入
            </button>
          </div>
          {textSummary ? (
            <div className="hint-text" style={{ marginTop: 8 }}>
              新建 {textSummary.created.length} 篇 · 跳过重复 {textSummary.duplicates} 条 / 共解析 {textSummary.total} 条
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}
