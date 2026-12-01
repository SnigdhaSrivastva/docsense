# DocSense: Document Q&A with Cited Answers

[![CI](https://github.com/SnigdhaSrivastva/docsense/actions/workflows/ci.yml/badge.svg)](https://github.com/SnigdhaSrivastva/docsense/actions/workflows/ci.yml)
[![Deploy](https://github.com/SnigdhaSrivastva/docsense/actions/workflows/pages.yml/badge.svg)](https://github.com/SnigdhaSrivastva/docsense/actions/workflows/pages.yml)

**▶ Live demo: [snigdhasrivastva.github.io/docsense](https://snigdhasrivastva.github.io/docsense/)**

Ask questions about a document and get answers **grounded in cited passages**. Upload a PDF or text file (or try the U.S. Constitution sample). Passages are retrieved with BM25 search **entirely in your browser**, and Claude writes a short answer where every claim links back to the exact passage it came from.

## How it works

```mermaid
flowchart LR
    F[PDF / .txt] -->|pdf.js, in browser| C[paragraph-aware<br/>chunker]
    C --> I[BM25 index<br/>in browser]
    Q[question] --> I
    I -->|top 5 passages| UI[React UI<br/>highlighted matches]
    UI -->|question + passages| API[FastAPI /api/answer]
    API -->|passages as citable<br/>document blocks| CL[Claude]
    CL -->|text + citation<br/>block ranges| API
    API -->|segments with passage ids| UI
```

| Piece | Details |
|---|---|
| **Chunking** (`web/src/lib/chunk.ts`) | Packs paragraphs into ≤900-char chunks, splits oversized paragraphs on sentence boundaries, and overlaps neighbours by up to 150 chars without ever exceeding the limit. Keeps character offsets and PDF page numbers. |
| **Retrieval** (`web/src/lib/bm25.ts`) | Okapi BM25 (k1 = 1.2, b = 0.75) with a non-negative IDF, stopword removal and light suffix stemming (*amended / amendment / amendments → amend*). Implemented from scratch, no dependencies. |
| **Privacy** | Documents are parsed and indexed in the browser. Only the top passages and the question go to the API, and only when you ask for an answer. |
| **Grounded answers** (`api/app/answer.py`) | Each retrieved passage is sent as one content block of a document with **Claude's native citations** enabled, so citations come back as exact block ranges and map deterministically to passage ids. The system prompt says to answer only from the passages and to say so when they don't contain the answer. |
| **Robustness** | Request validation (question length, 1–12 passages), refusals detected via `stop_reason` with server-side fallbacks enabled, and provider errors mapped to clean HTTP responses (429 / 502 / 503). |

## Tests

| Suite | What it covers |
|---|---|
| `web`: 18 Vitest tests | chunk size limits and lossless coverage on a real document, sentence splitting, page tracking, stemming, BM25 ranking and length normalization, retrieval of the right passage for real questions over the Constitution |
| `api`: 12 pytest tests | request shape (citable blocks, model, fallbacks), citation → passage-id mapping including multi-block spans, refusal handling, input validation before any model call, error mapping. Uses a fake client, so no API key or network is needed. |

CI also runs `tsc`, ruff and strict mypy, and the demo deploys to GitHub Pages on every push.

## Run locally

```bash
# frontend
cd web && npm install && npm run dev            # http://localhost:5173

# backend (needs an Anthropic API key)
cd api && pip install -e . && ANTHROPIC_API_KEY=... uvicorn app.main:app --port 8000
# then start the frontend with:  VITE_API_URL=http://localhost:8000 npm run dev
```

Or run the API in Docker: `docker build -t docsense-api api && docker run -p 8000:8000 -e ANTHROPIC_API_KEY=... docsense-api`.

The hosted demo is static (GitHub Pages), so it shows retrieval results. Point `VITE_API_URL` at a running API to get cited answers.

## Tech

React 19 · TypeScript · Vite · pdf.js · Vitest · Python 3.11 · FastAPI · Anthropic Python SDK (Claude, native citations) · pytest · ruff · mypy · Docker · GitHub Actions / Pages
