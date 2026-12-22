import { useEffect, useRef, useState } from 'react';
import {
  Bold,
  BookOpen,
  Code2,
  Download,
  Eye,
  EyeOff,
  FileCode2,
  FileDown,
  FileText,
  Focus,
  FolderOpen,
  Heading2,
  Italic,
  Link2,
  List,
  LoaderCircle,
  Minimize2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  Quote,
  RefreshCw,
  Save,
  Search,
  SquarePen,
  Sun,
  X,
} from 'lucide-react';
import { ReadingView, type ReadingViewHandle } from './ReadingView';
import PaperView, { type PaperViewHandle } from './PaperView';
import { ANNOTATION_COLORS } from './paper-annotations';
import type { ParsedPaper } from '@gather/paper-core';
import { describeTextFormat } from '@gather/core/text-format';
import { MarkdownEditor, countText, type MarkdownEditorHandle } from '@gather/editor';
import { errorMessage } from '../../shared/errors';
import type {
  ExportFormat,
  ExternalChange,
  FileVersion,
  OpenedFile,
  RecoverySnapshot,
  SavedFile,
  Workspace,
  WorkspaceFile,
  WorkspaceRestoreResult,
  WorkspaceSearchHit,
  WorkspaceSearchResult,
} from '../../shared/files';
import type {
  OpenedPaper,
  PaperAnnotation,
  PaperDocumentInfo,
} from '../../shared/paper';

const sample = `# 把想法，慢慢写清楚。

Gather 是一个本地优先的 Markdown 写作工作台。文件留在你的设备里，AI 只在你审阅之后提出修改。

## 今天的提纲

- 先写下真正想说的话
- 用标题和段落建立节奏
- 把重要的判断留给证据

> 写作者保留最后决定权。

\`\`\`ts
const gather = "a quiet place to think";
\`\`\`

---

Phase 1：把“不丢稿”变成可验证的承诺。
`;

type TextFormat = OpenedFile['format'];

const DEFAULT_FORMAT: TextFormat = { bom: false, eol: 'lf' };

function GatherMark() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true">
      <path d="M7 11C14 10 18 13 20 16C22 13 27 10 33 11V31C27 30 23 31 20 34C17 31 13 30 7 31Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
      <path d="M20 16V34M20 11C20 6 25 3 30 4C30 9 26 13 20 11Z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
    </svg>
  );
}

interface Actions {
  open: () => Promise<void>;
  openFolder: () => Promise<void>;
  openPaper: () => Promise<void>;
  closePaper: () => void;
  save: () => Promise<void>;
  saveAs: () => Promise<void>;
  togglePreview: () => void;
  toggleReading: () => void;
  toggleFocus: () => void;
  find: () => void;
  replace: () => void;
  workspaceSearch: () => void;
  exportPdf: () => Promise<void>;
  exportHtml: () => Promise<void>;
}

type ViewMode = 'edit' | 'focus' | 'reading';
type ReadingTheme = 'paper' | 'night';

const EXPORT_LABELS: Record<ExportFormat, string> = { pdf: 'PDF', html: 'HTML' };

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function savedStatus(file: SavedFile): string {
  return `已保存 ${file.name} · ${describeTextFormat(file.format)}`;
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '未知时间';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function versionOf(file: FileVersion): FileVersion {
  return { mtimeMs: file.mtimeMs, size: file.size, digest: file.digest };
}

export default function App() {
  const [doc, setDoc] = useState(sample);
  const [path, setPath] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [livePreview, setLivePreview] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>('edit');
  const [readingStartLine, setReadingStartLine] = useState(1);
  const [readingTheme, setReadingTheme] = useState<ReadingTheme>(() => {
    try {
      return window.localStorage.getItem('gather.readingTheme') === 'night' ? 'night' : 'paper';
    } catch {
      return 'paper';
    }
  });
  const [status, setStatus] = useState('Phase 1 · 本地文件');
  const [format, setFormat] = useState<TextFormat>(DEFAULT_FORMAT);
  const [documentVersion, setDocumentVersion] = useState(0);
  const [conflict, setConflict] = useState<string | null>(null);
  const [externalChange, setExternalChange] = useState<ExternalChange | null>(null);
  const [recoveries, setRecoveries] = useState<RecoverySnapshot[]>([]);
  const [snapshotAt, setSnapshotAt] = useState<string | null>(null);
  const [exporting, setExporting] = useState<ExportFormat | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCase, setSearchCase] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchResult, setSearchResult] = useState<WorkspaceSearchResult | null>(null);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const paperRef = useRef<PaperViewHandle>(null);
  const [paper, setPaper] = useState<OpenedPaper | null>(null);
  const [paperInfo, setPaperInfo] = useState<PaperDocumentInfo | null>(null);
  const [parsedPaper, setParsedPaper] = useState<ParsedPaper | null>(null);
  const [paperAnnotations, setPaperAnnotations] = useState<PaperAnnotation[]>([]);
  const [paperPage, setPaperPage] = useState(1);
  const [paperZoom, setPaperZoom] = useState(1.25);
  const [paperOutlineOpen, setPaperOutlineOpen] = useState(true);
  const [annotationColor, setAnnotationColor] = useState<PaperAnnotation['color']>('yellow');
  const annotationsSaveTimer = useRef(0);
  const actionsRef = useRef<Actions | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const pathRef = useRef(path);
  pathRef.current = path;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const formatRef = useRef(format);
  formatRef.current = format;
  const versionRef = useRef<FileVersion | null>(null);
  const workspaceRef = useRef<Workspace | null>(workspace);
  workspaceRef.current = workspace;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const readingRef = useRef<ReadingViewHandle>(null);
  const searchRequestRef = useRef(0);
  const pendingRevealRef = useRef<{ path: string; line: number; column: number } | null>(null);
  const restorePromiseRef = useRef<Promise<WorkspaceRestoreResult> | null>(null);
  const pendingRestoreFileRef = useRef<string | null>(null);
  const recoveryIdRef = useRef<string | null>(null);
  const snapshotInFlightRef = useRef(false);
  const savingRef = useRef(false);
  const saveEpochRef = useRef(0);
  const exportInFlightRef = useRef(false);

  const title = path ? path.split(/[\\/]/).pop() ?? '未命名' : '未命名文稿';
  const counts = countText(doc);
  const searchFileCount = searchResult
    ? new Set(searchResult.matches.map(hit => hit.relativePath)).size
    : 0;

  function applySavedFile(file: SavedFile) {
    versionRef.current = versionOf(file);
    recoveryIdRef.current = null;
    saveEpochRef.current += 1;
    setFormat(file.format);
    setPath(file.path);
    setDirty(false);
    setConflict(null);
    setExternalChange(null);
    setSnapshotAt(null);
    setStatus(savedStatus(file));
  }

  async function writeRecoverySnapshot() {
    if (
      !window.gather
      || savingRef.current
      || snapshotInFlightRef.current
      || !dirtyRef.current
    ) {
      return;
    }
    const epoch = saveEpochRef.current;
    const filePath = pathRef.current;
    if (!filePath && !recoveryIdRef.current) {
      recoveryIdRef.current = `untitled-${crypto.randomUUID()}`;
    }
    snapshotInFlightRef.current = true;
    try {
      const snapshot = await window.gather.writeRecovery({
        path: filePath,
        name: filePath ? filePath.split(/[\\/]/).pop() ?? '未命名文稿' : '未命名文稿',
        content: docRef.current,
        format: formatRef.current,
        baseVersion: versionRef.current,
        recoveryId: filePath ? undefined : recoveryIdRef.current ?? undefined,
      });
      if (epoch !== saveEpochRef.current) {
        await window.gather.discardRecovery(snapshot.id).catch(() => undefined);
        return;
      }
      if (filePath !== pathRef.current) return;
      if (!filePath) recoveryIdRef.current = snapshot.id;
      setSnapshotAt(snapshot.savedAt);
    } catch (error) {
      setSnapshotAt(null);
      setStatus(`恢复快照失败：${errorMessage(error, '未知错误')}`);
    } finally {
      snapshotInFlightRef.current = false;
    }
  }

  function applyOpenedFile(file: OpenedFile) {
    versionRef.current = versionOf(file);
    recoveryIdRef.current = null;
    setDoc(file.content);
    setFormat(file.format);
    setPath(file.path);
    setDirty(false);
    setConflict(null);
    setExternalChange(null);
    setSnapshotAt(null);
    setDocumentVersion(value => value + 1);
    const note = file.format.eol === 'mixed' ? ' · 保存时会统一为 LF' : '';
    setStatus(`已打开 ${file.name} · ${describeTextFormat(file.format)}${note}`);
    void window.gather?.listRecoveries().then(setRecoveries).catch(() => undefined);
  }

  async function applyPaper(opened: OpenedPaper) {
    setPaper(opened);
    setPaperInfo(null);
    setParsedPaper(null);
    setPaperPage(1);
    setViewMode('edit');
    setStatus(`正在解析 ${opened.name}…`);
    try {
      const saved = await window.gather?.listAnnotations(opened.digest);
      setPaperAnnotations(saved ?? []);
    } catch {
      setPaperAnnotations([]);
    }
  }

  async function openPaper() {
    try {
      if (!window.gather) { setStatus('请在 Electron 桌面端打开论文'); return; }
      if (dirtyRef.current && !window.confirm('当前文稿有未保存修改。仍要打开论文吗？')) {
        return;
      }
      const opened = await window.gather.openPaper();
      if (opened) await applyPaper(opened);
    } catch (error) {
      setStatus(errorMessage(error, '打开论文失败'));
    }
  }

  function closePaper() {
    setPaper(null);
    setPaperInfo(null);
    setParsedPaper(null);
    setPaperAnnotations([]);
    setStatus('已关闭论文');
  }

  function updatePaperAnnotations(next: PaperAnnotation[]) {
    setPaperAnnotations(next);
    if (!paper) return;
    window.clearTimeout(annotationsSaveTimer.current);
    annotationsSaveTimer.current = window.setTimeout(() => {
      void window.gather?.saveAnnotations(paper.digest, next).catch(error => {
        setStatus(errorMessage(error, '标注保存失败'));
      });
    }, 600);
  }

  async function open() {
    try {
      if (!window.gather) { setStatus('请在 Electron 桌面端打开文件'); return; }
      if (dirtyRef.current && !window.confirm('当前文稿有未保存修改。仍要打开其他文件吗？')) {
        return;
      }
      const result = await window.gather.openFile();
      if (!result) return;
      if ('paper' in result && result.paper) {
        await applyPaper(result.paper);
        return;
      }
      await discardCurrentRecovery();
      applyOpenedFile(result as OpenedFile);
    } catch (error) {
      setStatus(errorMessage(error, '打开失败'));
    }
  }

  async function openFolder() {
    if (!window.gather) { setStatus('请在 Electron 桌面端打开文件夹'); return; }
    setWorkspaceBusy(true);
    try {
      const next = await window.gather.openWorkspace();
      if (!next) return;
      setWorkspace(next);
      setSidebarVisible(true);
      setSearchOpen(false);
      setSearchQuery('');
      setSearchResult(null);
      setSearching(false);
      searchRequestRef.current += 1;
      setStatus(`已打开工作区 ${next.name} · ${next.files.length} 个文稿${next.truncated ? '（列表已截断）' : ''}`);
    } catch (error) {
      setStatus(errorMessage(error, '打开文件夹失败'));
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function refreshWorkspaceSilently() {
    if (!window.gather || !workspaceRef.current) return;
    try {
      const next = await window.gather.refreshWorkspace();
      setWorkspace(next);
    } catch {
      // The active file errors already surface through the save/open paths.
    }
  }

  async function refreshWorkspace() {
    if (!window.gather || !workspaceRef.current) return;
    setWorkspaceBusy(true);
    try {
      const next = await window.gather.refreshWorkspace();
      setWorkspace(next);
      setStatus(`工作区已刷新 · ${next.files.length} 个文稿${next.truncated ? '（列表已截断）' : ''}`);
    } catch (error) {
      setStatus(errorMessage(error, '刷新工作区失败'));
    } finally {
      setWorkspaceBusy(false);
    }
  }

  async function closeWorkspace() {
    if (!window.gather) return;
    setWorkspace(null);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResult(null);
    setSearching(false);
    searchRequestRef.current += 1;
    pendingRevealRef.current = null;
    setStatus('已关闭工作区，当前文稿仍保持打开');
    await window.gather.closeWorkspace().catch(() => undefined);
  }

  function openWorkspaceSearch() {
    if (!workspaceRef.current) {
      setStatus('请先打开一个文件夹工作区。');
      return;
    }
    setSidebarVisible(true);
    setSearchOpen(true);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }, 0);
  }

  function closeWorkspaceSearch() {
    setSearchOpen(false);
    setSearchResult(null);
    setSearching(false);
    searchRequestRef.current += 1;
  }

  async function openSearchHit(hit: WorkspaceSearchHit) {
    const file = workspaceRef.current?.files.find(
      item => item.relativePath === hit.relativePath,
    );
    if (!file) {
      setStatus('这个文稿已不在工作区，请刷新后重试。');
      return;
    }
    if (file.path === pathRef.current) {
      editorRef.current?.revealLine(hit.line, hit.column);
      return;
    }
    pendingRevealRef.current = { path: file.path, line: hit.line, column: hit.column };
    const opened = await openWorkspaceFile(file);
    if (!opened) pendingRevealRef.current = null;
  }

  async function discardCurrentRecovery() {
    if (!window.gather) return;
    // Invalidate an in-flight snapshot for the document being replaced.
    saveEpochRef.current += 1;
    const currentPath = pathRef.current;
    const currentRecoveryId = recoveryIdRef.current;
    try {
      if (currentPath) {
        const items = await window.gather.listRecoveries();
        const matches = items.filter(item => item.path === currentPath);
        await Promise.all(matches.map(item => window.gather!.discardRecovery(item.id)));
        setRecoveries(list => list.filter(item => item.path !== currentPath));
      } else if (currentRecoveryId) {
        await window.gather.discardRecovery(currentRecoveryId);
        setRecoveries(list => list.filter(item => item.id !== currentRecoveryId));
      }
    } catch {
      // Recovery cleanup is best effort; it must not block opening a valid file.
    } finally {
      recoveryIdRef.current = null;
      setSnapshotAt(null);
    }
  }

  async function openWorkspaceFile(file: WorkspaceFile): Promise<boolean> {
    if (!window.gather) return false;
    if (file.path === pathRef.current) {
      editorRef.current?.focus();
      return true;
    }
    if (dirtyRef.current && !window.confirm('当前文稿有未保存修改。仍要打开工作区里的其他文件吗？')) {
      return false;
    }
    setStatus(`正在打开 ${file.relativePath}…`);
    try {
      const opened = await window.gather.openWorkspaceFile(file.relativePath);
      if ('paper' in opened && opened.paper) {
        await applyPaper(opened.paper);
        return true;
      }
      await discardCurrentRecovery();
      applyOpenedFile(opened as OpenedFile);
      return true;
    } catch (error) {
      setStatus(errorMessage(error, '打开工作区文件失败'));
      return false;
    }
  }

  async function save() {
    if (!window.gather) { setStatus('请在 Electron 桌面端保存文件'); return; }
    if (!pathRef.current || !versionRef.current) { await saveAs(); return; }
    const text = editorRef.current?.getText() ?? docRef.current;
    const version = versionRef.current;
    savingRef.current = true;
    try {
      const result = await window.gather.saveFile({
        path: pathRef.current,
        content: text,
        format: formatRef.current,
        mtimeMs: version.mtimeMs,
        size: version.size,
        digest: version.digest,
      });
      if (!result.ok) {
        setConflict(result.message);
        setExternalChange(null);
        setStatus('保存被拒绝：文件已在外部修改');
        return;
      }
      const stillCurrent = (editorRef.current?.getText() ?? docRef.current) === text;
      applySavedFile(result.file);
      setRecoveries(list => list.filter(item => item.path !== result.file.path));
      void refreshWorkspaceSilently();
      if (!stillCurrent) {
        setDirty(true);
        setStatus(`已保存 ${result.file.name} 的旧版本，仍有新修改未保存`);
      }
    } catch (error) {
      setStatus(errorMessage(error, '保存失败'));
    } finally {
      savingRef.current = false;
      if (dirtyRef.current) {
        window.setTimeout(() => { void writeRecoverySnapshot(); }, 500);
      }
    }
  }

  async function saveAs() {
    if (!window.gather) { setStatus('请在 Electron 桌面端另存文件'); return; }
    const previousPath = pathRef.current;
    const previousRecoveryId = recoveryIdRef.current;
    const text = editorRef.current?.getText() ?? docRef.current;
    savingRef.current = true;
    try {
      const result = await window.gather.saveFileAs({
        content: text,
        format: formatRef.current,
        previousPath,
        recoveryId: previousRecoveryId,
      });
      if (!result) return;
      if (!result.ok) {
        setConflict(result.message);
        setExternalChange(null);
        setStatus('另存失败：目标文件正在被其他程序修改');
        return;
      }
      const stillCurrent = (editorRef.current?.getText() ?? docRef.current) === text;
      applySavedFile(result.file);
      setRecoveries(list => list.filter(item => (
        item.path !== result.file.path
        && (previousPath ? item.path !== previousPath : item.id !== previousRecoveryId)
      )));
      void refreshWorkspaceSilently();
      if (!stillCurrent) {
        setDirty(true);
        setStatus(`已保存 ${result.file.name} 的旧版本，仍有新修改未保存`);
      }
    } catch (error) {
      setStatus(errorMessage(error, '另存失败'));
    } finally {
      savingRef.current = false;
      if (dirtyRef.current) {
        window.setTimeout(() => { void writeRecoverySnapshot(); }, 500);
      }
    }
  }

  async function reloadFromDisk() {
    if (!window.gather) return;
    if (dirtyRef.current && !window.confirm('载入磁盘版本会丢弃当前未保存修改。继续吗？')) {
      return;
    }
    try {
      const file = await window.gather.reloadActiveFile();
      await discardCurrentRecovery();
      saveEpochRef.current += 1;
      versionRef.current = versionOf(file);
      recoveryIdRef.current = null;
      setDoc(file.content);
      setFormat(file.format);
      setPath(file.path);
      setDirty(false);
      setConflict(null);
      setExternalChange(null);
      setSnapshotAt(null);
      setDocumentVersion(value => value + 1);
      setRecoveries(list => list.filter(item => item.path !== file.path));
      setStatus(`已载入磁盘版本 ${file.name} · ${describeTextFormat(file.format)}`);
    } catch (error) {
      setStatus(errorMessage(error, '重新载入失败'));
    }
  }

  async function restoreRecovery(snapshot: RecoverySnapshot) {
    if (!window.gather) return;
    try {
      const restored = await window.gather.readRecovery(snapshot.id);
      if (!restored) {
        setRecoveries(list => list.filter(item => item.id !== snapshot.id));
        setStatus('恢复快照已不存在');
        return;
      }
      if (dirtyRef.current && !window.confirm('载入恢复快照会替换当前未保存内容。继续吗？')) {
        return;
      }
      saveEpochRef.current += 1;
      versionRef.current = restored.baseVersion ? versionOf(restored.baseVersion) : null;
      recoveryIdRef.current = restored.path ? null : restored.id;
      setDoc(restored.content);
      setFormat(restored.format);
      setPath(restored.path);
      setDirty(true);
      setConflict(null);
      setExternalChange(null);
      setSnapshotAt(restored.savedAt);
      setDocumentVersion(value => value + 1);
      setRecoveries(list => list.filter(item => item.id !== restored.id));
      void window.gather.activateRecovery(restored.id).catch(() => undefined);
      setStatus(`已恢复 ${restored.name} · 尚未保存`);
    } catch (error) {
      setStatus(errorMessage(error, '恢复失败'));
    }
  }

  async function discardRecoverySnapshot(snapshot: RecoverySnapshot) {
    if (!window.gather) return;
    try {
      await window.gather.discardRecovery(snapshot.id);
      if (recoveryIdRef.current === snapshot.id) recoveryIdRef.current = null;
      if (snapshot.path && snapshot.path === pathRef.current) setSnapshotAt(null);
      setRecoveries(list => list.filter(item => item.id !== snapshot.id));
      setStatus(`已丢弃 ${snapshot.name} 的恢复快照`);
    } catch (error) {
      setStatus(errorMessage(error, '丢弃恢复快照失败'));
    }
  }

  async function exportAs(format: ExportFormat) {
    if (!window.gather) { setStatus('请在 Electron 桌面端导出文稿'); return; }
    if (exportInFlightRef.current) return;
    exportInFlightRef.current = true;
    setExporting(format);
    setStatus(`正在生成 ${EXPORT_LABELS[format]}…`);
    try {
      const result = await window.gather.exportDocument({
        format,
        markdown: editorRef.current?.getText() ?? docRef.current,
        suggestedName: title,
      });
      if (result.canceled) {
        setStatus('已取消导出');
        return;
      }
      const name = result.path?.split(/[\\/]/).pop() ?? `${title}.${format}`;
      const imageNote = result.warnings.length
        ? ` · ${result.warnings.length} 条图片提示（${result.warnings[0]}）`
        : '';
      setStatus(`已导出 ${name} · ${formatBytes(result.bytes ?? 0)}${imageNote}`);
    } catch (error) {
      setStatus(errorMessage(error, `导出 ${EXPORT_LABELS[format]} 失败`));
    } finally {
      exportInFlightRef.current = false;
      setExporting(null);
    }
  }

  function openLink(href: string) {
    if (!window.gather) {
      setStatus('桌面端才能打开外部链接');
      return;
    }
    void window.gather.openExternalLink(href).then(() => {
      setStatus('已在系统浏览器中打开链接');
    }).catch(error => {
      setStatus(errorMessage(error, '链接被拒绝'));
    });
  }

  function resolvePreviewImageSrc(src: string): Promise<string | null> {
    return window.gather?.resolveDocumentImage(src) ?? Promise.resolve(null);
  }

  function togglePreview() {
    setLivePreview(value => !value);
  }

  function exitViewMode() {
    const readingLine = viewMode === 'reading'
      ? readingRef.current?.getActiveSourceLine() ?? null
      : null;
    setViewMode('edit');
    window.requestAnimationFrame(() => {
      editorRef.current?.refreshLayout();
      if (readingLine) editorRef.current?.revealLine(readingLine, 1);
    });
  }

  function enterReading() {
    setSearchOpen(false);
    editorRef.current?.closeSearch();
    setReadingStartLine(editorRef.current?.getCursorLine() ?? 1);
    (document.activeElement as HTMLElement | null)?.blur();
    setViewMode('reading');
  }

  function enterFocus() {
    setViewMode('focus');
    window.requestAnimationFrame(() => editorRef.current?.focus());
  }

  function toggleReading() {
    if (viewMode === 'reading') exitViewMode();
    else enterReading();
  }

  function toggleFocus() {
    if (viewMode === 'focus') exitViewMode();
    else enterFocus();
  }

  function toggleReadingTheme() {
    setReadingTheme(current => {
      const next: ReadingTheme = current === 'night' ? 'paper' : 'night';
      try {
        window.localStorage.setItem('gather.readingTheme', next);
      } catch {
        // Preference persistence is best effort.
      }
      return next;
    });
  }

  function find() {
    if (viewMode === 'reading') readingRef.current?.openSearch();
    else editorRef.current?.openSearch();
  }

  function replace() {
    editorRef.current?.openReplace();
  }

  actionsRef.current = {
    open,
    openFolder,
    openPaper,
    closePaper,
    save,
    saveAs,
    togglePreview,
    toggleReading,
    toggleFocus,
    find,
    replace,
    workspaceSearch: openWorkspaceSearch,
    exportPdf: () => exportAs('pdf'),
    exportHtml: () => exportAs('html'),
  };

  useEffect(() => {
    if (!window.gather) return;
    let cancelled = false;
    window.gather.listRecoveries().then(items => {
      if (!cancelled) setRecoveries(items);
    }).catch(error => {
      if (!cancelled) setStatus(errorMessage(error, '读取恢复快照失败'));
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    return window.gather?.onExternalChange(change => {
      if (change.path !== pathRef.current) return;
      if (
        change.type === 'changed'
        && versionRef.current
        && change.version.digest === versionRef.current.digest
      ) {
        return;
      }
      setExternalChange(change);
      setStatus(change.type === 'removed' ? '磁盘文件已被移动或删除' : '磁盘文件已在外部修改');
    });
  }, []);

  useEffect(() => {
    if (!dirty) return;
    const timer = window.setTimeout(() => { void writeRecoverySnapshot(); }, 2200);
    return () => window.clearTimeout(timer);
    // writeRecoverySnapshot reads refs; doc/path/format changes are the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, dirty, path, format]);

  useEffect(() => {
    const timer = window.setInterval(() => { void writeRecoverySnapshot(); }, 15000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return window.gather?.onMenuAction(action => {
      const actions = actionsRef.current;
      if (!actions) return;
      if (action === 'open') void actions.open();
      if (action === 'openFolder') void actions.openFolder();
      if (action === 'openPaper') void actions.openPaper();
      if (action === 'save') void actions.save();
      if (action === 'saveAs') void actions.saveAs();
      if (action === 'togglePreview') actions.togglePreview();
      if (action === 'readingMode') actions.toggleReading();
      if (action === 'focusMode') actions.toggleFocus();
      if (action === 'find') actions.find();
      if (action === 'replace') actions.replace();
      if (action === 'workspaceSearch') actions.workspaceSearch();
      if (action === 'exportPdf') void actions.exportPdf();
      if (action === 'exportHtml') void actions.exportHtml();
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey;
      if (!mod) return;
      if (event.key.toLowerCase() === 's') {
        event.preventDefault();
        void (event.shiftKey ? actionsRef.current?.saveAs() : actionsRef.current?.save());
      }
      if (event.key.toLowerCase() === 'o') {
        event.preventDefault();
        if (event.shiftKey) void actionsRef.current?.openFolder();
        else void actionsRef.current?.open();
      }
      if (event.key.toLowerCase() === 'f' && event.shiftKey) {
        event.preventDefault();
        actionsRef.current?.workspaceSearch();
      }
      if (event.key.toLowerCase() === 'p' && event.altKey) {
        event.preventDefault();
        void actionsRef.current?.openPaper();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (viewMode === 'edit') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (viewMode === 'focus' && document.querySelector('.cm-search')) return;
      event.preventDefault();
      exitViewMode();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // exitViewMode is stable enough for this mode-scoped listener.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode]);

  useEffect(() => {
    document.title = `${dirty ? '• ' : ''}${title} · Gather`;
  }, [dirty, title]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty]);

  useEffect(() => {
    const api = window.gather;
    if (!api) return;
    let cancelled = false;
    if (!restorePromiseRef.current) {
      restorePromiseRef.current = api.restoreWorkspace().catch(error => ({
        status: 'unavailable' as const,
        message: errorMessage(error, '无法恢复上次工作区'),
      }));
    }
    void restorePromiseRef.current.then(result => {
      if (cancelled) return;
      if (result.status === 'restored') {
        if (workspaceRef.current || pathRef.current) return;
        setWorkspace(result.workspace);
        setSidebarVisible(true);
        if (result.relativePath) {
          pendingRestoreFileRef.current = result.relativePath;
          setStatus(`已恢复上次工作区 ${result.workspace.name}，正在打开上次文稿…`);
        } else if (result.fileMissing) {
          setStatus(`已恢复工作区 ${result.workspace.name} · 上次文稿已不在文件夹`);
        } else {
          setStatus(`已恢复上次工作区 ${result.workspace.name} · ${result.workspace.files.length} 个文稿`);
        }
      } else if (result.status === 'unavailable') {
        setStatus(result.message);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const relativePath = pendingRestoreFileRef.current;
    if (!relativePath || !workspace) return;
    pendingRestoreFileRef.current = null;
    const file = workspace.files.find(item => item.relativePath === relativePath);
    if (!file) {
      setStatus('上次文稿已不在工作区，已恢复到文稿列表。');
      return;
    }
    void openWorkspaceFile(file).then(opened => {
      if (opened) setStatus(`已恢复上次工作区与文稿 ${file.name}`);
    });
    // openWorkspaceFile reads the current refs and is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace]);

  useEffect(() => {
    if (!searchOpen || !workspace || !searchQuery.trim()) {
      setSearching(false);
      setSearchResult(null);
      return;
    }
    const request = ++searchRequestRef.current;
    setSearching(true);
    setSearchResult(null);
    const timer = window.setTimeout(() => {
      const api = window.gather;
      if (!api) return;
      void api.searchWorkspace({
        query: searchQuery,
        caseSensitive: searchCase,
        regex: searchRegex,
      })
        .then(result => {
          if (request === searchRequestRef.current) setSearchResult(result);
        })
        .catch(error => {
          if (request !== searchRequestRef.current) return;
          setSearchResult({
            matches: [],
            filesScanned: 0,
            filesSkipped: 0,
            truncated: false,
            timedOut: false,
            durationMs: 0,
            error: errorMessage(error, '工作区搜索失败'),
          });
        })
        .finally(() => {
          if (request === searchRequestRef.current) setSearching(false);
        });
    }, 280);
    return () => {
      window.clearTimeout(timer);
      searchRequestRef.current += 1;
    };
  }, [searchOpen, workspace, searchQuery, searchCase, searchRegex]);

  useEffect(() => {
    const pending = pendingRevealRef.current;
    if (!pending || pathRef.current !== pending.path) return;
    pendingRevealRef.current = null;
    const frame = window.requestAnimationFrame(() => {
      if (pathRef.current === pending.path) {
        editorRef.current?.revealLine(pending.line, pending.column);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [documentVersion, path]);

  function updateDoc(value: string) {
    setDoc(value);
    setDirty(true);
    setStatus('未保存');
  }

  return (
    <div className={`app-frame${viewMode === 'focus' ? ' is-focus' : ''}${viewMode === 'reading' ? ' is-reading' : ''}`}>
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark"><GatherMark /></span>
          <div><strong>Gather</strong><small>LOCAL-FIRST WRITING WORKSPACE</small></div>
        </div>
        <div className="file-identity">
          <FileText size={14} />
          <span>{title}</span>
          {dirty && <i aria-label="未保存">未保存</i>}
        </div>
        <div className="header-actions">
          <button className="quiet-button" onClick={() => void open()} title="打开 (Ctrl/Cmd+O)"><FileDown size={16} />打开</button>
          <button className="quiet-button icon-only" onClick={() => void openPaper()} title="打开 PDF 论文 (Ctrl/Cmd+Alt+P)" aria-label="打开 PDF 论文">
            <BookOpen size={16} />
          </button>
          <button className="quiet-button icon-only" onClick={() => void openFolder()} title="打开文件夹 (Ctrl/Cmd+Shift+O)" aria-label="打开文件夹" disabled={workspaceBusy}>
            {workspaceBusy ? <LoaderCircle className="spin" size={16} /> : <FolderOpen size={16} />}
          </button>
          {workspace && (
            <button
              className="quiet-button icon-only"
              onClick={() => setSidebarVisible(value => !value)}
              title={sidebarVisible ? '收起工作区侧栏' : '展开工作区侧栏'}
              aria-label={sidebarVisible ? '收起工作区侧栏' : '展开工作区侧栏'}
            >
              {sidebarVisible ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
            </button>
          )}
          <button className="quiet-button" onClick={() => void save()} title="保存 (Ctrl/Cmd+S)"><Save size={16} />保存</button>
          <button className="quiet-button" onClick={togglePreview} title="切换实时预览 (Ctrl/Cmd+Shift+P)">
            {livePreview ? <EyeOff size={16} /> : <Eye size={16} />}{livePreview ? '源码' : '预览'}
          </button>
          <button
            className="quiet-button icon-only"
            onClick={toggleReading}
            title="阅读模式 (Ctrl/Cmd+Shift+R)"
            aria-label="阅读模式"
            aria-pressed={viewMode === 'reading'}
          >
            <BookOpen size={16} />
          </button>
          <button
            className="quiet-button icon-only"
            onClick={toggleFocus}
            title="专注模式 (Ctrl/Cmd+Shift+Enter)"
            aria-label="专注模式"
            aria-pressed={viewMode === 'focus'}
          >
            <Focus size={16} />
          </button>
        </div>
      </header>

      <div className="editor-toolbar" role="toolbar" aria-label="Markdown 格式工具">
        <button onClick={() => editorRef.current?.wrap('**')} title="粗体" aria-label="粗体"><Bold size={15} /></button>
        <button onClick={() => editorRef.current?.wrap('*')} title="斜体" aria-label="斜体"><Italic size={15} /></button>
        <button onClick={() => editorRef.current?.prefix('## ')} title="二级标题" aria-label="二级标题"><Heading2 size={15} /></button>
        <span className="toolbar-rule" />
        <button onClick={() => editorRef.current?.prefix('> ')} title="引用" aria-label="引用"><Quote size={15} /></button>
        <button onClick={() => editorRef.current?.prefix('- ')} title="列表" aria-label="列表"><List size={15} /></button>
        <button onClick={() => editorRef.current?.wrap('`')} title="行内代码" aria-label="行内代码"><Code2 size={15} /></button>
        <button onClick={() => editorRef.current?.wrap('[', '](https://)')} title="链接" aria-label="链接"><Link2 size={15} /></button>
        <button onClick={() => editorRef.current?.openSearch()} title="查找与替换 (Ctrl/Cmd+F)" aria-label="查找与替换"><Search size={15} /></button>
        <span className="toolbar-rule" />
        <button onClick={() => editorRef.current?.insert('\n```\n\n```\n')} title="代码块" aria-label="代码块"><SquarePen size={15} /></button>
        <span className="toolbar-rule" />
        <button onClick={() => void saveAs()} title="另存为" aria-label="另存为"><Download size={15} /></button>
        <span className="toolbar-rule" />
        <button
          onClick={() => void exportAs('pdf')}
          title="导出 PDF (Ctrl/Cmd+Shift+E)"
          aria-label="导出 PDF"
          disabled={exporting !== null}
        >
          {exporting === 'pdf' ? <LoaderCircle className="spin" size={15} /> : <Printer size={15} />}
        </button>
        <button
          onClick={() => void exportAs('html')}
          title="导出 HTML"
          aria-label="导出 HTML"
          disabled={exporting !== null}
        >
          {exporting === 'html' ? <LoaderCircle className="spin" size={15} /> : <FileCode2 size={15} />}
        </button>
        <div className="toolbar-note">Markdown · UTF-8 · PDF/HTML 导出</div>
      </div>

      {recoveries.length > 0 && (
        <section className="recovery-banner" aria-label="未保存的恢复快照">
          <div className="recovery-heading">
            <strong>发现 {recoveries.length} 个未保存的恢复快照</strong>
            <span>来自上次异常退出或关闭前；恢复后仍需主动保存。</span>
          </div>
          <ul className="recovery-list">
            {recoveries.map(snapshot => (
              <li className="recovery-item" key={snapshot.id}>
                <div className="recovery-meta">
                  <strong>{snapshot.name}</strong>
                  <small title={snapshot.path ?? '未命名文稿'}>
                    {formatTime(snapshot.savedAt)} · {describeTextFormat(snapshot.format)} · {snapshot.path ?? '未命名文稿'}
                  </small>
                </div>
                <div className="recovery-actions">
                  <button onClick={() => void restoreRecovery(snapshot)}>恢复</button>
                  <button onClick={() => void discardRecoverySnapshot(snapshot)}>丢弃</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {conflict && (
        <div className="conflict-banner" role="alert">
          <span><strong>未覆盖原文件。</strong> {conflict}</span>
          <div className="conflict-actions">
            <button onClick={() => void reloadFromDisk()}>载入磁盘版本</button>
            <button onClick={() => void saveAs()}>另存为…</button>
            <button className="conflict-dismiss" onClick={() => setConflict(null)} title="关闭提示" aria-label="关闭提示">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {externalChange && !conflict && (
        <div className="external-banner" role="alert">
          <span>
            <strong>{externalChange.type === 'removed' ? '磁盘文件已被移动或删除。' : '磁盘文件已在外部修改。'}</strong>
            {' '}
            {externalChange.type === 'removed'
              ? '当前编辑内容仍保留在编辑器中，请另存为。'
              : '当前编辑内容尚未覆盖磁盘，可载入磁盘版本或另存为。'}
          </span>
          <div className="conflict-actions">
            {externalChange.type === 'changed' && (
              <button onClick={() => void reloadFromDisk()}>载入磁盘版本</button>
            )}
            <button onClick={() => void saveAs()}>另存为…</button>
            <button className="conflict-dismiss" onClick={() => setExternalChange(null)} title="稍后处理" aria-label="稍后处理">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <div className="workspace-shell">
        {workspace && sidebarVisible && (
          <aside className="workspace-sidebar" aria-label="工作区文稿">
            <div className="workspace-heading">
              <span className="workspace-title">
                <FolderOpen size={15} />
                <strong title={workspace.root}>{workspace.name}</strong>
              </span>
              <div className="workspace-heading-actions">
                <button
                  className={searchOpen ? 'active' : undefined}
                  onClick={() => (searchOpen ? closeWorkspaceSearch() : openWorkspaceSearch())}
                  title={searchOpen ? '返回文稿列表' : '在工作区中查找 (Ctrl/Cmd+Shift+F)'}
                  aria-label={searchOpen ? '关闭工作区搜索' : '在工作区中查找'}
                  aria-pressed={searchOpen}
                >
                  <Search size={13} />
                </button>
                <button onClick={() => void refreshWorkspace()} title="刷新工作区" aria-label="刷新工作区" disabled={workspaceBusy}>
                  <RefreshCw size={13} className={workspaceBusy ? 'spin' : undefined} />
                </button>
                <button onClick={() => void closeWorkspace()} title="关闭工作区（当前文稿保留）" aria-label="关闭工作区">
                  <X size={14} />
                </button>
              </div>
            </div>
            {searchOpen ? (
              <div className="workspace-search" role="search">
                <div className="workspace-search-field">
                  <Search size={13} aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    value={searchQuery}
                    onChange={event => setSearchQuery(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        event.preventDefault();
                        closeWorkspaceSearch();
                      }
                    }}
                    placeholder="在文件中查找…"
                    aria-label="在工作区中查找"
                    spellCheck={false}
                  />
                  {searching && <LoaderCircle className="spin" size={13} />}
                  {!searching && searchQuery && (
                    <button
                      type="button"
                      className="workspace-search-clear"
                      onClick={() => setSearchQuery('')}
                      title="清除关键词"
                      aria-label="清除搜索关键词"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <div className="workspace-search-options">
                  <button
                    type="button"
                    className={searchCase ? 'active' : undefined}
                    onClick={() => setSearchCase(value => !value)}
                    aria-pressed={searchCase}
                    aria-label="区分大小写"
                    title="区分大小写"
                  >
                    Aa
                  </button>
                  <button
                    type="button"
                    className={searchRegex ? 'active' : undefined}
                    onClick={() => setSearchRegex(value => !value)}
                    aria-pressed={searchRegex}
                    aria-label="使用正则表达式"
                    title="使用正则表达式"
                  >
                    .*
                  </button>
                  <span className="workspace-search-summary" aria-live="polite">
                    {!searchQuery.trim()
                      ? '工作区搜索'
                      : searching
                        ? '搜索中…'
                        : searchResult?.error
                          ? '搜索失败'
                          : searchResult
                            ? `${searchResult.matches.length} 处 · ${searchFileCount} 个文稿${searchResult.truncated ? ' · 已截断' : ''}${searchResult.filesSkipped ? ` · 跳过 ${searchResult.filesSkipped}` : ''}`
                            : ''}
                  </span>
                </div>
                <div className="workspace-search-results">
                  {!searchQuery.trim() && (
                    <p className="workspace-search-hint">
                      输入关键词，在当前工作区的 Markdown 文稿里查找。支持区分大小写与正则；点击结果跳到对应行。
                    </p>
                  )}
                  {searchResult?.error && (
                    <p className="workspace-search-error">{searchResult.error}</p>
                  )}
                  {searchResult && !searchResult.error && searchResult.matches.length === 0 && (
                    <p className="workspace-search-hint">没有找到匹配。</p>
                  )}
                  {searchResult?.matches.map((hit, index) => {
                    const before = hit.preview.slice(0, hit.previewMatchStart);
                    const matched = hit.preview.slice(
                      hit.previewMatchStart,
                      hit.previewMatchStart + hit.matchLength,
                    );
                    const after = hit.preview.slice(hit.previewMatchStart + hit.matchLength);
                    return (
                      <button
                        type="button"
                        key={`${hit.relativePath}:${hit.line}:${hit.column}:${index}`}
                        className="workspace-search-hit"
                        onClick={() => void openSearchHit(hit)}
                        title={`${hit.relativePath}:${hit.line}:${hit.column}`}
                      >
                        <span className="workspace-hit-file">
                          <strong>{hit.name}</strong>
                          <small>{hit.line}:{hit.column}</small>
                        </span>
                        <span className="workspace-hit-preview">
                          {before}<mark>{matched || hit.matchText}</mark>{after}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <>
                <div className="workspace-meta">
                  {workspace.files.length} 个文稿
                  {workspace.truncated ? ' · 列表已截断' : ''}
                </div>
                <div className="workspace-list">
                  {workspace.files.length === 0 && (
                    <p className="workspace-empty">这个文件夹里还没有 Markdown 文稿。</p>
                  )}
                  {workspace.files.map(file => {
                    const active = file.path === path;
                    return (
                      <button
                        key={file.path}
                        className={`workspace-file${active ? ' active' : ''}`}
                        onClick={() => void openWorkspaceFile(file)}
                        title={file.relativePath}
                      >
                        {file.kind === 'paper' ? <BookOpen size={14} /> : <FileText size={14} />}
                        <span className="workspace-file-copy">
                          <strong>{file.name}</strong>
                          {file.relativePath !== file.name && <small>{file.relativePath}</small>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
            <div className="workspace-root" title={workspace.root}>{workspace.root}</div>
          </aside>
        )}
        <main className="editor-surface">
          {paper ? (
            <section className="paper-shell" aria-label="PDF 论文阅读">
              <header className="paper-toolbar">
                <div className="paper-identity">
                  <BookOpen size={15} />
                  <strong title={paper.path}>{paper.name.replace(/\.pdf$/i, '')}</strong>
                  {paperInfo && <span>{paperInfo.numPages} 页</span>}
                </div>
                <div className="paper-toolbar-actions">
                  <button
                    type="button"
                    className={paperOutlineOpen ? 'quiet-button active' : 'quiet-button'}
                    onClick={() => setPaperOutlineOpen(value => !value)}
                    title="显示/隐藏大纲与标注面板"
                    aria-pressed={paperOutlineOpen}
                  >
                    <List size={15} />
                    大纲
                  </button>
                  <span className="paper-zoom">
                    <button type="button" onClick={() => paperRef.current?.setZoomLevel((paperRef.current?.getProgress().zoom ?? 1.25) - 0.25)} title="缩小" aria-label="缩小">−</button>
                    <span>{Math.round(paperZoom * 100)}%</span>
                    <button type="button" onClick={() => paperRef.current?.setZoomLevel((paperRef.current?.getProgress().zoom ?? 1.25) + 0.25)} title="放大" aria-label="放大">+</button>
                  </span>
                  <span className="paper-page-indicator">{paperPage} / {paperInfo?.numPages ?? '…'}</span>
                  {(['yellow', 'green', 'blue', 'pink'] as const).map(color => (
                    <button
                      key={color}
                      type="button"
                      className={`paper-color-dot${annotationColor === color ? ' active' : ''}`}
                      style={{ background: ANNOTATION_COLORS[color] }}
                      title={`标注颜色：${color}`}
                      aria-label={`标注颜色 ${color}`}
                      onClick={() => setAnnotationColor(color)}
                    />
                  ))}
                  <button type="button" className="quiet-button" onClick={closePaper} title="关闭论文，回到编辑器">
                    <X size={14} />
                    关闭
                  </button>
                </div>
              </header>
              <div className="paper-body">
                {paperOutlineOpen && (
                  <aside className="paper-sidebar" aria-label="论文大纲与标注">
                    {(paperInfo?.meta.title || (paperInfo?.meta.authors.length ?? 0) > 0) && (
                      <div className="paper-sidebar-section paper-meta">
                        {paperInfo?.meta.title && <strong className="paper-meta-title">{paperInfo.meta.title}</strong>}
                        {(paperInfo?.meta.authors.length ?? 0) > 0 && (
                          <span className="paper-meta-authors">{paperInfo!.meta.authors.join(', ')}</span>
                        )}
                      </div>
                    )}
                    <div className="paper-sidebar-section">
                      <strong>大纲</strong>
                      <div className="paper-outline">
                        {(parsedPaper?.outline.length ?? paperInfo?.outline.length ?? 0) === 0 && (
                          <p className="paper-outline-empty">
                            {parsedPaper ? '未能从这份 PDF 识别出章节结构。' : '正在解析章节结构…'}
                          </p>
                        )}
                        {(parsedPaper?.outline.length ? parsedPaper.outline : (paperInfo?.outline ?? [])).map((entry, index) => (
                          <button
                            key={`${entry.page}:${index}`}
                            type="button"
                            className="paper-outline-entry"
                            style={{ paddingLeft: `${8 + Math.min(entry.level, 5) * 12}px` }}
                            onClick={() => paperRef.current?.goToPage(entry.page + 1)}
                            title={entry.title}
                          >
                            {entry.title}
                          </button>
                        ))}
                      </div>
                    </div>
                    {(parsedPaper?.references.length ?? 0) > 0 && (
                      <div className="paper-sidebar-section">
                        <strong>参考文献 ({parsedPaper!.references.length})</strong>
                        <div className="paper-reference-list">
                          {parsedPaper!.references.map(reference => (
                            <button
                              key={reference.index}
                              type="button"
                              className="paper-reference-entry"
                              title={reference.raw}
                            >
                              <small>[{reference.index}]</small>
                              <span>{reference.raw.replace(/^\[?\d+[\].)]\s*/, '')}</span>
                              {reference.doi && <i>DOI</i>}
                              {reference.arxiv && <i>arXiv</i>}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    <div className="paper-sidebar-section">
                      <strong>标注 ({paperAnnotations.length})</strong>
                      <div className="paper-annotation-list">
                        {paperAnnotations.length === 0 && (
                          <p className="paper-outline-empty">选中正文即可高亮标注。</p>
                        )}
                        {paperAnnotations.map(annotation => (
                          <button
                            key={annotation.id}
                            type="button"
                            className="paper-annotation-item"
                            onClick={() => paperRef.current?.goToPage(annotation.page + 1)}
                            title={annotation.text}
                          >
                            <i style={{ background: ANNOTATION_COLORS[annotation.color] }} />
                            <span>{annotation.text.slice(0, 80)}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  </aside>
                )}
                <div className="paper-stage">
                  <PaperView
                    ref={paperRef}
                    bytes={paper.bytes}
                    digest={paper.digest}
                    annotations={paperAnnotations}
                    onAnnotationsChange={updatePaperAnnotations}
                    onDocumentInfo={info => {
                      setPaperInfo(info);
                      setStatus(`已打开 ${paper.name} · ${info.numPages} 页`);
                    }}
                    onError={message => setStatus(message)}
                    onParsed={parsed => {
                      setParsedPaper(parsed);
                      setStatus(`已解析 ${paper.name} · ${parsed.outline.length} 个章节 · ${parsed.references.length} 条参考文献`);
                    }}
                    onProgress={page => setPaperPage(page)}
                    onZoomChange={setPaperZoom}
                    activeColor={annotationColor}
                  />
                </div>
              </div>
            </section>
          ) : (
            <MarkdownEditor
              ref={editorRef}
              value={doc}
              onChange={updateDoc}
              livePreview={livePreview}
              documentVersion={documentVersion}
              previewContext={path ?? 'untitled'}
              onOpenLink={openLink}
              resolveImage={resolvePreviewImageSrc}
              editable={viewMode !== 'reading'}
              placeholder="从一句话开始。"
            />
          )}
        </main>
      </div>

      <footer className="app-footer">
        <span className={dirty ? 'state-dot unsaved' : 'state-dot'} />
        <span>{status}</span>
        <span className="footer-spacer" />
        {snapshotAt && <span title={`恢复快照 ${formatTime(snapshotAt)}`}>快照 {formatTime(snapshotAt)}</span>}
        <span>{counts.words} 字</span>
        <span>{counts.lines} 行</span>
        <span>{describeTextFormat(format)}</span>
        <span className="phase-tag">PHASE 1</span>
      </footer>

      {viewMode === 'reading' && (
        <section className="reading-shell" data-reading-theme={readingTheme} aria-label="阅读模式">
          <header className="reading-bar">
            <div className="reading-identity">
              <BookOpen size={15} />
              <strong>{title}</strong>
              {dirty && <i>未保存</i>}
              <span>{counts.words} 字 · {counts.lines} 行</span>
            </div>
            <div className="reading-actions">
              <button type="button" className="reading-icon" onClick={() => readingRef.current?.openSearch()} title="在阅读中查找 (Ctrl/Cmd+F)" aria-label="在阅读中查找">
                <Search size={14} />
              </button>
              <button type="button" className="reading-icon" onClick={() => readingRef.current?.toggleToc()} title="文内目录" aria-label="文内目录">
                <List size={14} />
              </button>
              <button type="button" onClick={toggleReadingTheme} title={readingTheme === 'night' ? '切换为纸色阅读' : '切换为夜读'}>
                {readingTheme === 'night' ? <Sun size={14} /> : <Moon size={14} />}
                {readingTheme === 'night' ? '纸读' : '夜读'}
              </button>
              <button type="button" className="reading-icon" onClick={() => void exportAs('pdf')} disabled={exporting !== null} title="导出 PDF" aria-label="导出 PDF">
                <Printer size={14} />
              </button>
              <button type="button" className="reading-icon" onClick={() => void exportAs('html')} disabled={exporting !== null} title="导出 HTML" aria-label="导出 HTML">
                <FileCode2 size={14} />
              </button>
              <button type="button" onClick={exitViewMode} title="返回编辑 (Esc)">
                <Minimize2 size={14} />
                返回编辑
                <kbd>Esc</kbd>
              </button>
            </div>
          </header>
          <ReadingView
            ref={readingRef}
            markdown={doc}
            resolveImage={resolvePreviewImageSrc}
            onOpenLink={openLink}
            initialLine={readingStartLine}
          />
        </section>
      )}

      {viewMode === 'focus' && (
        <button type="button" className="focus-exit" onClick={exitViewMode} title="退出专注模式 (Esc)">
          <Minimize2 size={14} />
          退出专注
          <kbd>Esc</kbd>
        </button>
      )}
    </div>
  );
}
