export type ServiceErrorCode =
  | 'SSRF_BLOCKED'
  | 'INVALID_URL'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'HTTP_ERROR'
  | 'TOO_LARGE'
  | 'NOT_PDF'
  | 'NETWORK'
  | 'PARSE_ERROR'
  | 'RATE_LIMITED'
  | 'NOT_CONFIGURED'
  | 'INVALID_INPUT'
  | 'NO_PDF';

export class ServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly status?: number;
  readonly detail?: unknown;

  constructor(code: ServiceErrorCode, message: string, opts: { status?: number; cause?: unknown; detail?: unknown } = {}) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = 'ServiceError';
    this.code = code;
    this.status = opts.status;
    this.detail = opts.detail;
  }
}

export function toServiceError(err: unknown, fallbackMessage = '网络请求失败'): ServiceError {
  if (err instanceof ServiceError) return err;
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'TimeoutError') {
      return new ServiceError('TIMEOUT', '请求超时或被取消。', { cause: err });
    }
    return new ServiceError('NETWORK', `${fallbackMessage}：${err.message}`, { cause: err });
  }
  return new ServiceError('NETWORK', fallbackMessage);
}
