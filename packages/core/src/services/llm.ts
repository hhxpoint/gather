import { cleanInlineWhitespace } from '../biblio';
import { ServiceError } from './errors';
import { assertSafeRemoteUrl, type FetchLike, type LookupFn } from './ssrf';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  needsApiKey: boolean;
  suggestedModels: string[];
}

export const LLM_PRESETS: LlmPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat', needsApiKey: true, suggestedModels: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini', needsApiKey: true, suggestedModels: ['gpt-4o-mini', 'gpt-4o'] },
  { id: 'siliconflow', label: '硅基流动 SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'Qwen/Qwen2.5-7B-Instruct', needsApiKey: true, suggestedModels: ['Qwen/Qwen2.5-7B-Instruct', 'deepseek-ai/DeepSeek-V3'] },
  { id: 'moonshot', label: 'Moonshot Kimi', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-8k', needsApiKey: true, suggestedModels: ['moonshot-v1-8k', 'kimi-k2-0905-preview'] },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o-mini', needsApiKey: true, suggestedModels: ['openai/gpt-4o-mini', 'anthropic/claude-3.5-sonnet'] },
  { id: 'ollama', label: 'Ollama（本地，无需 Key）', baseUrl: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen2.5:7b', needsApiKey: false, suggestedModels: ['qwen2.5:7b', 'qwen2.5:14b', 'llama3.1:8b'] },
  { id: 'custom', label: '自定义 OpenAI 兼容接口', baseUrl: '', defaultModel: '', needsApiKey: false, suggestedModels: [] },
];

export interface SecretCrypto {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Uint8Array;
  decryptString(encrypted: Uint8Array): string;
}

export interface SecretStoreAdapter {
  setSecret(key: string, ciphertext: Uint8Array): void;
  getSecret(key: string): Uint8Array | null;
  deleteSecret(key: string): void;
}

export function normalizeLlmBaseUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (!clean) throw new ServiceError('INVALID_INPUT', '接口地址不能为空。');
  if (!/^https?:\/\//i.test(clean)) throw new ServiceError('INVALID_URL', '接口地址必须以 http:// 或 https:// 开头。');
  return clean.replace(/\/chat\/completions$/i, '');
}

const secretKeyName = (profileId: string) => `llm_api_key:${profileId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60)}`;

export function saveEncryptedApiKey(profileId: string, plainKey: string, crypto: SecretCrypto, store: SecretStoreAdapter): void {
  if (!crypto.isEncryptionAvailable()) {
    throw new ServiceError('NOT_CONFIGURED', '当前系统凭据加密（safeStorage）不可用，为安全起见不会保存明文 Key。');
  }
  const trimmed = plainKey.trim();
  const keyName = secretKeyName(profileId);
  if (!trimmed) {
    store.deleteSecret(keyName);
    return;
  }
  const encrypted = crypto.encryptString(trimmed);
  store.setSecret(keyName, new Uint8Array(encrypted));
}

export function loadEncryptedApiKey(profileId: string, crypto: SecretCrypto, store: SecretStoreAdapter): string | null {
  const blob = store.getSecret(secretKeyName(profileId));
  if (!blob) return null;
  try {
    return crypto.decryptString(blob);
  } catch {
    return null;
  }
}

export function clearStoredApiKey(profileId: string, store: SecretStoreAdapter): void {
  store.deleteSecret(secretKeyName(profileId));
}

export interface LlmRequestOptions {
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchFn?: FetchLike;
  lookupFn?: LookupFn;
  /** True for user-configured LLM endpoints (allows Ollama localhost/private addresses). */
  allowLocalEndpoint?: boolean;
  extraHeaders?: Record<string, string>;
}

function buildHeaders(opts: LlmRequestOptions): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    ...opts.extraHeaders,
  };
  if (opts.apiKey && opts.apiKey.trim()) headers.Authorization = `Bearer ${opts.apiKey.trim()}`;
  return headers;
}

function buildBody(opts: LlmRequestOptions, stream: boolean): string {
  return JSON.stringify({
    model: opts.model,
    messages: opts.messages,
    temperature: opts.temperature ?? 0.3,
    ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
    stream,
  });
}

async function openEndpoint(opts: LlmRequestOptions, stream: boolean): Promise<Response> {
  const endpoint = `${normalizeLlmBaseUrl(opts.baseUrl)}/chat/completions`;
  // Validate URL syntax/credentials; allow local addresses for user-configured LLM endpoints.
  await assertSafeRemoteUrl(endpoint, { allowLocal: opts.allowLocalEndpoint !== false, lookupFn: opts.lookupFn });

  const fetchImpl: FetchLike = opts.fetchFn ?? ((u, init) => fetch(u, init));
  const signals: AbortSignal[] = [AbortSignal.timeout(opts.timeoutMs ?? (stream ? 120_000 : 45_000))];
  if (opts.signal) signals.push(opts.signal);
  const signal = AbortSignal.any(signals);

  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: buildHeaders(opts),
      body: buildBody(opts, stream),
      redirect: 'manual',
      signal,
    });
  } catch (err) {
    if (opts.signal?.aborted) throw new ServiceError('ABORTED', '生成已停止。', { cause: err });
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new ServiceError('TIMEOUT', '模型接口请求超时，请检查网络或本地模型是否已启动。', { cause: err });
    }
    throw new ServiceError('NETWORK', `无法连接模型接口：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }

  if ([301, 302, 307, 308].includes(res.status)) {
    const loc = res.headers.get('location');
    if (loc) {
      const nextUrl = new URL(loc, endpoint).toString();
      await assertSafeRemoteUrl(nextUrl, { allowLocal: opts.allowLocalEndpoint !== false, lookupFn: opts.lookupFn });
      try {
        res = await fetchImpl(nextUrl, {
          method: 'POST',
          headers: buildHeaders(opts),
          body: buildBody(opts, stream),
          redirect: 'manual',
          signal,
        });
      } catch (err) {
        throw new ServiceError('NETWORK', '模型接口重定向连接失败。', { cause: err });
      }
    }
  }

  if (!res.ok) {
    let detail = '';
    try {
      const txt = await res.text();
      detail = txt.slice(0, 400);
      try {
        const j = JSON.parse(txt) as { error?: { message?: string } | string; message?: string };
        const m = typeof j.error === 'string' ? j.error : j.error?.message ?? j.message;
        if (m) detail = m;
      } catch { /* keep raw preview */ }
    } catch { /* ignore */ }
    if (opts.apiKey && opts.apiKey.trim().length >= 4) {
      detail = detail.split(opts.apiKey.trim()).join('***');
    }
    if (res.status === 401 || res.status === 403) {
      throw new ServiceError('HTTP_ERROR', `API Key 无效或没有权限（HTTP ${res.status}）。${detail ? ` ${detail}` : ''}`, { status: res.status });
    }
    if (res.status === 404) {
      throw new ServiceError('HTTP_ERROR', '模型或接口路径不存在（HTTP 404），请检查模型名与 Base URL。', { status: res.status });
    }
    if (res.status === 429) {
      throw new ServiceError('RATE_LIMITED', '模型接口触发限流（HTTP 429），请稍后再试。', { status: res.status });
    }
    throw new ServiceError('HTTP_ERROR', `模型接口返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`, { status: res.status });
  }
  return res;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    }).join('');
  }
  return '';
}

/** Parse OpenAI SSE stream incrementally with UTF-8 multibyte safety and cross-chunk line buffering. */
export function createSseChatParser(handlers: { onDelta?: (text: string) => void; onReasoning?: (text: string) => void }): {
  push: (chunk: Uint8Array) => void;
  end: () => string;
  fullText: () => string;
} {
  const decoder = new TextDecoder('utf-8');
  let lineBuf = '';
  let assembled = '';
  let doneSeen = false;

  const handleDataLine = (payload: string) => {
    if (doneSeen) return;
    const trimmed = payload.trim();
    if (!trimmed) return;
    if (trimmed === '[DONE]') {
      doneSeen = true;
      lineBuf = '';
      return;
    }
    try {
      const obj = JSON.parse(trimmed) as {
        error?: { message?: string } | string;
        choices?: Array<{ delta?: { content?: unknown; reasoning_content?: unknown }; message?: { content?: unknown } }>;
      };
      if (obj.error) {
        const msg = typeof obj.error === 'string' ? obj.error : obj.error.message ?? '模型流返回错误';
        throw new ServiceError('HTTP_ERROR', msg);
      }
      const choice = obj.choices?.[0];
      if (!choice) return;
      const deltaContent = extractTextFromContent(choice.delta?.content);
      const reasoning = extractTextFromContent(choice.delta?.reasoning_content);
      if (reasoning) handlers.onReasoning?.(reasoning);
      if (deltaContent) {
        assembled += deltaContent;
        handlers.onDelta?.(deltaContent);
      }
      // Some providers send message.content in final chunk
      const msgContent = extractTextFromContent(choice.message?.content);
      if (!deltaContent && msgContent) {
        assembled += msgContent;
        handlers.onDelta?.(msgContent);
      }
    } catch (err) {
      if (err instanceof ServiceError) throw err;
      // Ignore partial non-JSON keepalive payloads (e.g. `{}` pings or upstream noise)
    }
  };

  const drainLines = (flushLast: boolean) => {
    for (;;) {
      if (doneSeen) { lineBuf = ''; return; }
      const nl = lineBuf.indexOf('\n');
      if (nl === -1) break;
      const line = lineBuf.slice(0, nl).replace(/\r$/, '');
      lineBuf = lineBuf.slice(nl + 1);
      if (line.startsWith('data:')) handleDataLine(line.slice(5));
    }
    if (flushLast && lineBuf.trim()) {
      const line = lineBuf.trim();
      lineBuf = '';
      if (line.startsWith('data:')) handleDataLine(line.slice(5));
      else if (line.startsWith('{')) handleDataLine(line);
    }
  };

  return {
    push(chunk: Uint8Array) {
      if (doneSeen) return;
      lineBuf += decoder.decode(chunk, { stream: true });
      drainLines(false);
    },
    end() {
      lineBuf += decoder.decode();
      drainLines(true);
      return assembled;
    },
    fullText() {
      return assembled;
    },
  };
}

export async function streamOpenAiChat(
  opts: LlmRequestOptions,
  callbacks: { onDelta?: (text: string) => void; onReasoning?: (text: string) => void } = {},
): Promise<{ text: string }> {
  const res = await openEndpoint(opts, true);
  const contentType = res.headers.get('content-type') ?? '';

  // Fallback if a compatible server ignores stream=true and returns plain JSON
  if (contentType.includes('application/json') || !res.body) {
    const json = await res.json() as { choices?: Array<{ message?: { content?: unknown } }> };
    const text = extractTextFromContent(json.choices?.[0]?.message?.content);
    if (!text) throw new ServiceError('PARSE_ERROR', '模型返回为空。');
    callbacks.onDelta?.(text);
    return { text };
  }

  const parser = createSseChatParser(callbacks);
  const reader = res.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) parser.push(value);
    }
  } catch (err) {
    if (opts.signal?.aborted) {
      await reader.cancel().catch(() => undefined);
      throw new ServiceError('ABORTED', '生成已停止。', { cause: err });
    }
    throw new ServiceError('NETWORK', `流式读取中断：${err instanceof Error ? err.message : String(err)}`, { cause: err });
  } finally {
    reader.releaseLock();
  }

  const text = parser.end();
  if (!text.trim()) throw new ServiceError('PARSE_ERROR', '模型没有返回内容（可能是模型名错误或上下文超长）。');
  return { text };
}

export async function openaiChatCompletion(opts: LlmRequestOptions): Promise<{ text: string }> {
  const res = await openEndpoint(opts, false);
  const data = await res.json() as { choices?: Array<{ message?: { content?: unknown } }>; error?: { message?: string } };
  if (data.error) throw new ServiceError('HTTP_ERROR', typeof data.error === 'string' ? data.error : data.error.message || '模型返回错误');
  const text = extractTextFromContent(data.choices?.[0]?.message?.content);
  if (!text) throw new ServiceError('PARSE_ERROR', '模型返回内容为空。');
  return { text };
}

export async function testLlmConnection(opts: LlmRequestOptions): Promise<{ ok: true; latencyMs: number; model: string; preview: string }> {
  const started = Date.now();
  const { text } = await openaiChatCompletion({
    ...opts,
    messages: [{ role: 'user', content: 'Reply with the single word: OK' }],
    temperature: 0,
    maxTokens: 16,
    timeoutMs: Math.min(opts.timeoutMs ?? 30000, 30000),
  });
  return { ok: true, latencyMs: Date.now() - started, model: opts.model, preview: text.trim().slice(0, 80) };
}

export interface PaperPageText {
  pageIndex: number;
  text: string;
}

export interface SelectedPassage {
  pageIndex: number;
  pageNumber: number;
  text: string;
  score: number;
  tag: string;
}

const QA_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'and', 'in', 'to', 'for', 'on', 'with', 'is', 'are', 'was', 'were', 'be', 'by', 'at', 'from',
  'what', 'how', 'why', 'which', 'who', 'does', 'do', 'did', 'this', 'that', 'these', 'those', 'paper', 'article', 'study',
  'method', 'methods', 'can', 'could', 'it', 'its', 'their', 'they', 'as', 'we', 'our', 'authors', 'main',
]);

export function extractQueryTerms(query: string): string[] {
  const lower = query.toLowerCase();
  const terms = new Set<string>();
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9+.-]*/g)) {
    const w = m[0];
    if (w.length >= 2 && !QA_STOPWORDS.has(w)) terms.add(w);
  }
  for (const m of query.matchAll(/[㐀-鿿]{2,}/g)) {
    const run = m[0];
    if (run.length <= 4) terms.add(run);
    for (let i = 0; i < run.length - 1; i += 1) {
      terms.add(run.slice(i, i + 2));
    }
  }
  return [...terms].slice(0, 40);
}

export function selectRelevantPassages(
  question: string,
  pages: PaperPageText[],
  opts: { topK?: number; maxCharsPerPassage?: number; maxTotalChars?: number; focusPageIndex?: number } = {},
): SelectedPassage[] {
  const topK = opts.topK ?? 6;
  const maxChars = opts.maxCharsPerPassage ?? 1100;
  const maxTotalChars = opts.maxTotalChars ?? 12000;
  const terms = extractQueryTerms(question);

  type Seg = { pageIndex: number; start: number; text: string; score: number };
  const segments: Seg[] = [];

  for (const page of pages) {
    const clean = page.text.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const chunkSize = 900;
    const step = 780;
    const count = clean.length <= chunkSize ? 1 : Math.min(80, Math.ceil((clean.length - chunkSize) / step) + 1);
    for (let s = 0; s < count; s += 1) {
      const start = s * step;
      const text = clean.slice(start, start + Math.min(chunkSize, maxChars)).trim();
      if (text.length < 40) continue;
      const lower = text.toLowerCase();
      let score = 0;
      for (const t of terms) {
        let idx = 0;
        let hits = 0;
        while (hits < 12) {
          const found = lower.indexOf(t, idx);
          if (found === -1) break;
          hits += 1;
          idx = found + t.length;
        }
        if (hits > 0) score += (t.length > 2 || /[㐀-鿿]/.test(t) ? 2 : 1) * Math.min(3, Math.sqrt(hits) + 0.3);
      }
      if (opts.focusPageIndex !== undefined && page.pageIndex === opts.focusPageIndex) score *= 1.8;
      score /= 1 + Math.log10(1 + text.length / 800) * 0.4;
      segments.push({ pageIndex: page.pageIndex, start, text, score });
    }
  }

  segments.sort((a, b) => b.score - a.score);
  const chosen: Seg[] = [];
  let totalChars = 0;
  for (const seg of segments) {
    if (chosen.length >= topK) break;
    if (totalChars + seg.text.length > maxTotalChars) continue;
    // Avoid near-duplicate overlapping windows from the same page
    const overlap = chosen.some(c => c.pageIndex === seg.pageIndex && Math.abs(c.start - seg.start) < 600);
    if (overlap) continue;
    if (terms.length > 0 && seg.score <= 0 && chosen.length > 0) continue;
    chosen.push(seg);
    totalChars += seg.text.length;
  }

  if (chosen.length === 0) {
    // Fallback: first pages' openings (abstract/introduction) so questions still work
    for (const p of pages.slice(0, 2)) {
      const text = p.text.replace(/\s+/g, ' ').trim().slice(0, 1200);
      if (text) chosen.push({ pageIndex: p.pageIndex, start: 0, text, score: 0 });
    }
  }

  chosen.sort((a, b) => a.pageIndex - b.pageIndex || a.start - b.start);
  return chosen.map(c => ({
    pageIndex: c.pageIndex,
    pageNumber: c.pageIndex + 1,
    text: c.text,
    score: c.score,
    tag: `[p.${c.pageIndex + 1}]`,
  }));
}

export function buildPaperQaMessages(input: {
  question: string;
  paperTitle: string;
  paperAbstract?: string | null;
  passages: SelectedPassage[];
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  selectedText?: string;
  outputLanguage?: 'zh' | 'en';
}): ChatMessage[] {
  const langRule = input.outputLanguage === 'en'
    ? 'Answer in clear academic English.'
    : '用准确、简洁的中文回答（专业术语可保留英文原词并附中文解释）。';
  const contextBlock = input.passages
    .map(p => `${p.tag}\n${p.text}`)
    .join('\n\n---\n\n');

  const sys = [
    '你是 Gather 论文伴读助手，正在陪伴用户精读学术论文。',
    langRule,
    '回答必须严格依据给定的论文片段，不得编造论文中没有的实验数据或结论。',
    '凡涉及论文中的方法、数字、实验结果或观点，必须在对应句子末尾标注页码引用，格式严格为 [p.页码]，例如 [p.3] 或 [p.3][p.7]。',
    '只能使用给定片段里出现过的 [p.X] 编号。若片段不足以回答，明确说“给定页面片段中未找到相关信息”，并建议用户补充页码或换问法。',
    '回答结构清晰，可用简短要点；不要写长篇客套话。',
  ].join('\n');

  const contextMsg = [
    `论文标题：${input.paperTitle}`,
    input.paperAbstract ? `论文摘要：${input.paperAbstract.slice(0, 1500)}` : '',
    '相关论文片段（方括号内为可引用页码标记）：',
    contextBlock || '（未检索到正文片段）',
  ].filter(Boolean).join('\n\n');

  const messages: ChatMessage[] = [
    { role: 'system', content: sys },
    { role: 'user', content: contextMsg },
    { role: 'assistant', content: '我已阅读上述论文片段，会按 [p.X] 格式标注出处。请提出你的问题。' },
  ];
  const recentHistory = (input.history ?? []).filter(h => h.content.trim()).slice(-8);
  for (const h of recentHistory) messages.push({ role: h.role, content: h.content.slice(0, 3000) });

  let q = input.question.trim();
  if (input.selectedText && input.selectedText.trim()) {
    q = `针对选中文本：「${input.selectedText.trim().slice(0, 1500)}」\n\n${q}`;
  }
  messages.push({ role: 'user', content: q });
  return messages;
}

export const PAPER_QA_SUGGESTIONS: string[] = [
  '这篇论文解决了什么问题？核心贡献是什么？',
  '方法部分的整体框架与关键模块是什么？',
  '实验用了哪些数据集和评价指标，主要结果如何？',
  '论文提到了哪些局限性或未来工作？',
  '用通俗的话解释这篇论文最核心的创新点',
];

export function buildSelectionExplainMessages(selectedText: string, paperTitle: string, contextSnippet?: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content: '你是论文精读助手。用中文清晰解释用户选中的论文片段：先一句话点明它在说什么，再解释关键概念、公式符号或实验含义。不要编造片段外的数据；专业术语首次出现时给出英文原词。回答控制在 300 字以内。',
    },
    {
      role: 'user',
      content: `论文：${paperTitle}\n\n选中片段：\n${selectedText.trim().slice(0, 4000)}${contextSnippet ? `\n\n上下文参考：\n${contextSnippet.trim().slice(0, 1500)}` : ''}`,
    },
  ];
}

export function buildSummaryPrompt(title: string, abstract: string | null | undefined): ChatMessage[] {
  return [
    {
      role: 'system',
      content: '你是论文速览助手。用中文输出结构化论文速览，包含五个小标题：1. 研究问题 2. 核心方法 3. 主要贡献 4. 实验与结果 5. 局限与启发。摘要未提及的信息写“摘要未说明”，绝不编造。控制在 600 字以内。',
    },
    { role: 'user', content: `标题：${title}\n\n摘要：\n${abstract?.trim() || '（未提取到摘要）'}` },
  ];
}

export { splitCitationSegments } from '../cite';
export type { CitationSegment } from '../cite';

export interface LocalOverviewInput {
  title: string;
  abstract?: string | null;
  keywords?: string[];
  sections?: Array<{ title: string; label?: string; level?: number; page: number; text: string }>;
  keySentences?: Array<{ kind: 'problem' | 'contribution' | 'result' | 'limitation' | 'conclusion'; text: string; page: number; section?: string }>;
  captions?: Array<{ kind: 'figure' | 'table' | 'algorithm'; label: string; text: string; page: number }>;
  pageCount?: number;
  /** Base of `page` in sections/keySentences/captions (paper-core uses 0). Default 0. */
  pageBase?: 0 | 1;
}

export interface LocalOverviewPoint {
  text: string;
  pageIndex: number | null;
}

export interface LocalPaperOverview {
  isLocalRuleBased: true;
  notice: string;
  groups: Array<{ heading: string; points: LocalOverviewPoint[] }>;
}

export function buildLocalPaperOverview(input: LocalOverviewInput): LocalPaperOverview {
  const base = input.pageBase ?? 0;
  const toIndex = (p: number) => Math.max(0, p - base);
  const groups: LocalPaperOverview['groups'] = [];
  const maxPage = input.pageCount ?? Infinity;

  const cleanSentence = (s: string) => cleanInlineWhitespace(s).slice(0, 420);
  const keyByKind = (kind: string) => (input.keySentences ?? []).filter(k => k.kind === kind).slice(0, 4)
    .map(k => ({ text: cleanSentence(k.text), pageIndex: toIndex(k.page) }))
    .filter(p => p.pageIndex < maxPage && p.text.length > 15);

  const findSection = (re: RegExp) => (input.sections ?? []).find(s => re.test(s.title));
  const firstSentences = (text: string, n = 2): string => {
    const parts = text.split(/(?<=[.!?。！？])\s+/).map(s => s.trim()).filter(s => s.length > 20);
    return cleanSentence(parts.slice(0, n).join(' '));
  };

  const problemPoints = keyByKind('problem');
  if (input.abstract && !problemPoints.length) {
    problemPoints.push({ text: cleanSentence(input.abstract), pageIndex: 0 });
  }
  if (problemPoints.length) groups.push({ heading: '研究背景与问题', points: problemPoints });

  const contribPoints = keyByKind('contribution');
  if (contribPoints.length) groups.push({ heading: '核心贡献', points: contribPoints });

  const methodSection = findSection(/method|approach|model|architecture|framework|方法|模型/i);
  const methodPoints: LocalOverviewPoint[] = [];
  if (methodSection) {
    methodPoints.push({ text: firstSentences(methodSection.text, 2), pageIndex: toIndex(methodSection.page) });
  }
  const resultPoints = keyByKind('result');
  if (resultPoints.length) groups.push({ heading: '主要实验结果', points: resultPoints });
  if (methodPoints.length) groups.push({ heading: '方法概览', points: methodPoints });

  const limitPoints = [...keyByKind('limitation'), ...keyByKind('conclusion')].slice(0, 5);
  if (limitPoints.length) groups.push({ heading: '局限与结论', points: limitPoints });

  const captions = (input.captions ?? []).filter(c => c.kind !== 'algorithm').slice(0, 6)
    .map(c => ({ text: cleanInlineWhitespace(`${c.label}: ${c.text}`).slice(0, 200), pageIndex: toIndex(c.page) }));
  if (captions.length) groups.push({ heading: '图表速览', points: captions });

  return {
    isLocalRuleBased: true,
    notice: '本地规则提取，非大模型生成（在设置中配置 API Key 或本地 Ollama 后可开启 AI 问答）',
    groups: groups.filter(g => g.points.length > 0),
  };
}
