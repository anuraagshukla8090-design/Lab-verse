"""
LabVerse RAG — Retriever  (backend/rag/retriever.py)

Fixes for qdrant-client >= 1.10:
  - client.search() removed → use client.query_points()
  - Singleton QdrantClient to avoid concurrent file-lock errors
    (local Qdrant storage allows only one open handle per process)

Retrieval guardrail (relevance gate)
------------------------------------
A single cosine threshold cannot separate on-topic from off-topic questions:
"What is the maximum capacity?" scored 0.24 while "explain python decorators"
scored 0.27 against the same machine. So relevance uses two signals:

  raw   = top score of the question as typed
  lift  = top(machine name + question) - top(machine name alone)
          (a relevant question pulls the embedding towards the docs;
           an off-topic one dilutes it)

  relevant  ⇔  raw >= RAG_MIN_RAW_SCORE  or  lift >= RAG_MIN_LIFT

Calibrated on 30 hand-labelled questions (see tests/test_retrieval_gate.py):
no genuine question refused; off-topic leftovers are caught by the LLM's
OUT_OF_SCOPE rule in chat.py.
"""

import os
from functools import lru_cache
from pathlib import Path

from qdrant_client import QdrantClient
from qdrant_client.models import FieldCondition, Filter, MatchValue

from .embeddings import embed_query

COLLECTION  = "lab_docs"
QDRANT_PATH = str(Path(__file__).parent.parent / "qdrant_storage")

MIN_RAW_SCORE   = float(os.getenv("RAG_MIN_RAW_SCORE", "0.28"))
MIN_LIFT        = float(os.getenv("RAG_MIN_LIFT", "-0.14"))
MIN_CHUNK_SCORE = float(os.getenv("RAG_MIN_CHUNK_SCORE", "0.30"))

# Kept for backwards compatibility with scripts that import it
CONFIDENCE_THRESHOLD = MIN_CHUNK_SCORE

# ---------------------------------------------------------------------------
# Singleton client — qdrant local storage does NOT support concurrent locks.
# ---------------------------------------------------------------------------
_client: QdrantClient | None = None


def _get_client() -> QdrantClient:
    global _client
    if _client is None:
        _client = QdrantClient(path=QDRANT_PATH)
    return _client


def _search(machine_id: str, text: str, top_k: int):
    return _get_client().query_points(
        collection_name=COLLECTION,
        query=embed_query(text),
        query_filter=Filter(must=[FieldCondition(key="machine_id", match=MatchValue(value=machine_id))]),
        limit=top_k,
        with_payload=True,
    ).points


def _top(machine_id: str, text: str) -> float:
    pts = _search(machine_id, text, 3)
    return max((p.score for p in pts), default=0.0)


@lru_cache(maxsize=256)
def _baseline(machine_id: str, machine_name: str) -> float:
    return _top(machine_id, machine_name)


def assess_relevance(machine_id: str, question: str, machine_name: str | None) -> dict:
    """Decide whether a question is about this machine's documentation."""
    raw = _top(machine_id, question)
    if not machine_name:
        return {"relevant": raw >= MIN_RAW_SCORE, "raw": round(raw, 3), "lift": None}
    lift = _top(machine_id, f"{machine_name}: {question}") - _baseline(machine_id, machine_name)
    return {
        "relevant": raw >= MIN_RAW_SCORE or lift >= MIN_LIFT,
        "raw": round(raw, 3),
        "lift": round(lift, 3),
    }


def retrieve(machine_id: str, question: str, top_k: int = 5, machine_name: str | None = None) -> list[dict]:
    """
    Embed the question (prefixed with the machine name for better recall on
    short questions), search Qdrant filtered by machine_id, and keep chunks
    above MIN_CHUNK_SCORE.

    Returns list of dicts: text, machine_id, source, chunk_id, chunk_index, score
    """
    query = f"{machine_name}: {question}" if machine_name else question
    return [
        {
            "text":        p.payload["text"],
            "machine_id":  p.payload["machine_id"],
            "source":      p.payload["source"],
            "chunk_id":    p.payload["chunk_id"],
            "chunk_index": p.payload["chunk_index"],
            "score":       round(p.score, 4),
        }
        for p in _search(machine_id, query, top_k)
        if p.score >= MIN_CHUNK_SCORE
    ]
