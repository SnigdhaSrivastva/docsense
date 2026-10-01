import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Bm25Index, stem, tokenize } from "./bm25";
import { chunkPages, chunkText, normalize } from "./chunk";

const constitution = readFileSync(new URL("../../public/samples/us-constitution.txt", import.meta.url), "utf8");

describe("normalize", () => {
  it("collapses whitespace but keeps paragraph breaks", () => {
    expect(normalize("a  \t b\r\n\r\n\r\n\r\nc  ")).toBe("a b\n\nc");
  });
});

describe("chunkText", () => {
  it("returns nothing for empty input", () => {
    expect(chunkText("   \n\n ")).toEqual([]);
  });

  it("packs short paragraphs together up to maxChars", () => {
    const chunks = chunkText("one.\n\ntwo.\n\nthree.", { maxChars: 100, overlapChars: 10 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].text).toBe("one.\n\ntwo.\n\nthree.");
  });

  it("never exceeds maxChars and covers the whole document", () => {
    const doc = normalize(constitution);
    const chunks = chunkText(constitution, { maxChars: 600, overlapChars: 100 });
    expect(chunks.length).toBeGreaterThan(20);
    for (const c of chunks) {
      expect(c.end - c.start).toBeLessThanOrEqual(600);
      expect(doc.slice(c.start, c.end).trim()).toBe(c.text);
    }
    // No text is lost: anything between consecutive chunks is whitespace only
    let covered = 0;
    for (const c of chunks) {
      if (c.start > covered) expect(doc.slice(covered, c.start).trim()).toBe("");
      covered = Math.max(covered, c.end);
    }
    expect(covered).toBe(doc.length);
  });

  it("splits an oversized paragraph on sentence boundaries", () => {
    const sentence = "The quick brown fox jumps over the lazy dog. ";
    const chunks = chunkText(sentence.repeat(40), { maxChars: 200, overlapChars: 20 });
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.every((c) => c.text.length <= 200)).toBe(true);
    expect(chunks[0].text.endsWith(".")).toBe(true);
  });

  it("keeps page numbers and gives unique ids", () => {
    const chunks = chunkPages([
      { page: 1, text: "first page text" },
      { page: 2, text: "second page text" },
    ]);
    expect(chunks.map((c) => c.page)).toEqual([1, 2]);
    expect(new Set(chunks.map((c) => c.id)).size).toBe(2);
  });

  it("rejects invalid options", () => {
    expect(() => chunkText("x", { maxChars: 0 })).toThrow();
    expect(() => chunkText("x", { maxChars: 100, overlapChars: 100 })).toThrow();
  });
});

describe("tokenize", () => {
  it("drops stopwords and punctuation and stems plurals", () => {
    expect(tokenize("The Powers of the Senators, and their Terms!")).toEqual(["power", "senator", "term"]);
  });

  it("maps word forms to a shared stem", () => {
    expect(new Set(["amended", "amendment", "amendments", "amending"].map(stem))).toEqual(new Set(["amend"]));
    expect(stem("taxes")).toBe("tax");
    expect(stem("status")).toBe("status");
  });
});

describe("Bm25Index", () => {
  const index = new Bm25Index(chunkText(constitution, { maxChars: 700, overlapChars: 120 }));

  it.each([
    ["age requirement for a senator", "thirty Years"],
    ["minimum age to be President", "thirty five Years"],
    ["who has the power to declare war", "To declare War"],
    ["how is the constitution amended", "Amendments"],
    ["how many senators per state", "two Senators from each State"],
  ])("finds the passage answering %j", (question, expected) => {
    const [top] = index.search(question, 3);
    expect(top, question).toBeDefined();
    const texts = index.search(question, 3).map((h) => h.chunk.text);
    expect(texts.some((t) => t.includes(expected))).toBe(true);
  });

  it("returns no hits for a query with only stopwords or unknown terms", () => {
    expect(index.search("the and of")).toEqual([]);
    expect(index.search("blockchain cryptocurrency")).toEqual([]);
  });

  it("ranks a passage matching more query terms higher and reports matched terms", () => {
    const small = new Bm25Index(
      chunkPages([{ text: "tax policy" }, { text: "unrelated text about rivers" }, { text: "tax on imports" }]),
    );
    const hits = small.search("import tax");
    expect(hits.map((h) => h.chunk.text)).toEqual(["tax on imports", "tax policy"]);
    expect(hits[0].matchedTerms.sort()).toEqual(["import", "tax"]);
  });

  it("normalizes term frequency by passage length", () => {
    const small = new Bm25Index(
      chunkPages([{ text: "court" }, { text: "court records archive building storage room hall" }]),
    );
    expect(small.search("court")[0].chunk.text).toBe("court");
  });

  it("idf is never negative even for terms in every chunk", () => {
    const all = new Bm25Index(chunkPages([{ text: "state law" }, { text: "state court" }]));
    expect(all.idf("state")).toBeGreaterThan(0);
  });
});
