import type { SearchHit } from "./bm25";

export interface Citation {
  passage_id: string;
  quote: string;
}

export interface AnswerSegment {
  text: string;
  citations: Citation[];
}

export interface AnswerResponse {
  segments: AnswerSegment[];
  model: string;
  refused: boolean;
  used_fallback: boolean;
}

export const API_URL: string | undefined = import.meta.env.VITE_API_URL || undefined;

export async function askClaude(question: string, hits: SearchHit[], signal?: AbortSignal): Promise<AnswerResponse> {
  if (!API_URL) throw new Error("No backend configured (set VITE_API_URL).");
  const response = await fetch(`${API_URL.replace(/\/$/, "")}/api/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      question,
      passages: hits.map((h) => ({ id: h.chunk.id, text: h.chunk.text, page: h.chunk.page ?? null })),
    }),
  });
  if (!response.ok) {
    const detail = await response.json().then((b: { detail?: unknown }) => b.detail).catch(() => undefined);
    throw new Error(typeof detail === "string" ? detail : `Request failed (${response.status})`);
  }
  return (await response.json()) as AnswerResponse;
}
