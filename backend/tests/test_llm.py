"""rag/llm.py — model fallback, retries and user-safe errors, with a fake Groq."""

import httpx
import pytest

from rag import llm


class FakeGroq:
    """Replaces httpx.Client.post; answers per model from a script."""

    def __init__(self, script):
        self.script = script          # model -> list of (status, body) returned in order
        self.calls = []

    def post(self, client, url, headers=None, json=None):
        model = json["model"]
        self.calls.append(model)
        status, body = self.script[model].pop(0) if len(self.script[model]) > 1 else self.script[model][0]
        if isinstance(body, dict):
            return httpx.Response(status, json=body, request=httpx.Request("POST", url))
        return httpx.Response(status, text=body, request=httpx.Request("POST", url))


def ok(text):
    return (200, {"choices": [{"message": {"content": text}}]})


@pytest.fixture
def fake(monkeypatch):
    monkeypatch.setattr(llm, "RETRY_BACKOFF", 0)
    monkeypatch.setattr(llm.time, "sleep", lambda s: None)
    monkeypatch.setenv("GROQ_MODEL", "qwen/qwen3.6-27b")            # the retired model
    monkeypatch.setenv("GROQ_FALLBACK_MODELS", "openai/gpt-oss-120b,openai/gpt-oss-20b")

    def install(script):
        f = FakeGroq(script)
        monkeypatch.setattr(httpx.Client, "post", lambda self, url, **kw: f.post(self, url, **kw))
        return f
    return install


MSG = [{"role": "user", "content": "hi"}]
RETIRED = (404, {"error": {"message": "The model `qwen/qwen3.6-27b` does not exist", "code": "model_not_found"}})


def test_retired_model_falls_back(fake):
    """The exact production failure: primary model 404s → next model answers."""
    f = fake({"qwen/qwen3.6-27b": [RETIRED], "openai/gpt-oss-120b": [ok("Hello!")]})
    text, model = llm.chat_completion(MSG)
    assert (text, model) == ("Hello!", "openai/gpt-oss-120b")
    assert f.calls == ["qwen/qwen3.6-27b", "openai/gpt-oss-120b"]   # no retries on a dead model


def test_decommissioned_400_also_falls_back(fake):
    fake({"qwen/qwen3.6-27b": [(400, {"error": {"code": "model_decommissioned"}})],
          "openai/gpt-oss-120b": [ok("ok")]})
    assert llm.chat_completion(MSG)[1] == "openai/gpt-oss-120b"


def test_rate_limit_retries_then_succeeds(fake):
    fake({"qwen/qwen3.6-27b": [(429, {"error": {}}), ok("after retry")]})
    assert llm.chat_completion(MSG) == ("after retry", "qwen/qwen3.6-27b")


def test_all_models_down_gives_friendly_error(fake):
    fake({m: [RETIRED] for m in ("qwen/qwen3.6-27b", "openai/gpt-oss-120b", "openai/gpt-oss-20b")})
    with pytest.raises(llm.LLMError) as e:
        llm.chat_completion(MSG)
    assert e.value.status == 503
    assert "api.groq.com" not in e.value.user_message                 # never leak internals
    assert "404" not in e.value.user_message


def test_bad_key_is_not_retried(fake):
    f = fake({"qwen/qwen3.6-27b": [(401, {"error": "invalid api key"})]})
    with pytest.raises(llm.LLMError) as e:
        llm.chat_completion(MSG)
    assert f.calls == ["qwen/qwen3.6-27b"]
    assert "key" not in e.value.user_message.lower()


def test_missing_key(monkeypatch):
    monkeypatch.delenv("GROQ_API_KEY")
    with pytest.raises(llm.LLMError) as e:
        llm.chat_completion(MSG)
    assert "isn't configured" in e.value.user_message


def test_thinking_tags_removed(fake):
    fake({"qwen/qwen3.6-27b": [ok("<think>hmm</think>Final answer")]})
    assert llm.chat_completion(MSG)[0] == "Final answer"


def test_default_chain_has_no_retired_models(monkeypatch):
    monkeypatch.delenv("GROQ_MODEL", raising=False)
    monkeypatch.delenv("GROQ_FALLBACK_MODELS", raising=False)
    chain = llm.model_chain()
    assert chain[0] == "openai/gpt-oss-120b"
    assert "qwen/qwen3.6-27b" not in chain and "qwen-qwq-32b" not in chain
