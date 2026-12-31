import { describe, expect, it } from 'vitest';
import { matchSegments } from '../src/renderer/src/lib/match-ranges';

const hits = (text: string, q: string): string[] => matchSegments(text, q).filter(s => s.hit).map(s => s.text);

describe('matchSegments', () => {
  it('keeps the text intact whatever the query', () => {
    for (const q of ['', 'attention', 'a e', '注意', '(.*']) {
      expect(matchSegments('Attention 注意力 (.*)', q).map(s => s.text).join('')).toBe('Attention 注意力 (.*)');
    }
  });
  it('matches every term, ignoring case', () => {
    expect(hits('Attention Is All You Need', 'need attention')).toEqual(['Attention', 'Need']);
  });
  it('merges overlapping terms', () => {
    expect(hits('Transformer', 'trans ransform')).toEqual(['Transform']);
  });
  it('handles CJK and regex metacharacters literally', () => {
    expect(hits('自注意力机制', '注意')).toEqual(['注意']);
    expect(hits('a.*b', '.*')).toEqual(['.*']);
  });
  it('gives up highlighting when case folding shifts offsets', () => {
    expect(matchSegments('\u0130stanbul', 'stan')).toEqual([{ text: '\u0130stanbul', hit: false }]);
  });
});
