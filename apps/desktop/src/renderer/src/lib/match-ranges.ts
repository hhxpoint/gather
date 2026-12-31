/** Split `text` into plain / matched segments for the whitespace-separated terms of `query` (case-insensitive). */
export interface MatchSegment {
  text: string;
  hit: boolean;
}

export function matchSegments(text: string, query: string): MatchSegment[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const lower = text.toLowerCase();
  // Case folding may change the length of a few characters; offsets would no longer line up.
  if (terms.length === 0 || lower.length !== text.length) return [{ text, hit: false }];
  const marks = new Array<boolean>(text.length).fill(false);
  for (const term of terms) {
    for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + term.length)) {
      marks.fill(true, at, at + term.length);
    }
  }
  const out: MatchSegment[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i];
    else out.push({ text: text[i], hit: marks[i] });
  }
  return out.length ? out : [{ text, hit: false }];
}
