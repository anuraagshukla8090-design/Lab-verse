"""
LabVerse — Groq LLM client  (backend/rag/llm.py)

One place for every LLM call (RAG chat + project planner):

  * Model fallback chain — if a model is retired (Groq answers 404
    "model_not_found" / "model_decommissioned") we move on to the next model
    instead of failing. This is exactly what broke production when
    qwen/qwen3.6-27b was shut down on 2026-09-14.
  * Retries with back-off for 429 / 5xx / timeouts, within a total time budget.
  * Friendly, user-safe error messages (LLMError.user_message). Raw provider
    errors, URLs and keys are only ever logged server-side.
  * Optional Prompt Guard classifier (GROQ_PROMPT_GUARD_MODEL) as an extra,
    fail-open input-guardrail layer.

Environment
-----------
  GROQ_API_KEY              required
  GROQ_MODEL                primary model        (default openai/gpt-oss-120b)
  GROQ_FALLBACK_MODELS      comma-separated list (default openai/gpt-oss-20b,qwen/qwen3.8-27b)
  GROQ_PROMPT_GUARD_MODEL   optional, e.g. meta-llama/llama-prompt-guard-2-86m
"""

from __future__ import annotations

import json
import logging
import os
import time

import httpx

from .guardrails import strip_thinking

logger = logging.getLogger("labverse.llm")

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"

DEFAULT_MODEL     = "openai/gpt-oss-120b"
DEFAULT_FALLBACKS = ["openai/gpt-oss-20b", "qwen/qwen3.8-27b"]

MAX_RETRIES   = 2      # per model
RETRY_BACKOFF = 1.5    # seconds, grows linearly


class LLMError(Exception):
    """Raised with a message that is safe to show to end users."""

    def __init__(self, user_message: str, *, status: int = 503, internal: str = ""):
        super().__init__(internal or user_message)
        self.user_message = user_message
        self.status = status


def model_chain() -> list[str]:
    primary = (os.getenv("GROQ_MODEL") or DEFAULT_MODEL).strip()
    env_fb = os.getenv("GROQ_FALLBACK_MODELS")
    fallbacks = [m.strip() for m in env_fb.split(",")] if env_fb else DEFAULT_FALLBACKS
    chain: list[str] = []
    for m in [primary, *fallbacks]:
        if m and m not in chain:
            chain.append(m)
    return chain


def _api_key() -> str:
    key = os.getenv("GROQ_API_KEY")
    if not key:
        raise LLMError(
            "The AI assistant isn't configured yet. Please contact the lab administrator.",
            status=503, internal="GROQ_API_KEY is not set",
        )
    return key


def _model_unavailable(resp: httpx.Response) -> bool:
    if resp.status_code == 404:
        return True
    if resp.status_code == 400:
        body = resp.text.lower()
        return any(s in body for s in ("model_not_found", "decommissioned", "does not exist", "not supported"))
    return False


def chat_completion(
    messages: list[dict],
    *,
    temperature: float = 0.1,
    max_tokens: int = 1024,
    json_mode: bool = False,
    read_timeout: float = 25.0,
    budget_s: float = 32.0,
) -> tuple[str, str]:
    """
    Call Groq with retries and model fallback.

    Returns (answer_text, model_used). Raises LLMError on failure.
    """
    headers = {"Authorization": f"Bearer {_api_key()}", "Content-Type": "application/json"}
    timeout = httpx.Timeout(connect=5.0, read=read_timeout, write=5.0, pool=5.0)
    started = time.monotonic()
    last_problem = "no model attempted"

    saw_rate_limit = False

    for model in model_chain():
        use_json = json_mode
        # gpt-oss models reason before answering; reasoning tokens count against
        # max_tokens and the per-minute quota. "low" keeps plans fast and complete.
        use_effort = model.startswith("openai/gpt-oss")
        for attempt in range(MAX_RETRIES + 1):
            if time.monotonic() - started > budget_s:
                raise LLMError("The AI service is taking too long right now. Please try again.",
                               status=504, internal=f"budget exceeded; last: {last_problem}")

            payload = {"model": model, "messages": messages,
                       "temperature": temperature, "max_tokens": max_tokens}
            if use_json:
                payload["response_format"] = {"type": "json_object"}
            if use_effort:
                payload["reasoning_effort"] = "low"

            try:
                with httpx.Client(timeout=timeout) as client:
                    resp = client.post(GROQ_URL, headers=headers, json=payload)
            except httpx.TimeoutException:
                last_problem = f"{model}: timeout"
                logger.warning("[llm] %s", last_problem)
                if attempt < MAX_RETRIES:
                    continue
                break                                   # try next model
            except httpx.HTTPError as exc:
                last_problem = f"{model}: network error {exc!r}"
                logger.warning("[llm] %s", last_problem)
                time.sleep(RETRY_BACKOFF)
                continue

            if resp.status_code == 200:
                try:
                    content = resp.json()["choices"][0]["message"].get("content") or ""
                except (ValueError, KeyError, IndexError):
                    content = ""
                text = content if use_json else strip_thinking(content)
                if text.strip():
                    if model != model_chain()[0]:
                        logger.warning("[llm] served by fallback model %s", model)
                    return text.strip(), model
                last_problem = f"{model}: empty content"
                continue

            body_preview = resp.text[:300]
            err = _error_obj(resp)

            if _model_unavailable(resp):
                last_problem = f"{model}: unavailable ({resp.status_code})"
                logger.error("[llm] %s — %s — falling back", last_problem, body_preview)
                break                                   # next model, no retries

            # JSON mode: Groq validates the output and answers 400
            # json_validate_failed when the model's JSON is invalid/truncated.
            if resp.status_code == 400 and use_json and (
                err.get("code") == "json_validate_failed" or "failed_generation" in err
            ):
                failed = (err.get("failed_generation") or "").strip()
                logger.warning("[llm] %s json_validate_failed (%d chars generated)", model, len(failed))
                if failed and _is_json(failed):
                    return failed, model                # valid after all (e.g. trailing text)
                use_json = False                        # regenerate without JSON mode;
                continue                                # caller parses/repairs the text

            if resp.status_code == 400 and use_json and "response_format" in resp.text:
                use_json = False                        # model lacks JSON mode — retry plain
                continue

            if resp.status_code == 400 and use_effort and "reasoning_effort" in resp.text:
                use_effort = False                      # parameter not supported — retry without
                continue

            if resp.status_code in (401, 403):
                logger.error("[llm] auth failed: %s", body_preview)
                raise LLMError("The AI service credentials are invalid. Please contact the lab administrator.",
                               status=503, internal=body_preview)

            if resp.status_code == 429 or resp.status_code >= 500:
                last_problem = f"{model}: HTTP {resp.status_code}"
                wait = RETRY_BACKOFF * (attempt + 1)
                try:
                    wait = float(resp.headers.get("retry-after", wait))
                except ValueError:
                    pass
                if attempt < MAX_RETRIES:
                    time.sleep(min(wait, 8.0))
                    continue
                saw_rate_limit = saw_rate_limit or resp.status_code == 429
                break                                   # each Groq model has its own quota → next model

            # 413 (request too large for this model's quota) or any other 4xx:
            # another model may still succeed, so fall back instead of failing.
            last_problem = f"{model}: HTTP {resp.status_code} {err.get('code', '')}"
            logger.error("[llm] %s — %s — falling back", last_problem, body_preview)
            break

    if saw_rate_limit:
        raise LLMError("The AI service is busy right now. Please wait a moment and try again.",
                       status=429, internal=last_problem)
    raise LLMError("The AI service is unavailable right now. Please try again shortly.",
                   status=503, internal=last_problem)


def _error_obj(resp: httpx.Response) -> dict:
    try:
        err = resp.json().get("error", {})
        return err if isinstance(err, dict) else {}
    except ValueError:
        return {}


def _is_json(text: str) -> bool:
    try:
        json.loads(text)
        return True
    except ValueError:
        return False


def prompt_guard_flags(text: str) -> bool:
    """
    Optional model-based injection check (Groq Prompt Guard 2).
    Returns True when the classifier flags the text as an attack.
    Fail-open: any error or missing config → False, because the deterministic
    rules in guardrails.py already ran and remain the primary defence.
    """
    model = os.getenv("GROQ_PROMPT_GUARD_MODEL", "").strip()
    key = os.getenv("GROQ_API_KEY")
    if not model or not key:
        return False
    try:
        with httpx.Client(timeout=httpx.Timeout(4.0)) as client:
            resp = client.post(
                GROQ_URL,
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={"model": model, "messages": [{"role": "user", "content": text}]},
            )
        if resp.status_code != 200:
            logger.warning("[prompt-guard] HTTP %s — skipped", resp.status_code)
            return False
        out = (resp.json()["choices"][0]["message"].get("content") or "").strip()
        try:
            return float(out) >= 0.5                    # Prompt Guard 2 returns a probability
        except ValueError:
            return any(w in out.lower() for w in ("malicious", "injection", "jailbreak", "unsafe"))
    except Exception as exc:                            # noqa: BLE001 — fail open by design
        logger.warning("[prompt-guard] skipped: %r", exc)
        return False
