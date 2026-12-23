import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { LibraryError, type LibraryStore, type PaperRecord } from '@gather/core/library';
import { replaceFileAtomicallySync } from './atomic-write';

export interface NoteFilePayload {
  paperId: string;
  path: string;
  content: string;
  mtimeMs: number;
  noteVersion: number;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,96}$/;
const NOTE_PLAIN_TEXT_LIMIT = 2_000_000;

export function assertSafePaperId(paperId: string): string {
  if (typeof paperId !== 'string' || !SAFE_ID.test(paperId)) {
    throw new LibraryError('VALIDATION', '文献 ID 无效。');
  }
  return paperId;
}

export function noteAbsPath(libraryRoot: string, paperId: string): string {
  return join(libraryRoot, 'notes', `${assertSafePaperId(paperId)}.md`);
}

export function markdownToPlainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, m => m.replace(/```[a-zA-Z0-9_-]*/g, ''))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[*_~`]{1,3}([^*_~`]+)[*_~`]{1,3}/g, '$1')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function readDisk(path: string): { content: string; mtimeMs: number } {
  if (!existsSync(path)) return { content: '', mtimeMs: 0 };
  const content = readFileSync(path, 'utf8');
  return { content, mtimeMs: statSync(path).mtimeMs };
}

function writeDisk(path: string, content: string): number {
  mkdirSync(dirname(path), { recursive: true });
  replaceFileAtomicallySync(path, content);
  return statSync(path).mtimeMs;
}

function syncIndex(store: LibraryStore, paperId: string, path: string, plainText: string, mtimeMs: number): number {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const paper = store.getPaper(paperId);
    if (!paper) throw new LibraryError('NOT_FOUND', '文献条目不存在。');
    try {
      return store.saveNoteIndex(paper.id, {
        notePath: path,
        plainText,
        mtimeMs,
        expectedNoteVersion: paper.noteVersion,
      });
    } catch (error) {
      if (error instanceof LibraryError && error.code === 'VERSION_CONFLICT' && attempt < 2) continue;
      throw error;
    }
  }
  return store.getPaper(paperId)!.noteVersion;
}

export function readPaperNote(store: LibraryStore, libraryRoot: string, requestedPaperId: string): NoteFilePayload {
  const paperId = store.resolveActivePaperId(requestedPaperId) ?? requestedPaperId;
  const paper = store.getPaper(paperId);
  if (!paper) throw new LibraryError('NOT_FOUND', '文献条目不存在。');
  const path = noteAbsPath(libraryRoot, paperId);
  let { content, mtimeMs } = readDisk(path);

  if (!existsSync(path) && paper.notePlainText) {
    content = paper.notePlainText;
    mtimeMs = writeDisk(path, content);
  }

  let noteVersion = paper.noteVersion;
  if (existsSync(path)) {
    const current = store.getPaper(paperId)!;
    const plainText = markdownToPlainText(content);
    if (hasExternalNoteChanges(current, path, plainText, mtimeMs)) {
      noteVersion = syncIndex(store, paperId, path, plainText, mtimeMs);
    }
  }
  return { paperId, path, content, mtimeMs, noteVersion };
}

function hasExternalNoteChanges(paper: PaperRecord, path: string, plainText: string, mtimeMs: number): boolean {
  return (
    paper.notePath !== path
    || paper.noteMtimeMs === null
    || Math.abs(paper.noteMtimeMs - mtimeMs) >= 2
    || plainText.slice(0, NOTE_PLAIN_TEXT_LIMIT) !== paper.notePlainText
  );
}

export function writePaperNote(
  store: LibraryStore,
  libraryRoot: string,
  requestedPaperId: string,
  input: { content: string; expectedNoteVersion?: number },
): NoteFilePayload {
  if (typeof input.content !== 'string' || input.content.length > 5_000_000) {
    throw new LibraryError('VALIDATION', '笔记内容为空或超过 5 MB 上限。');
  }
  const paperId = store.resolveActivePaperId(requestedPaperId) ?? requestedPaperId;
  const paper = store.getPaper(paperId);
  if (!paper) throw new LibraryError('NOT_FOUND', '文献条目不存在。');
  const path = noteAbsPath(libraryRoot, paperId);

  let currentVersion = paper.noteVersion;
  let currentContent = '';
  let currentMtimeMs = 0;
  if (input.expectedNoteVersion !== undefined) {
    // Fold external disk edits into the index first so a stale expectedNoteVersion cannot overwrite them.
    if (existsSync(path)) {
      const synced = readPaperNote(store, libraryRoot, paperId);
      currentVersion = synced.noteVersion;
      currentContent = synced.content;
      currentMtimeMs = synced.mtimeMs;
    } else {
      currentContent = paper.notePlainText;
    }
    if (currentVersion !== input.expectedNoteVersion) {
      throw new LibraryError('VERSION_CONFLICT', '这篇笔记已在另一个窗口或外部编辑器（如 Obsidian）中修改。', {
        paperId,
        path,
        content: currentContent || paper.notePlainText,
        mtimeMs: currentMtimeMs,
        noteVersion: currentVersion,
      });
    }
  }

  const mtimeMs = writeDisk(path, input.content);
  const noteVersion = syncIndex(store, paperId, path, markdownToPlainText(input.content), mtimeMs);
  return { paperId, path, content: input.content, mtimeMs, noteVersion };
}

export function buildNoteCitationMarkdown(input: {
  paperTitle: string;
  deepLink: string;
  pageIndex?: number | null;
  quote: string;
  comment?: string;
}): string {
  const title = input.paperTitle.replace(/[\r\n]+/g, ' ').trim() || '未命名文献';
  const pageLabel = input.pageIndex !== null && input.pageIndex !== undefined && input.pageIndex >= 0
    ? ` · P.${input.pageIndex + 1}`
    : '';
  const quoteLines = (input.quote || '（无摘录文本）')
    .trim()
    .split(/\r?\n/)
    .map(line => `> ${line}`)
    .join('\n');
  const lines = [
    `**原文摘录 · 《${title}》${pageLabel}**`,
    '',
    quoteLines,
    '',
    `[回跳原文](${input.deepLink})`,
  ];
  if (input.comment && input.comment.trim()) {
    lines.push('', input.comment.trim());
  }
  return `${lines.join('\n')}\n\n`;
}
