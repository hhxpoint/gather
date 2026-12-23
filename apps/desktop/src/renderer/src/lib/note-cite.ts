import { buildPaperDeepLink } from '../../../shared/deep-link';

/** Same Markdown format the main process uses for «加入笔记» citations. */
export function buildNoteCitationMarkdown(input: {
  paperTitle: string;
  paperId: string;
  pageIndex: number | null;
  quote: string;
  comment?: string;
}): string {
  const title = input.paperTitle.replace(/[\r\n]+/g, ' ').trim() || '未命名文献';
  const pageLabel = input.pageIndex !== null && input.pageIndex >= 0 ? ` · P.${input.pageIndex + 1}` : '';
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
    `[回跳原文](${buildPaperDeepLink({ paperId: input.paperId, pageIndex: input.pageIndex })})`,
  ];
  if (input.comment && input.comment.trim()) lines.push('', input.comment.trim());
  return `${lines.join('\n')}\n\n`;
}
