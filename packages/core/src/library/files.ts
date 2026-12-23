import { copyFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

export function managedRelativePath(digest: string): string {
  return `files/${digest.slice(0, 2)}/${digest}.pdf`;
}

/** Resolve a stored `file_path` safely inside `libraryRoot` for managed items (blocks traversal). */
export function resolveManagedFile(libraryRoot: string, relPath: string): string {
  const rootAbs = resolve(libraryRoot);
  const candidate = isAbsolute(relPath) ? resolve(relPath) : resolve(rootAbs, relPath);
  const prefix = rootAbs.endsWith(sep) ? rootAbs : `${rootAbs}${sep}`;
  if (!candidate.startsWith(prefix) || candidate === rootAbs) {
    throw new Error('托管文件路径越界，已拒绝访问。');
  }
  return candidate;
}

/** Atomic write to destination: write sibling .tmp then rename. */
export function writeFileAtomicallySync(dest: string, data: Uint8Array): void {
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, dest);
  } catch (error) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* best effort */ }
    throw error;
  }
}

export function writeTextAtomicallySync(dest: string, content: string): void {
  writeFileAtomicallySync(dest, Buffer.from(content, 'utf8'));
}

/**
 * Store PDF bytes into content-addressed managed storage (`files/<2>/<digest>.pdf`).
 * Returns relative path (forward slashes) and byte length. Never touches the source path.
 */
export function storeManagedPdfSync(libraryRoot: string, digest: string, source: { bytes?: Uint8Array; path?: string }): { relPath: string; size: number } {
  const relPath = managedRelativePath(digest);
  const dest = resolveManagedFile(libraryRoot, relPath);
  const expectedSize = source.bytes ? source.bytes.byteLength : statSync(source.path!).size;
  if (existsSync(dest) && statSync(dest).size === expectedSize) {
    return { relPath, size: expectedSize };
  }
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    if (source.bytes) writeFileSync(tmp, source.bytes);
    else copyFileSync(source.path!, tmp);
    renameSync(tmp, dest);
  } catch (error) {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* best effort */ }
    throw error;
  }
  return { relPath, size: expectedSize };
}

/** Move a managed file into reversible quarantine (never unlinks immediately, never touches linked files). */
export function quarantineManagedFileSync(libraryRoot: string, paperId: string, filePath: string | null): { from: string; to: string } | null {
  if (!filePath) return null;
  let abs: string;
  try {
    abs = isAbsolute(filePath) ? resolve(filePath) : resolveManagedFile(libraryRoot, filePath);
  } catch {
    return null;
  }
  if (!existsSync(abs)) return null;
  // Never move user-linked files even if a path somehow escaped the managed folder.
  const managedDir = join(resolve(libraryRoot), 'files');
  if (!abs.startsWith(`${managedDir}${sep}`)) return null;

  const qDir = join(resolve(libraryRoot), '.trash-files');
  mkdirSync(qDir, { recursive: true });
  const dest = join(qDir, `${paperId}-${basename(abs)}`);
  try {
    renameSync(abs, dest);
    return { from: abs, to: dest };
  } catch {
    return null;
  }
}

export function restoreQuarantinedFileSync(quarantine: { from: string; to: string } | null | undefined): void {
  if (!quarantine) return;
  try {
    if (!existsSync(quarantine.to) || existsSync(quarantine.from)) return;
    mkdirSync(dirname(quarantine.from), { recursive: true });
    renameSync(quarantine.to, quarantine.from);
  } catch {
    // Best-effort restore of file bytes; DB row is already restored.
  }
}
