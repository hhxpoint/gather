import { createHash } from 'node:crypto';
import { ServiceError, toServiceError } from './errors';
import { safeFetchBytes, type FetchLike, type LookupFn } from './ssrf';
import { openaiChatCompletion } from './llm';

export type TranslateEngine = 'auto' | 'edge' | 'mymemory' | 'openai';

export interface CustomTranslateModelConfig {
  baseUrl: string;
  model: string;
  apiKey?: string | null;
}

export interface TranslationCacheAdapter {
  getCachedTranslation(key: string): { translatedText: string; terms: Array<[string, string]>; engine: string } | null;
  putCachedTranslation(key: string, sourceText: string, translatedText: string, engine: string, terms: Array<[string, string]>): void;
}

export interface TranslateOptions {
  targetLang?: string;
  sourceLang?: string;
  engine?: TranslateEngine;
  /** User glossary: source term -> desired translation; empty/null value means keep original text. */
  terms?: Record<string, string | null | undefined>;
  keepOriginalTerms?: string[];
  customModel?: CustomTranslateModelConfig;
  cache?: TranslationCacheAdapter;
  fetchFn?: FetchLike;
  lookupFn?: LookupFn;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Skip segments already predominantly in the target language (used by paragraph follow mode). */
  skipTargetLanguage?: boolean;
}

export interface TranslateResult {
  translatedText: string;
  engine: string;
  terms: Array<[string, string]>;
  fromCache: boolean;
  missingTerms: string[];
  skipped?: boolean;
}

const KEEP_ORIGINAL_TERMS = [
  'Transformer', 'Transformers', 'BERT', 'GPT', 'GPT-4', 'GPT-5', 'LLaMA', 'Llama', 'ResNet', 'ResNets', 'VGG', 'ViT',
  'ImageNet', 'COCO', 'CIFAR-10', 'CIFAR-100', 'GLUE', 'SuperGLUE', 'SQuAD', 'WikiText', 'BookCorpus', 'The Pile',
  'BLEU', 'ROUGE', 'METEOR', 'CIDEr', 'FID', 'IS', 'Top-1', 'Top-5', 'mAP', 'IoU', 'F1', 'AUC', 'MSE', 'MAE',
  'Adam', 'AdamW', 'SGD', 'RMSprop', 'ReLU', 'GELU', 'SiLU', 'softmax', 'Softmax', 'BatchNorm', 'LayerNorm', 'RMSNorm',
  'PyTorch', 'TensorFlow', 'JAX', 'CUDA', 'cuDNN', 'ONNX', 'HuggingFace', 'GitHub', 'arXiv', 'LaTeX', 'Markdown',
  'GPU', 'GPUs', 'CPU', 'CPUs', 'TPU', 'TPUs', 'VRAM', 'FLOPs', 'FLOP', 'MACs', 'Llama-2', 'LLaMA-2', 'Qwen', 'DeepSeek',
  'CLIP', 'LoRA', 'QLoRA', 'MoE', 'RAG', 'RLHF', 'DPO', 'SFT', 'RL', 'NLP', 'CV', 'ASR', 'TTS', 'API', 'APIs', 'JSON',
];

const FIXED_GLOSSARY: Array<[string, string]> = [
  ['self-attention', '自注意力'],
  ['multi-head attention', '多头注意力'],
  ['attention mechanism', '注意力机制'],
  ['feed-forward network', '前馈网络'],
  ['feature maps', '特征图'],
  ['feature map', '特征图'],
  ['backpropagation', '反向传播'],
  ['overfitting', '过拟合'],
  ['underfitting', '欠拟合'],
  ['fine-tuning', '微调'],
  ['pre-training', '预训练'],
  ['pretraining', '预训练'],
  ['inference', '推理'],
  ['embedding', '嵌入'],
  ['embeddings', '嵌入'],
  ['latent space', '潜在空间'],
  ['convolutional neural networks', '卷积神经网络'],
  ['convolutional neural network', '卷积神经网络'],
  ['neural networks', '神经网络'],
  ['neural network', '神经网络'],
  ['gradient descent', '梯度下降'],
  ['learning rate', '学习率'],
  ['batch size', '批大小'],
  ['ground truth', '真值'],
  ['ablation study', '消融实验'],
  ['ablation studies', '消融实验'],
  ['benchmarks', '基准测试'],
  ['benchmark', '基准测试'],
  ['agent', '智能体'],
  ['agents', '智能体'],
  ['hallucination', '幻觉'],
  ['hallucinations', '幻觉'],
  ['context window', '上下文窗口'],
  ['chain-of-thought', '思维链'],
  ['knowledge distillation', '知识蒸馏'],
  ['contrastive learning', '对比学习'],
  ['self-supervised learning', '自监督学习'],
  ['self-supervised', '自监督'],
  ['supervised learning', '监督学习'],
  ['unsupervised learning', '无监督学习'],
  ['reinforcement learning', '强化学习'],
  ['transfer learning', '迁移学习'],
  ['domain adaptation', '领域自适应'],
  ['object detection', '目标检测'],
  ['semantic segmentation', '语义分割'],
  ['machine learning', '机器学习'],
  ['deep learning', '深度学习'],
  ['large language models', '大语言模型'],
  ['large language model', '大语言模型'],
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export interface TermProtectionResult {
  protectedText: string;
  restore: (translated: string) => { text: string; missingTerms: string[] };
  matchedTerms: Array<[string, string]>;
}

/** Replace terms, math, URLs and citation brackets with robust alphanumeric tokens. */
export function protectTermsAndMarkup(text: string, opts: Pick<TranslateOptions, 'terms' | 'keepOriginalTerms'> = {}): TermProtectionResult {
  const replacements: string[] = [];
  const labels: string[] = [];
  const matched = new Map<string, string>();

  const nextToken = (replacement: string, label: string): string => {
    const idx = replacements.length;
    replacements.push(replacement);
    labels.push(label);
    return `zqxgterm${idx}qxz`;
  };

  let working = text;

  // 1. Math segments ($...$, $$...$$, \(...\), \[...\]), URLs, DOIs, bracketed citations
  const markupPatterns = [
    /\$\$[\s\S]+?\$\$/g,
    /\\?\([^\n()]{1,200}\\?\)/g,
    /\$[^$\n]{1,200}\$/g,
    /\\\[[\s\S]+?\\\]/g,
    /https?:\/\/[^\s<>)"']+/g,
    /\b10\.\d{4,9}\/[^\s"'<>)\]]+/g,
    /\[\d+(?:\s*[–,-]\s*\d+)*\]/g,
  ];
  for (const re of markupPatterns) {
    working = working.replace(re, m => {
      if (m.includes('zqxgterm')) return m;
      return nextToken(m, m);
    });
  }

  // 2. Build user + fixed + keep-original rules merged cleanly (user overrides fixed & defaults)
  const termTokenStart = replacements.length;
  const ruleMap = new Map<string, { label: string; target: string | null }>();
  for (const t of KEEP_ORIGINAL_TERMS) ruleMap.set(t.toLowerCase(), { label: t, target: '' });
  for (const [src, dst] of FIXED_GLOSSARY) ruleMap.set(src.toLowerCase(), { label: src, target: dst });
  for (const t of opts.keepOriginalTerms ?? []) {
    const k = t.trim().toLowerCase();
    if (k) ruleMap.set(k, { label: t.trim(), target: '' });
  }
  if (opts.terms) {
    for (const [srcRaw, dst] of Object.entries(opts.terms)) {
      const src = srcRaw.trim();
      if (!src) continue;
      ruleMap.set(src.toLowerCase(), { label: src, target: dst && dst.trim() ? dst.trim() : '' });
    }
  }

  const entries = [...ruleMap.values()]
    .filter(e => e.label.length >= 2 && e.label.length <= 80)
    .sort((a, b) => b.label.length - a.label.length);

  // Single combined regex per ASCII/non-ASCII group prevents double-matching overlapping terms.
  const combined = new RegExp(
    entries.map(e => {
      const isWord = /^[A-Za-z0-9][A-Za-z0-9+._/-]*$/.test(e.label);
      const body = escapeRegExp(e.label);
      return isWord ? `(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])` : body;
    }).join('|'),
    'gi',
  );

  working = working.replace(combined, match => {
    const entry = ruleMap.get(match.toLowerCase()) ?? entries.find(e => e.label.toLowerCase() === match.toLowerCase());
    if (!entry) return match;
    const replacement = entry.target === '' ? match : (entry.target ?? match);
    if (entry.target !== '') matched.set(entry.label, replacement);
    return nextToken(replacement, match);
  });

  const restore = (translated: string): { text: string; missingTerms: string[] } => {
    const used = new Set<number>();
    let out = translated.replace(/zqxgterm\s*(\d+)\s*qxz/gi, (full, digits: string) => {
      const idx = Number(digits);
      if (!Number.isInteger(idx) || idx < 0 || idx >= replacements.length) return full;
      used.add(idx);
      return replacements[idx];
    });
    // Second pass: tolerate spaces inserted between characters by MT segmentation
    out = out.replace(/z\s*q\s*x\s*g\s*t\s*e\s*r\s*m\s*(\d+)\s*q\s*x\s*z/gi, (full, digits: string) => {
      const idx = Number(digits);
      if (!Number.isInteger(idx) || idx < 0 || idx >= replacements.length) return full;
      used.add(idx);
      return replacements[idx];
    });
    const missingTerms: string[] = [];
    replacements.forEach((_, idx) => {
      if (idx >= termTokenStart && !used.has(idx)) missingTerms.push(labels[idx]);
    });
    return { text: out.replace(/[ \t]{2,}/g, ' ').trim(), missingTerms };
  };

  return { protectedText: working, restore, matchedTerms: [...matched.entries()] };
}

/** Split long text into paragraph/sentence chunks under maxLen (prefers natural boundaries). */
export function splitForTranslation(text: string, maxLen = 1400): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const out: string[] = [];
  let rest = clean;
  while (rest.length > maxLen) {
    const window = rest.slice(0, maxLen);
    let cut = Math.max(
      window.lastIndexOf('\n\n'),
      window.lastIndexOf('\n'),
      window.lastIndexOf('. '),
      window.lastIndexOf('。'),
      window.lastIndexOf('; '),
      window.lastIndexOf(', '),
      window.lastIndexOf('，'),
      window.lastIndexOf(' '),
    );
    if (cut < Math.floor(maxLen * 0.4)) cut = maxLen - 1;
    const piece = rest.slice(0, cut + 1).trim();
    if (piece) out.push(piece);
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

function isPredominantlyTarget(text: string, targetLang: string): boolean {
  const target = targetLang.toLowerCase();
  const cjkChars = (text.match(/[㐀-鿿豈-﫿]/g) ?? []).length;
  const letters = (text.match(/[\p{L}]/gu) ?? []).length;
  if (letters === 0) return true;
  if (target.startsWith('zh') && cjkChars / letters > 0.65) return true;
  if (target.startsWith('ja') && (text.match(/[぀-ヿ]/g) ?? []).length > letters * 0.3) return true;
  if (target.startsWith('en') && cjkChars === 0 && letters > 20) return true;
  return false;
}

const EDGE_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
  Origin: 'https://www.microsoft.com',
  Referer: 'https://www.microsoft.com/',
};

export async function translateEdgeBatch(
  segments: string[],
  sourceLang: string,
  targetLang: string,
  opts: Pick<TranslateOptions, 'fetchFn' | 'lookupFn' | 'timeoutMs' | 'signal'> = {},
): Promise<string[]> {
  const out: string[] = [];
  /* The endpoint rejects from=auto with HTTP 400; an empty `from` asks the service to detect the language. */
  const from = sourceLang === 'auto' ? '' : sourceLang;
  for (let i = 0; i < segments.length; i += 20) {
    const batch = segments.slice(i, i + 20);
    const url = `https://edge.microsoft.com/translate/translatetext?from=${encodeURIComponent(from)}&to=${encodeURIComponent(targetLang)}&api-version=3.0`;
    const res = await safeFetchBytes(url, {
      method: 'POST',
      headers: EDGE_HEADERS,
      body: JSON.stringify(batch),
      fetchFn: opts.fetchFn,
      lookupFn: opts.lookupFn,
      timeoutMs: opts.timeoutMs ?? 15000,
      signal: opts.signal,
      maxBytes: 4 * 1024 * 1024,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new ServiceError(res.status === 429 ? 'RATE_LIMITED' : 'HTTP_ERROR', `Edge 翻译返回 HTTP ${res.status}`, { status: res.status });
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8').decode(res.body));
    } catch (err) {
      throw new ServiceError('PARSE_ERROR', 'Edge 翻译响应不是 JSON。', { cause: err });
    }
    if (!Array.isArray(parsed)) {
      const msg = (parsed as { error?: { message?: string } })?.error?.message;
      throw new ServiceError('HTTP_ERROR', msg || 'Edge 翻译响应格式异常。');
    }
    if (parsed.length !== batch.length) {
      throw new ServiceError('PARSE_ERROR', `Edge 翻译返回条数（${parsed.length}）与请求（${batch.length}）不一致。`);
    }
    for (let j = 0; j < parsed.length; j += 1) {
      const entry = parsed[j] as { translations?: Array<{ text?: string }> };
      const tr = Array.isArray(entry?.translations) ? entry.translations.map(t => t?.text ?? '').join(' ') : '';
      if (!tr) throw new ServiceError('PARSE_ERROR', 'Edge 翻译缺少译文文本。');
      out.push(tr);
    }
  }
  return out;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export async function translateMyMemoryBatch(
  segments: string[],
  sourceLang: string,
  targetLang: string,
  opts: Pick<TranslateOptions, 'fetchFn' | 'lookupFn' | 'timeoutMs' | 'signal'> = {},
): Promise<string[]> {
  const from = sourceLang === 'auto' ? 'en' : sourceLang.split('-')[0];
  const to = targetLang === 'zh-CHS' ? 'zh-CN' : targetLang === 'zh-CHT' ? 'zh-TW' : targetLang.split('-')[0];
  const out: string[] = [];
  // Batch small groups joined by newline separator that MT keeps, else translate per segment (capped).
  for (const seg of segments) {
    const subPieces = seg.length > 480 ? splitForTranslation(seg, 450) : [seg];
    const translatedSub: string[] = [];
    for (const piece of subPieces) {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(piece)}&langpair=${encodeURIComponent(`${from}|${to}`)}`;
      const res = await safeFetchBytes(url, {
        fetchFn: opts.fetchFn,
        lookupFn: opts.lookupFn,
        timeoutMs: opts.timeoutMs ?? 12000,
        signal: opts.signal,
        maxBytes: 2 * 1024 * 1024,
      });
      if (res.status < 200 || res.status >= 300) {
        throw new ServiceError('HTTP_ERROR', `MyMemory 返回 HTTP ${res.status}`, { status: res.status });
      }
      const data = JSON.parse(new TextDecoder('utf-8').decode(res.body)) as {
        responseStatus?: number | string;
        responseDetails?: string;
        responseData?: { translatedText?: string };
      };
      const text = data.responseData?.translatedText;
      if (!text || Number(data.responseStatus) !== 200 || /INVALID|QUOTA|LIMIT/i.test(text)) {
        throw new ServiceError('HTTP_ERROR', data.responseDetails || text || 'MyMemory 翻译失败。');
      }
      translatedSub.push(decodeHtmlEntities(text).trim());
    }
    out.push(translatedSub.join(' '));
  }
  return out;
}

export async function translateText(text: string, opts: TranslateOptions = {}): Promise<TranslateResult> {
  const input = text ?? '';
  if (!input.trim()) return { translatedText: '', engine: 'none', terms: [], fromCache: false, missingTerms: [] };
  const targetLang = opts.targetLang ?? 'zh-CHS';
  const sourceLang = opts.sourceLang ?? 'auto';
  const engine = opts.engine ?? 'auto';

  if (opts.skipTargetLanguage && isPredominantlyTarget(input, targetLang)) {
    return { translatedText: input, engine: 'skip', terms: [], fromCache: false, missingTerms: [], skipped: true };
  }

  const cacheKey = createHash('sha256').update(JSON.stringify({
    v: 1, engine, targetLang, sourceLang, terms: opts.terms ?? null, keep: opts.keepOriginalTerms ?? null, text: input,
  })).digest('hex');

  if (opts.cache && engine !== 'openai') {
    const hit = opts.cache.getCachedTranslation(cacheKey);
    if (hit) {
      return { translatedText: hit.translatedText, engine: hit.engine, terms: hit.terms, fromCache: true, missingTerms: [] };
    }
  }

  const runWithEngine = async (eng: Exclude<TranslateEngine, 'auto'>): Promise<{ text: string; engine: string; terms: Array<[string, string]>; missingTerms: string[] }> => {
    const prot = protectTermsAndMarkup(input, opts);
    if (eng === 'edge' || eng === 'mymemory') {
      const segments = splitForTranslation(prot.protectedText, 1400);
      const translatedSegments = eng === 'edge'
        ? await translateEdgeBatch(segments, sourceLang, targetLang, opts)
        : await translateMyMemoryBatch(segments, sourceLang, targetLang, opts);
      const joined = translatedSegments.join('\n\n');
      const restored = prot.restore(joined);
      return { text: restored.text, engine: eng, terms: prot.matchedTerms, missingTerms: restored.missingTerms };
    }
    if (!opts.customModel?.baseUrl || !opts.customModel.model) {
      throw new ServiceError('NOT_CONFIGURED', '请先在设置中填写翻译模型接口地址与模型名。');
    }
    const glossaryLines = prot.matchedTerms.map(([s, t]) => `- ${s} → ${t}`).join('\n');
    const sys = `你是学术论文翻译引擎。将原文忠实、通顺地翻译为 ${targetLang}，保留专业术语、数学符号与引用编号。只输出译文，不要解释，不要加引号。${glossaryLines ? `\n术语表：\n${glossaryLines}` : ''}`;
    const tr = await openaiChatCompletion({
      baseUrl: opts.customModel.baseUrl,
      model: opts.customModel.model,
      apiKey: opts.customModel.apiKey ?? undefined,
      messages: [{ role: 'system', content: sys }, { role: 'user', content: prot.protectedText }],
      temperature: 0.2,
      maxTokens: 4096,
      allowLocalEndpoint: true,
      fetchFn: opts.fetchFn,
      lookupFn: opts.lookupFn,
      timeoutMs: opts.timeoutMs ?? 60000,
      signal: opts.signal,
    });
    const restored = prot.restore(tr.text);
    return { text: restored.text, engine: 'openai', terms: prot.matchedTerms, missingTerms: restored.missingTerms };
  };

  let result: { text: string; engine: string; terms: Array<[string, string]>; missingTerms: string[] };
  if (engine === 'auto') {
    try {
      result = await runWithEngine('edge');
    } catch (edgeErr) {
      if (opts.signal?.aborted) throw new ServiceError('ABORTED', '翻译已取消。', { cause: edgeErr });
      try {
        result = await runWithEngine('mymemory');
      } catch (mmErr) {
        if (opts.signal?.aborted) throw new ServiceError('ABORTED', '翻译已取消。', { cause: mmErr });
        throw new ServiceError('NETWORK', `翻译服务暂时不可用（Edge：${edgeErr instanceof Error ? edgeErr.message : '失败'}；MyMemory：${mmErr instanceof Error ? mmErr.message : '失败'}）。请检查网络后重试，本地批注不受影响。`);
      }
    }
  } else {
    result = await runWithEngine(engine);
  }

  if (opts.cache && result.text) {
    try {
      opts.cache.putCachedTranslation(cacheKey, input, result.text, result.engine, result.terms);
    } catch { /* cache failure never blocks translation */ }
  }

  return { translatedText: result.text, engine: result.engine, terms: result.terms, fromCache: false, missingTerms: result.missingTerms };
}

export interface TranslateBlockItem {
  /** Stable caller-side id (e.g. `b12`) echoed back in results and events. */
  key: string;
  text: string;
}

export interface TranslateBlockOutcome {
  key: string;
  text: string;
  engine: string;
  fromCache: boolean;
  skipped?: boolean;
}

export interface TranslateBlocksOptions extends TranslateOptions {
  /** Parallel blocks; each block still goes through the engine's own segment batching. 1..4, default 2. */
  concurrency?: number;
  /** Extra attempts per block after a transient failure (timeout, offline, HTTP 429/5xx). Default 2. */
  maxRetries?: number;
  /** Base delay for the exponential retry backoff. Default 600 ms. */
  retryDelayMs?: number;
  onBlockResult?: (outcome: TranslateBlockOutcome) => void;
  onBlockError?: (key: string, message: string) => void;
}

export interface TranslateBlocksReport {
  results: TranslateBlockOutcome[];
  failed: Array<{ key: string; message: string }>;
}

const NON_RETRYABLE_MESSAGE = /AVAILABLE FREE TRANSLATIONS|QUOTA|NOT_CONFIGURED|INVALID_INPUT|SSRF|请先在设置中/;

/** Transient failures worth another attempt: timeouts, offline sockets, HTTP 429/5xx. */
export function isRetryableTranslateError(err: unknown): boolean {
  const e = toServiceError(err);
  if (NON_RETRYABLE_MESSAGE.test(e.message)) return false;
  if (e.code === 'TIMEOUT' || e.code === 'NETWORK' || e.code === 'RATE_LIMITED') return true;
  return e.code === 'HTTP_ERROR' && typeof e.status === 'number' && e.status >= 500;
}

function waitRetryDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Translate many blocks (e.g. one PDF page's text blocks for the mirror
 * reading mode) with bounded parallelism. One failing block never affects
 * the others; transient failures are retried with exponential backoff and
 * results stream out through the callbacks as they finish.
 */
export async function translateBlocksBatch(
  items: TranslateBlockItem[],
  opts: TranslateBlocksOptions = {},
): Promise<TranslateBlocksReport> {
  const concurrency = Math.max(1, Math.min(4, Math.floor(opts.concurrency ?? 2)));
  const maxRetries = Math.max(0, Math.min(5, Math.floor(opts.maxRetries ?? 2)));
  const retryDelayMs = Math.max(0, opts.retryDelayMs ?? 600);
  const seenKeys = new Set<string>();
  const queue = items.filter(item => {
    if (seenKeys.has(item.key) || !item.text?.trim()) return false;
    seenKeys.add(item.key);
    return true;
  });
  const results: TranslateBlockOutcome[] = [];
  const failed: Array<{ key: string; message: string }> = [];
  let next = 0;

  const translateWithRetry = async (item: TranslateBlockItem): Promise<void> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const r = await translateText(item.text, opts);
        const outcome: TranslateBlockOutcome = {
          key: item.key,
          text: r.translatedText,
          engine: r.engine,
          fromCache: r.fromCache,
          skipped: r.skipped,
        };
        results.push(outcome);
        opts.onBlockResult?.(outcome);
        return;
      } catch (err) {
        if (opts.signal?.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        if (attempt >= maxRetries || !isRetryableTranslateError(err)) {
          failed.push({ key: item.key, message });
          opts.onBlockError?.(item.key, message);
          return;
        }
        const backoff = retryDelayMs * Math.pow(2, attempt) * (0.7 + Math.random() * 0.6);
        if (!(await waitRetryDelay(backoff, opts.signal))) return;
      }
    }
  };

  const worker = async (): Promise<void> => {
    while (next < queue.length) {
      if (opts.signal?.aborted) return;
      const item = queue[next++];
      await translateWithRetry(item);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(queue.length, 1)) }, worker));
  return { results, failed };
}
