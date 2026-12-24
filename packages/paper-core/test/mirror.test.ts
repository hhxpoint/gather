import { describe, expect, it } from 'vitest';
import { selectMirrorBlocks, isTranslatableMirrorText } from '../src/mirror';
import type { ClassifiedBlock } from '../src/structure';
import type { Block, Line, TextToken } from '../src/types';

function makeBlock(text: string, role: ClassifiedBlock['role'], opts: { y?: number; fontSize?: number; rotated?: boolean } = {}): ClassifiedBlock {
  const y = opts.y ?? 400;
  const fontSize = opts.fontSize ?? 10;
  const height = 14;
  const tokens: TextToken[] = text.split(' ').filter(Boolean).map(str => ({
    str: `${str} `,
    x: 54,
    y,
    width: 6 * str.length,
    height,
    fontSize,
    fontName: 'Times',
    hasEOL: true,
    rotated: opts.rotated,
  }));
  const line: Line = { x: 54, y, width: 400, height, tokens, text, fontSize, centerX: 254 };
  const block: Block = { x: 54, y, width: 400, height, lines: [line], text, fontSize };
  return { ...block, role, level: role === 'heading' ? 1 : 0 };
}

describe('selectMirrorBlocks', () => {
  it('keeps prose blocks with stable keys and geometry', () => {
    const blocks = [
      makeBlock('Attention mechanisms let a model focus on relevant parts of the input sequence.', 'body'),
      makeBlock('Figure 1: Overall architecture of the transformer.', 'caption', { y: 300 }),
    ];
    const mirror = selectMirrorBlocks(blocks);
    expect(mirror.map(b => b.key)).toEqual(['b0', 'b1']);
    expect(mirror[0].rect).toEqual({ x: 54, y: 400, width: 400, height: 14 });
    expect(mirror[0].fontSize).toBe(10);
    expect(mirror[1].role).toBe('caption');
  });

  it('drops equation, header, footer, reference and unknown roles', () => {
    const blocks = [
      makeBlock('L = softmax(QK^T / sqrt(d)) V is the scaled attention output equation form.', 'equation'),
      makeBlock('arXiv:2401.01234v3 preprint submitted to proceedings of the conference series.', 'header'),
      makeBlock('Proceedings page number twelve of the conference proceedings volume.', 'footer', { y: 30 }),
      makeBlock('Vaswani, A. et al. Attention is all you need. In Advances in Neural Information Processing Systems.', 'reference'),
      makeBlock('Some undetermined fragment of text that appears on the scanned page region.', 'unknown'),
    ];
    expect(selectMirrorBlocks(blocks)).toEqual([]);
  });

  it('drops blocks with degenerate geometry', () => {
    const block = makeBlock('Scaling laws describe how model performance improves with more data.', 'body');
    (block as { width: number }).width = 0;
    expect(selectMirrorBlocks([block])).toEqual([]);
  });

  it('keeps single-word headings, drops author lines and bare contact lines, keeps prose that merely contains a URL', () => {
    const blocks = [
      makeBlock('Introduction', 'heading', { fontSize: 12 }),
      makeBlock('Jonathan Ho', 'body'),
      makeBlock('jonathanho@berkeley.edu ajayj@berkeley.edu pabbeel@cs.berkeley.edu', 'body'),
      makeBlock('Code and checkpoints are available at https://github.com/hojonathanho/diffusion.', 'body'),
    ];
    const mirror = selectMirrorBlocks(blocks);
    expect(mirror.map(b => b.key)).toEqual(['b0', 'b3']);
    expect(mirror[0].fontSize).toBe(12);
    expect(mirror[0].lineCount).toBe(1);
  });

  it('uses the character-weighted font size so titles keep their large size', () => {
    const block = makeBlock('Denoising Diffusion Probabilistic Models', 'title', { fontSize: 17 });
    block.lines[0].tokens.push({ str: '1', x: 300, y: 740, width: 4, height: 7, fontSize: 8, fontName: 'Times', hasEOL: true, rotated: false });
    block.fontSize = 8;
    const [mirror] = selectMirrorBlocks([block]);
    expect(mirror?.fontSize).toBe(17);
  });

  it('drops non-prose and rotated text', () => {
    const blocks = [
      makeBlock('12345 67890 12345 67890 12345', 'body'),
      makeBlock('Attention is all you need.', 'body', { rotated: true }),
    ];
    expect(selectMirrorBlocks(blocks)).toEqual([]);
  });

  it('normalises whitespace in the returned text', () => {
    const block = makeBlock('Scaling laws describe how model performance improves with more data.', 'body');
    (block as { text: string }).text = 'Scaling  laws\tdescribe how model performance\nimproves with more data.';
    const [mirror] = selectMirrorBlocks([block]);
    expect(mirror?.text).toBe('Scaling laws describe how model performance improves with more data.');
  });
});

describe('isTranslatableMirrorText', () => {
  it('requires enough Latin letters', () => {
    expect(isTranslatableMirrorText('short')).toBe(false);
    expect(isTranslatableMirrorText('0123456789 0123456789')).toBe(false);
    expect(isTranslatableMirrorText('The transformer reads the whole sequence at once.')).toBe(true);
  });
});
