export interface GatherError extends Error {
  code?: string;
  current?: unknown;
}

export function asGatherError(err: unknown): GatherError {
  if (err instanceof Error) return err as GatherError;
  return Object.assign(new Error(String(err)), { code: 'INTERNAL' });
}

export function errorMessage(err: unknown): string {
  const e = asGatherError(err);
  return e.message || '操作失败，请重试。';
}

export function errorCode(err: unknown): string {
  return asGatherError(err).code ?? '';
}

export function isVersionConflict(err: unknown): boolean {
  return errorCode(err) === 'VERSION_CONFLICT';
}

export interface ConflictCurrent {
  content?: string;
  noteVersion?: number;
  version?: number;
}

export function conflictCurrent(err: unknown): ConflictCurrent | null {
  const cur = asGatherError(err).current;
  if (cur && typeof cur === 'object') return cur as ConflictCurrent;
  return null;
}
