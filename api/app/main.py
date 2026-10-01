"""FastAPI service: POST /api/answer turns retrieved passages + a question into a cited answer."""

from __future__ import annotations

import logging
import os
from functools import lru_cache
from typing import Annotated

import anthropic
from fastapi import Depends, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from app.answer import AnswerRequest, AnswerResponse, MessagesClient, answer, default_client

log = logging.getLogger("docsense")

app = FastAPI(title="docsense API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173").split(",") if o.strip()],
    allow_methods=["POST", "GET"],
    allow_headers=["Content-Type"],
)


@lru_cache(maxsize=1)
def get_client() -> MessagesClient:
    return default_client()


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/api/answer")
def post_answer(req: AnswerRequest, client: Annotated[MessagesClient, Depends(get_client)]) -> AnswerResponse:
    try:
        return answer(client, req)
    except anthropic.RateLimitError as exc:
        raise HTTPException(status_code=429, detail="Rate limited by the model provider; retry shortly.") from exc
    except anthropic.BadRequestError as exc:
        log.warning("bad request to model: %s", exc.message)
        raise HTTPException(status_code=400, detail="The model rejected this request.") from exc
    except anthropic.APIStatusError as exc:
        log.error("model API error %s (request id %s)", exc.status_code, exc.request_id)
        raise HTTPException(status_code=502, detail="The model provider returned an error.") from exc
    except anthropic.APIConnectionError as exc:
        raise HTTPException(status_code=503, detail="Could not reach the model provider.") from exc
