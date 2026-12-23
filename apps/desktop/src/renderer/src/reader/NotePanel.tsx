import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Eye, Pencil } from 'lucide-react';
import { MarkdownEditor, type MarkdownEditorHandle } from '@gather/editor';
import { renderMarkdown } from '@gather/core';
import { Segmented, useDebouncedCallback } from '../components/primitives';
import { conflictCurrent, errorMessage, isVersionConflict } from '../lib/errors';
import { parseGatherDeepLink } from '../../../shared/deep-link';
import { safeExternalUrl } from '../../../shared/external-links';
import { formatTime } from '../lib/format';
import { useWorkspace } from '../store/workspace';

export function NotePanel({ paperId, onJumpPaper }: {
  paperId: string;
  onJumpPaper(paperId: string, pageIndex: number | null, annotationId: string | null): void;
}): ReactNode {
  const ws = useWorkspace();
  const [content, setContent] = useState('');
  const [noteVersion, setNoteVersion] = useState<number | undefined>(undefined);
  const [docKey, setDocKey] = useState(0);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [status, setStatus] = useState<'idle' | 'dirty' | 'saving' | 'saved'>('idle');
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [conflict, setConflict] = useState<{ latest: string; latestVersion?: number } | null>(null);
  const [externalDirty, setExternalDirty] = useState(false);
  const [externalInfo, setExternalInfo] = useState<{ version: number } | null>(null);
  const editorRef = useRef<MarkdownEditorHandle>(null);
  const dirtyRef = useRef(false);
  const contentRef = useRef('');
  const versionRef = useRef<number | undefined>(undefined);
  contentRef.current = content;
  versionRef.current = noteVersion;

  const load = useCallback(async () => {
    try {
      const note = await window.gather.notes.read(paperId);
      setContent(note.content);
      setNoteVersion(note.noteVersion);
      setDocKey(k => k + 1);
      setStatus('idle');
      setConflict(null);
      dirtyRef.current = false;
    } catch (err) {
      ws.toast(errorMessage(err));
    }
  }, [paperId, ws]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useDebouncedCallback(async (next: string, version: number | undefined) => {
    setStatus('saving');
    try {
      const res = await window.gather.notes.write(paperId, next, version);
      setNoteVersion(res.noteVersion);
      setStatus('saved');
      setSavedAt(new Date());
      dirtyRef.current = false;
      setConflict(null);
    } catch (err) {
      if (isVersionConflict(err)) {
        const cur = conflictCurrent(err);
        setConflict({ latest: typeof cur?.content === 'string' ? cur.content : '', latestVersion: cur?.noteVersion });
        setStatus('dirty');
      } else {
        ws.toast(`笔记保存失败：${errorMessage(err)}`);
        setStatus('dirty');
      }
    }
  }, 800);

  const onChange = useCallback((value: string) => {
    setContent(value);
    dirtyRef.current = true;
    setStatus('dirty');
    void save(value, versionRef.current);
  }, [save]);

  useEffect(() => {
    const off = window.gather.notes.onExternalChange(ev => {
      if (ev.paperId !== paperId) return;
      if (ev.noteVersion === versionRef.current) return;
      if (!dirtyRef.current) {
        void (async () => {
          try {
            const note = await window.gather.notes.read(paperId);
            setContent(note.content);
            setNoteVersion(note.noteVersion);
            setDocKey(k => k + 1);
            setStatus('saved');
            setSavedAt(new Date());
          } catch { /* ignore */ }
        })();
      } else {
        setExternalDirty(true);
        setExternalInfo({ version: ev.noteVersion });
      }
    });
    return off;
  }, [paperId]);

  const openLink = useCallback((href: string) => {
    const deep = parseGatherDeepLink(href);
    if (deep) {
      onJumpPaper(deep.paperId, deep.pageIndex, deep.annotationId);
      return;
    }
    const safe = safeExternalUrl(href);
    if (safe) void window.gather.shell.openExternal(safe);
  }, [onJumpPaper]);

  const previewHtml = mode === 'preview' ? renderMarkdown(content) : '';

  return (
    <div className="note-panel-body">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 8px', flex: 'none' }}>
        <Segmented
          value={mode}
          options={[
            { value: 'edit', label: '编辑', icon: <Pencil size={13} strokeWidth={1.5} /> },
            { value: 'preview', label: '预览', icon: <Eye size={13} strokeWidth={1.5} /> },
          ]}
          onChange={setMode}
        />
        <button
          className="icon-btn"
          title="导出 Markdown"
          onClick={() => {
            void window.gather.notes.exportMarkdown(paperId, contentRef.current);
          }}
        >
          <Download size={15} strokeWidth={1.5} />
        </button>
      </div>

      {conflict ? (
        <div className="banner warn" style={{ flex: 'none', flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
          <span>笔记已在其他窗口或外部编辑器中修改，为避免覆盖暂未保存。</span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn small"
              onClick={() => {
                setContent(conflict.latest);
                if (conflict.latestVersion !== undefined) setNoteVersion(conflict.latestVersion);
                setDocKey(k => k + 1);
                setConflict(null);
                dirtyRef.current = false;
                setStatus('idle');
              }}
            >
              加载最新版本
            </button>
            <button
              className="btn small danger"
              onClick={() => {
                void (async () => {
                  try {
                    const res = await window.gather.notes.write(paperId, contentRef.current, conflict.latestVersion);
                    setNoteVersion(res.noteVersion);
                    setConflict(null);
                    setStatus('saved');
                    setSavedAt(new Date());
                    dirtyRef.current = false;
                  } catch (err) {
                    ws.toast(errorMessage(err));
                  }
                })();
              }}
            >
              保留我的版本
            </button>
          </div>
        </div>
      ) : null}

      {externalDirty && externalInfo ? (
        <div className="banner" style={{ flex: 'none' }}>
          <span className="grow">笔记在外部被修改，本地还有未保存改动。</span>
          <button
            className="link"
            onClick={() => {
              void (async () => {
                try {
                  const note = await window.gather.notes.read(paperId);
                  if (note.noteVersion === externalInfo.version) {
                    setExternalDirty(false);
                    setExternalInfo(null);
                    ws.toast('外部版本未再变化，可保存你的改动或先加载最新。');
                  } else {
                    ws.toast('外部又有新改动，请尽快处理。');
                  }
                } catch { /* ignore */ }
              })();
            }}
          >
            检查外部版本
          </button>
          <button
            className="link"
            onClick={() => {
              setExternalDirty(false);
              setExternalInfo(null);
              void load();
            }}
          >
            放弃本地改动并加载
          </button>
        </div>
      ) : null}

      {mode === 'edit' ? (
        <div className="note-editor-host fade-edges">
          <MarkdownEditor
            ref={editorRef}
            value={content}
            onChange={onChange}
            documentVersion={docKey}
            onOpenLink={openLink}
            placeholder="记录这篇论文的想法、实验计划、待办…支持 Markdown 与 [回跳原文](https://gather.internal/paper/...) 链接。"
          />
        </div>
      ) : (
        <div className="note-editor-host fade-edges reading-prose" style={{ padding: '10px 12px' }}>
          <div
            onClick={e => {
              const a = (e.target as HTMLElement).closest('a');
              if (a) {
                e.preventDefault();
                openLink(a.getAttribute('href') ?? '');
              }
            }}
            dangerouslySetInnerHTML={{ __html: previewHtml }}
          />
          {!content.trim() ? <div className="hint-text">笔记是空的。</div> : null}
        </div>
      )}

      <div className="note-footer">
        <span>
          {status === 'saving' ? '保存中…' : status === 'saved' && savedAt ? `已保存 ${formatTime(savedAt)}` : status === 'dirty' ? '有未保存修改' : '笔记保存在文献库 notes/ 目录'}
        </span>
        <span className="hint-text tabular">v{noteVersion ?? 0}</span>
      </div>
    </div>
  );
}
