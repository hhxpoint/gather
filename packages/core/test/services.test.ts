import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/library';
import {
  assertSafeRemoteUrl,
  isPrivateOrReservedIp,
  safeFetchBytes,
  lookupMetadataByDoi,
  lookupMetadataByArxiv,
  lookupMetadataCached,
  searchMetadataForPaper,
  titleSimilarity,
  lookupArxivBatch,
  resetArxivRateLimiterForTests,
  downloadOpenAccessPdf,
  mergeMetadataIntoPaper,
  protectTermsAndMarkup,
  acquireOpenAccessPdf,
  setDefaultFetch,
  translateEdgeBatch,
  translateBlocksBatch,
  translateText,
  saveEncryptedApiKey,
  loadEncryptedApiKey,
  clearStoredApiKey,
  createSseChatParser,
  streamOpenAiChat,
  selectRelevantPassages,
  buildPaperQaMessages,
  splitCitationSegments,
  buildLocalPaperOverview,
  ServiceError,
  type FetchLike,
  type LookupFn,
  type MetadataCandidate,
  type SecretCrypto,
} from '../src/services';

const PUBLIC_IP = '93.184.216.34';
const publicLookup: LookupFn = async () => [PUBLIC_IP];

function jsonRes(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
}

function textRes(text: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(text, { status, headers });
}

function sseStreamRes(chunks: Uint8Array[]): Response {
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[i++]);
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const crossrefPayload = {
  message: {
    DOI: '10.1038/s41586-021-03819-2',
    title: ['Highly Accurate Protein Structure Prediction with AlphaFold'],
    author: [{ family: 'Jumper', given: 'John' }, { family: 'Evans', given: 'Richard' }],
    'container-title': ['Nature'],
    volume: '596', issue: '7873', page: '583-589',
    issued: { 'date-parts': [[2021, 8, 5]] },
    DOI_URL: 'https://doi.org/10.1038/s41586-021-03819-2',
    URL: 'https://doi.org/10.1038/s41586-021-03819-2',
    abstract: '<jats:p>Abstract: AlphaFold predicts structures.</jats:p>',
    link: [{ URL: 'https://nature.com/protected.pdf', 'content-type': 'application/pdf' }],
  },
};

const openalexPayload = {
  title: 'Highly Accurate Protein Structure Prediction with AlphaFold',
  doi: 'https://doi.org/10.1038/s41586-021-03819-2',
  publication_year: 2021,
  primary_location: { source: { display_name: 'Nature' } },
  authorships: [{ author: { display_name: 'John Jumper' } }],
  abstract_inverted_index: { AlphaFold: [0], predicts: [1], proteins: [2] },
  best_oa_location: { pdf_url: 'https://openalex.example/alphafold-oa.pdf' },
  biblio: { volume: '596', issue: '7873', first_page: '583', last_page: '589' },
};

const s2Payload = {
  title: 'Highly Accurate Protein Structure Prediction with AlphaFold',
  externalIds: { DOI: '10.1038/s41586-021-03819-2' },
  year: 2021, venue: 'Nature',
  authors: [{ name: 'John Jumper' }, { name: 'Richard Evans' }],
  openAccessPdf: { url: 'https://s2.example/alphafold-oa.pdf' },
};

function metadataFetchRouter(calls: string[], overrides: { s2First429?: boolean } = {}): FetchLike {
  let s2Hits = 0;
  return async (url) => {
    calls.push(url);
    const isAlphaFoldQuery = /10\.1038|alphafold/i.test(url);
    if (url.includes('api.crossref.org')) return isAlphaFoldQuery ? jsonRes(crossrefPayload) : jsonRes({ message: { items: [] } });
    if (url.includes('api.datacite.org')) return jsonRes({ data: { attributes: { doi: '10.48550/arxiv.2301.00001', titles: [{ title: 'DataCite Preprint' }], creators: [{ name: 'Doe, Jane' }], publicationYear: 2023, publisher: 'arXiv' } } });
    if (url.includes('api.openalex.org')) {
      if (!isAlphaFoldQuery) return url.includes('/works?') ? jsonRes({ results: [] }) : jsonRes({}, 404);
      return jsonRes(openalexPayload);
    }
    if (url.includes('api.semanticscholar.org')) {
      s2Hits += 1;
      if (overrides.s2First429 && s2Hits === 1) return jsonRes({ message: 'Too Many Requests' }, 429, { 'retry-after': '1.2' });
      if (!isAlphaFoldQuery) return jsonRes({}, 404);
      return jsonRes(s2Payload);
    }
    if (url.includes('export.arxiv.org')) {
      return textRes(`<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2301.00001v2</id>
    <updated>2023-01-02T00:00:00Z</updated>
    <published>2023-01-01T00:00:00Z</published>
    <title>DataCite   Preprint
      &amp; Beyond</title>
    <summary>We propose a &quot;novel&quot; method &amp; evaluate it.</summary>
    <author><name>Jane Doe</name></author>
    <category term="cs.LG" />
  </entry>
</feed>`);
    }
    return jsonRes({}, 404);
  };
}

describe('SSRF guard and safeFetchBytes', () => {
  it('classifies private/reserved IPv4, IPv6, mapped and tunnelled addresses', () => {
    for (const ip of [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
      '100.64.0.1', '0.0.0.0', '192.0.2.1', '198.18.0.1', '224.0.0.1',
      '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '2001:db8::1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '2002:7f00:0001::', '64:ff9b::7f00:1',
    ]) {
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
  });

  it('blocks non-http protocols, credentials, localhost names and numeric IP tricks without network calls', async () => {
    for (const url of [
      'file:///etc/passwd', 'ftp://example.com/x', 'gopher://127.0.0.1/',
      'https://user:pass@example.com/a', 'http://localhost:8080/', 'http://foo.local/',
      'http://metadata.google.internal/', 'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/',
      'http://0x7f000001/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/', 'http://[::ffff:127.0.0.1]/',
    ]) {
      await expect(assertSafeRemoteUrl(url, { lookupFn: publicLookup })).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    }
  });

  it('blocks DNS rebinding when ANY resolved A/AAAA record is private', async () => {
    const lookup: LookupFn = async () => [PUBLIC_IP, '192.168.1.20'];
    await expect(assertSafeRemoteUrl('https://rebind.example/', { lookupFn: lookup })).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    await expect(assertSafeRemoteUrl('https://ok.example/', { lookupFn: publicLookup })).resolves.toBeInstanceOf(URL);
  });

  it('re-validates every redirect hop and never follows into private network', async () => {
    const called: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      called.push(url);
      return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:11434/api/tags' } });
    };
    await expect(safeFetchBytes('https://cdn.example/a.pdf', { fetchFn, lookupFn: publicLookup }))
      .rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
    expect(called).toHaveLength(1);
  });

  it('enforces byte caps on streaming bodies and validates %PDF- magic', async () => {
    const bigStream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(600));
        c.enqueue(new Uint8Array(600));
        c.close();
      },
    });
    const fetchBig: FetchLike = async () => new Response(bigStream, { status: 200 });
    await expect(safeFetchBytes('https://example.com/big', { fetchFn: fetchBig, lookupFn: publicLookup, maxBytes: 1000 }))
      .rejects.toMatchObject({ code: 'TOO_LARGE' });

    const fetchHtml: FetchLike = async () => textRes('<html><body>Please sign in</body></html>');
    await expect(downloadOpenAccessPdf('https://example.com/paper.pdf', { fetchFn: fetchHtml, lookupFn: publicLookup }))
      .rejects.toMatchObject({ code: 'NOT_PDF' });

    const pdfBytes = new TextEncoder().encode('%PDF-1.7\n%fake-body\n%%EOF');
    const fetchPdf: FetchLike = async () => new Response(pdfBytes, { status: 200 });
    const progress: number[] = [];
    const dl = await downloadOpenAccessPdf('https://example.com/real.pdf', {
      fetchFn: fetchPdf, lookupFn: publicLookup,
      onProgress: loaded => { progress.push(loaded); },
    });
    expect(dl.bytes.byteLength).toBe(pdfBytes.byteLength);
    expect(progress.at(-1)).toBe(pdfBytes.byteLength);
  });
});

describe('Multi-source metadata lookup', () => {
  beforeEach(() => resetArxivRateLimiterForTests());

  it('merges Crossref/OpenAlex/S2 for a Crossref DOI and only takes CC-licensed Crossref PDF links', async () => {
    const calls: string[] = [];
    const results = await lookupMetadataByDoi('https://doi.org/10.1038/S41586-021-03819-2.', {
      fetchFn: metadataFetchRouter(calls),
      lookupFn: publicLookup,
      sleepFn: async () => undefined,
    });
    expect(results.length).toBeGreaterThanOrEqual(1);
    const top = results[0];
    expect(top.confidence).toBe('high');
    expect(top.item.title).toBe('Highly Accurate Protein Structure Prediction with AlphaFold');
    expect(top.item.doi).toBe('10.1038/s41586-021-03819-2');
    expect(top.item.authors).toEqual(['John Jumper', 'Richard Evans']);
    expect(top.item.venue).toBe('Nature');
    expect(top.item.volume).toBe('596');
    expect(top.item.pageRange).toBe('583-589');
    expect(top.openAccessPdfUrl).toBe('https://openalex.example/alphafold-oa.pdf');
    expect(top.item.abstract).not.toContain('<jats:');
  });

  it('routes 10.48550 arXiv DOIs to DataCite + arXiv Atom instead of Crossref', async () => {
    const calls: string[] = [];
    const results = await lookupMetadataByDoi('10.48550/arXiv.2301.00001', {
      fetchFn: metadataFetchRouter(calls),
      lookupFn: publicLookup,
      sleepFn: async () => undefined,
      nowFn: (() => { let t = 1_000_000; return () => (t += 10_000); })(),
    });
    expect(calls.some(u => u.includes('api.crossref.org'))).toBe(false);
    expect(calls.some(u => u.includes('api.datacite.org'))).toBe(true);
    expect(calls.some(u => u.includes('export.arxiv.org'))).toBe(true);
    expect(results[0].item.arxivId).toBe('2301.00001');
    expect(results[0].item.title).toContain('DataCite Preprint');
    expect(results[0].openAccessPdfUrl).toContain('arxiv.org/pdf/2301.00001');

    // Sanity-check Crossref only kicked in via explicit non-arXiv lookup:
    calls.length = 0;
    resetArxivRateLimiterForTests();
    const byArxiv = await lookupMetadataByArxiv('2301.00001v2', {
      fetchFn: metadataFetchRouter(calls), lookupFn: publicLookup, sleepFn: async () => undefined,
      nowFn: (() => { let t = 2_000_000; return () => (t += 10_000); })(),
    });
    expect(byArxiv[0].item.arxivId).toBe('2301.00001');
    expect(byArxiv[0].item.abstract).toContain('"novel" method & evaluate it.');
  });

  it('retries Semantic Scholar 429 once after honoring Retry-After delay', async () => {
    const calls: string[] = [];
    const sleeps: number[] = [];
    await lookupMetadataByDoi('10.1038/s41586-021-03819-2', {
      fetchFn: metadataFetchRouter(calls, { s2First429: true }),
      lookupFn: publicLookup,
      sleepFn: async ms => { sleeps.push(ms); },
    });
    expect(s2CallsCount(calls)).toBe(2);
    expect(sleeps.some(ms => ms >= 800 && ms <= 4000)).toBe(true);
  });

  it('scores title similarity with bigram Dice and only accepts corroborated medium matches', async () => {
    expect(titleSimilarity('Attention Is All You Need', 'attention is all you need!')).toBe(1);

    const nearTitle = 'Attention Is All You Need To D';
    const sim = titleSimilarity('Attention Is All You Need', nearTitle);
    expect(sim).toBeGreaterThanOrEqual(0.9);
    expect(sim).toBeLessThan(0.95);

    const crossrefSearchItems = [
      { ...crossrefPayload.message, DOI: '10.1000/medium', title: [nearTitle], author: [{ family: 'Smith', given: 'John' }] },
      { ...crossrefPayload.message, DOI: '10.1000/exact', title: ['Attention Is All You Need'], author: [{ family: 'Vaswani', given: 'Ashish' }] },
      { ...crossrefPayload.message, DOI: '10.1000/low', title: ['Completely Unrelated Topic In Biology'] },
    ];
    const fetchFn: FetchLike = async (url) => {
      if (url.includes('api.crossref.org')) return jsonRes({ message: { items: crossrefSearchItems } });
      if (url.includes('api.openalex.org')) return jsonRes({ results: [] });
      if (url.includes('api.semanticscholar.org')) return jsonRes({ data: [] });
      return jsonRes({}, 404);
    };

    const uncorroborated = await searchMetadataForPaper({ title: 'Attention Is All You Need' }, { fetchFn, lookupFn: publicLookup });
    expect(uncorroborated.some(c => c.item.doi === '10.1000/low')).toBe(false);
    expect(uncorroborated.some(c => c.item.doi === '10.1000/medium')).toBe(false);
    expect(uncorroborated.some(c => c.item.doi === '10.1000/exact')).toBe(true);

    const corroborated = await searchMetadataForPaper(
      { title: 'Attention Is All You Need', firstAuthor: 'John Smith', year: 2021 },
      { fetchFn, lookupFn: publicLookup },
    );
    const med = corroborated.find(c => c.item.doi === '10.1000/medium');
    expect(med).toBeTruthy();
    expect(med!.confidence).toBe('medium');
  });

  it('enforces >=3s interval between arXiv batches and chunks 25 ids into 20+5', async () => {
    resetArxivRateLimiterForTests();
    let clock = 1_000_000;
    const nowFn = () => clock;
    const sleeps: number[] = [];
    const sleepFn = async (ms: number) => { sleeps.push(ms); clock += ms; };
    const callTimes: number[] = [];
    const fetchFn: FetchLike = async (url) => {
      callTimes.push(nowFn());
      const idList = new URL(url).searchParams.get('id_list') ?? '';
      const ids = idList.split(',').filter(Boolean);
      const entries = ids.map(id => `<entry><id>http://arxiv.org/abs/${id}v1</id><title>Paper ${id}</title><summary>Abs</summary><author><name>A B</name></author></entry>`).join('');
      return textRes(`<feed xmlns="http://www.w3.org/2005/Atom">${entries}</feed>`);
    };
    const ids = Array.from({ length: 25 }, (_, i) => `2301.${String(10000 + i)}`);
    const out = await lookupArxivBatch(ids, { fetchFn, lookupFn: publicLookup, nowFn, sleepFn });
    expect(out).toHaveLength(25);
    expect(callTimes).toHaveLength(2);
    expect(callTimes[1] - callTimes[0]).toBeGreaterThanOrEqual(3000);
    expect(sleeps[0]).toBeGreaterThanOrEqual(2999);
  });

  it('supports stale-while-revalidate cache and persists through real LibraryStore cache + secrets', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gather-svc-cache-'));
    try {
      const store = new LibraryStore({ libraryRoot: join(dir, 'lib') });
      try {
        const mk = (title: string): MetadataCandidate[] => [{
          item: { itemType: 'journal', title, authors: [], year: 2020, dateText: null, venue: null, publisher: null, volume: null, issue: null, pageRange: null, doi: '10.1/x', arxivId: null, url: null, isbn: null, issn: null, language: null, abstract: null, keywords: [] },
          source: 'crossref' as const, score: 1, confidence: 'high' as const, openAccessPdfUrl: null,
        }];

        const fresh1 = await lookupMetadataCached(store, 'doi:10.1/x', async () => mk('Old Title'));
        expect(fresh1.fromCache).toBe(false);
        expect(store.getCachedMetadata('doi:10.1/x')?.stale).toBe(false);
        const cachedHit = await lookupMetadataCached(store, 'doi:10.1/x', async () => { throw new Error('should not fetch'); });
        expect(cachedHit.fromCache).toBe(true);
        expect(cachedHit.candidates[0].item.title).toBe('Old Title');

        // Stale-while-revalidate via explicit MetadataCacheAdapter
        let staleFlag = true;
        let storedPayload: unknown = mk('Old Title');
        const memCache = {
          getCachedMetadata: () => ({ payload: storedPayload, stale: staleFlag, source: 'crossref' }),
          putCachedMetadata: (_k: string, _s: string, p: unknown) => { storedPayload = p; staleFlag = false; },
        };
        let revalidated: string | null = null;
        const swr = await lookupMetadataCached(memCache, 'doi:10.1/x', async () => mk('New Title'), {
          onRevalidated: fresh => { revalidated = fresh[0].item.title; },
        });
        expect(swr.stale).toBe(true);
        expect(swr.candidates[0].item.title).toBe('Old Title');
        await swr.refreshing;
        expect(revalidated).toBe('New Title');
        expect(staleFlag).toBe(false);
        expect((storedPayload as MetadataCandidate[])[0].item.title).toBe('New Title');

        // Encrypted secret storage via safeStorage-like adapter (never stores raw bytes of key)
        const fakeCrypto: SecretCrypto = {
          isEncryptionAvailable: () => true,
          encryptString: plain => new Uint8Array(Buffer.from(plain, 'utf8').map(b => b ^ 0x5a)),
          decryptString: enc => Buffer.from(Array.from(enc).map(b => b ^ 0x5a)).toString('utf8'),
        };
        saveEncryptedApiKey('default', 'sk-test-secret-1234567890', fakeCrypto, store);
        const rawBlob = store.getSecret('llm_api_key:default')!;
        expect(Buffer.from(rawBlob).toString('latin1')).not.toContain('sk-test-secret');
        expect(loadEncryptedApiKey('default', fakeCrypto, store)).toBe('sk-test-secret-1234567890');
        clearStoredApiKey('default', store);
        expect(loadEncryptedApiKey('default', fakeCrypto, store)).toBeNull();

        const unavailable: SecretCrypto = { ...fakeCrypto, isEncryptionAvailable: () => false };
        expect(() => saveEncryptedApiKey('default', 'sk-plain', unavailable, store)).toThrowError(/safeStorage/);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('mergeMetadataIntoPaper never overwrites manual edits and only fills blanks', () => {
    const incoming = {
      itemType: 'journal' as const, title: 'Canonical Title', authors: ['Jane Doe'], year: 2021, dateText: null,
      venue: 'Nature', publisher: null, volume: '1', issue: null, pageRange: null, doi: '10.1/a', arxivId: null,
      url: null, isbn: null, issn: null, language: null, abstract: 'Abs', keywords: ['k'],
    };
    expect(mergeMetadataIntoPaper({ title: 'My Title' }, incoming, { metadataManual: true }).title).toBe('My Title');
    const currentWithFlag = { title: 'paper_2301.pdf', titleFromFileName: true, authors: [] as string[], venue: 'Custom Venue' };
    const merged = mergeMetadataIntoPaper(currentWithFlag, incoming);
    expect(merged.title).toBe('Canonical Title');
    expect(merged.venue).toBe('Custom Venue');
    expect(merged.authors).toEqual(['Jane Doe']);
  });
});

function s2CallsCount(calls: string[]): number {
  return calls.filter(u => u.includes('api.semanticscholar.org')).length;
}

describe('Translation pipeline', () => {
  it('protects math, URLs, citations and terms and restores mangled placeholders', () => {
    const src = 'The Transformer model improves self-attention with $E=mc^2$ at https://arxiv.org/abs/1706.03762 [12].';
    const prot = protectTermsAndMarkup(src);
    expect(prot.protectedText).not.toContain('$E=mc^2$');
    expect(prot.protectedText).not.toContain('self-attention');

    // Simulate MT: inserts spaces between placeholder chars (case/space tolerant restore)
    const fakeMtOut = prot.protectedText
      .replace(/zqxgterm(\d+)qxz/g, (_m, idx) => (idx === '0' ? `Z Q X G T E R M ${idx} Q X Z` : `zqxgterm ${idx} qxz`));
    const restored = prot.restore(fakeMtOut);
    expect(restored.missingTerms).toEqual([]); // math/URL/citation placeholders must NOT count as missing terms
    expect(restored.text).toContain('Transformer'); // keep-original glossary term stays English
    expect(restored.text).toContain('自注意力'); // fixed glossary target substituted deterministically
    expect(prot.matchedTerms).toContainEqual(['self-attention', '自注意力']);
    expect(restored.text).toContain('$E=mc^2$');
    expect(restored.text).toContain('https://arxiv.org/abs/1706.03762');
    expect(restored.text).toContain('[12]');

    // User override with empty value keeps source term in original language
    const keepSelf = protectTermsAndMarkup('self-attention improves recall', { terms: { 'self-attention': '' } });
    expect(keepSelf.restore(keepSelf.protectedText).text).toContain('self-attention');

    const dropped = prot.restore('no tokens at all');
    expect(dropped.missingTerms).toContain('self-attention');
    expect(dropped.missingTerms).not.toContain('$E=mc^2$');

    // Word-boundary check: "IS" inside "This" must not match "IS" metric rule
    const wordBoundary = protectTermsAndMarkup('This is testing IS metrics.');
    expect(wordBoundary.restore(wordBoundary.protectedText).text).toBe('This is testing IS metrics.');
  });

  it('calls Edge translate endpoint with string-array JSON body and strict result-count validation', async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn: FetchLike = async (url, init) => {
      seen.push({ url, init });
      const arr = JSON.parse(String(init?.body)) as string[];
      return jsonRes(arr.map(s => ({ translations: [{ text: `[译] ${s}` }] })));
    };
    const out = await translateEdgeBatch(['hello', 'world'], 'en', 'zh-CHS', { fetchFn, lookupFn: publicLookup });
    expect(out).toEqual(['[译] hello', '[译] world']);
    expect(seen[0].url).toContain('https://edge.microsoft.com/translate/translatetext?');
    expect(seen[0].url).toContain('api-version=3.0');
    expect(seen[0].url).not.toContain('edge.microsoft.com/translate/auth');
    expect(seen[0].init?.headers).toMatchObject({ Origin: 'https://www.microsoft.com', Referer: 'https://www.microsoft.com/' });
    expect(JSON.parse(String(seen[0].init?.body))).toEqual(['hello', 'world']);
    expect(seen[0].url).toContain('from=en&');

    /* `auto` must be sent as an empty `from`; the live endpoint answers HTTP 400 to from=auto. */
    seen.length = 0;
    await translateEdgeBatch(['hello'], 'auto', 'zh-CHS', { fetchFn, lookupFn: publicLookup });
    expect(seen[0].url).toContain('from=&to=zh-CHS');

    const badCountFetch: FetchLike = async () => jsonRes([{ translations: [{ text: 'one' }] }]);
    await expect(translateEdgeBatch(['a', 'b'], 'en', 'zh-CHS', { fetchFn: badCountFetch, lookupFn: publicLookup }))
      .rejects.toMatchObject({ code: 'PARSE_ERROR' });
  });

  it('translateText falls back to MyMemory on Edge failure, decodes entities, and uses cache', async () => {
    const urls: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      urls.push(url);
      if (url.includes('edge.microsoft.com')) return textRes('Service unavailable', 503);
      if (url.includes('api.mymemory.translated.net')) {
        return jsonRes({ responseStatus: 200, responseData: { translatedText: '深度 &amp; 注意 &quot;机制&quot;' } });
      }
      return textRes('not found', 404);
    };
    const cacheMap = new Map<string, { translatedText: string; terms: Array<[string, string]>; engine: string }>();
    const cache = {
      getCachedTranslation: (k: string) => cacheMap.get(k) ?? null,
      putCachedTranslation: (k: string, _s: string, t: string, e: string, terms: Array<[string, string]>) => {
        cacheMap.set(k, { translatedText: t, terms, engine: e });
      },
    };
    const r1 = await translateText('Deep & attention mechanism', { engine: 'auto', fetchFn, lookupFn: publicLookup, cache });
    expect(r1.engine).toBe('mymemory');
    expect(r1.fromCache).toBe(false);
    expect(r1.translatedText).toBe('深度 & 注意 "机制"');
    expect(urls.some(u => u.includes('langpair=en%7Czh-CN'))).toBe(true);

    const beforeCount = urls.length;
    const r2 = await translateText('Deep & attention mechanism', { engine: 'auto', fetchFn, lookupFn: publicLookup, cache });
    expect(r2.fromCache).toBe(true);
    expect(r2.translatedText).toBe(r1.translatedText);
    expect(urls.length).toBe(beforeCount);

    // Both engines down -> helpful ServiceError, not raw TypeError
    const failFetch: FetchLike = async () => textRes('down', 503);
    await expect(translateText('Another English sentence here.', { engine: 'auto', fetchFn: failFetch, lookupFn: publicLookup }))
      .rejects.toBeInstanceOf(ServiceError);

    const skipped = await translateText('这是一段已经是中文的内容，不需要重复翻译。', { skipTargetLanguage: true, fetchFn: failFetch });
    expect(skipped.skipped).toBe(true);
  });
});

describe('translateBlocksBatch (mirror page translation)', () => {
  const edgeFetch: FetchLike = async (_url, init) => {
    const arr = JSON.parse(String(init?.body)) as string[];
    return jsonRes(arr.map(s => ({ translations: [{ text: `[译] ${s}` }] })));
  };

  it('translates every block, streams results and keeps keys stable', async () => {
    const items = [
      { key: 'b0', text: 'Attention lets the model focus on relevant input parts.' },
      { key: 'b1', text: 'Figure 1 shows the overall transformer architecture.' },
      { key: 'b2', text: 'We evaluate the approach on three public benchmarks.' },
    ];
    const seen: string[] = [];
    const report = await translateBlocksBatch(items, {
      engine: 'edge',
      fetchFn: edgeFetch,
      lookupFn: publicLookup,
      onBlockResult: r => seen.push(r.key),
    });
    expect(report.failed).toEqual([]);
    expect(report.results.map(r => r.key)).toEqual(['b0', 'b1', 'b2']);
    expect(report.results.every(r => r.text.startsWith('[译] '))).toBe(true);
    expect(seen.sort()).toEqual(['b0', 'b1', 'b2']);
  });

  it('isolates per-block failures without losing the other blocks', async () => {
    const items = [
      { key: 'ok1', text: 'Plain sentence one for the mirror layer.' },
      { key: 'bad', text: 'This poisoned segment must fail the whole request.' },
      { key: 'ok2', text: 'Plain sentence two for the mirror layer.' },
    ];
    const errors: string[] = [];
    let badCalls = 0;
    const countingFlaky: FetchLike = async (url, init) => {
      const arr = JSON.parse(String(init?.body)) as string[];
      if (arr.some(s => s.includes('poisoned'))) {
        badCalls += 1;
        throw new Error('upstream exploded');
      }
      return jsonRes(arr.map(s => ({ translations: [{ text: `[译] ${s}` }] })));
    };
    const report = await translateBlocksBatch(items, {
      engine: 'edge',
      fetchFn: countingFlaky,
      lookupFn: publicLookup,
      maxRetries: 1,
      retryDelayMs: 1,
      onBlockError: key => errors.push(key),
    });
    expect(report.results.map(r => r.key).sort()).toEqual(['ok1', 'ok2']);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0].key).toBe('bad');
    expect(report.failed[0].message).toContain('upstream exploded');
    expect(errors).toEqual(['bad']);
    expect(badCalls).toBe(2);
  });

  it('retries transient failures and succeeds on a later attempt', async () => {
    let edgeCalls = 0;
    const flakyOnce: FetchLike = async (url, init) => {
      edgeCalls += 1;
      if (edgeCalls === 1) return jsonRes({ error: { message: 'Too Many Requests' } }, 429);
      return edgeFetch(url, init);
    };
    const errors: string[] = [];
    const report = await translateBlocksBatch(
      [{ key: 'b0', text: 'Transient throttling should not lose this sentence.' }],
      { engine: 'edge', fetchFn: flakyOnce, lookupFn: publicLookup, maxRetries: 2, retryDelayMs: 1, onBlockError: k => errors.push(k) },
    );
    expect(report.failed).toEqual([]);
    expect(report.results[0]?.text.startsWith('[译] ')).toBe(true);
    expect(errors).toEqual([]);
    expect(edgeCalls).toBe(2);
  });

  it('gives up after maxRetries on a persistent transient failure', async () => {
    let calls = 0;
    const always429: FetchLike = async () => {
      calls += 1;
      return jsonRes({}, 429);
    };
    const report = await translateBlocksBatch(
      [{ key: 'b0', text: 'Persistent throttling for the retry budget test.' }],
      { engine: 'edge', fetchFn: always429, lookupFn: publicLookup, maxRetries: 2, retryDelayMs: 1 },
    );
    expect(calls).toBe(3);
    expect(report.results).toEqual([]);
    expect(report.failed[0]?.key).toBe('b0');
  });

  it('does not retry quota or configuration errors', async () => {
    let calls = 0;
    const quota: FetchLike = async () => {
      calls += 1;
      return jsonRes({ responseStatus: 403, responseDetails: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY', responseData: { translatedText: 'MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY' } });
    };
    const report = await translateBlocksBatch(
      [{ key: 'b0', text: 'Quota exhausted must fail fast without retries.' }],
      { engine: 'mymemory', fetchFn: quota, lookupFn: publicLookup, maxRetries: 3, retryDelayMs: 1 },
    );
    expect(calls).toBe(1);
    expect(report.failed).toHaveLength(1);
    expect(report.failed[0]?.message).toMatch(/AVAILABLE FREE TRANSLATIONS/);
  });

  it('stops during retry backoff when aborted and reports no error', async () => {
    const controller = new AbortController();
    let calls = 0;
    const always429: FetchLike = async () => {
      calls += 1;
      controller.abort();
      return jsonRes({}, 429);
    };
    const errors: string[] = [];
    const report = await translateBlocksBatch(
      [{ key: 'b0', text: 'Abort while waiting for the retry delay.' }],
      { engine: 'edge', fetchFn: always429, lookupFn: publicLookup, maxRetries: 3, retryDelayMs: 50, signal: controller.signal, onBlockError: k => errors.push(k) },
    );
    expect(report.results).toEqual([]);
    expect(report.failed).toEqual([]);
    expect(errors).toEqual([]);
    expect(calls).toBe(1);
  });

  it('dedupes repeated keys and skips empty blocks', async () => {
    let calls = 0;
    const counting: FetchLike = async (url, init) => {
      calls += 1;
      return edgeFetch(url, init);
    };
    const seen: string[] = [];
    const report = await translateBlocksBatch(
      [
        { key: 'b0', text: 'First occurrence of the duplicated key.' },
        { key: 'b0', text: 'Second occurrence must be ignored.' },
        { key: 'b1', text: '   ' },
      ],
      { engine: 'edge', fetchFn: counting, lookupFn: publicLookup, onBlockResult: r => seen.push(r.key) },
    );
    expect(report.results.map(r => r.key)).toEqual(['b0']);
    expect(report.failed).toEqual([]);
    expect(calls).toBe(1);
  });

  it('caches per block and reports fromCache on the second run', async () => {
    const cacheMap = new Map<string, { translatedText: string; terms: Array<[string, string]>; engine: string }>();
    const cache = {
      getCachedTranslation: (k: string) => cacheMap.get(k) ?? null,
      putCachedTranslation: (k: string, _s: string, t: string, e: string, terms: Array<[string, string]>) => {
        cacheMap.set(k, { translatedText: t, terms, engine: e });
      },
    };
    let calls = 0;
    const counting: FetchLike = async (url, init) => {
      calls += 1;
      return edgeFetch(url, init);
    };
    const items = [
      { key: 'b0', text: 'Cached sentence alpha for translation.' },
      { key: 'b1', text: 'Cached sentence beta for translation.' },
    ];
    const first = await translateBlocksBatch(items, { engine: 'edge', fetchFn: counting, lookupFn: publicLookup, cache });
    expect(first.results.every(r => !r.fromCache)).toBe(true);
    const callsAfterFirst = calls;
    const second = await translateBlocksBatch(items, { engine: 'edge', fetchFn: counting, lookupFn: publicLookup, cache });
    expect(second.results.every(r => r.fromCache)).toBe(true);
    expect(calls).toBe(callsAfterFirst);
  });

  it('stops early when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const counting: FetchLike = async (url, init) => {
      calls += 1;
      return edgeFetch(url, init);
    };
    const report = await translateBlocksBatch(
      [{ key: 'b0', text: 'Never translated because aborted.' }],
      { engine: 'edge', fetchFn: counting, lookupFn: publicLookup, signal: controller.signal },
    );
    expect(report.results).toEqual([]);
    expect(report.failed).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe('acquireOpenAccessPdf (reference import → download)', () => {
  const pdfBytes = () => new TextEncoder().encode('%PDF-1.7\n% open-access copy\n%%EOF');
  const pdfRes = () => new Response(pdfBytes(), { status: 200, headers: { 'content-type': 'application/pdf' } });
  const htmlRes = () => new Response('<html>paywall</html>', { status: 200, headers: { 'content-type': 'text/html' } });

  it('walks the arXiv mirrors in order and succeeds at export.arxiv.org when arxiv.org fails', async () => {
    const seen: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      seen.push(url);
      if (url.startsWith('https://export.arxiv.org/pdf/')) return pdfRes();
      if (url.startsWith('https://arxiv.org/pdf/')) return jsonRes({}, 503);
      throw new Error('unexpected url ' + url);
    };
    const res = await acquireOpenAccessPdf({ title: 'LIBERO', arxivId: '2306.03310' }, { fetchFn, lookupFn: publicLookup });
    expect(res.source).toBe('arxiv-export');
    expect(new TextDecoder().decode(res.bytes)).toContain('%PDF-');
    expect(seen).toEqual(['https://export.arxiv.org/pdf/2306.03310']);
    expect(res.attempts.map(a => a.ok)).toEqual([true]);
  });

  it('falls back from export.arxiv.org to arxiv.org when the mirror fails', async () => {
    const seen: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      seen.push(url);
      if (url.startsWith('https://export.arxiv.org/pdf/')) return jsonRes({}, 503);
      if (url.startsWith('https://arxiv.org/pdf/')) return pdfRes();
      throw new Error('unexpected url ' + url);
    };
    const res = await acquireOpenAccessPdf({ title: 'LIBERO', arxivId: '2306.03310' }, { fetchFn, lookupFn: publicLookup });
    expect(res.source).toBe('arxiv');
    expect(seen).toEqual(['https://export.arxiv.org/pdf/2306.03310', 'https://arxiv.org/pdf/2306.03310']);
    expect(res.attempts.map(a => a.ok)).toEqual([false, true]);
  });

  it('discovers a publisher OA copy through OpenAlex by DOI and prefers the candidate link', async () => {
    const seen: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      seen.push(url);
      if (url.startsWith('https://api.openalex.org/works/https://doi.org/')) {
        return jsonRes({ title: 'LIBERO', doi: '10.48550/arxiv.2306.03310', open_access: { is_oa: true }, best_oa_location: { pdf_url: 'https://proceedings.mlr.press/v229/liu23b/liu23b.pdf' }, locations: [] });
      }
      if (url.startsWith('https://api.semanticscholar.org/')) return jsonRes({}, 429);
      if (url === 'https://proceedings.mlr.press/v229/liu23b/liu23b.pdf') return pdfRes();
      return htmlRes();
    };
    const res = await acquireOpenAccessPdf({ title: 'LIBERO', doi: '10.48550/arxiv.2306.03310', openAccessPdfUrl: 'https://example.com/broken.pdf' }, { fetchFn, lookupFn: publicLookup });
    expect(res.source).toBe('openalex');
    expect(res.url).toBe('https://proceedings.mlr.press/v229/liu23b/liu23b.pdf');
    /* Discovery runs first, then the links are tried in order: candidate link, OpenAlex copy. */
    expect(res.attempts.map(a => a.url)).toEqual(['https://example.com/broken.pdf', 'https://proceedings.mlr.press/v229/liu23b/liu23b.pdf']);
    expect(seen.some(u => u.includes('api.openalex.org'))).toBe(true);
  });

  it('rejects HTML bodies and names every failed source in the error', async () => {
    const fetchFn: FetchLike = async () => htmlRes();
    await expect(acquireOpenAccessPdf({ title: 'Some paper', arxivId: '2401.00001' }, { fetchFn, lookupFn: publicLookup }))
      .rejects.toMatchObject({ code: 'NO_PDF' });
    try {
      await acquireOpenAccessPdf({ title: 'Some paper', arxivId: '2401.00001' }, { fetchFn, lookupFn: publicLookup });
    } catch (err) {
      expect((err as Error).message).toContain('export.arxiv.org');
      expect((err as Error).message).toContain('arxiv.org');
      expect((err as Error).message).toContain('不是有效 PDF');
    }
  });

  it('title-only hints need a close OpenAlex title match before any download', async () => {
    const seen: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      seen.push(url);
      if (url.startsWith('https://api.openalex.org/works?search=')) {
        return jsonRes({ results: [{ title: 'A completely different article about robots', publication_year: 2020, doi: '10.1/x', open_access: { is_oa: true }, best_oa_location: { pdf_url: 'https://example.com/wrong.pdf' }, locations: [] }] });
      }
      return htmlRes();
    };
    await expect(acquireOpenAccessPdf({ title: 'LIBERO: Benchmarking Knowledge Transfer for Lifelong Robot Learning', year: 2023 }, { fetchFn, lookupFn: publicLookup }))
      .rejects.toMatchObject({ code: 'NO_PDF' });
    expect(seen.some(u => u === 'https://example.com/wrong.pdf')).toBe(false);
  });

  it('honours a process-wide default fetch when no fetchFn is passed', async () => {
    const calls: string[] = [];
    setDefaultFetch(async (url) => { calls.push(url); return jsonRes({ ok: true }); });
    try {
      await safeFetchBytes('https://example.com/data', { lookupFn: publicLookup });
      expect(calls).toEqual(['https://example.com/data']);
    } finally {
      setDefaultFetch(null);
    }
  });

  it('keeps a slow but steady body streaming past the header timeout, aborts only on a stall', async () => {
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        for (let i = 0; i < 8; i += 1) {
          await new Promise(r => setTimeout(r, 40));
          controller.enqueue(new TextEncoder().encode(`%PDF-${i} `));
        }
        controller.close();
      },
    });
    const slowSteady: FetchLike = async () => new Response(stream, { status: 200 });
    const dl = await downloadOpenAccessPdf('https://example.com/slow.pdf', {
      fetchFn: slowSteady, lookupFn: publicLookup, timeoutMs: 100, stallMs: 300,
    });
    expect(dl.totalBytes).toBeGreaterThan(20);

    let pulled = 0;
    const stalling = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled === 1) controller.enqueue(new TextEncoder().encode('%PDF-1.7 first bytes'));
        /* then never enqueue again */
      },
    });
    const stallFetch: FetchLike = async () => new Response(stalling, { status: 200 });
    await expect(downloadOpenAccessPdf('https://example.com/stall.pdf', {
      fetchFn: stallFetch, lookupFn: publicLookup, timeoutMs: 1000, stallMs: 150,
    })).rejects.toMatchObject({ code: 'TIMEOUT', message: expect.stringContaining('没有收到数据') });
  });
});

describe('LLM streaming, prompt grounding and citation tokens', () => {
  it('parses SSE across arbitrary multi-byte UTF-8 splits, CRLF and [DONE]', () => {
    const sse = [
      ': keepalive\r\n',
      'data: {"choices":[{"delta":{"reasoning_content":"思考中"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"你好，注意力"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"机制 [p.2]"}}]}\r\n\r\n',
      'data: [DONE]\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"不应出现"}}]}\n\n',
    ].join('');
    const bytes = new TextEncoder().encode(sse);
    const deltas: string[] = [];
    const reasoning: string[] = [];
    const parser = createSseChatParser({ onDelta: t => deltas.push(t), onReasoning: t => reasoning.push(t) });
    // Push one byte at a time (worst-case UTF-8 split)
    for (let i = 0; i < bytes.length; i += 1) parser.push(bytes.subarray(i, i + 1));
    parser.end();
    expect(reasoning.join('')).toBe('思考中');
    expect(deltas.join('')).toBe('你好，注意力机制 [p.2]');
    expect(parser.fullText()).toBe('你好，注意力机制 [p.2]');
  });

  it('streamOpenAiChat streams SSE from OpenAI-compatible endpoint and falls back on JSON response', async () => {
    let lastUrl = '';
    let lastBody: Record<string, unknown> = {};
    const sseBytes = new TextEncoder().encode(
      'data: {"choices":[{"delta":{"content":"第一段"}}]}\n\ndata: {"choices":[{"delta":{"content":"第二段"}}]}\n\ndata: [DONE]\n\n',
    );
    const fetchStream: FetchLike = async (url, init) => {
      lastUrl = url;
      lastBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const mid = Math.floor(sseBytes.length / 2);
      return sseStreamRes([sseBytes.subarray(0, mid), sseBytes.subarray(mid)]);
    };
    const chunks: string[] = [];
    const r1 = await streamOpenAiChat(
      { baseUrl: 'http://127.0.0.1:11434/v1/', model: 'qwen2.5', apiKey: null, messages: [{ role: 'user', content: 'hi' }], fetchFn: fetchStream, lookupFn: publicLookup },
      { onDelta: d => chunks.push(d) },
    );
    expect(lastUrl).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(lastBody.stream).toBe(true);
    expect(r1.text).toBe('第一段第二段');
    expect(chunks.join('')).toBe('第一段第二段');

    const fetchJsonOnly: FetchLike = async () => jsonRes({ choices: [{ message: { content: '非流式回复' } }] });
    const r2 = await streamOpenAiChat(
      { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'sk-abc', messages: [{ role: 'user', content: 'hi' }], fetchFn: fetchJsonOnly, lookupFn: publicLookup },
    );
    expect(r2.text).toBe('非流式回复');

    // Error body echoing the API key must be redacted
    const fetchEchoKey: FetchLike = async (_u, init) => {
      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
      return jsonRes({ error: { message: `Invalid key: ${auth.replace('Bearer ', '')}` } }, 401);
    };
    const err = await streamOpenAiChat(
      { baseUrl: 'https://api.deepseek.com/v1', model: 'm', apiKey: 'sk-supersecret999', messages: [{ role: 'user', content: 'hi' }], fetchFn: fetchEchoKey, lookupFn: publicLookup },
    ).catch(e => e as ServiceError);
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as Error).message).not.toContain('sk-supersecret999');
  });

  it('selects relevant passages with page anchors and splits citation segments safely', () => {
    const pages = [
      { pageIndex: 0, text: 'Introduction to protein folding and sequence alignment methods.'.repeat(30) },
      { pageIndex: 1, text: 'Experimental setup using standard datasets and GPUs.'.repeat(30) },
      { pageIndex: 2, text: 'Attention Is All You Need introduces self-attention mechanisms with multi-head scaled dot-product attention replacing recurrence entirely.'.repeat(10) },
    ];
    const selected = selectRelevantPassages('How does self-attention replace recurrence?', pages, { topK: 2 });
    expect(selected.length).toBeGreaterThan(0);
    expect(selected[0].pageIndex).toBe(2);
    expect(selected[0].pageNumber).toBe(3);
    expect(selected[0].tag).toBe('[p.3]');

    const msgs = buildPaperQaMessages({
      question: 'What replaces recurrence?', paperTitle: 'Attention Is All You Need', passages: selected,
    });
    expect(msgs[0].role).toBe('system');
    expect(msgs.map(m => m.content).join('\n')).toContain('[p.3]');

    const segs = splitCitationSegments('方法提升精度 [p.3]，见【p.1】与 <b>加粗</b>。');
    const cites = segs.filter(s => s.type === 'cite');
    expect(cites.map(c => (c as { pageIndex: number }).pageIndex)).toEqual([2, 0]);
    expect(segs.some(s => s.type === 'text' && s.text.includes('<b>'))).toBe(true);

    const overview = buildLocalPaperOverview({
      title: 'Test Paper',
      sections: [{ title: 'Method', level: 1, page: 1, text: 'We propose a novel architecture for sequence modeling that scales linearly.' }],
      keySentences: [{ kind: 'contribution', text: 'We propose a novel architecture that outperforms strong baselines on standard benchmarks.', page: 2 }],
      captions: [{ kind: 'table', label: 'Table 1', text: 'Main benchmark results comparing different models.', page: 5 }],
      pageCount: 10,
    });
    expect(overview.isLocalRuleBased).toBe(true);
    expect(overview.notice).toContain('本地规则提取');
    expect(overview.groups.flatMap(g => g.points).every(p => p.pageIndex === null || (p.pageIndex >= 0 && p.pageIndex < 10))).toBe(true);
  });
});
