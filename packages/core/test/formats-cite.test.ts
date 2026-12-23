import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  biblioFromPaper,
  formatBibliography,
  formatCitation,
  formatCitationForClipboard,
  formatInTextCitation,
  latexToUnicode,
  normalizeDoi,
  normalizeArxivId,
  parseBibtex,
  parseCslJson,
  parseRis,
  serializeBibtex,
  serializeCslJson,
  serializeRis,
  splitBibtexAuthors,
  compactNumberRanges,
  type BibliographicItem,
} from '../src/index';

describe('identifiers & author helpers', () => {
  it('normalizes DOIs and arXiv IDs and rejects garbage', () => {
    expect(normalizeDoi('https://doi.org/10.1038/S41586-021-03819-2.')).toBe('10.1038/s41586-021-03819-2');
    expect(normalizeDoi('doi: 10.48550/arXiv.1706.03762')).toBe('10.48550/arxiv.1706.03762');
    expect(normalizeDoi('not a doi')).toBeNull();
    expect(normalizeArxivId('https://arxiv.org/pdf/1706.03762v7.pdf')).toBe('1706.03762');
    expect(normalizeArxivId('cs.AI/0301001')).toBe('cs.AI/0301001');
    expect(normalizeArxivId('banana')).toBeNull();
  });

  it('splits BibTeX authors on top-level "and" only', () => {
    const raw = 'Vaswani, Ashish and Shazeer, Noam and {Research and Development Lab}';
    expect(splitBibtexAuthors(raw)).toEqual(['Vaswani, Ashish', 'Shazeer, Noam', '{Research and Development Lab}']);
  });
});

describe('BibTeX parser and serializer', () => {
  it('handles nested braces, quotes, # concatenation, @string, month macros and crossref', () => {
    const bib = `
@string{jmlr = "Journal of Machine Learning Research"}
@comment{ this is ignored { nested } text }
@string{prefix = "Advances in "}
@proceedings{neurips2023,
  title = {Advances in Neural Information Processing Systems 36},
  year = 2023,
  publisher = {Curran Associates}
}
@inproceedings{vaswani2017attention,
  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},
  title = {Attention Is {All} You Need for {GPT-4}},
  booktitle = prefix # "Neural Information Processing Systems",
  crossref = {neurips2023},
  pages = {5998--6008},
  month = oct,
  note = "A {quoted} \\"inner\\" test"
}
@article{godel2020,
  author = {G{\\"o}del, Kurt and H{\\'e}non, Michel and Stra{\\ss}e, Test},
  title = {On $\\alpha$-Values & \\textbf{Bold} Claims: 100\\% Pure},
  journal = jmlr,
  volume = {21},
  number = {3},
  year = "2020" # "",
  pages = {1--20},
  doi = {https://doi.org/10.5555/TEST.123}
}
@misc{arxivpreprint,
  author = {Doe, Jane},
  title = {A Preprint Study},
  eprint = {1706.03762},
  archivePrefix = {arXiv},
  year = {2017}
}
`;
    const items = parseBibtex(bib);
    expect(items).toHaveLength(4);

    const conf = items.find(i => i.title === 'Attention Is All You Need for GPT-4')!;
    expect(conf).toBeTruthy();
    expect(conf.itemType).toBe('conference');
    expect(conf.authors).toHaveLength(8);
    expect(conf.authors[0]).toBe('Ashish Vaswani');
    expect(conf.venue).toBe('Advances in Neural Information Processing Systems');
    expect(conf.year).toBe(2023); // inherited from crossref parent
    expect(conf.publisher).toBe('Curran Associates'); // inherited from crossref parent
    expect(conf.pageRange).toBe('5998-6008');
    expect(conf.dateText).toBe('2023-10');
    expect(conf.citekey).toBe('vaswani2017attention');

    const art = items.find(i => i.title.includes('α-Values'))!;
    expect(art.title).toBe('On α-Values & Bold Claims: 100% Pure');
    expect(art.authors).toEqual(['Kurt Gödel', 'Michel Hénon', 'Test Straße']);
    expect(art.venue).toBe('Journal of Machine Learning Research');
    expect(art.volume).toBe('21');
    expect(art.issue).toBe('3');
    expect(art.doi).toBe('10.5555/test.123');

    const pre = items.find(i => i.arxivId === '1706.03762')!;
    expect(pre.itemType).toBe('preprint');
  });

  it('round-trips BibTeX serialization with escaping and unique citekeys', () => {
    const input: BibliographicItem[] = [
      {
        itemType: 'journal', title: 'Scaling Laws & Data_Processing: 50% Improvements', authors: ['Jane Doe', 'John Smith'],
        year: 2022, venue: 'Nature & Science', volume: '10', issue: '2', pageRange: '100-110',
        doi: '10.1000/abc', abstract: 'Abstract {with} braces', keywords: ['scaling', 'data'],
      },
      {
        itemType: 'journal', title: 'Scaling Laws (Part II)', authors: ['Jane Doe'],
        year: 2022, venue: 'Nature', doi: '10.1000/def',
      },
    ];
    const ser = serializeBibtex(input);
    const parsed = parseBibtex(ser);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].title).toBe(input[0].title);
    expect(parsed[0].authors).toEqual(input[0].authors);
    expect(parsed[0].venue).toBe('Nature & Science');
    expect(parsed[0].pageRange).toBe('100-110');
    expect(parsed[0].doi).toBe('10.1000/abc');
    const keys = [...ser.matchAll(/@\w+\{([^,]+),/g)].map(m => m[1]);
    expect(new Set(keys.map(k => k.toLowerCase())).size).toBe(2);
  });

  it('crossref inherits publication fields and booktitle fallback but never parent title/author/doi', () => {
    const bib = `
@proceedings{proc23, title = {Proceedings of Foo}, author = {Parent Editor}, year = {2023}, publisher = {ACM}, doi = {10.1145/parent}}
@inproceedings{childA, title = {Child Paper}, crossref = {proc23}}
`;
    const items = parseBibtex(bib);
    const child = items.find(i => i.citekey === 'childA')!;
    expect(child.title).toBe('Child Paper');
    expect(child.venue).toBe('Proceedings of Foo'); // from parent title -> booktitle
    expect(child.year).toBe(2023);
    expect(child.publisher).toBe('ACM');
    expect(child.doi).toBeNull(); // parent DOI never inherited
    expect(child.authors).toEqual([]); // parent author never inherited
  });

  it('latexToUnicode handles accent and symbol variants', () => {
    expect(latexToUnicode('{\\"a}')).toBe('ä');
    expect(latexToUnicode('\\"{o}')).toBe('ö');
    expect(latexToUnicode("J. R. R. Tolkien's \\emph{Silmarillion}")).toBe("J. R. R. Tolkien's Silmarillion");
  });
});

describe('RIS parser and serializer', () => {
  it('parses multi-record RIS with continuation lines and missing ER boundaries', () => {
    const ris = [
      'TY  - JOUR',
      'TI  - Deep Learning',
      '  for Representation',
      'AU  - LeCun, Yann',
      'AU  - Bengio, Yoshua',
      'PY  - 2015/05/28',
      'JF  - Nature',
      'VL  - 521',
      'IS  - 7553',
      'SP  - 436',
      'EP  - 444',
      'DO  - 10.1038/nature14539',
      'KW  - machine learning; deep learning',
      'SN  - 0028-0836',
      'ER  - ',
      '',
      'TY  - CONF',
      'T1  - Attention Is All You Need',
      'AU  - Ashish Vaswani',
      'AU  - Noam Shazeer',
      'T2  - NeurIPS',
      'Y1  - 2017',
      'UR  - https://arxiv.org/abs/1706.03762',
    ].join('\n');
    const items = parseRis(ris);
    expect(items).toHaveLength(2);
    expect(items[0].title).toBe('Deep Learning for Representation');
    expect(items[0].authors).toEqual(['Yann LeCun', 'Yoshua Bengio']);
    expect(items[0].year).toBe(2015);
    expect(items[0].dateText).toBe('2015/05/28');
    expect(items[0].pageRange).toBe('436-444');
    expect(items[0].issn).toBe('0028-0836');
    expect(items[0].itemType).toBe('journal');
    expect(items[1].itemType).toBe('conference');
    expect(items[1].venue).toBe('NeurIPS');
    expect(items[1].arxivId).toBe('1706.03762');
  });

  it('round-trips RIS including CJK author names without inserting commas', () => {
    const src: BibliographicItem[] = [{
      itemType: 'journal', title: '中文标题测试', authors: ['王伟', '李娜', 'Yann LeCun'], year: 2024,
      venue: '计算机学报', volume: '47', issue: '3', pageRange: '100-120', doi: '10.11897/test.2024.001',
    }];
    const parsed = parseRis(serializeRis(src));
    expect(parsed[0].authors).toEqual(['王伟', '李娜', 'Yann LeCun']);
    expect(parsed[0].pageRange).toBe('100-120');
  });
});

describe('CSL JSON parser and serializer', () => {
  it('supports array, {items}, single object, literal authors, CJK names and Citation Key', () => {
    const arr = parseCslJson(JSON.stringify([
      {
        id: 'ref1', type: 'paper-conference', title: 'Attention Is All You Need',
        author: [{ family: 'Vaswani', given: 'Ashish' }, { literal: 'DeepMind Team' }, { family: '王', given: '伟' }],
        'container-title': 'NeurIPS', issued: { 'date-parts': [[2017, 12]] }, page: '5998-6008',
        DOI: '10.5555/3295222.3295349', keyword: ['attention', 'sequence modeling'],
        extra: 'Some note\nCitation Key: vaswani2017attention',
      },
    ]));
    expect(arr[0].authors).toEqual(['Ashish Vaswani', 'DeepMind Team', '王伟']);
    expect(arr[0].dateText).toBe('2017-12');
    expect(arr[0].itemType).toBe('conference');
    expect(arr[0].citekey).toBe('vaswani2017attention');
    expect(arr[0].keywords).toEqual(['attention', 'sequence modeling']);

    const single = parseCslJson({ type: 'article', title: 'Solo' });
    expect(single).toHaveLength(1);

    const wrapped = parseCslJson({ items: [{ type: 'book', title: 'Book T', ISBN: ['978-0-123-45678-9'] }] });
    expect(wrapped[0].isbn).toBe('978-0-123-45678-9');

    const arxivCsl = parseCslJson([{ type: 'posted-content', title: 'Pre', 'call-number': 'arXiv:2301.00001v3' }]);
    expect(arxivCsl[0].arxivId).toBe('2301.00001');
    expect(arxivCsl[0].itemType).toBe('preprint');

    expect(() => parseCslJson('{bad json')).toThrow();

    const rt = parseCslJson(serializeCslJson(arr));
    expect(rt[0].authors).toEqual(arr[0].authors);
    expect(rt[0].title).toBe(arr[0].title);
    expect(rt[0].doi).toBe(arr[0].doi);
  });

  it('adapts from PaperRecord-like objects', () => {
    const b = biblioFromPaper({ title: 'T', itemType: 'journal', authors: ['A B'], year: 2020, extra: { issn: '1234-5678' } });
    expect(b.issn).toBe('1234-5678');
    expect(b.citekey).toBeTruthy();
  });
});

describe('Citation formatting (GB/T 7714, APA 7, IEEE)', () => {
  const vaswani: BibliographicItem = {
    itemType: 'conference',
    title: 'Attention Is All You Need',
    authors: ['Ashish Vaswani', 'Noam Shazeer', 'Niki Parmar', 'Jakob Uszkoreit', 'Llion Jones', 'Aidan N. Gomez', 'Lukasz Kaiser', 'Illia Polosukhin'],
    year: 2017, venue: 'Advances in Neural Information Processing Systems', pageRange: '5998-6008',
    doi: '10.5555/3295222.3295349', arxivId: '1706.03762',
  };

  it('GB/T 7714 numeric vs author-year ordering and >3 author truncation', () => {
    const numeric = formatCitation(vaswani, 'gbt7714');
    expect(numeric).toContain('VASWANI A, SHAZEER N, PARMAR N, et al.');
    expect(numeric).toContain('[C]//');
    expect(numeric).toContain('2017');
    expect(numeric).not.toContain('*');
    expect(numeric).not.toContain('<i>');

    const journalItem: BibliographicItem = {
      itemType: 'journal', title: '深度学习综述', authors: ['张三', '李四', '王五', '赵六'], year: 2020,
      venue: '计算机学报', volume: '43', issue: '1', pageRange: '1-15', doi: '10.11897/xxx',
    };
    const jNum = formatCitation(journalItem, 'gbt7714');
    expect(jNum).toBe('张三, 李四, 王五, 等. 深度学习综述[J]. 计算机学报, 2020, 43(1): 1-15. DOI: 10.11897/xxx.');

    const ay = formatCitation(journalItem, 'gbt7714-ay');
    expect(ay).toBe('张三, 李四, 王五, 等. 2020. 深度学习综述[J]. 计算机学报, 43(1): 1-15. DOI: 10.11897/xxx.');

    const list = formatBibliography([journalItem, journalItem], 'gbt7714');
    expect(list).toContain('[1] ');
    expect(list).toContain('[2] ');
  });

  it('APA 7 italicises journal and volume only, handles >20 authors, and escapes HTML safely', () => {
    const journal: BibliographicItem = {
      itemType: 'journal', title: 'Deep <script>alert(1)</script> learning', authors: ['Yann LeCun', 'Yoshua Bengio', 'Geoffrey Hinton'],
      year: 2015, venue: 'Nature', volume: '521', issue: '7553', pageRange: '436-444', doi: '10.1038/nature14539',
    };
    const clip = formatCitationForClipboard(journal, 'apa7');
    expect(clip.text).not.toContain('<i>');
    expect(clip.text).not.toContain('<script>');
    expect(clip.text).toContain('LeCun, Y., Bengio, Y., & Hinton, G. (2015).');
    expect(clip.html).toContain('<i>Nature</i>');
    expect(clip.html).toContain('<i>521</i>');
    expect(clip.html).not.toContain('<i>7553</i>');
    expect(clip.html).not.toContain('<script>');

    const manyAuthors = Array.from({ length: 22 }, (_, i) => `Author${i + 1} First${i + 1}`);
    const apaMany = formatCitation({ title: 'Many authors', itemType: 'journal', authors: manyAuthors, year: 2021, venue: 'J' }, 'apa7');
    expect(apaMany).toContain('…');
    expect(apaMany).toContain('First22, A.');
    expect(apaMany).not.toContain('First20,');
    expect(apaMany).not.toContain('First21,');
  });

  it('IEEE author truncation and in-text citations', () => {
    const ieee = formatCitation(vaswani, 'ieee');
    expect(ieee).toContain('A. Vaswani et al., "Attention Is All You Need,"');
    expect(ieee).toContain('2017');

    const fewIeee = formatCitation({ title: 'Two', authors: ['Ada Lovelace', 'Alan Turing'], year: 1950, venue: 'Mind' }, 'ieee');
    expect(fewIeee).toContain('A. Lovelace and A. Turing');

    expect(formatInTextCitation(vaswani, 'apa7')).toBe('(Vaswani et al., 2017)');
    expect(formatInTextCitation(vaswani, 'apa7', { narrative: true })).toBe('Vaswani et al. (2017)');
    expect(formatInTextCitation({ title: 'X', authors: ['A Vaswani', 'N Shazeer'], year: 2017 }, 'apa7')).toBe('(Vaswani & Shazeer, 2017)');
    expect(formatInTextCitation({ title: 'X', authors: ['张三', '李四', '王五'], year: 2020 }, 'apa7')).toBe('(张三 等, 2020)');
    expect(formatInTextCitation({ title: 'X' }, 'gbt7714', { numbers: [1, 2, 3, 5] })).toBe('[1–3, 5]');
    expect(compactNumberRanges([5, 4, 3, 2, 1])).toBe('1–5');
  });
});

describe('Browser bundle isolation for @gather/core root', () => {
  it('root export graph never reaches node:* builtins, library/ or services/', () => {
    const srcRoot = resolve(__dirname, '../src');
    const visited = new Set<string>();
    const offenders: string[] = [];

    const visit = (filePath: string) => {
      const norm = filePath.replace(/\\/g, '/');
      if (visited.has(norm)) return;
      visited.add(norm);
      if (norm.includes('/src/library/') || norm.includes('/src/services/')) {
        offenders.push(norm);
        return;
      }
      const text = readFileSync(filePath, 'utf8');
      const importRe = /(?:import|export)\s+(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(text)) !== null) {
        const spec = m[1] ?? m[2];
        if (!spec) continue;
        if (spec.startsWith('node:')) {
          offenders.push(`${norm} -> ${spec}`);
          continue;
        }
        if (spec.startsWith('.')) {
          const base = resolve(filePath, '..', spec);
          const candidates = [base, `${base}.ts`, join(base, 'index.ts')];
          const target = candidates.find(p => {
            try { return statSync(p).isFile(); } catch { return false; }
          });
          if (target) visit(target);
        }
      }
    };
    visit(join(srcRoot, 'index.ts'));
    expect(offenders).toEqual([]);
  });
});
