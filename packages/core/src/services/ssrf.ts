import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ServiceError, toServiceError } from './errors';

export type LookupFn = (hostname: string) => Promise<string[]>;
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  /** Explicit opt-in for user-configured local services such as Ollama / LM Studio. */
  allowLocal?: boolean;
  fetchFn?: FetchLike;
  lookupFn?: LookupFn;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  method?: string;
  body?: string | Uint8Array;
  expectedPdf?: boolean;
  onProgress?: (loadedBytes: number, totalBytes: number | null) => void;
}

const DEFAULT_TIMEOUT_MS = 12000;
const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v < 0 || v > 255) return null;
    n = n * 256 + v;
  }
  return n >>> 0;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (ip.includes('%')) return true;
  const v4 = isIP(ip) === 4 ? ip : null;
  if (v4) {
    const n = ipv4ToInt(v4)!;
    const inRange = (base: string, bits: number) => {
      const b = ipv4ToInt(base)!;
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return (n & mask) === (b & mask);
    };
    return (
      inRange('0.0.0.0', 8) ||
      inRange('10.0.0.0', 8) ||
      inRange('100.64.0.0', 10) ||
      inRange('127.0.0.0', 8) ||
      inRange('169.254.0.0', 16) ||
      inRange('172.16.0.0', 12) ||
      inRange('192.0.0.0', 24) ||
      inRange('192.0.2.0', 24) ||
      inRange('192.168.0.0', 16) ||
      inRange('198.18.0.0', 15) ||
      inRange('198.51.100.0', 24) ||
      inRange('203.0.113.0', 24) ||
      inRange('224.0.0.0', 4) ||
      inRange('240.0.0.0', 4)
    );
  }

  // IPv6 parsing into 8 16-bit segments
  let s = ip;
  if (s.startsWith('::ffff:')) {
    const tail = s.slice('::ffff:'.length);
    const embedded = isIP(tail) === 4
      ? ipv4ToInt(tail)!
      : (() => {
          const hex = tail.split(':');
          if (hex.length === 2) return ((parseInt(hex[0], 16) << 16) >>> 0) + parseInt(hex[1], 16);
          return null;
        })();
    if (embedded !== null) {
      const mapped = [(embedded >>> 24) & 255, (embedded >>> 16) & 255, (embedded >>> 8) & 255, embedded & 255].join('.');
      return isPrivateOrReservedIp(mapped);
    }
  }

  let groups: number[];
  if (s.includes('.')) {
    // IPv6 with trailing IPv4 dotted-quad
    const lastColon = s.lastIndexOf(':');
    const v4part = s.slice(lastColon + 1);
    const n = ipv4ToInt(v4part);
    if (n === null) return true;
    const hi = ((n >>> 16) & 0xffff).toString(16);
    const lo = (n & 0xffff).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return true;
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  if (halves.length === 1) {
    groups = head.map(h => parseInt(h, 16));
  } else {
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return true;
    groups = [...head, ...Array(missing).fill(0), ...tail].map(h => parseInt(h, 16));
  }
  if (groups.length !== 8 || groups.some(g => !Number.isFinite(g) || g < 0 || g > 0xffff)) return true;

  // Embedded IPv4 checks: 6to4 (2002::/16), Teredo (2001:0000::/32), NAT64 (64:ff9b::/96)
  if (groups[0] === 0x2002) {
    const n = ((groups[1] << 16) | groups[2]) >>> 0;
    const v = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    if (isPrivateOrReservedIp(v)) return true;
  }
  if (groups[0] === 0x2001 && groups[1] === 0x0000) {
    const n = ((~groups[6] & 0xffff) << 16 | (~groups[7] & 0xffff)) >>> 0;
    const v = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    if (isPrivateOrReservedIp(v)) return true;
  }
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    const n = ((groups[6] << 16) | groups[7]) >>> 0;
    const v = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    if (isPrivateOrReservedIp(v)) return true;
  }

  return (
    (groups[0] === 0 && groups.slice(1).every(g => g === 0)) || // ::
    (groups[0] === 0 && groups.slice(1, 7).every(g => g === 0) && groups[7] === 1) || // ::1
    (groups[0] & 0xfe00) === 0xfc00 || // fc00::/7 ULA
    (groups[0] & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (groups[0] & 0xffc0) === 0xfec0 || // fec0::/10 site-local
    (groups[0] & 0xff00) === 0xff00 || // ff00::/8 multicast
    (groups[0] === 0x2001 && groups[1] === 0x0db8) // documentation range
  );
}

const defaultLookup: LookupFn = async (hostname: string) => {
  const rows = await dnsLookup(hostname, { all: true, verbatim: true });
  return rows.map(r => r.address);
};

export async function assertSafeRemoteUrl(rawUrl: string, opts: { allowLocal?: boolean; lookupFn?: LookupFn } = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new ServiceError('INVALID_URL', '网址格式无效。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ServiceError('SSRF_BLOCKED', '仅允许 http/https 链接。');
  }
  if (url.username || url.password) {
    throw new ServiceError('SSRF_BLOCKED', '链接中不能包含账号密码。');
  }
  const allowLocal = opts.allowLocal === true;
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new ServiceError('INVALID_URL', '链接缺少主机名。');

  if (!allowLocal) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host === 'metadata.google.internal') {
      throw new ServiceError('SSRF_BLOCKED', '禁止访问本机或内网地址。');
    }
    if (isIP(host) && isPrivateOrReservedIp(host)) {
      throw new ServiceError('SSRF_BLOCKED', '禁止访问内网、环回或保留 IP 地址。');
    }
    const lookupFn = opts.lookupFn ?? defaultLookup;
    let ips: string[];
    try {
      ips = await lookupFn(host);
    } catch (err) {
      throw new ServiceError('NETWORK', '域名解析失败，请检查网络连接。', { cause: err });
    }
    if (!ips.length) throw new ServiceError('NETWORK', '域名解析无结果。');
    for (const ip of ips) {
      if (isPrivateOrReservedIp(ip)) {
        throw new ServiceError('SSRF_BLOCKED', `目标域名解析到非公网地址（${ip}），已拦截。`);
      }
    }
  }
  return url;
}

async function readBodyCapped(
  res: Response,
  maxBytes: number,
  onProgress?: (loadedBytes: number, totalBytes: number | null) => void,
): Promise<Uint8Array> {
  const cl = res.headers.get('content-length');
  const totalBytes = cl && Number.isFinite(Number(cl)) && Number(cl) >= 0 ? Number(cl) : null;
  if (totalBytes !== null && totalBytes > maxBytes) {
    throw new ServiceError('TOO_LARGE', `下载内容超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）。`);
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new ServiceError('TOO_LARGE', '下载内容超过大小上限。');
    onProgress?.(buf.byteLength, totalBytes ?? buf.byteLength);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new ServiceError('TOO_LARGE', `下载内容超过大小上限（${Math.round(maxBytes / 1024 / 1024)} MB）。`);
        }
        chunks.push(value);
        onProgress?.(total, totalBytes);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export interface SafeFetchResult {
  status: number;
  headers: Headers;
  url: string;
  body: Uint8Array;
}

export async function safeFetchBytes(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const fetchImpl: FetchLike = opts.fetchFn ?? ((u, init) => fetch(u, init));
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const method = opts.method ?? 'GET';

  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const url = await assertSafeRemoteUrl(current, { allowLocal: opts.allowLocal, lookupFn: opts.lookupFn });
    const signals: AbortSignal[] = [AbortSignal.timeout(timeoutMs)];
    if (opts.signal) signals.push(opts.signal);
    const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

    let res: Response;
    try {
      res = await fetchImpl(url.toString(), {
        method,
        headers: opts.headers,
        body: opts.body as BodyInit | undefined,
        redirect: 'manual',
        signal,
      });
    } catch (err) {
      if (opts.signal?.aborted) throw new ServiceError('ABORTED', '请求已取消。', { cause: err });
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        throw new ServiceError('TIMEOUT', '请求超时。', { cause: err });
      }
      throw toServiceError(err);
    }

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new ServiceError('HTTP_ERROR', '重定向缺少 Location 响应头。', { status: res.status });
      if (hop === maxRedirects) throw new ServiceError('HTTP_ERROR', '重定向次数过多。', { status: res.status });
      try {
        await res.body?.cancel();
      } catch { /* ignore */ }
      current = new URL(loc, url).toString();
      continue;
    }

    const body = await readBodyCapped(res, maxBytes, opts.onProgress).catch(err => {
      if (opts.signal?.aborted) throw new ServiceError('ABORTED', '请求已取消。', { cause: err });
      throw err;
    });
    if (opts.expectedPdf && res.status >= 200 && res.status < 300) {
      const head = body.subarray(0, 1024);
      const text = new TextDecoder('latin1').decode(head);
      if (!text.includes('%PDF-')) {
        throw new ServiceError('NOT_PDF', '下载的文件不是有效 PDF（可能被网页拦截）。');
      }
    }
    return { status: res.status, headers: res.headers, url: url.toString(), body };
  }
  throw new ServiceError('HTTP_ERROR', '重定向次数过多。');
}

export async function safeFetchJson<T = unknown>(rawUrl: string, opts: SafeFetchOptions = {}): Promise<{ status: number; data: T; url: string }> {
  const res = await safeFetchBytes(rawUrl, { ...opts, expectedPdf: false });
  if (res.status < 200 || res.status >= 300) {
    throw new ServiceError(res.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR', `HTTP ${res.status}`, { status: res.status });
  }
  try {
    const text = new TextDecoder('utf-8').decode(res.body);
    return { status: res.status, data: JSON.parse(text) as T, url: res.url };
  } catch (err) {
    throw new ServiceError('PARSE_ERROR', '响应不是有效 JSON。', { cause: err });
  }
}

export async function safeFetchText(rawUrl: string, opts: SafeFetchOptions = {}): Promise<{ status: number; text: string; headers: Headers; url: string }> {
  const res = await safeFetchBytes(rawUrl, opts);
  return { status: res.status, text: new TextDecoder('utf-8').decode(res.body), headers: res.headers, url: res.url };
}
