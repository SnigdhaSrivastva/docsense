import { stem } from "./bm25";

export interface Fragment {
  text: string;
  hit: boolean;
}

/** Split text into fragments, marking words whose stem is one of the matched query terms. */
export function highlight(text: string, matchedTerms: string[]): Fragment[] {
  if (!matchedTerms.length) return [{ text, hit: false }];
  const terms = new Set(matchedTerms);
  const fragments: Fragment[] = [];
  let last = 0;
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = m[0];
    const index = m.index ?? 0;
    if (!terms.has(stem(word.toLowerCase()))) continue;
    if (index > last) fragments.push({ text: text.slice(last, index), hit: false });
    fragments.push({ text: word, hit: true });
    last = index + word.length;
  }
  if (last < text.length) fragments.push({ text: text.slice(last), hit: false });
  return fragments;
}
