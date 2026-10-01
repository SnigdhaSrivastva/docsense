export interface Chunk {
  id: string;
  text: string;
  /** Character offsets into the normalized source text. */
  start: number;
  end: number;
  /** 1-based page number when the source was a PDF. */
  page?: number;
}

export interface ChunkOptions {
  maxChars?: number;
  overlapChars?: number;
}

export interface PageText {
  page?: number;
  text: string;
}

/** Collapse runs of spaces/tabs but keep paragraph breaks, which drive chunk boundaries. */
export function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Paragraph-aware chunking: paragraphs are packed into chunks up to `maxChars`;
 * a paragraph longer than that is split on sentence boundaries, then hard-split.
 * Consecutive chunks share up to `overlapChars` of trailing context so an answer
 * spanning a boundary is still retrievable.
 */
export function chunkPages(pages: PageText[], opts: ChunkOptions = {}): Chunk[] {
  const maxChars = opts.maxChars ?? 900;
  const overlap = opts.overlapChars ?? 150;
  if (maxChars <= 0) throw new Error("maxChars must be positive");
  if (overlap < 0 || overlap >= maxChars) throw new Error("overlapChars must be in [0, maxChars)");

  const chunks: Chunk[] = [];
  for (const { page, text } of pages) {
    const doc = normalize(text);
    if (!doc) continue;
    const pieces = splitIntoPieces(doc, maxChars);

    let current: { start: number; end: number } | null = null;
    const flush = () => {
      if (!current) return;
      chunks.push({
        id: `c${chunks.length}`,
        text: doc.slice(current.start, current.end).trim(),
        start: current.start,
        end: current.end,
        page,
      });
    };

    for (const piece of pieces) {
      if (current && piece.end - current.start <= maxChars) {
        current.end = piece.end;
        continue;
      }
      flush();
      // Start the next chunk a little before this piece to carry overlap context.
      const prevEnd = current?.end ?? piece.start;
      // Overlap must not push the chunk past maxChars.
      const overlapStart = Math.max(piece.start - overlap, piece.end - maxChars, 0);
      let start: number = current && prevEnd > overlapStart ? snapToWord(doc, overlapStart) : piece.start;
      if (piece.end - start > maxChars) start = overlapStart; // word snap went too far back
      current = { start: Math.min(start, piece.start), end: piece.end };
    }
    flush();
  }
  return chunks;
}

export function chunkText(text: string, opts: ChunkOptions = {}): Chunk[] {
  return chunkPages([{ text }], opts);
}

interface Span {
  start: number;
  end: number;
}

function splitIntoPieces(doc: string, maxChars: number): Span[] {
  const spans: Span[] = [];
  const paragraph = /[^\n]+(?:\n(?!\n)[^\n]+)*/g;
  for (const m of doc.matchAll(paragraph)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (end - start <= maxChars) {
      spans.push({ start, end });
    } else {
      spans.push(...splitLong(doc, start, end, maxChars));
    }
  }
  return spans;
}

function splitLong(doc: string, start: number, end: number, maxChars: number): Span[] {
  const spans: Span[] = [];
  let cursor = start;
  while (end - cursor > maxChars) {
    const window = doc.slice(cursor, cursor + maxChars);
    const sentenceEnd = Math.max(window.lastIndexOf(". "), window.lastIndexOf("; "), window.lastIndexOf("? "));
    const cut = sentenceEnd > maxChars / 3 ? sentenceEnd + 1 : lastSpaceOrMax(window, maxChars);
    spans.push({ start: cursor, end: cursor + cut });
    cursor += cut;
    while (doc[cursor] === " ") cursor++;
  }
  if (cursor < end) spans.push({ start: cursor, end });
  return spans;
}

function lastSpaceOrMax(window: string, maxChars: number): number {
  const space = window.lastIndexOf(" ");
  return space > maxChars / 2 ? space : maxChars;
}

function snapToWord(doc: string, index: number): number {
  let i = index;
  while (i > 0 && !/\s/.test(doc[i - 1])) i--;
  return i;
}
