/**
 * Non-destructive PDF xref reconstruction for PDFs whose %%EOF or xref table is
 * missing or corrupted. Pure Uint8Array + ES2022 (works in browser workers and
 * Node/Electron main without Buffer or TextEncoder).
 *
 * Never mutates the input array. Stream byte ranges are bounded by the exact
 * `/Length` entry when available (falling back to `endstream`), and any "N G obj"
 * text inside stream bytes is ignored. When an `inflate` callback is supplied,
 * objects packed inside FlateDecode `/ObjStm` streams are materialised as
 * ordinary uncompressed indirect objects appended to the rebuilt file.
 */

export interface XrefRepairResult {
  bytes: Uint8Array;
  recoveredObjects: number;
  rootObject: number;
  /** 1-based page indices in page-tree order that have no surviving /Contents stream in the file. */
  missingContentPages?: number[];
}

export interface XrefRepairOptions {
  /** Raw DEFLATE/zlib inflater (pass `(u8) => new Uint8Array(inflateSync(u8))` in Node/Electron). */
  inflate?: (data: Uint8Array) => Uint8Array;
}

function decodeLatin1(bytes: Uint8Array): string {
  let result = '';
  const size = bytes.length;
  for (let start = 0; start < size; start += 0x8000) {
    result += String.fromCharCode(...bytes.subarray(start, Math.min(size, start + 0x8000)));
  }
  return result;
}

function asciiToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

function tokenizePdfDict(src: string): string[] {
  const tokens: string[] = [];
  const n = src.length;
  let i = 0;
  const isDelim = (ch: string): boolean => ch === '(' || ch === ')' || ch === '<' || ch === '>' || ch === '[' || ch === ']' || ch === '{' || ch === '}' || ch === '/' || ch === '%';
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '%') {
      while (i < n && src[i] !== '\n' && src[i] !== '\r') i += 1;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      const start = i;
      i += 1;
      while (i < n && depth > 0) {
        if (src[i] === '\\') { i += 2; continue; }
        if (src[i] === '(') depth += 1;
        else if (src[i] === ')') depth -= 1;
        i += 1;
      }
      tokens.push(src.slice(start, i));
      continue;
    }
    if (ch === '<' && src[i + 1] !== '<') {
      const start = i;
      const end = src.indexOf('>', i + 1);
      i = end < 0 ? n : end + 1;
      tokens.push(src.slice(start, i));
      continue;
    }
    if (ch === '<' || ch === '>') {
      if (src[i + 1] === ch) { tokens.push(ch + ch); i += 2; } else { tokens.push(ch); i += 1; }
      continue;
    }
    if (ch === '/') {
      const start = i;
      i += 1;
      while (i < n && !/\s/.test(src[i]) && !isDelim(src[i])) i += 1;
      tokens.push(src.slice(start, i));
      continue;
    }
    if (ch === '[' || ch === ']') { tokens.push(ch); i += 1; continue; }
    const start = i;
    while (i < n && !/\s/.test(src[i]) && !isDelim(src[i])) i += 1;
    if (i > start) tokens.push(src.slice(start, i));
    else i += 1;
  }
  return tokens;
}

interface DictEntry {
  key: string;
  value: string[];
}

function parseSingleValue(tokens: string[], start: number): { value: string[]; next: number } {
  const t = tokens[start];
  if (t === undefined) return { value: [], next: start };
  if (t === '<<' || t === '[') {
    let depth = 0;
    let i = start;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (tok === '<<' || tok === '[') depth += 1;
      else if (tok === '>>' || tok === ']') {
        depth -= 1;
        if (depth <= 0) { i += 1; break; }
      }
      i += 1;
    }
    return { value: tokens.slice(start, i), next: i };
  }
  if (/^\d+$/.test(t) && /^\d+$/.test(tokens[start + 1] || '') && tokens[start + 2] === 'R') {
    return { value: tokens.slice(start, start + 3), next: start + 3 };
  }
  return { value: [t], next: start + 1 };
}

function parseDictTokens(tokens: string[]): DictEntry[] {
  const entries: DictEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (!tok.startsWith('/')) { i += 1; continue; }
    const { value, next } = parseSingleValue(tokens, i + 1);
    entries.push({ key: tok, value });
    i = Math.max(next, i + 1);
  }
  return entries;
}

function entriesToTokens(entries: DictEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) out.push(e.key, ...e.value);
  return out;
}

function refNumsInValue(value: string[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i + 2 < value.length; i += 1) {
    if (/^\d+$/.test(value[i]) && /^\d+$/.test(value[i + 1]) && value[i + 2] === 'R') {
      out.push([Number(value[i]), Number(value[i + 1])]);
      i += 2;
    }
  }
  return out;
}

/** Clean a name -> object sub-dictionary such as /XObject << /Im1 12 0 R >> or an indirect XObject dict. */
function cleanNameRefDict(innerTokens: string[], exists: (num: number) => boolean): string[] {
  const out: DictEntry[] = [];
  for (const e of parseDictTokens(innerTokens)) {
    if (e.value.length === 3 && e.value[2] === 'R' && /^\d+$/.test(e.value[0])) {
      if (!exists(Number(e.value[0]))) continue;
    } else if (e.value[0] === '[') {
      const refs = refNumsInValue(e.value).filter(([num]) => exists(num));
      if (refs.length === 0) continue;
      const flat: string[] = ['['];
      for (const [num, gen] of refs) flat.push(String(num), String(gen), 'R');
      flat.push(']');
      out.push({ key: e.key, value: flat });
      continue;
    }
    out.push(e);
  }
  return entriesToTokens(out);
}

interface XObjectCleanContext {
  subDicts: Set<number>;
  isStream: (num: number) => boolean;
  placeholderNum: number;
}

/** Redirect missing/non-stream XObject entries to a tiny empty Form XObject so `Do` never throws. */
function cleanXObjectRefDict(innerTokens: string[], ctx: XObjectCleanContext): string[] {
  const out: DictEntry[] = [];
  for (const e of parseDictTokens(innerTokens)) {
    if (e.value.length === 3 && e.value[2] === 'R' && /^\d+$/.test(e.value[0])) {
      if (!ctx.isStream(Number(e.value[0]))) {
        out.push({ key: e.key, value: [String(ctx.placeholderNum), '0', 'R'] });
        continue;
      }
    }
    out.push(e);
  }
  return entriesToTokens(out);
}

interface ExtGStateCleanContext {
  subDicts: Set<number>;
  isPlainDict: (num: number) => boolean;
  emptyDictNum: number;
}

/** Redirect missing/non-dict ExtGState entries to a shared empty dict (`gs` on it is a no-op in PDF viewers). */
function cleanExtGStateRefDict(innerTokens: string[], ctx: ExtGStateCleanContext): string[] {
  const out: DictEntry[] = [];
  for (const e of parseDictTokens(innerTokens)) {
    if (e.value.length === 3 && e.value[2] === 'R' && /^\d+$/.test(e.value[0])) {
      if (!ctx.isPlainDict(Number(e.value[0]))) {
        out.push({ key: e.key, value: [String(ctx.emptyDictNum), '0', 'R'] });
        continue;
      }
    }
    out.push(e);
  }
  return entriesToTokens(out);
}

/** Clean a /Resources dictionary (inline body or top-level tokens of a resource object). */
function cleanResourceEntries(
  innerTokens: string[],
  exists: (num: number) => boolean,
  subDictsToClean: Set<number>,
  xobjCtx?: XObjectCleanContext,
  gsCtx?: ExtGStateCleanContext,
): string[] {
  const out: DictEntry[] = [];
  for (const e of parseDictTokens(innerTokens)) {
    if (e.key === '/ExtGState' && gsCtx) {
      if (e.value.length === 3 && e.value[2] === 'R' && /^\d+$/.test(e.value[0])) {
        const target = Number(e.value[0]);
        if (gsCtx.isPlainDict(target)) {
          gsCtx.subDicts.add(target);
          out.push(e);
        }
        continue;
      }
      if (e.value[0] === '<<' && e.value[e.value.length - 1] === '>>') {
        out.push({ key: e.key, value: ['<<', ...cleanExtGStateRefDict(e.value.slice(1, -1), gsCtx), '>>'] });
        continue;
      }
      continue;
    }
    if (e.key === '/XObject' && xobjCtx) {
      if (e.value.length === 3 && e.value[2] === 'R' && /^\d+$/.test(e.value[0])) {
        const target = Number(e.value[0]);
        if (exists(target)) {
          xobjCtx.subDicts.add(target);
          out.push(e);
        } else {
          out.push({ key: e.key, value: ['<<', '>>'] });
        }
        continue;
      }
      if (e.value[0] === '<<' && e.value[e.value.length - 1] === '>>') {
        out.push({ key: e.key, value: ['<<', ...cleanXObjectRefDict(e.value.slice(1, -1), xobjCtx), '>>'] });
        continue;
      }
    }
    if (/^\/(?:XObject|Font|ExtGState|ColorSpace|Pattern|Shading|Properties)$/.test(e.key)) {
      if (e.value.length === 3 && e.value[2] === 'R' && /^\d+$/.test(e.value[0])) {
        const target = Number(e.value[0]);
        if (!exists(target)) continue;
        subDictsToClean.add(target);
      } else if (e.value[0] === '<<' && e.value[e.value.length - 1] === '>>') {
        out.push({ key: e.key, value: ['<<', ...cleanNameRefDict(e.value.slice(1, -1), exists), '>>'] });
        continue;
      }
    }
    out.push(e);
  }
  return entriesToTokens(out);
}

function extractDictBody(text: string, objOffset: number): { inner: string; isStream: boolean } | null {
  const slice = text.slice(objOffset, Math.min(text.length, objOffset + 65536));
  const openIdx = slice.indexOf('<<');
  const objEnd = slice.indexOf('endobj');
  const limit = objEnd >= 0 ? objEnd : slice.length;
  if (openIdx < 0 || openIdx > limit) return null;
  const head = slice.slice(0, openIdx);
  if (/\bendobj\b/.test(head)) return null;
  let depth = 0;
  let closeIdx = -1;
  for (let i = openIdx; i < limit - 1; i += 1) {
    if (slice[i] === '<' && slice[i + 1] === '<') { depth += 1; i += 1; }
    else if (slice[i] === '>' && slice[i + 1] === '>') {
      depth -= 1;
      i += 1;
      if (depth === 0) { closeIdx = i - 1; break; }
    } else if (slice[i] === '<') {
      const hexEnd = slice.indexOf('>', i + 1);
      if (hexEnd >= 0 && hexEnd < limit) i = hexEnd;
    }
  }
  if (closeIdx < 0) return null;
  const afterDict = slice.slice(closeIdx + 2, limit);
  return {
    inner: slice.slice(openIdx + 2, closeIdx),
    isStream: /\bstream\b/.test(afterDict),
  };
}

export function rebuildPdfXref(input: Uint8Array, options: XrefRepairOptions = {}): XrefRepairResult | null {
  if (!input || input.length < 64) return null;
  const headerSlice = decodeLatin1(input.subarray(0, Math.min(1024, input.length)));
  const headerIdx = headerSlice.indexOf('%PDF-');
  if (headerIdx < 0) return null;

  const data = new Uint8Array(input);
  const text = decodeLatin1(data);

  interface RawObjHeader {
    num: number;
    gen: number;
    offset: number;
  }

  const rawHeaders: RawObjHeader[] = [];
  const lineStartSet = new Set<number>([0]);
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10 || text.charCodeAt(i) === 13) lineStartSet.add(i + 1);
  }

  const objRe = /(\d+)[ \t\r\n]+(\d+)[ \t\r\n]+obj\b/g;
  let om: RegExpExecArray | null;
  while ((om = objRe.exec(text)) !== null) {
    const idx = om.index;
    if (!lineStartSet.has(idx)) continue;
    const num = Number(om[1]);
    const gen = Number(om[2]);
    if (!Number.isFinite(num) || num <= 0 || num > 8388607 || gen < 0 || gen > 65535) continue;
    rawHeaders.push({ num, gen, offset: idx });
  }

  // Build stream ranges anchored at candidate object headers first so exact /Length can be used.
  const ranges: Array<[number, number]> = [];
  for (const h of rawHeaders) {
    const windowText = text.slice(h.offset, Math.min(text.length, h.offset + 8192));
    const sm = /\bstream(\r\n|\r|\n)/.exec(windowText);
    if (!sm) continue;
    const dictEnd = h.offset + sm.index;
    if (/\bendobj\b/.test(text.slice(h.offset, dictEnd))) continue;
    const streamKw = dictEnd;
    const dataStart = streamKw + sm[0].length;
    const dict = text.slice(h.offset, dictEnd).replace(/[^\x20-\x7e\r\n\t]/g, ' ');
    let streamEnd = -1;
    const lenMatch = /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(dict);
    if (lenMatch && !lenMatch[2]) {
      const directLen = Number(lenMatch[1]);
      const candidateEnd = dataStart + directLen;
      if (directLen >= 0 && candidateEnd <= text.length) {
        const tail = text.slice(candidateEnd, Math.min(text.length, candidateEnd + 40));
        if (/^\s*endstream\b/.test(tail)) streamEnd = candidateEnd;
      }
    }
    if (streamEnd < 0) {
      const fallback = text.indexOf('endstream', dataStart);
      streamEnd = fallback >= 0 ? fallback : text.length;
    }
    ranges.push([streamKw, Math.min(text.length, streamEnd + 16)]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  // Merge overlapping ranges so binary search sees a clean partition.
  const mergedRanges: Array<[number, number]> = [];
  for (const r of ranges) {
    const last = mergedRanges[mergedRanges.length - 1];
    if (last && r[0] <= last[1]) {
      if (r[1] > last[1]) last[1] = r[1];
    } else {
      mergedRanges.push([r[0], r[1]]);
    }
  }

  const inStream = (pos: number): boolean => {
    let lo = 0;
    let hi = mergedRanges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (pos < mergedRanges[mid][0]) hi = mid - 1;
      else if (pos >= mergedRanges[mid][1]) lo = mid + 1;
      else return true;
    }
    return false;
  };

  const offsets = new Map<number, { offset: number; gen: number }>();
  for (const h of rawHeaders) {
    if (inStream(h.offset)) continue;
    offsets.set(h.num, { offset: h.offset, gen: h.gen });
  }
  if (offsets.size === 0) return null;

  const resolveDirectLength = (num: number): number | null => {
    const entry = offsets.get(num);
    if (!entry) return null;
    const m = /^\d+\s+\d+\s+obj\s+(\d+)\s+endobj/.exec(text.slice(entry.offset, Math.min(text.length, entry.offset + 80)));
    return m ? Number(m[1]) : null;
  };

  // Extract compressed objects from ObjStm containers and materialise them at the end.
  const extraChunks: Uint8Array[] = [];
  let extraLength = 0;
  if (typeof options.inflate === 'function') {
    interface MaterialisedItem {
      num: number;
      body: string;
      containerOffset: number;
    }
    const materialisedPool: MaterialisedItem[] = [];
    const sortedOffsets = [...offsets.entries()].sort((a, b) => a[1].offset - b[1].offset);
    for (const [, entry] of sortedOffsets) {
      const objStart = entry.offset;
      const sm = /\bstream(\r\n|\r|\n)/.exec(text.slice(objStart, Math.min(text.length, objStart + 8192)));
      if (!sm) continue;
      const dictEnd = objStart + sm.index;
      if (/\bendobj\b/.test(text.slice(objStart, dictEnd))) continue;
      const dict = text.slice(objStart, dictEnd).replace(/[^\x20-\x7e\r\n\t]/g, ' ');
      if (!/\/Type\s*\/ObjStm\b/.test(dict)) continue;

      const dataStart = dictEnd + sm[0].length;
      const nMatch = /\/N\s+(\d+)\b/.exec(dict);
      const firstMatch = /\/First\s+(\d+)\b/.exec(dict);
      if (!nMatch || !firstMatch) continue;
      const count = Number(nMatch[1]);
      const first = Number(firstMatch[1]);
      if (!Number.isFinite(count) || !Number.isFinite(first) || count <= 0 || count > 100000 || first < 0) continue;

      let byteLength: number | null = null;
      const lenMatch = /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(dict);
      if (lenMatch && !lenMatch[2]) {
        byteLength = Number(lenMatch[1]);
      } else if (lenMatch && lenMatch[2]) {
        const refMatch = /\/Length\s+(\d+)\s+(\d+)\s+R/.exec(dict);
        if (refMatch) byteLength = resolveDirectLength(Number(refMatch[1]));
      }

      let streamBytes: Uint8Array;
      if (byteLength !== null && byteLength >= 0 && dataStart + byteLength <= data.length) {
        streamBytes = data.subarray(dataStart, dataStart + byteLength);
      } else {
        const endIdx = text.indexOf('endstream', dataStart);
        if (endIdx < 0) continue;
        streamBytes = data.subarray(dataStart, endIdx);
      }

      let inflatedBytes: Uint8Array;
      try {
        if (/\/Filter\s*(?:\/FlateDecode|\[\s*\/FlateDecode\b)/.test(dict)) {
          inflatedBytes = options.inflate(streamBytes);
        } else if (!/\/Filter\b/.test(dict)) {
          inflatedBytes = streamBytes;
        } else {
          continue;
        }
      } catch {
        continue;
      }
      if (!inflatedBytes || inflatedBytes.length === 0 || first >= inflatedBytes.length) continue;

      const inflatedText = decodeLatin1(inflatedBytes);
      const headerText = inflatedText.slice(0, first);
      const pairs: Array<[number, number]> = [];
      const pairRe = /(\d+)\s+(\d+)/g;
      let pm: RegExpExecArray | null;
      while ((pm = pairRe.exec(headerText)) !== null && pairs.length < count) {
        pairs.push([Number(pm[1]), Number(pm[2])]);
      }
      if (pairs.length !== count) continue;

      for (let i = 0; i < pairs.length; i += 1) {
        const [objNum, relOff] = pairs[i];
        if (objNum <= 0 || objNum > 8388607 || relOff < 0) continue;
        const start = first + relOff;
        const end = i + 1 < pairs.length ? first + pairs[i + 1][1] : inflatedText.length;
        if (end < start || end > inflatedText.length) continue;
        const body = inflatedText.slice(start, end).trim();
        if (!body || /\b(?:endobj|stream|endstream)\b/.test(body)) continue;
        materialisedPool.push({ num: objNum, body, containerOffset: entry.offset });
      }
    }

    // Later containers override earlier ones; uncompressed top-level objects win over compressed ones.
    materialisedPool.sort((a, b) => a.containerOffset - b.containerOffset);
    const chosen = new Map<number, string>();
    for (const item of materialisedPool) {
      if (!offsets.has(item.num)) chosen.set(item.num, item.body);
    }
    const sortedNums = [...chosen.keys()].sort((a, b) => a - b);
    for (const num of sortedNums) {
      const body = chosen.get(num)!;
      const prefix = `\n${num} 0 obj\n`;
      const suffix = `\nendobj\n`;
      const full = prefix + body + suffix;
      const chunk = asciiToBytes(full);
      const objOffset = data.length + extraLength + 1;
      extraChunks.push(chunk);
      extraLength += chunk.length;
      offsets.set(num, { offset: objOffset, gen: 0 });
    }
  }

  const parts: Uint8Array[] = [data, ...extraChunks];
  const allBytes = new Uint8Array(data.length + extraLength);
  let cursor = 0;
  for (const part of parts) {
    allBytes.set(part, cursor);
    cursor += part.length;
  }
  const allText = decodeLatin1(allBytes);

  let rootNum = 0;
  let bestRootScore = -1;
  let infoNum = 0;
  const sortedNums = [...offsets.keys()].sort((a, b) => a - b);
  for (const num of sortedNums) {
    const { offset } = offsets.get(num)!;
    const rawSlice = allText.slice(offset, Math.min(allText.length, offset + 8192));
    const objEndIdx = rawSlice.indexOf('endobj');
    const limit = objEndIdx >= 0 ? objEndIdx : rawSlice.length;
    const dict = rawSlice.slice(0, limit).replace(/[^\x20-\x7e\r\n\t]/g, ' ');
    if (/\/Type\s*\/Catalog\b/.test(dict)) {
      const pagesRef = /\/Pages\s+(\d+)\s+\d+\s+R\b/.exec(dict);
      const pagesNum = pagesRef ? Number(pagesRef[1]) : 0;
      const pagesOk = pagesNum > 0 && offsets.has(pagesNum);
      let pagesHasKids = false;
      if (pagesOk) {
        const pEntry = offsets.get(pagesNum)!;
        const pRaw = allText.slice(pEntry.offset, Math.min(allText.length, pEntry.offset + 2048)).replace(/[^\x20-\x7e\r\n\t]/g, ' ');
        pagesHasKids = /\/Type\s*\/Pages\b|\/Kids\b/.test(pRaw);
      }
      const score = (pagesHasKids ? 30 : pagesOk ? 10 : 1) * 10000000 + num;
      if (score > bestRootScore) {
        bestRootScore = score;
        rootNum = num;
      }
    }
    if (!/\/Type\s*\/[A-Za-z]+/.test(dict) && (/\/Producer\s*\(/.test(dict) || /\/Producer\s*</.test(dict) || /\/Title\s*\(/.test(dict) || /\/Title\s*</.test(dict))) {
      if (num > infoNum) infoNum = num;
    }
  }

  if (!rootNum) return null;

  // Extract stream dict inner text and exact raw byte bounds without decoding/re-encoding stream data.
  const getStreamInfo = (num: number): { inner: string; dataStart: number; byteLength: number } | null => {
    const e = offsets.get(num);
    if (!e) return null;
    const win = allText.slice(e.offset, Math.min(allText.length, e.offset + 65536));
    const hm = /^\d+\s+\d+\s+obj\b/.exec(win);
    if (!hm) return null;
    const afterOff = e.offset + hm[0].length;
    const sm = /\bstream(\r\n|\r|\n)/.exec(allText.slice(afterOff, Math.min(allText.length, afterOff + 8192)));
    if (!sm) return null;
    const streamKwStart = afterOff + sm.index;
    if (/\bendobj\b/.test(allText.slice(afterOff, streamKwStart))) return null;
    const body = extractDictBody(allText, e.offset);
    if (!body || !body.isStream) return null;
    const dataStart = streamKwStart + sm[0].length;
    const checkEnd = (candidate: number): boolean => {
      if (candidate < 0 || dataStart + candidate > allBytes.length) return false;
      return /^\s*endstream\b/.test(allText.slice(dataStart + candidate, dataStart + candidate + 32));
    };
    let byteLength = -1;
    const lenMatch = /\/Length\s+(\d+)(\s+\d+\s+R)?/.exec(body.inner);
    if (lenMatch) {
      if (lenMatch[2]) {
        const m2 = /\/Length\s+(\d+)\s+\d+\s+R/.exec(body.inner);
        const indirect = m2 ? resolveDirectLength(Number(m2[1])) : null;
        if (indirect !== null && checkEnd(indirect)) byteLength = indirect;
      } else {
        const direct = Number(lenMatch[1]);
        if (checkEnd(direct)) byteLength = direct;
      }
    }
    if (byteLength < 0) {
      const endIdx = allText.indexOf('endstream', dataStart);
      if (endIdx < 0) return null;
      let streamEnd = endIdx;
      if (streamEnd - 1 > dataStart && allBytes[streamEnd - 1] === 10 && allBytes[streamEnd - 2] === 13) streamEnd -= 2;
      else if (streamEnd > dataStart && (allBytes[streamEnd - 1] === 10 || allBytes[streamEnd - 1] === 13)) streamEnd -= 1;
      byteLength = streamEnd - dataStart;
    }
    return { inner: body.inner, dataStart, byteLength };
  };

  const exists = (num: number): boolean => offsets.has(num);
  const isStreamObj = (num: number): boolean => {
    const e = offsets.get(num);
    if (!e) return false;
    return Boolean(extractDictBody(allText, e.offset)?.isStream);
  };

  // Walk page tree to learn page order and which pages lost their /Contents streams to truncation.
  const orderedPages: number[] = [];
  const visitedNodes = new Set<number>();
  const walkPages = (nodeNum: number, depth: number): void => {
    if (depth > 32 || visitedNodes.has(nodeNum) || !offsets.has(nodeNum)) return;
    visitedNodes.add(nodeNum);
    const entry = offsets.get(nodeNum)!;
    const body = extractDictBody(allText, entry.offset);
    if (!body) return;
    const entries = parseDictTokens(tokenizePdfDict(body.inner));
    const typeEntry = entries.find(e => e.key === '/Type');
    if (typeEntry?.value[0] === '/Page') {
      orderedPages.push(nodeNum);
      return;
    }
    const kidsEntry = entries.find(e => e.key === '/Kids');
    if (kidsEntry) {
      for (const [kidNum] of refNumsInValue(kidsEntry.value)) walkPages(kidNum, depth + 1);
    }
  };
  const rootBody = extractDictBody(allText, offsets.get(rootNum)!.offset);
  if (rootBody) {
    const pagesMatch = /\/Pages\s+(\d+)\s+\d+\s+R\b/.exec(rootBody.inner);
    if (pagesMatch) walkPages(Number(pagesMatch[1]), 0);
  }


  // Append replacement object bodies (incremental-update style) that strip dangling refs to lost objects.
  const replacements = new Map<number, string>();
  const resourceDictsToClean = new Set<number>();
  const subDictsToClean = new Set<number>();
  const missingContentPages: number[] = [];
  const pagePosInTree = new Map<number, number>();
  orderedPages.forEach((num, idx) => pagePosInTree.set(num, idx + 1));

  const xobjSubDictsToClean = new Set<number>();
  const placeholderFormNum = Math.max(0, ...offsets.keys()) + 1;
  const emptyDictNum = placeholderFormNum + 1;
  const xobjCtx: XObjectCleanContext = { subDicts: xobjSubDictsToClean, isStream: isStreamObj, placeholderNum: placeholderFormNum };
  const gsSubDictsToClean = new Set<number>();
  const gsCtx: ExtGStateCleanContext = {
    subDicts: gsSubDictsToClean,
    isPlainDict: (num) => {
      const e = offsets.get(num);
      if (!e) return false;
      const body = extractDictBody(allText, e.offset);
      return !!body && !body.isStream;
    },
    emptyDictNum,
  };

  const cleanResourcesValue = (value: string[]): { value: string[]; changed: boolean; drop: boolean } => {
    if (value[0] === '<<' && value[value.length - 1] === '>>') {
      const cleaned = ['<<', ...cleanResourceEntries(value.slice(1, -1), exists, subDictsToClean, xobjCtx, gsCtx), '>>'];
      return { value: cleaned, changed: cleaned.join(' ') !== value.join(' '), drop: false };
    }
    if (value.length === 3 && value[2] === 'R' && /^\d+$/.test(value[0])) {
      const target = Number(value[0]);
      if (!exists(target)) return { value: [], changed: true, drop: true };
      resourceDictsToClean.add(target);
    }
    return { value, changed: false, drop: false };
  };

  const candidatePageNums = new Set<number>([...orderedPages]);
  for (const num of offsets.keys()) {
    const e = offsets.get(num)!;
    const b = extractDictBody(allText, e.offset);
    if (b && !b.isStream && /\/Type\s*\/Page\b/.test(b.inner)) candidatePageNums.add(num);
  }

  for (const pageNum of candidatePageNums) {
    const e = offsets.get(pageNum)!;
    const body = extractDictBody(allText, e.offset);
    if (!body || body.isStream) continue;
    const rawTokens = tokenizePdfDict(body.inner);
    const entries = parseDictTokens(rawTokens);
    const nextEntries: DictEntry[] = [];
    let changed = false;
    let hasUsableContents = false;

    for (const entry of entries) {
      if (entry.key === '/Contents') {
        const refs = refNumsInValue(entry.value).filter(([num]) => isStreamObj(num));
        if (refs.length === 0) {
          changed = true;
          continue;
        }
        hasUsableContents = true;
        const value: string[] = [];
        if (refs.length === 1 && entry.value[0] !== '[') {
          value.push(String(refs[0][0]), String(refs[0][1]), 'R');
        } else {
          value.push('[');
          for (const [num, gen] of refs) value.push(String(num), String(gen), 'R');
          value.push(']');
        }
        const prevStr = entry.value.join(' ');
        if (value.join(' ') !== prevStr) changed = true;
        nextEntries.push({ key: entry.key, value });
        continue;
      }
      if (entry.key === '/Annots') {
        const refs = refNumsInValue(entry.value).filter(([num]) => exists(num));
        if (refs.length === 0) {
          if (entry.value.length > 0) changed = true;
          continue;
        }
        const value: string[] = [];
        if (refs.length === 1 && entry.value[0] !== '[') {
          value.push(String(refs[0][0]), String(refs[0][1]), 'R');
        } else {
          value.push('[');
          for (const [num, gen] of refs) value.push(String(num), String(gen), 'R');
          value.push(']');
        }
        if (value.join(' ') !== entry.value.join(' ')) changed = true;
        nextEntries.push({ key: entry.key, value });
        continue;
      }
      if (entry.key === '/Resources') {
        const r = cleanResourcesValue(entry.value);
        if (r.drop) {
          changed = true;
          continue;
        }
        if (r.changed) changed = true;
        nextEntries.push({ key: entry.key, value: r.value });
        continue;
      }
      nextEntries.push(entry);
    }

    if (!hasUsableContents) {
      const pos = pagePosInTree.get(pageNum);
      if (pos !== undefined) missingContentPages.push(pos);
    }
    if (changed) {
      replacements.set(pageNum, `<< ${entriesToTokens(nextEntries).join(' ')} >>`);
    }
  }

  // Form XObjects (embedded figure PDFs) carry their own /Resources dict inside a stream object's
  // dictionary. Their references to truncated-away images also trigger "XObject should be a stream",
  // so rewrite those stream dicts via incremental update while copying raw stream bytes verbatim.
  const streamReplacements = new Map<number, { inner: string; dataStart: number; byteLength: number }>();
  const initialNums = [...offsets.keys()];
  for (let pass = 0; pass < 3; pass += 1) {
    let addedStream = false;
    for (const num of initialNums) {
      if (streamReplacements.has(num)) continue;
      const info = getStreamInfo(num);
      if (!info || info.byteLength < 0) continue;
      if (/\/Type\s*\/(?:ObjStm|XRef)\b/.test(info.inner) || !/\/Resources\b/.test(info.inner)) continue;
      const nextEntries: DictEntry[] = [];
      let changed = false;
      for (const entry of parseDictTokens(tokenizePdfDict(info.inner))) {
        if (entry.key === '/Resources') {
          const r = cleanResourcesValue(entry.value);
          if (r.changed) changed = true;
          if (!r.drop) nextEntries.push({ key: entry.key, value: r.value });
          continue;
        }
        nextEntries.push(entry);
      }
      if (changed) {
        streamReplacements.set(num, { inner: entriesToTokens(nextEntries).join(' '), dataStart: info.dataStart, byteLength: info.byteLength });
        addedStream = true;
      }
    }
    if (!addedStream) break;
  }

  for (let pass = 0; pass < 6; pass += 1) {
    let added = false;
    for (const num of [...resourceDictsToClean]) {
      if (replacements.has(num) || streamReplacements.has(num) || xobjSubDictsToClean.has(num) || gsSubDictsToClean.has(num)) continue;
      const e = offsets.get(num);
      if (!e) continue;
      const body = extractDictBody(allText, e.offset);
      if (!body || body.isStream) continue;
      const cleaned = cleanResourceEntries(tokenizePdfDict(body.inner), exists, subDictsToClean, xobjCtx, gsCtx);
      replacements.set(num, `<< ${cleaned.join(' ')} >>`);
      added = true;
    }
    for (const num of [...gsSubDictsToClean]) {
      if (replacements.has(num) || streamReplacements.has(num)) continue;
      const e = offsets.get(num);
      if (!e) continue;
      const body = extractDictBody(allText, e.offset);
      if (!body || body.isStream) continue;
      const cleaned = cleanExtGStateRefDict(tokenizePdfDict(body.inner), gsCtx);
      replacements.set(num, `<< ${cleaned.join(' ')} >>`);
      added = true;
    }
    for (const num of [...subDictsToClean]) {
      if (replacements.has(num) || streamReplacements.has(num) || xobjSubDictsToClean.has(num) || gsSubDictsToClean.has(num)) continue;
      const e = offsets.get(num);
      if (!e) continue;
      const body = extractDictBody(allText, e.offset);
      if (!body || body.isStream) continue;
      const cleaned = cleanNameRefDict(tokenizePdfDict(body.inner), exists);
      replacements.set(num, `<< ${cleaned.join(' ')} >>`);
      added = true;
    }
    for (const num of [...xobjSubDictsToClean]) {
      if (replacements.has(num) || streamReplacements.has(num)) continue;
      const e = offsets.get(num);
      if (!e) continue;
      const body = extractDictBody(allText, e.offset);
      if (!body || body.isStream) continue;
      const cleaned = cleanXObjectRefDict(tokenizePdfDict(body.inner), xobjCtx);
      replacements.set(num, `<< ${cleaned.join(' ')} >>`);
      added = true;
    }
    if (!added) break;
  }

  interface AppendedChunk { num: number; bytes: Uint8Array }
  const appended: AppendedChunk[] = [];
  const allReplNums = [...new Set([...replacements.keys(), ...streamReplacements.keys()])].sort((a, b) => a - b);
  for (const num of allReplNums) {
    const sInfo = streamReplacements.get(num);
    if (sInfo) {
      const dictEntries = parseDictTokens(tokenizePdfDict(sInfo.inner)).filter(e => e.key !== '/Length');
      dictEntries.push({ key: '/Length', value: [String(sInfo.byteLength)] });
      const prefix = asciiToBytes(`\n${num} 0 obj\n<< ${entriesToTokens(dictEntries).join(' ')} >>\nstream\n`);
      const rawStream = allBytes.subarray(sInfo.dataStart, sInfo.dataStart + sInfo.byteLength);
      const suffix = asciiToBytes('\nendstream\nendobj\n');
      const full = new Uint8Array(prefix.length + rawStream.length + suffix.length);
      full.set(prefix, 0);
      full.set(rawStream, prefix.length);
      full.set(suffix, prefix.length + rawStream.length);
      appended.push({ num, bytes: full });
    } else {
      appended.push({ num, bytes: asciiToBytes(`\n${num} 0 obj\n${replacements.get(num)!}\nendobj\n`) });
    }
  }
  appended.push({
    num: placeholderFormNum,
    bytes: asciiToBytes(`\n${placeholderFormNum} 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 0 >>\nstream\n\nendstream\nendobj\n`),
  });
  appended.push({
    num: emptyDictNum,
    bytes: asciiToBytes(`\n${emptyDictNum} 0 obj\n<< >>\nendobj\n`),
  });

  let bodyBytes = allBytes;
  if (appended.length > 0) {
    let totalExtra = 0;
    for (const c of appended) totalExtra += c.bytes.length;
    bodyBytes = new Uint8Array(allBytes.length + totalExtra);
    bodyBytes.set(allBytes, 0);
    let cursor = allBytes.length;
    for (const c of appended) {
      offsets.set(c.num, { offset: cursor + 1, gen: 0 });
      bodyBytes.set(c.bytes, cursor);
      cursor += c.bytes.length;
    }
  }


  const maxNum = Math.max(...offsets.keys());
  const size = maxNum + 1;
  const lastByte = bodyBytes[bodyBytes.length - 1];
  const prefix = lastByte !== 10 && lastByte !== 13 ? '\n' : '';
  const xrefPos = bodyBytes.length + prefix.length;

  let xrefBody = `xref\n0 ${size}\n0000000000 65535 f\r\n`;
  for (let num = 1; num <= maxNum; num += 1) {
    const entry = offsets.get(num);
    if (entry) {
      xrefBody += `${String(entry.offset).padStart(10, '0')} ${String(entry.gen).padStart(5, '0')} n\r\n`;
    } else {
      xrefBody += '0000000000 00000 f\r\n';
    }
  }
  const infoPart = infoNum ? ` /Info ${infoNum} 0 R` : '';
  const trailer = `trailer\n<< /Size ${size} /Root ${rootNum} 0 R${infoPart} >>\nstartxref\n${xrefPos}\n%%EOF\n`;

  const tailBytes = asciiToBytes(prefix + xrefBody + trailer);
  const merged = new Uint8Array(bodyBytes.length + tailBytes.length);
  merged.set(bodyBytes, 0);
  merged.set(tailBytes, bodyBytes.length);

  missingContentPages.sort((a, b) => a - b);
  return {
    bytes: merged,
    recoveredObjects: offsets.size,
    rootObject: rootNum,
    missingContentPages: missingContentPages.length ? missingContentPages : undefined,
  };
}
