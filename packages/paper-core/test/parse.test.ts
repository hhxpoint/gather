import { describe, expect, it } from 'vitest';
import { parsePaper, type PageInput } from '../src';

function rawItem(str: string, x: number, y: number, size = 10, width?: number) {
  return { str, transform: [size, 0, 0, size, x, y], width: width ?? str.length * size * 0.5, height: size };
}

function twoColumnPaperPage(): PageInput {
  const items = [
    rawItem('A Study of Layout Reconstruction', 60, 740, 18, 400),
    rawItem('Abstract', 60, 710, 12, 60),
    rawItem('We reconstruct reading order from raw PDF geometry.', 60, 692, 10, 400),
  ];
  for (let index = 0; index < 12; index += 1) {
    const y = 660 - index * 16;
    items.push(rawItem(`Left column sentence number ${index} about layout.`, 54, y, 10, 240));
    items.push(rawItem(`Right column sentence number ${index} about parsing.`, 318, y, 10, 240));
  }
  return { index: 0, width: 612, height: 792, items };
}

describe('parsePaper', () => {
  it('assembles pages, outline, references and full text with a stable schema version', () => {
    const paper = parsePaper([twoColumnPaperPage()]);
    expect(paper.schemaVersion).toBe(1);
    expect(paper.pages).toHaveLength(1);
    expect(paper.pages[0].twoColumn).toBe(true);
    expect(paper.fullText.length).toBeGreaterThan(100);
    expect(paper.bodyFontSize).toBeGreaterThan(0);
  });

  it('orders left-column text before right-column text', () => {
    const paper = parsePaper([twoColumnPaperPage()]);
    const left = paper.fullText.indexOf('Left column sentence number 0');
    const right = paper.fullText.indexOf('Right column sentence number 0');
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeGreaterThan(left);
  });

  it('detects the title block', () => {
    const paper = parsePaper([twoColumnPaperPage()]);
    expect(paper.blocks[0].role === 'title' || paper.blocks[0].text.includes('Layout Reconstruction')).toBe(true);
  });

  it('handles empty input gracefully', () => {
    const paper = parsePaper([]);
    expect(paper.pages).toHaveLength(0);
    expect(paper.blocks).toHaveLength(0);
    expect(paper.fullText).toBe('');
  });

  it('keeps local two-column bands ordered when left and right baselines are offset by ~5pt', () => {
    const items = [
      rawItem('Local Two Column Abstract Ordering', 54, 748, 18, 504),
      rawItem('Full width banner text sitting above the abstract block on page one.', 54, 724, 10, 470),
    ];
    for (let i = 0; i < 18; i += 1) {
      items.push(rawItem(`Left abstract line number ${i} with words here`, 54, 692 - i * 13, 10, 228));
      items.push(rawItem(`Right abstract line number ${i} with words here`, 324, 687.2 - i * 13, 10, 228));
    }
    items.push(rawItem('Full width footer paragraph below the abstract starts cleanly without mixing columns.', 54, 420, 10, 480));
    items.push(rawItem('Second full width footer line continues underneath the local two column region.', 54, 406, 10, 480));

    const paper = parsePaper([{ index: 0, width: 612, height: 792, items }]);
    const text = paper.fullText;
    const leftIdx = Array.from({ length: 18 }, (_, i) => text.indexOf(`Left abstract line number ${i} `));
    const rightIdx = Array.from({ length: 18 }, (_, i) => text.indexOf(`Right abstract line number ${i} `));
    for (const idx of [...leftIdx, ...rightIdx]) expect(idx).toBeGreaterThanOrEqual(0);
    for (let i = 1; i < 18; i += 1) {
      expect(leftIdx[i]).toBeGreaterThan(leftIdx[i - 1]);
      expect(rightIdx[i]).toBeGreaterThan(rightIdx[i - 1]);
    }
    expect(Math.max(...leftIdx)).toBeLessThan(Math.min(...rightIdx));
    const footerIdx = text.indexOf('Full width footer paragraph below');
    expect(footerIdx).toBeGreaterThan(Math.max(...rightIdx));
    const bannerIdx = text.indexOf('Full width banner text sitting');
    expect(bannerIdx).toBeGreaterThanOrEqual(0);
    expect(bannerIdx).toBeLessThan(leftIdx[0]);
  });
});
