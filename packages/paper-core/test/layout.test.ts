import { describe, expect, it } from 'vitest';
import { detectColumns, reorderLines, groupBlocks, joinBlockText } from '../src/layout';
import type { Line } from '../src/types';

/** Synthetic line for layout tests: y is the top of the line (higher = further up). */
function line(text: string, x: number, y: number, width: number, fontSize = 10): Line {
  return {
    x,
    y,
    width,
    height: fontSize,
    tokens: [],
    text,
    fontSize,
    centerX: x + width / 2,
  };
}

const PAGE_WIDTH = 612;

function twoColumnPage(): Line[] {
  const lines: Line[] = [
    line('A Title Spanning the Whole Page Width', 60, 740, 492, 18),
    line('Abstract. We study the behaviour of layout detection.', 60, 705, 492),
  ];
  for (let index = 0; index < 20; index += 1) {
    const y = 680 - index * 14;
    lines.push(line(`left column line ${index} with some running text`, 54, y, 240));
    lines.push(line(`right column line ${index} with some running text`, 318, y, 240));
  }
  return lines;
}

function singleColumnPage(): Line[] {
  const lines: Line[] = [];
  for (let index = 0; index < 15; index += 1) {
    lines.push(line(`single column paragraph line ${index}`, 54, 700 - index * 14, 500));
  }
  return lines;
}

describe('detectColumns', () => {
  it('detects a gutter in a synthetic two-column page', () => {
    const result = detectColumns(twoColumnPage(), { pageWidth: PAGE_WIDTH });
    expect(result.twoColumn).toBe(true);
    expect(result.gutterX).not.toBeNull();
    expect(result.gutterX!).toBeGreaterThan(280);
    expect(result.gutterX!).toBeLessThan(330);
    expect(result.columns[0].width).toBeGreaterThan(200);
    expect(result.columns[1].x).toBeGreaterThan(290);
  });

  it('returns single column for a narrow text page', () => {
    const result = detectColumns(singleColumnPage(), { pageWidth: PAGE_WIDTH });
    expect(result.twoColumn).toBe(false);
    expect(result.columns).toHaveLength(1);
  });

  it('does not split pages with too few lines', () => {
    const result = detectColumns([line('only', 54, 700, 240), line('two', 318, 700, 240)], { pageWidth: PAGE_WIDTH });
    expect(result.twoColumn).toBe(false);
  });
});

describe('reorderLines', () => {
  it('reads left column fully before right column, keeping full-width lines in place', () => {
    const page = twoColumnPage();
    const columns = detectColumns(page, { pageWidth: PAGE_WIDTH });
    const ordered = reorderLines(page, columns, { pageWidth: PAGE_WIDTH });
    const texts = ordered.map(entry => entry.text);
    // Title and abstract first (full-width, top).
    expect(texts[0]).toContain('Title');
    expect(texts[1]).toContain('Abstract');
    // All left-column lines appear before the first right-column line.
    const firstRight = texts.findIndex(text => text.startsWith('right column line 0'));
    const lastLeft = texts.map((text, index) => ({ text, index }))
      .filter(entry => entry.text.startsWith('left column'))
      .map(entry => entry.index)
      .sort((a, b) => b - a)[0];
    expect(lastLeft).toBeLessThan(firstRight);
    // Left column itself is top-down.
    const leftIndices = texts
      .map((text, index) => ({ text, index }))
      .filter(entry => entry.text.startsWith('left column'))
      .map(entry => Number(entry.text.match(/line (\d+)/)![1]));
    expect(leftIndices).toEqual([...leftIndices].sort((a, b) => a - b));
  });

  it('keeps document order for single-column pages', () => {
    const page = singleColumnPage();
    const columns = detectColumns(page, { pageWidth: PAGE_WIDTH });
    const ordered = reorderLines(page, columns, { pageWidth: PAGE_WIDTH });
    expect(ordered.map(entry => entry.text)).toEqual(page.map(entry => entry.text));
  });
});

describe('groupBlocks', () => {
  it('splits paragraphs on large vertical gaps', () => {
    const lines = [
      line('first paragraph line one', 54, 700, 400),
      line('first paragraph line two', 54, 686, 400),
      line('second paragraph after gap', 54, 640, 400),
    ];
    const blocks = groupBlocks(lines);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].text).toBe('first paragraph line one first paragraph line two');
    expect(blocks[1].text).toBe('second paragraph after gap');
  });

  it('splits blocks on font-size changes', () => {
    const lines = [
      line('Section Heading', 54, 700, 200, 16),
      line('Body text follows the heading here', 54, 680, 400, 10),
    ];
    const blocks = groupBlocks(lines);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].fontSize).toBe(16);
  });
});

describe('joinBlockText', () => {
  it('repairs hyphenation when the continuation starts lowercase', () => {
    const lines = [
      line('the transforma-', 54, 700, 200),
      line('tion of text', 54, 686, 200),
    ];
    expect(joinBlockText(lines)).toBe('the transformation of text');
  });

  it('joins compound hyphens without a space before uppercase continuations', () => {
    const lines = [
      line('state-of-', 54, 700, 120),
      line('The-Art methods', 54, 686, 200),
    ];
    expect(joinBlockText(lines)).toBe('state-of-The-Art methods');
  });

  it('joins ordinary lines with a space', () => {
    const lines = [
      line('first line', 54, 700, 120),
      line('second line', 54, 686, 120),
    ];
    expect(joinBlockText(lines)).toBe('first line second line');
  });
});
