import { describe, expect, it } from 'vitest';
import { estimateMirrorFontSize, fitMirrorFontSize } from '../src/renderer/src/lib/mirror-fit';

describe('estimateMirrorFontSize', () => {
  it('keeps close to the original size for short text in roomy boxes', () => {
    const size = estimateMirrorFontSize('摘要简洁。', 400, 60, 10, 1);
    expect(size).toBeGreaterThan(8);
    expect(size).toBeLessThanOrEqual(10.4 * 1 + 0.001);
  });

  it('shrinks long text in small boxes but never below the floor', () => {
    const long = '这是一段非常长的中文译文，用来模拟整段正文被翻译之后占据多行空间的情况。'.repeat(4);
    const tiny = estimateMirrorFontSize(long, 60, 12, 10, 1);
    expect(tiny).toBeLessThan(7);
    expect(tiny).toBeGreaterThanOrEqual(6);
  });

  it('fits a large title inside a single-line box thanks to the tighter line height', () => {
    const title = '去噪扩散概率模型';
    expect(estimateMirrorFontSize(title, 300, 20, 17, 1, 1.15)).toBeGreaterThan(13);
    expect(estimateMirrorFontSize(title, 300, 20, 17, 1, 1.5)).toBeLessThan(12);
  });

  it('grows back toward the original size when the DOM has room, shrinks when it overflows', () => {
    const fitting = (size: number): boolean => size <= 14;
    expect(fitMirrorFontSize(9, 17.5, 6, fitting)).toBeGreaterThan(13);
    expect(fitMirrorFontSize(17.5, 17.5, 6, fitting)).toBeLessThanOrEqual(14);
    expect(fitMirrorFontSize(17.5, 17.5, 6, () => false)).toBe(6);
    expect(fitMirrorFontSize(17.5, 17.5, 6, () => true)).toBe(17.5);
  });

  it('CJK text shrinks more than Latin text of the same length', () => {
    const latin = 'scaling laws describe model performance improvements'.repeat(3);
    const cjk = '缩放定律描述模型性能随数据规模提升的规律'.repeat(6);
    expect(cjk.length).toBeGreaterThan(60);
    const boxW = 300;
    const boxH = 40;
    expect(estimateMirrorFontSize(cjk, boxW, boxH, 10, 1)).toBeLessThanOrEqual(estimateMirrorFontSize(latin, boxW, boxH, 10, 1));
  });

  it('gives larger sizes to larger boxes and higher zoom', () => {
    const text = 'Medium paragraph with several words of English prose content here.';
    expect(estimateMirrorFontSize(text, 500, 80, 10, 1)).toBeGreaterThanOrEqual(estimateMirrorFontSize(text, 200, 30, 10, 1));
    expect(estimateMirrorFontSize(text, 500, 80, 10, 2)).toBeGreaterThanOrEqual(estimateMirrorFontSize(text, 500, 80, 10, 1));
  });
});
