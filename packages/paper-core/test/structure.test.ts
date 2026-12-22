import { describe, expect, it } from 'vitest';
import {
  classifyBlock,
  estimateBodyFontSize,
  splitReferences,
  parseReference,
  buildOutline,
  type StructureOptions,
} from '../src/structure';
import type { Block, Line } from '../src/types';

function makeBlock(text: string, fontSize: number, lines: number, y = 400, height = 14): Block {
  const fakeLines: Line[] = Array.from({ length: lines }, (_, index) => ({
    x: 54,
    y: y - index * height,
    width: 400,
    height,
    tokens: [],
    text: index === 0 ? text : `continuation ${index}`,
    fontSize,
    centerX: 254,
  }));
  return { x: 54, y, width: 400, height: lines * height, lines: fakeLines, text, fontSize };
}

const options: StructureOptions = { bodyFontSize: 10, pageHeight: 792 };

describe('classifyBlock', () => {
  it('recognises numbered headings', () => {
    const block = makeBlock('3.2 Experimental Setup', 11, 1);
    const result = classifyBlock(block, 2, [block], options);
    expect(result.role).toBe('heading');
    expect(result.level).toBe(2);
  });

  it('recognises keyword headings without numbers', () => {
    const block = makeBlock('Related Work', 12, 1);
    expect(classifyBlock(block, 3, [block], options).role).toBe('heading');
  });

  it('recognises figure and table captions', () => {
    expect(classifyBlock(makeBlock('Figure 3: Overview of the proposed pipeline.', 9, 2), 5, [], options).role).toBe('caption');
    expect(classifyBlock(makeBlock('Table 1. Ablation results on three benchmarks.', 9, 2), 5, [], options).role).toBe('caption');
  });

  it('recognises reference entries', () => {
    const text = '[12] J. Smith et al. Learned layout analysis. In CVPR, 2021. https://doi.org/10.1000/xyz123';
    expect(classifyBlock(makeBlock(text, 9, 2), 8, [], options).role).toBe('reference');
  });

  it('marks short strips at the top as headers and bottom as footers', () => {
    const header = makeBlock('arXiv:2401.01234v3  [cs.CL]  5 Jun 2024', 8, 1, 760);
    const footer = makeBlock('7', 9, 1, 30);
    expect(classifyBlock(header, 0, [header], options).role).toBe('header');
    expect(classifyBlock(footer, 1, [footer], options).role).toBe('footer');
  });

  it('treats the largest opening block as the document title', () => {
    const blocks = [
      makeBlock('Attention Is All You Need', 20, 2, 700),
      makeBlock('Ashish Vaswani, Noam Shazeer ...', 11, 1, 660),
      makeBlock('Abstract', 12, 1, 620),
    ];
    expect(classifyBlock(blocks[0], 0, blocks, options).role).toBe('title');
  });

  it('leaves ordinary paragraphs as body', () => {
    const block = makeBlock('The dominant sequence transduction models are based on recurrent or convolutional networks.', 10, 3);
    expect(classifyBlock(block, 4, [block], options).role).toBe('body');
  });
});

describe('estimateBodyFontSize', () => {
  it('picks the character-weighted median font size', () => {
    const lines: Line[] = [
      { x: 0, y: 0, width: 100, height: 10, tokens: [], text: 'a'.repeat(80), fontSize: 10, centerX: 50 },
      { x: 0, y: 0, width: 100, height: 10, tokens: [], text: 'b'.repeat(80), fontSize: 10, centerX: 50 },
      { x: 0, y: 0, width: 100, height: 18, tokens: [], text: 'Title', fontSize: 18, centerX: 50 },
    ];
    expect(estimateBodyFontSize(lines)).toBe(10);
  });
});

describe('splitReferences', () => {
  it('splits bracket-numbered reference lists', () => {
    const text = '[1] A. Author. First paper. 2019. [2] B. Author. Second paper. https://doi.org/10.1234/abc 2020. [3] C. Author. Third.';
    const entries = splitReferences(text);
    expect(entries).toHaveLength(3);
    expect(entries[0].startsWith('[1]')).toBe(true);
    expect(entries[2]).toContain('Third');
  });

  it('falls back to "n." numbering', () => {
    const text = '1. First reference with enough text to count. 2. Second reference also long enough.';
    const entries = splitReferences(text);
    expect(entries.length).toBeGreaterThanOrEqual(2);
  });
});

describe('parseReference', () => {
  it('extracts DOI, arXiv id and year', () => {
    const result = parseReference('[7] Devlin et al. BERT. arXiv:1810.04805, 2019. doi:10.5555/3295222');
    expect(result.arxiv).toBe('1810.04805');
    expect(result.year).toBe(2019);
    expect(result.doi).toBe('10.5555/3295222');
  });

  it('returns nulls when identifiers are absent', () => {
    const result = parseReference('Some anonymous note without identifiers.');
    expect(result.doi).toBeNull();
    expect(result.arxiv).toBeNull();
    expect(result.year).toBeNull();
  });
});

describe('buildOutline', () => {
  it('builds a levelled outline from classified headings', () => {
    const blocks = [
      { ...makeBlock('A Great Paper', 20, 2, 700), role: 'title' as const, level: 0, page: 0 },
      { ...makeBlock('1 Introduction', 12, 1, 600), role: 'heading' as const, level: 1, page: 0 },
      { ...makeBlock('2.1 Data', 11, 1, 500), role: 'heading' as const, level: 2, page: 1 },
      { ...makeBlock('Body text here', 10, 3, 400), role: 'body' as const, level: 0, page: 1 },
    ];
    const outline = buildOutline(blocks as never);
    expect(outline).toHaveLength(3);
    expect(outline[1].title).toBe('Introduction');
    expect(outline[2].level).toBe(2);
    expect(outline[2].page).toBe(1);
  });
});
