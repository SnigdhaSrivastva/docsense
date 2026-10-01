import { useMemo, useRef, useState } from "react";
import { askClaude, API_URL, type AnswerResponse } from "./lib/api";
import { Bm25Index, type SearchHit } from "./lib/bm25";
import { chunkPages, type PageText } from "./lib/chunk";
import { highlight } from "./lib/highlight";

const SAMPLE = { name: "U.S. Constitution (1787)", url: `${import.meta.env.BASE_URL}samples/us-constitution.txt` };
const SAMPLE_QUESTIONS = [
  "age requirement for a senator",
  "who has the power to declare war",
  "how is the constitution amended",
  "qualifications to be President",
  "how many senators per state",
];

interface LoadedDoc {
  name: string;
  pages: number;
  chars: number;
  index: Bm25Index;
}

export default function App() {
  const [doc, setDoc] = useState<LoadedDoc | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [answer, setAnswer] = useState<AnswerResponse | null>(null);
  const [answering, setAnswering] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  async function load(name: string, pages: PageText[]) {
    const chunks = chunkPages(pages, { maxChars: 900, overlapChars: 150 });
    if (!chunks.length) throw new Error("No extractable text found (is this a scanned PDF?)");
    setDoc({
      name,
      pages: pages.length,
      chars: pages.reduce((n, p) => n + p.text.length, 0),
      index: new Bm25Index(chunks),
    });
    setHits(null);
    setAnswer(null);
  }

  async function run(task: () => Promise<void>) {
    setLoading(true);
    setError(null);
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  const loadSample = () =>
    run(async () => {
      const res = await fetch(SAMPLE.url);
      if (!res.ok) throw new Error(`Could not load sample (${res.status})`);
      await load(SAMPLE.name, [{ text: await res.text() }]);
    });

  const loadFile = (file: File) =>
    run(async () => {
      if (file.size > 25 * 1024 * 1024) throw new Error("File is larger than 25 MB");
      if (file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")) {
        const { extractPdfPages } = await import("./lib/pdf");
        await load(file.name, await extractPdfPages(file));
      } else {
        await load(file.name, [{ text: await file.text() }]);
      }
    });

  function search(q: string) {
    if (!doc || !q.trim()) return;
    abort.current?.abort();
    setQuestion(q);
    setHits(doc.index.search(q, 5));
    setAnswer(null);
  }

  async function generate() {
    if (!hits?.length) return;
    abort.current?.abort();
    abort.current = new AbortController();
    setAnswering(true);
    setError(null);
    try {
      setAnswer(await askClaude(question, hits, abort.current.signal));
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAnswering(false);
    }
  }

  const citationNumber = useMemo(() => new Map(hits?.map((h, i) => [h.chunk.id, i + 1]) ?? []), [hits]);

  return (
    <main>
      <header>
        <h1>docsense</h1>
        <p className="tagline">Ask questions about a document and get answers grounded in cited passages.</p>
      </header>

      <section className="card" aria-label="Document">
        {doc ? (
          <div className="doc-row">
            <div>
              <strong>{doc.name}</strong>
              <span className="muted">
                {" "}· {doc.pages} page{doc.pages === 1 ? "" : "s"} · {doc.chars.toLocaleString()} chars ·{" "}
                {doc.index.size} passages indexed
              </span>
            </div>
            <button className="link" onClick={() => setDoc(null)}>Change document</button>
          </div>
        ) : (
          <div className="loader">
            <button onClick={loadSample} disabled={loading}>Try the sample: {SAMPLE.name}</button>
            <span className="muted">or</span>
            <button className="secondary" onClick={() => fileInput.current?.click()} disabled={loading}>
              Upload a PDF or .txt
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".pdf,.txt,.md,application/pdf,text/plain"
              hidden
              onChange={(e) => e.target.files?.[0] && loadFile(e.target.files[0])}
            />
            <p className="muted small">Files are processed in your browser and never uploaded for indexing.</p>
          </div>
        )}
        {loading && <p className="muted">Reading document…</p>}
      </section>

      {doc && (
        <section className="card" aria-label="Question">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              search(question);
            }}
          >
            <input
              aria-label="Question"
              placeholder="Ask a question about the document…"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <button type="submit" disabled={!question.trim()}>Search</button>
          </form>
          <div className="chips">
            {SAMPLE_QUESTIONS.map((q) => (
              <button key={q} className="chip" onClick={() => search(q)}>{q}</button>
            ))}
          </div>
        </section>
      )}

      {error && <p className="error" role="alert">{error}</p>}

      {hits && (
        <section aria-label="Results">
          {hits.length === 0 ? (
            <p className="muted">No passages match those words. Try different terms.</p>
          ) : (
            <>
              <div className="answer card">
                {answer ? (
                  answer.refused ? (
                    <p className="muted">The model declined to answer this request.</p>
                  ) : (
                    <p>
                      {answer.segments.map((s, i) => (
                        <span key={i}>
                          {s.text}
                          {[...new Set(s.citations.map((c) => c.passage_id))].map((id) => (
                            <a key={id} className="cite" href={`#p-${id}`} title={s.citations.find((c) => c.passage_id === id)?.quote}>
                              [{citationNumber.get(id)}]
                            </a>
                          ))}
                        </span>
                      ))}
                    </p>
                  )
                ) : API_URL ? (
                  <button onClick={generate} disabled={answering}>
                    {answering ? "Writing a cited answer…" : "Generate a cited answer with Claude"}
                  </button>
                ) : (
                  <p className="muted small">
                    Showing retrieval results. This hosted demo has no backend; run the API with your own key to
                    get Claude-written answers that cite these passages.
                  </p>
                )}
                {answer && <p className="muted small">Answered by {answer.model}{answer.used_fallback ? " (fallback)" : ""}</p>}
              </div>

              <ol className="passages">
                {hits.map((h, i) => (
                  <li key={h.chunk.id} id={`p-${h.chunk.id}`} className="card">
                    <div className="passage-meta">
                      <span className="badge">[{i + 1}]</span>
                      {h.chunk.page && <span className="muted">page {h.chunk.page}</span>}
                      <span className="muted">score {h.score.toFixed(2)}</span>
                    </div>
                    <p className="passage">
                      {highlight(h.chunk.text, h.matchedTerms).map((f, j) =>
                        f.hit ? <mark key={j}>{f.text}</mark> : <span key={j}>{f.text}</span>,
                      )}
                    </p>
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>
      )}

      <footer className="muted small">
        BM25 retrieval runs entirely in the browser · Answers by Claude with native citations ·{" "}
        <a href="https://github.com/SnigdhaSrivastva/docsense">Source</a>
      </footer>
    </main>
  );
}
