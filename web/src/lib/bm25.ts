import type { Chunk } from "./chunk";

const STOPWORDS = new Set(
  (
    "a an and are as at be but by for from has have he her his i if in into is it its no not of on or " +
    "she so such than that the their them then there these they this to was were what when where which " +
    "who whom why will with would shall may can do does did"
  ).split(" "),
);

/** Lowercase, strip punctuation, drop stopwords, and apply light suffix stemming. */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
    .map(stem);
}

/**
 * Light suffix stripping (a small subset of Porter): enough to match
 * "amended" / "amendments" / "amendment", "taxes" / "tax", "powers" / "power".
 */
export function stem(token: string): string {
  let t = token;
  if (t.length > 5 && t.endsWith("ies")) return t.slice(0, -3) + "y";
  if (t.length > 4 && /(ss|x|ch|sh|z)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith("s") && !t.endsWith("ss") && !t.endsWith("us")) t = t.slice(0, -1);
  for (const suffix of ["ment", "ing", "ed"]) {
    if (t.endsWith(suffix) && t.length - suffix.length >= 4) return t.slice(0, -suffix.length);
  }
  return t;
}

export interface SearchHit {
  chunk: Chunk;
  score: number;
  matchedTerms: string[];
}

/**
 * Okapi BM25 over chunks. k1 controls term-frequency saturation, b controls
 * length normalization (0 = none, 1 = full).
 */
export class Bm25Index {
  private readonly docs: { chunk: Chunk; tf: Map<string, number>; length: number }[];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;

  constructor(
    chunks: Chunk[],
    private readonly k1 = 1.2,
    private readonly b = 0.75,
  ) {
    this.docs = chunks.map((chunk) => {
      const tokens = tokenize(chunk.text);
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      return { chunk, tf, length: tokens.length };
    });
    const total = this.docs.reduce((sum, d) => sum + d.length, 0);
    this.avgLength = this.docs.length ? total / this.docs.length : 0;
  }

  get size(): number {
    return this.docs.length;
  }

  idf(term: string): number {
    const n = this.docs.length;
    const df = this.df.get(term) ?? 0;
    // BM25+ style floor: never negative, so very common terms can't penalize a match.
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  search(query: string, topK = 5): SearchHit[] {
    const terms = [...new Set(tokenize(query))];
    if (!terms.length || !this.docs.length) return [];

    const hits: SearchHit[] = [];
    for (const doc of this.docs) {
      let score = 0;
      const matched: string[] = [];
      for (const term of terms) {
        const f = doc.tf.get(term);
        if (!f) continue;
        matched.push(term);
        const norm = 1 - this.b + (this.b * doc.length) / (this.avgLength || 1);
        score += this.idf(term) * ((f * (this.k1 + 1)) / (f + this.k1 * norm));
      }
      if (score > 0) hits.push({ chunk: doc.chunk, score, matchedTerms: matched });
    }
    hits.sort((x, y) => y.score - x.score || x.chunk.start - y.chunk.start);
    return hits.slice(0, topK);
  }
}
