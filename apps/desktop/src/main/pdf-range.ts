export type ByteRangeResult = { start: number; end: number } | 'unsatisfiable' | null;

export function parseByteRange(header: string | null | undefined, size: number): ByteRangeResult {
  if (!Number.isSafeInteger(size) || size <= 0) return header ? 'unsatisfiable' : null;
  if (!header || !header.trim()) return null;
  const m = /^\s*bytes\s*=\s*(.+)$/i.exec(header);
  if (!m) return 'unsatisfiable';
  const first = m[1].split(',')[0].trim();
  const rm = /^(\d*)-(\d*)$/.exec(first);
  if (!rm || (!rm[1] && !rm[2])) return 'unsatisfiable';

  if (!rm[1]) {
    const suffix = Number(rm[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable';
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }

  const start = Number(rm[1]);
  if (!Number.isSafeInteger(start) || start >= size) return 'unsatisfiable';
  if (!rm[2]) return { start, end: size - 1 };
  const rawEnd = Number(rm[2]);
  if (!Number.isSafeInteger(rawEnd) || rawEnd < start) return 'unsatisfiable';
  return { start, end: Math.min(rawEnd, size - 1) };
}

export function contentRangeHeader(start: number, end: number, size: number): string {
  return `bytes ${start}-${end}/${size}`;
}
