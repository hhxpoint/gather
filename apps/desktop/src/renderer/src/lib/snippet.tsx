import type { ReactNode } from 'react';
import { Fragment } from 'react';
import type { Snippet } from '../../../shared/ipc';

/** Render a search snippet's [start,end) ranges as plain nodes with <mark>. */
export function SnippetView({ snippet }: { snippet: Snippet }): ReactNode {
  const { text, ranges } = snippet;
  if (!ranges.length) return text;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  for (const [start, end] of sorted) {
    if (start > cursor) nodes.push(<Fragment key={`t${cursor}`}>{text.slice(cursor, start)}</Fragment>);
    const s = Math.max(start, cursor);
    nodes.push(<mark key={`m${s}`}>{text.slice(s, Math.max(s, end))}</mark>);
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) nodes.push(<Fragment key={`t${cursor}`}>{text.slice(cursor)}</Fragment>);
  return nodes;
}
