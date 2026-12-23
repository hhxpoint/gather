import { lstatSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { IpcEnvelope, IpcErrorShape } from '../shared/ipc';

export function asRecord(value: unknown, label = '请求参数'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label}格式无效。`);
  }
  return value as Record<string, unknown>;
}

export function optRecord(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  return asRecord(value);
}

export function reqString(value: unknown, label: string, maxLen = 2000): string {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串。`);
  const t = value.trim();
  if (!t) throw new Error(`${label}不能为空。`);
  if (t.length > maxLen) throw new Error(`${label}过长（上限 ${maxLen} 字符）。`);
  return t;
}

export function rawString(value: unknown, label: string, maxLen = 2_000_000): string {
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串。`);
  if (value.length > maxLen) throw new Error(`${label}超过大小上限。`);
  return value;
}

export function optString(value: unknown, label: string, maxLen = 2000): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error(`${label}必须是字符串。`);
  const t = value.trim();
  if (t.length > maxLen) throw new Error(`${label}过长（上限 ${maxLen} 字符）。`);
  return t || undefined;
}

export function reqStringArray(value: unknown, label: string, maxItems = 5000, maxItemLen = 300): string[] {
  if (!Array.isArray(value)) throw new Error(`${label}必须是数组。`);
  if (value.length > maxItems) throw new Error(`${label}数量超过上限（${maxItems}）。`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') throw new Error(`${label}元素必须是字符串。`);
    const t = item.trim();
    if (!t || t.length > maxItemLen) continue;
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

export function optStringArray(value: unknown, label: string, maxItems = 500, maxItemLen = 300): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  return reqStringArray(value, label, maxItems, maxItemLen);
}

export function optInt(value: unknown, label: string, min = -1_000_000, max = 1_000_000): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}必须是 ${min} 到 ${max} 之间的整数。`);
  }
  return value;
}

export function reqInt(value: unknown, label: string, min = 0, max = 1_000_000): number {
  const n = optInt(value, label, min, max);
  if (n === undefined) throw new Error(`${label}必填。`);
  return n;
}

export function optBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

export function optEnum<T extends string>(value: unknown, allowed: readonly T[], label: string): T | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new Error(`${label}取值无效。`);
  }
  return value as T;
}

export function reqId(value: unknown, label = 'ID'): string {
  const s = reqString(value, label, 128);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(s)) throw new Error(`${label}包含非法字符。`);
  return s;
}

export function optId(value: unknown, label = 'ID'): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return reqId(value, label);
}

export function toErrorEnvelope(err: unknown): { ok: false; error: IpcErrorShape } {
  if (err && typeof err === 'object') {
    const e = err as { code?: unknown; message?: unknown; current?: unknown; name?: unknown };
    if (typeof e.code === 'string' && e.code.length > 0 && typeof e.message === 'string') {
      const out: IpcErrorShape = { code: e.code, message: e.message };
      if (e.current !== undefined && isCloneableSafe(e.current)) out.current = e.current;
      return { ok: false, error: out };
    }
  }
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '操作失败，请重试。';
  return { ok: false, error: { code: 'INTERNAL', message } };
}

function isCloneableSafe(value: unknown): boolean {
  try {
    JSON.stringify(value);
    return true;
  } catch {
    return false;
  }
}

export async function okEnvelope<T>(fn: () => T | Promise<T>): Promise<IpcEnvelope<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return toErrorEnvelope(err);
  }
}

/**
 * Extract local PDF file paths from second-instance / open-file argv.
 * Never treats Electron flags or app entry scripts as PDFs.
 */
export function extractPdfPathsFromArgv(argv: readonly string[], cwd: string, isPackaged: boolean): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (typeof arg !== 'string' || !arg) continue;
    if (arg === '--') continue;
    if (arg.startsWith('-')) continue;
    const idx = i;
    if (idx === 0) continue; // executable path
    if (!isPackaged && idx === 1 && !/\.pdf$/i.test(arg)) continue; // dev entry script path
    if (!/\.pdf$/i.test(arg)) continue;
    const abs = isAbsolute(arg) ? resolve(arg) : resolve(cwd || process.cwd(), arg);
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) continue;
    try {
      if (!statSync(abs).isFile()) continue;
    } catch {
      continue;
    }
    seen.add(key);
    out.push(abs);
  }
  return out;
}

/** Recursively collect PDFs without following symlinked directories; bounded depth and file count. */
export function collectPdfFilesInDir(rootDir: string, maxDepth = 6, maxFiles = 1000): string[] {
  const root = resolve(rootDir);
  const rootStat = lstatSync(root);
  if (rootStat.isSymbolicLink()) throw new Error('不导入符号链接指向的文件夹。');
  if (!rootStat.isDirectory()) throw new Error('所选路径不是文件夹。');

  const out: string[] = [];
  const stack: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (stack.length > 0 && out.length < maxFiles) {
    const { dir, depth } = stack.shift()!;
    let entries: string[];
    try {
      entries = readdirSync(dir).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue;
      const full = join(dir, name);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (depth + 1 <= maxDepth) stack.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (st.isFile() && /\.pdf$/i.test(name)) {
        out.push(full);
        if (out.length >= maxFiles) break;
      }
    }
  }
  return out;
}

export function safeExportFileName(title: string, ext: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  const base = cleaned || 'Gather-notes';
  return `${base}.${ext.replace(/^\.+/, '')}`;
}
