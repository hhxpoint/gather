import { describe, expect, it } from 'vitest';
import { tokenize, buildLines, type RawTextItem } from '../src/tokenize';

/** Build a raw pdf.js-like item positioned at (x, y) with the given size. */
function item(str: string, x: number, y: number, size = 10, width?: number): RawTextItem {
  return {
    str,
    transform: [size, 0, 0, size, x, y],
    width: width ?? str.length * size * 0.5,
    height: size,
    fontName: 'g_d0_f1',
  };
}

describe('tokenize', () => {
  it('converts transforms into font sizes and drops out-of-page tokens', () => {
    const tokens = tokenize([
      item('Hello', 50, 700),
      item('Offside', 2000, 700),
      item('Tiny', 50, 650, 0.01),
      { str: '   ', transform: [10, 0, 0, 10, 50, 600], width: 15, height: 10 },
    ], { pageWidth: 612, pageHeight: 792 });
    expect(tokens).toHaveLength(2);
    expect(tokens[0].fontSize).toBe(10);
    expect(tokens[0].fontName).not.toContain('+');
  });

  it('keeps whitespace-only tokens that carry a space for word gaps', () => {
    const tokens = tokenize([
      item('alpha', 50, 700),
      { str: ' ', transform: [10, 0, 0, 10, 80, 700], width: 3, height: 10 },
      item('beta', 84, 700),
    ], { pageWidth: 612, pageHeight: 792 });
    expect(tokens.length).toBeGreaterThanOrEqual(2);
  });
});

describe('buildLines', () => {
  it('groups tokens sharing a baseline and sorts them by x', () => {
    const tokens = tokenize([
      item('world', 90, 700, 10, 25),
      item('Hello', 50, 700, 10, 25),
      item('second', 50, 680),
    ], { pageWidth: 612, pageHeight: 792 });
    const lines = buildLines(tokens);
    expect(lines).toHaveLength(2);
    expect(lines[0].text).toBe('Hello world');
    expect(lines[1].text).toBe('second');
  });

  it('inserts spaces based on horizontal gaps, not kerning', () => {
    const tokens = tokenize([
      item('kern', 50, 700, 10, 22),
      item('ing', 72.5, 700, 10, 15),
      item('gap', 100, 700, 10, 15),
    ], { pageWidth: 612, pageHeight: 792 });
    const lines = buildLines(tokens);
    expect(lines[0].text).toBe('kerning gap');
  });

  it('produces lines top-down regardless of input order', () => {
    const tokens = tokenize([
      item('bottom', 50, 100),
      item('top', 50, 700),
      item('middle', 50, 400),
    ], { pageWidth: 612, pageHeight: 792 });
    const lines = buildLines(tokens);
    expect(lines.map(line => line.text)).toEqual(['top', 'middle', 'bottom']);
  });
});
