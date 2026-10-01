"""Grounded question answering over retrieved passages using Claude's native citations."""

from __future__ import annotations

from typing import Any, Protocol

import anthropic
from pydantic import BaseModel, Field

MODEL = "claude-opus-5-5"
FALLBACK_BETA = "server-side-fallback-2026-07-01"

SYSTEM_PROMPT = (
    "You answer questions about a user's document using only the passages provided in the "
    "attached document. Cite the passages that support each claim. If the passages do not "
    "contain the answer, say so plainly and do not guess or use outside knowledge. "
    "Keep answers short and direct."
)


class Passage(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    text: str = Field(min_length=1, max_length=8_000)
    page: int | None = None


class AnswerRequest(BaseModel):
    question: str = Field(min_length=3, max_length=1_000)
    passages: list[Passage] = Field(min_length=1, max_length=12)


class Citation(BaseModel):
    passage_id: str
    quote: str


class AnswerSegment(BaseModel):
    text: str
    citations: list[Citation] = []


class AnswerResponse(BaseModel):
    segments: list[AnswerSegment]
    model: str
    refused: bool = False
    used_fallback: bool = False


class MessagesClient(Protocol):
    """The slice of the Anthropic client this module uses (lets tests pass a fake)."""

    @property
    def beta(self) -> Any: ...


def build_request(req: AnswerRequest) -> dict[str, Any]:
    """Each passage becomes one content block, so citations point back to exact passages."""
    document = {
        "type": "document",
        "source": {
            "type": "content",
            "content": [{"type": "text", "text": p.text} for p in req.passages],
        },
        "title": "Retrieved passages",
        "citations": {"enabled": True},
    }
    return {
        "model": MODEL,
        "max_tokens": 4_096,
        "system": SYSTEM_PROMPT,
        "output_config": {"effort": "low"},
        "betas": [FALLBACK_BETA],
        "fallbacks": "default",
        "messages": [
            {"role": "user", "content": [document, {"type": "text", "text": req.question}]},
        ],
    }


def parse_response(message: Any, passages: list[Passage]) -> AnswerResponse:
    used_fallback = any(getattr(e, "type", None) == "fallback_message" for e in (message.usage.iterations or []))
    if message.stop_reason == "refusal":
        return AnswerResponse(segments=[], model=message.model, refused=True, used_fallback=used_fallback)

    segments: list[AnswerSegment] = []
    for block in message.content:
        if block.type != "text":
            continue
        citations: list[Citation] = []
        for c in block.citations or []:
            if c.type != "content_block_location":
                continue
            # A citation may span several adjacent passages; attribute it to each.
            for index in range(c.start_block_index, c.end_block_index):
                if 0 <= index < len(passages):
                    citations.append(Citation(passage_id=passages[index].id, quote=c.cited_text))
        segments.append(AnswerSegment(text=block.text, citations=citations))
    return AnswerResponse(segments=segments, model=message.model, used_fallback=used_fallback)


def answer(client: MessagesClient, req: AnswerRequest) -> AnswerResponse:
    message = client.beta.messages.create(**build_request(req))
    return parse_response(message, req.passages)


def default_client() -> anthropic.Anthropic:
    return anthropic.Anthropic()
