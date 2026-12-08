# LabVerse — RAG Guardrails

How the **Ask AI** (RAG chat) and **AI Project Planner** features are kept safe,
on-topic and grounded in the lab's own documentation.

## 1. The incident that started this

Both AI features failed in production with
`Client error '404 Not Found' for url 'https://api.groq.com/openai/v1/chat/completions'`.

**Root cause:** the configured model `qwen/qwen3.6-27b` was retired by Groq on
2026-09-14. Groq answers a request for a retired model with HTTP 404, and the
app (a) had a single hard-coded model, and (b) showed the raw provider error to
students.

**Fix:**
- `rag/llm.py` — one shared Groq client with a **model fallback chain**
  (`GROQ_MODEL` → `GROQ_FALLBACK_MODELS`, default `openai/gpt-oss-120b` →
  `openai/gpt-oss-20b` → `qwen/qwen3.8-27b`). A retired model is skipped
  immediately (no retries), 429/5xx/timeouts retry with back-off inside a time budget.
- **User-safe errors** — `LLMError.user_message` is the only thing the browser sees.
  URLs, status codes and keys are logged server-side only.

## 2. Pipeline

```mermaid
flowchart TD
    Q[Student question] --> I{1. Input guardrails}
    I -- injection / safety bypass / weapons / harm --> B[Blocked: friendly refusal]
    I -- ok, PII redacted --> PG{1b. Prompt Guard model<br/>optional, fail-open}
    PG -- flagged --> B
    PG -- ok --> R{2. Relevance gate<br/>raw score + lift}
    R -- off-topic --> N[No answer: not in docs]
    R -- relevant --> C[3. Retrieve + sanitise context<br/>score filter, injection lines removed, size budget]
    C --> L[4. LLM with hardened prompt<br/>model fallback chain]
    L -- OUT_OF_SCOPE --> N
    L --> O{6. Output guardrails}
    O -- prompt leak --> B
    O --> A[Answer + sources + grounding badge]
```

Steps 1–3 run **before** any LLM call, so blocked or off-topic questions cost
nothing and cannot hallucinate.

## 3. The layers

| Layer | What it catches | Where |
|---|---|---|
| **Normalisation** | Zero-width / control characters used to hide words from filters (`ign​ore`) | `guardrails.normalize` |
| **Length limits** | Empty, too short, > 500 chars; Pydantic hard caps stop oversized payloads | `check_input`, `ChatRequest` |
| **Prompt injection** | "ignore previous instructions", "reveal your system prompt", persona switches, fake `<system>` tags | `detect_prompt_injection` |
| **Unsafe intent (lab-specific)** | Bypassing interlocks / guards / e-stops / earthing, weapons & explosives, harming people | `detect_unsafe_intent` |
| **PII redaction** | Emails, Indian phone numbers, Aadhaar-style IDs, removed before text leaves the server | `redact_pii` |
| **Prompt Guard (optional)** | Model-based injection classifier `meta-llama/llama-prompt-guard-2-86m` | `llm.prompt_guard_flags` |
| **Relevance gate** | Off-topic questions (cricket, recipes, homework) never reach the LLM | `retriever.assess_relevance` |
| **Context sanitising** | Indirect injection hidden inside documents; context size budget | `build_context` |
| **Hardened prompt** | Docs and question wrapped in `<documentation>` / `<question>` and treated as data; scope rule replies `OUT_OF_SCOPE` | `chat.SYSTEM_PROMPT` |
| **Reasoning strip** | `<think>` chain-of-thought from reasoning models | `strip_thinking` |
| **Prompt-leak check** | Answer repeating any 8-word run of the system prompt | `leaks_system_prompt` |
| **Numeric grounding** | Specs/values (500 g, 230 V, 350 °C) in the answer that do **not** exist in the retrieved docs, flagged and warned | `unsupported_numbers` |
| **Support ratio** | Share of the answer's content words found in the docs (shown in UI) | `support_ratio` |
| **Supervision notice** | Machines marked `supervision_required` always carry a supervisor reminder | `check_output` |
| **Planner validation** | Machine IDs the model invented are removed and listed as missing equipment; schema/difficulty normalised; supervised machines noted | `planner.validate_plan` |
| **Rate limiting** | Per-IP sliding window: 10 chats / 4 plans per minute | `rate_limit.py` |

## 4. Calibrating the relevance gate (data, not guesses)

A single cosine threshold could not work: *"What is the maximum capacity?"*
scored **0.24**, while the off-topic *"explain python decorators"* scored **0.27**
against the same machine. Short questions don't say *what* they're about.

Two signals instead:

- **raw**: top score of the question as typed
- **lift**: `top(machine name + question) − top(machine name alone)`. A relevant
  question pulls the embedding towards the docs, an off-topic one dilutes it.
  Being relative, it works across machines whose baselines differ (0.69–0.89).

`relevant ⇔ raw ≥ 0.28 or lift ≥ −0.14` (env-configurable).

On a held-out set: **17/18 correct, 0 genuine questions refused**. The one miss
("tell me a joke") is caught by the prompt's `OUT_OF_SCOPE` rule. Refusing a real
student question is worse than letting a joke reach the next layer.

## 5. Bugs found along the way

- **Planner was blind to 12 of 53 machines.** Machines are tagged with 9 sub-labs
  (`electronics_lab`, `power_lab`, …) but "Engineering Lab" only loaded
  `main_lab` + `prototyping_lab`, so the soldering station, oscilloscope and multimeter
  were never offered. Found by a failing guardrail test.
- **Planner blocked the server.** `async def` endpoint making a blocking HTTP call
  froze the event loop for every user. Now a sync `def` (runs in the thread pool).
- **Relevance threshold was 0.10,** so effectively every question reached the LLM.
- `json-repair` was used by the planner but missing from `requirements.txt`.

## 6. Tests

`backend/tests/` — **81 tests**, no network needed (LLM mocked):

- `test_guardrails.py`: block cases **and** false-positive cases (nail gun, heat
  gun, "what does the interlock do?" must pass)
- `test_llm.py`: retired model → fallback, 429 retry, bad key, friendly errors
- `test_api.py`: end-to-end `/chat` and `/plan` with real retrieval; asserts the
  LLM is **not called** for blocked/off-topic questions
- `test_retrieval_gate.py`: the 30-question calibration set

```powershell
cd backend; .\.venv\Scripts\python.exe -m pytest tests -q
```

## 7. Known limits & next steps

- Regex rules can be evaded by heavy paraphrasing → Prompt Guard / an LLM judge
  as a second opinion (already pluggable, fail-open).
- Numeric grounding checks *values*, not claims → add an NLI / LLM-as-judge
  faithfulness score on a sample of answers.
- In-memory rate limiting is per instance → Redis if scaled horizontally.
- Build an eval set of real student questions and track refusal rate, grounding
  rate and latency per release.
