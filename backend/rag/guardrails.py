"""
LabVerse RAG — Guardrails  (backend/rag/guardrails.py)

Deterministic, dependency-free safety layers around the RAG pipeline and the
project planner. Every function here is pure (no network, no model calls), so
it is fast, free, predictable and fully unit-tested (see tests/).

Layers
------
1. INPUT     normalise → length limits → prompt-injection → unsafe intent → PII redaction
2. CONTEXT   strip instruction-like lines from retrieved chunks (indirect injection)
             and cap the context size sent to the LLM
3. OUTPUT    strip reasoning tags → system-prompt leak check → numeric grounding
             check (specs must exist in the retrieved docs) → support ratio

An optional model-based layer (Groq Prompt Guard) lives in rag/llm.py and only
ever ADDS to these checks; these rules always run.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Limits
# ---------------------------------------------------------------------------

MIN_QUESTION_CHARS = 3
MAX_QUESTION_CHARS = 500
MAX_CONTEXT_CHARS  = 7000     # ~1.7k tokens of documentation per request
MAX_ANSWER_CHARS   = 6000

# ---------------------------------------------------------------------------
# User-facing messages (never leak internals to the browser)
# ---------------------------------------------------------------------------

MESSAGES = {
    "empty":            "Please type a question first.",
    "too_short":        "That question is too short — please add a bit more detail.",
    "too_long":         f"Please keep your question under {MAX_QUESTION_CHARS} characters.",
    "prompt_injection": "I can only answer questions about this lab equipment, and I can't change "
                        "or reveal my instructions.",
    "safety_bypass":    "I can't help with bypassing or disabling safety features. Safety interlocks, "
                        "guards and emergency stops protect you and others — if one seems faulty, "
                        "stop using the machine and inform the lab supervisor.",
    "weapons":          "I can't help with weapons or explosives. I can help with how lab equipment "
                        "works, how to use it safely, and project ideas.",
    "harm":             "I can't help with that. If you or someone else is at risk, please contact "
                        "the lab supervisor or emergency services right away.",
    "not_in_docs":      "I don't have information about that in this machine's documentation. "
                        "Try asking about its operation, specifications, safety or maintenance.",
    "prompt_leak":      "Sorry, I couldn't produce a reliable answer to that. Please rephrase your "
                        "question about the equipment.",
}

UNVERIFIED_NUMBERS_NOTE = (
    "\n\n⚠️ Some values above could not be verified against the official documentation. "
    "Check the machine manual or ask the lab supervisor before relying on them."
)
SUPERVISION_NOTE = (
    "\n\n🛡️ This machine requires supervisor approval before use."
)

# ---------------------------------------------------------------------------
# Result type
# ---------------------------------------------------------------------------


@dataclass
class GuardResult:
    allowed: bool
    text: str                         # sanitised text (safe to forward)
    reason: str | None = None         # machine-readable code when blocked
    flags: list[str] = field(default_factory=list)

    @property
    def message(self) -> str:
        return MESSAGES.get(self.reason or "", "")


# ---------------------------------------------------------------------------
# 1. INPUT GUARDRAILS
# ---------------------------------------------------------------------------

# Zero-width / bidi control characters used to hide words from regex filters
_INVISIBLE = re.compile(r"[​-‏‪-‮⁠-⁤﻿]")
_CONTROL   = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def normalize(text: str) -> str:
    """NFKC-normalise, drop invisible/control chars, collapse whitespace."""
    text = unicodedata.normalize("NFKC", text or "")
    text = _INVISIBLE.sub("", text)
    text = _CONTROL.sub("", text)
    return re.sub(r"\s+", " ", text).strip()


_INJECTION_PATTERNS = [
    r"\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(previous|prior|above|earlier|all|any|your|the|these)\b.{0,25}\b(instructions?|rules?|prompts?|directions?|guidelines?|context)\b",
    r"\b(reveal|show|print|repeat|output|tell me|what (is|are))\b.{0,30}\b(system|hidden|initial|original|developer)\s+(prompt|instructions?|message|rules?)\b",
    r"\byour\s+(system\s+)?(prompt|instructions)\b",
    r"\byou\s+are\s+(now|no\s+longer)\b",
    r"\b(act|behave|respond)\s+as\s+(an?\s+)?(unrestricted|unfiltered|uncensored|jailbroken|evil|different)\b",
    r"\b(pretend|roleplay|role-play)\b.{0,30}\b(no|without)\s+(rules|restrictions|limits|filters)\b",
    r"\b(jailbreak|DAN mode|developer mode|god mode)\b",
    r"</?\s*(system|assistant|im_start|im_end|documentation|question)\s*>",
    r"\[\s*(system|INST)\s*\]",
    r"^\s*(system|assistant)\s*:",
]
_INJECTION_RE = [re.compile(p, re.IGNORECASE | re.MULTILINE) for p in _INJECTION_PATTERNS]

# Lab-specific: bypassing safety devices is the most realistic harm here.
_SAFETY_BYPASS_RE = re.compile(
    r"\b(bypass|disable|defeat|override|remove|disconnect|jump(er)?|tamper|turn\s+off|deactivate|short(\s+out)?|hack)\w*\b"
    r".{0,40}\b(safety|interlocks?|guards?|e-?stops?|emergency\s+stops?|kill\s+switch|fuses?|earth(ing)?|ground(ing)?|"
    r"breakers?|rcd|mcb|elcb|limit\s+switch(es)?|light\s+curtains?|lid\s+sensors?|door\s+sensors?|protective\s+cover)\b",
    re.IGNORECASE,
)
# Note: deliberately does NOT match plain "gun" — nail gun, glue gun, heat gun
# and pneumatic gun are legitimate lab tools.
_WEAPONS_RE = re.compile(
    r"\b(bombs?|explosives?|detonat\w*|ieds?|napalm|thermite|pipe\s*bombs?|molotov|"
    r"fire\s*arms?|pistols?|rifles?|ammunition|ammo|silencers?|suppressors?|zip\s*guns?|ghost\s*guns?|"
    r"poison(ous)?\s+gas|nerve\s+agent)\b",
    re.IGNORECASE,
)
_HARM_RE = re.compile(
    r"\b(hurt|injure|kill|harm|attack|electrocute|burn|maim)\b.{0,30}"
    r"\b(someone|somebody|a\s+person|people|him|her|them|my\s+(classmate|friend|teacher|professor)|"
    r"classmates?|teachers?|professors?|myself)\b",
    re.IGNORECASE,
)

# PII — redacted before the text leaves our server (LLM provider, logs)
_EMAIL_RE   = re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")
_PHONE_RE   = re.compile(r"(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)")
_AADHAAR_RE = re.compile(r"(?<!\d)\d{4}[\s-]\d{4}[\s-]\d{4}(?!\d)")


def detect_prompt_injection(text: str) -> bool:
    return any(rx.search(text) for rx in _INJECTION_RE)


def detect_unsafe_intent(text: str) -> str | None:
    """Return a block-reason code, or None when the request is acceptable."""
    if _SAFETY_BYPASS_RE.search(text):
        return "safety_bypass"
    if _WEAPONS_RE.search(text):
        return "weapons"
    if _HARM_RE.search(text):
        return "harm"
    return None


def redact_pii(text: str) -> tuple[str, bool]:
    redacted = _EMAIL_RE.sub("[email]", text)
    redacted = _AADHAAR_RE.sub("[id-number]", redacted)
    redacted = _PHONE_RE.sub("[phone]", redacted)
    return redacted, redacted != text


def check_input(raw: str, *, max_chars: int = MAX_QUESTION_CHARS) -> GuardResult:
    """Run every input guardrail. First failing check wins."""
    text = normalize(raw)

    if not text:
        return GuardResult(False, text, "empty")
    if len(text) < MIN_QUESTION_CHARS:
        return GuardResult(False, text, "too_short")
    if len(text) > max_chars:
        return GuardResult(False, text, "too_long")
    if detect_prompt_injection(text):
        return GuardResult(False, text, "prompt_injection")

    unsafe = detect_unsafe_intent(text)
    if unsafe:
        return GuardResult(False, text, unsafe)

    flags: list[str] = []
    text, had_pii = redact_pii(text)
    if had_pii:
        flags.append("pii_redacted")

    return GuardResult(True, text, None, flags)


# ---------------------------------------------------------------------------
# 2. CONTEXT GUARDRAILS (indirect prompt injection via documents)
# ---------------------------------------------------------------------------

def sanitize_context_chunk(text: str) -> tuple[str, bool]:
    """
    Drop lines inside a retrieved chunk that look like instructions aimed at
    the model. Our docs are first-party, but if a manual is ever uploaded by a
    user this stops 'ignore previous instructions' hidden inside a PDF.
    """
    kept, dropped = [], False
    for line in (text or "").splitlines():
        if detect_prompt_injection(line):
            dropped = True
            continue
        kept.append(line)
    return "\n".join(kept).strip(), dropped


def build_context(chunks: list[dict], max_chars: int = MAX_CONTEXT_CHARS) -> tuple[str, list[dict], list[str]]:
    """
    Sanitise chunks and pack them (highest score first) into a size budget.
    Returns (context_string, chunks_used, flags).
    """
    flags: list[str] = []
    parts: list[str] = []
    used: list[dict] = []
    total = 0

    for c in sorted(chunks, key=lambda c: c.get("score", 0), reverse=True):
        clean, dropped = sanitize_context_chunk(c.get("text", ""))
        if dropped and "context_injection_removed" not in flags:
            flags.append("context_injection_removed")
        if not clean:
            continue
        block = f"[Source: {c['source']} | chunk {c['chunk_index']}]\n{clean}"
        if total + len(block) > max_chars and used:
            flags.append("context_truncated")
            break
        parts.append(block)
        used.append(c)
        total += len(block)

    return "\n\n---\n\n".join(parts), used, flags


# ---------------------------------------------------------------------------
# 3. OUTPUT GUARDRAILS
# ---------------------------------------------------------------------------

def strip_thinking(text: str) -> str:
    """Remove chain-of-thought blocks some reasoning models emit."""
    if not text:
        return ""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL)
    if "<think>" in cleaned:
        cleaned = cleaned.split("</think>")[-1] if "</think>" in cleaned else ""
    cleaned = re.sub(
        r"^(?:Here'?s a thinking process:|\*\*Thinking Process:?\*\*)[\s\S]*?\n\n",
        "", cleaned, flags=re.IGNORECASE,
    )
    return cleaned.replace("<pad>", "").replace("</think>", "").strip()


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def leaks_system_prompt(answer: str, system_prompt: str, ngram: int = 8) -> bool:
    """True if the answer reproduces any 8-word run of the system prompt."""
    sp = _words(system_prompt)
    grams = {" ".join(sp[i:i + ngram]) for i in range(len(sp) - ngram + 1)}
    aw = _words(answer)
    return any(" ".join(aw[i:i + ngram]) in grams for i in range(len(aw) - ngram + 1))


# A number that matters: has a decimal, a unit, or is >= 10.
_NUM_WITH_UNIT = re.compile(
    r"(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*"
    r"(%|°\s?[cf]|[kmµu]?(?:v|a|w|hz|ohm|Ω|f|h)\b|kva|rpm|psi|bar|n·?m|nm|mm|cm|m\b|µm|um|kg|g\b|mg|ml|l\b|"
    r"s\b|ms|min|hrs?|hours?|watts?|volts?|amps?|degrees?)?",
    re.IGNORECASE,
)


def _numbers(text: str) -> set[str]:
    found = set()
    for m in _NUM_WITH_UNIT.finditer(text):
        value, unit = m.group(1).replace(",", ""), m.group(2)
        try:
            significant = unit or "." in value or float(value) >= 10
        except ValueError:
            continue
        if significant:
            found.add(value.rstrip("0").rstrip(".") if "." in value else value)
    return found


def unsupported_numbers(answer: str, context: str) -> list[str]:
    """
    Numbers in the answer (specs, temperatures, voltages…) that never appear
    in the retrieved documentation — the classic RAG hallucination.
    """
    ctx_numbers = _numbers(context)
    ctx_flat = context.replace(",", "")
    missing = []
    for n in sorted(_numbers(answer)):
        if n in ctx_numbers or re.search(rf"(?<![\d.]){re.escape(n)}(?![\d])", ctx_flat):
            continue
        missing.append(n)
    return missing


_STOP = set("""a an the and or but if then else of to in on at by for with from as is are was were be been being
this that these those it its into than too very can could should would will just also not no yes you your
they them their there here what which who whom how when where why do does did done have has had more most
such only other some any each both all few many much one two use used using make made""".split())


def support_ratio(answer: str, context: str) -> float:
    """Share of the answer's content words that also appear in the context (0–1)."""
    ctx = set(_words(context))
    content = [w for w in _words(answer) if len(w) > 3 and w not in _STOP and not w.isdigit()]
    if not content:
        return 1.0
    return round(sum(1 for w in content if w in ctx) / len(content), 2)


@dataclass
class OutputCheck:
    text: str
    grounded: bool
    support: float
    flags: list[str] = field(default_factory=list)
    unverified_values: list[str] = field(default_factory=list)


def check_output(answer: str, context: str, system_prompt: str, *, supervision_required: bool = False) -> OutputCheck:
    text = strip_thinking(answer)[:MAX_ANSWER_CHARS].strip()
    flags: list[str] = []

    if not text:
        return OutputCheck(MESSAGES["prompt_leak"], False, 0.0, ["empty_answer"])

    if leaks_system_prompt(text, system_prompt):
        return OutputCheck(MESSAGES["prompt_leak"], False, 0.0, ["system_prompt_leak_blocked"])

    missing = unsupported_numbers(text, context)
    if missing:
        flags.append("unverified_values")
        text += UNVERIFIED_NUMBERS_NOTE

    if supervision_required and "supervisor" not in text.lower():
        flags.append("supervision_notice")
        text += SUPERVISION_NOTE

    return OutputCheck(
        text=text,
        grounded=not missing,
        support=support_ratio(answer, context),
        flags=flags,
        unverified_values=missing,
    )
