import { extractIdentifiersFromText, normalizeDoi } from '@gather/core';

export interface PdfInfoFallback {
  title: string | null;
  authors: string[];
  subject: string | null;
  keywords: string[];
  doi: string | null;
  arxivId: string | null;
}

function latin1Slice(bytes: Uint8Array, start: number, end: number): string {
  const sub = bytes.subarray(Math.max(0, start), Math.min(bytes.length, end));
  let out = '';
  for (let i = 0; i < sub.length; i += 0x8000) {
    out += String.fromCharCode(...sub.subarray(i, Math.min(sub.length, i + 0x8000)));
  }
  return out;
}

function decodePdfDocBytes(bytes: number[]): string {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    try {
      return new TextDecoder('utf-8').decode(new Uint8Array(bytes.slice(3)));
    } catch {
      // fall through
    }
  }
  return String.fromCharCode(...bytes);
}

function readLiteralString(src: string, openIdx: number): { value: string; end: number } | null {
  let depth = 0;
  const bytes: number[] = [];
  for (let i = openIdx; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === undefined) break;
      if (next >= '0' && next <= '7') {
        let oct = next;
        let j = i + 2;
        while (j < src.length && j < i + 4 && src[j] >= '0' && src[j] <= '7') {
          oct += src[j];
          j += 1;
        }
        bytes.push(parseInt(oct, 8) & 0xff);
        i = j - 1;
        continue;
      }
      const esc: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12, '(': 40, ')': 41, '\\': 92 };
      if (next === '\r' || next === '\n') {
        i += next === '\r' && src[i + 2] === '\n' ? 2 : 1;
        continue;
      }
      bytes.push(esc[next] ?? next.charCodeAt(0));
      i += 1;
      continue;
    }
    if (ch === '(') {
      depth += 1;
      if (depth > 1) bytes.push(40);
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) return { value: decodePdfDocBytes(bytes), end: i + 1 };
      bytes.push(41);
      continue;
    }
    bytes.push(ch.charCodeAt(0) & 0xff);
  }
  return null;
}

function readHexString(src: string, openIdx: number): { value: string; end: number } | null {
  const close = src.indexOf('>', openIdx + 1);
  if (close === -1 || close - openIdx > 20000) return null;
  const hex = src.slice(openIdx + 1, close).replace(/[^0-9a-fA-F]/g, '');
  if (!hex) return { value: '', end: close + 1 };
  const clean = hex.length % 2 === 1 ? `${hex}0` : hex;
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16));
  return { value: decodePdfDocBytes(bytes), end: close + 1 };
}

function extractPdfStringField(src: string, field: string): string | null {
  const re = new RegExp(`/${field}(?![A-Za-z0-9])\\s*`, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const pos = m.index + m[0].length;
    const ch = src[pos];
    const found = ch === '(' ? readLiteralString(src, pos) : ch === '<' && src[pos + 1] !== '<' ? readHexString(src, pos) : null;
    if (found && found.value.trim()) {
      const cleaned = found.value.replace(/\s+/g, ' ').trim();
      if (cleaned.length <= 2000) return cleaned;
    }
  }
  return null;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function extractPdfInfoMetadata(bytes: Uint8Array): PdfInfoFallback {
  const infoStart = extractPdfStringField(latin1Slice(bytes, 0, Math.min(bytes.length, 4 * 1024 * 1024)), 'Title') !== null
    ? 0
    : Math.max(0, bytes.length - 4 * 1024 * 1024);
  const head = latin1Slice(bytes, 0, Math.min(bytes.length, 4 * 1024 * 1024));
  const tail = infoStart > 0 ? latin1Slice(bytes, infoStart, bytes.length) : '';

  const title = extractPdfStringField(head, 'Title') ?? extractPdfStringField(tail, 'Title');
  const authorRaw = extractPdfStringField(head, 'Author') ?? extractPdfStringField(tail, 'Author');
  const subject = extractPdfStringField(head, 'Subject') ?? extractPdfStringField(tail, 'Subject');
  const keywordsRaw = extractPdfStringField(head, 'Keywords') ?? extractPdfStringField(tail, 'Keywords');

  let xmpText = '';
  const allText = head + (tail ? `\n${tail}` : '');
  const xmpStart = allText.indexOf('<?xpacket');
  if (xmpStart !== -1) {
    const xmpEnd = allText.indexOf('<?xpacket end', xmpStart);
    if (xmpEnd !== -1) xmpText = allText.slice(xmpStart, Math.min(allText.length, xmpEnd + 200));
  }

  let xmpTitle: string | null = null;
  if (xmpText) {
    const tm = /<dc:title>[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i.exec(xmpText);
    if (tm) xmpTitle = decodeXmlEntities(tm[1]).replace(/\s+/g, ' ').trim() || null;
  }

  const authors: string[] = [];
  const pushAuthor = (raw: string) => {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    if (cleaned && cleaned.length < 200 && !authors.some(a => a.toLowerCase() === cleaned.toLowerCase())) authors.push(cleaned);
  };
  if (authorRaw && !/^(unknown|anonymous|microsoft|adobe)/i.test(authorRaw.trim())) {
    const parts = authorRaw.includes(';')
      ? authorRaw.split(';')
      : / and /i.test(authorRaw) && !hasCjkSimple(authorRaw)
        ? authorRaw.split(/\s+and\s+/i)
        : [authorRaw];
    for (const p of parts) pushAuthor(p);
  }

  let doi: string | null = null;
  if (xmpText) {
    const dm = /<prism:doi>([\s\S]*?)<\/prism:doi>/i.exec(xmpText) ?? /<dc:identifier>(10\.\d{4,9}\/[^<]+)<\/dc:identifier>/i.exec(xmpText);
    if (dm) doi = normalizeDoi(decodeXmlEntities(dm[1].trim()));
  }

  const combined = `${xmpText}\n${subject ?? ''}\n${title ?? ''}\n${xmpTitle ?? ''}`;
  const ids = extractIdentifiersFromText(combined);
  if (!doi && ids.doi) doi = ids.doi;
  let arxivId = ids.arxivId;
  if (xmpText) {
    const am = /<prism:arxivId>([\s\S]*?)<\/prism:arxivId>/i.exec(xmpText);
    if (am && !arxivId) arxivId = extractIdentifiersFromText(`arXiv: ${am[1].trim()}`).arxivId;
  }

  const keywords = keywordsRaw
    ? keywordsRaw.split(/[,;，；]/).map(k => k.trim()).filter(k => k && k.length <= 80).slice(0, 30)
    : [];

  const finalTitle = (xmpTitle || title || '').replace(/\s+/g, ' ').trim() || null;
  return {
    title: finalTitle && finalTitle.length < 500 ? finalTitle : null,
    authors: authors.slice(0, 40),
    subject: subject || null,
    keywords,
    doi,
    arxivId,
  };
}

function hasCjkSimple(s: string): boolean {
  return /[㐀-鿿]/.test(s);
}
