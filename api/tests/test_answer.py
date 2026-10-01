from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import anthropic
import httpx
import pytest
from fastapi.testclient import TestClient

from app.answer import MODEL, AnswerRequest, Passage, build_request, parse_response
from app.main import app, get_client

PASSAGES = [
    Passage(id="c3", text="No Person shall be a Senator who shall not have attained to the Age of thirty Years."),
    Passage(id="c9", text="The Senate shall chuse their other Officers."),
    Passage(id="c12", text="Each State shall have two Senators."),
]


def citation(start: int, end: int, quote: str) -> SimpleNamespace:
    return SimpleNamespace(type="content_block_location", start_block_index=start, end_block_index=end,
                           cited_text=quote, document_index=0)


def message(content: list[Any], stop_reason: str = "end_turn", iterations: list[Any] | None = None) -> SimpleNamespace:
    return SimpleNamespace(content=content, stop_reason=stop_reason, model=MODEL,
                           usage=SimpleNamespace(iterations=iterations))


class FakeClient:
    def __init__(self, response: Any = None, error: Exception | None = None) -> None:
        self.calls: list[dict[str, Any]] = []
        self._response, self._error = response, error
        self.beta = SimpleNamespace(messages=SimpleNamespace(create=self._create))

    def _create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self._error:
            raise self._error
        return self._response


def test_request_sends_each_passage_as_a_citable_block() -> None:
    body = build_request(AnswerRequest(question="Minimum age for a senator?", passages=PASSAGES))

    assert body["model"] == "claude-opus-5-5"
    assert body["fallbacks"] == "default"
    assert body["betas"] == ["server-side-fallback-2026-07-01"]
    assert "thinking" not in body
    document, question = body["messages"][0]["content"]
    assert document["citations"] == {"enabled": True}
    assert [b["text"] for b in document["source"]["content"]] == [p.text for p in PASSAGES]
    assert question == {"type": "text", "text": "Minimum age for a senator?"}


def test_citations_map_back_to_passage_ids() -> None:
    msg = message([
        SimpleNamespace(type="thinking", thinking=""),
        SimpleNamespace(
            type="text", text="A senator must be at least thirty", citations=[citation(0, 1, "Age of thirty Years")]
        ),
        SimpleNamespace(type="text", text=" and each state has two.", citations=[citation(1, 3, "two Senators")]),
    ])
    result = parse_response(msg, PASSAGES)

    assert [s.text for s in result.segments] == ["A senator must be at least thirty", " and each state has two."]
    assert [(c.passage_id, c.quote) for c in result.segments[0].citations] == [("c3", "Age of thirty Years")]
    assert [c.passage_id for c in result.segments[1].citations] == ["c9", "c12"]
    assert not result.refused


def test_out_of_range_citation_indexes_are_ignored() -> None:
    msg = message([SimpleNamespace(type="text", text="x", citations=[citation(5, 7, "nope")])])
    assert parse_response(msg, PASSAGES).segments[0].citations == []


def test_refusal_returns_no_content_and_reports_fallback() -> None:
    msg = message([], stop_reason="refusal", iterations=[SimpleNamespace(type="fallback_message")])
    result = parse_response(msg, PASSAGES)
    assert result.refused
    assert result.used_fallback
    assert result.segments == []


@pytest.fixture
def api() -> Any:
    def use(fake: FakeClient) -> TestClient:
        app.dependency_overrides[get_client] = lambda: fake
        return TestClient(app)

    yield use
    app.dependency_overrides.clear()


def test_answer_endpoint_round_trip(api: Any) -> None:
    reply = SimpleNamespace(type="text", text="Thirty.", citations=[citation(0, 1, "thirty Years")])
    fake = FakeClient(message([reply]))
    response = api(fake).post("/api/answer", json={
        "question": "How old must a senator be?",
        "passages": [p.model_dump() for p in PASSAGES],
    })

    assert response.status_code == 200
    assert response.json()["segments"][0]["citations"] == [{"passage_id": "c3", "quote": "thirty Years"}]
    assert len(fake.calls) == 1


@pytest.mark.parametrize("payload", [
    {"question": "hi", "passages": [{"id": "a", "text": "t"}]},
    {"question": "A real question?", "passages": []},
    {"question": "A real question?", "passages": [{"id": "a", "text": "t"}] * 13},
])
def test_invalid_requests_are_rejected_before_calling_the_model(api: Any, payload: dict[str, Any]) -> None:
    fake = FakeClient()
    assert api(fake).post("/api/answer", json=payload).status_code == 422
    assert fake.calls == []


def _status_error(cls: type[anthropic.APIStatusError], status: int) -> anthropic.APIStatusError:
    request = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    return cls("boom", response=httpx.Response(status, request=request), body=None)


@pytest.mark.parametrize(("error", "status"), [
    (_status_error(anthropic.RateLimitError, 429), 429),
    (_status_error(anthropic.InternalServerError, 500), 502),
    (anthropic.APIConnectionError(request=httpx.Request("POST", "https://api.anthropic.com")), 503),
])
def test_provider_errors_map_to_clean_http_errors(api: Any, error: Exception, status: int) -> None:
    response = api(FakeClient(error=error)).post("/api/answer", json={
        "question": "How old must a senator be?", "passages": [p.model_dump() for p in PASSAGES],
    })
    assert response.status_code == status
    assert "detail" in response.json()


def test_health(api: Any) -> None:
    assert api(FakeClient()).get("/api/health").json() == {"status": "ok"}
