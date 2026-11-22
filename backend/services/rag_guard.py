"""
RAG Production Hardening Layer
==============================
- #10 Security: prompt-injection detection, indirect-injection sanitization of retrieved
  context, and PII redaction (email, Indian phone, Aadhaar, PAN).
- #11 Performance & Resilience: TTL response cache, sliding-window rate limiter,
  and per-model circuit breaker for the Gemini fallback chain.
- #9 / #15 Observability & Cost: per-request latency breakdown, token accounting,
  estimated cost, daily budget tracking/alerts, and structured JSON logging.

All thresholds are configurable through environment variables (see module constants).
"""

import json
import logging
import os
import re
import threading
import time
from collections import Counter, OrderedDict, deque
from datetime import datetime, timezone
from typing import Any, Deque, Dict, List, Optional, Tuple

logger = logging.getLogger("disasterradar.rag")


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.getenv(name, str(default)))
    except ValueError:
        return default


def _env_int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


# ==============================================================================
# #10 SECURITY: PROMPT INJECTION + PII
# ==============================================================================

_INJECTION_PATTERNS: List[re.Pattern] = [
    re.compile(
        r"\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|all|earlier|system)\b"
        r"[^.\n]{0,20}\b(?:instructions?|rules|prompts?|context)\b",
        re.I,
    ),
    re.compile(r"\b(?:reveal|print|show|leak|repeat)\b[^.\n]{0,30}\b(?:system prompt|hidden prompt|your instructions|initial prompt)\b", re.I),
    re.compile(r"\byou are now\b", re.I),
    re.compile(r"\b(?:jailbreak|DAN mode|developer mode)\b", re.I),
    re.compile(r"(?:<\|im_start\|>|<\|system\|>|\[/?INST\]|###\s*system)", re.I),
    re.compile(r"\bnew instructions?\s*:", re.I),
]

# Order matters: 12-digit Aadhaar is matched before 10-digit phone numbers.
_PII_PATTERNS: List[Tuple[str, re.Pattern]] = [
    ("EMAIL", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("AADHAAR", re.compile(r"(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)")),
    ("PAN", re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")),
    ("PHONE", re.compile(r"(?<!\d)(?:\+91[\s-]?|0)?[6-9]\d{9}(?!\d)")),
]

INJECTION_REMOVED_MARKER = "[REMOVED: suspected instruction injection]"


def detect_prompt_injection(text: str) -> Dict[str, Any]:
    """Flags direct prompt-injection / jailbreak attempts in user input."""
    hits = [p.pattern[:48] for p in _INJECTION_PATTERNS if p.search(text or "")]
    return {"detected": bool(hits), "matchedPatternCount": len(hits)}


def redact_pii(text: str) -> Tuple[str, List[str]]:
    """Replaces PII with typed placeholders. Returns (redacted_text, sorted PII types found)."""
    if not text:
        return text, []
    found: List[str] = []
    out = text
    for label, pat in _PII_PATTERNS:
        out, n = pat.subn(f"[REDACTED_{label}]", out)
        if n:
            found.append(label)
    return out, sorted(found)


def sanitize_retrieved_context(text: str) -> Tuple[str, int]:
    """
    Indirect-injection defence: strips sentences inside retrieved documents that look like
    instructions to the model (e.g. a poisoned PDF saying 'ignore previous instructions').
    """
    if not text:
        return text, 0
    total = 0
    out = text
    for pat in _INJECTION_PATTERNS:
        sentence_pat = re.compile(r"[^.\n]*(?:" + pat.pattern + r")[^.\n]*\.?", re.I)
        out, n = sentence_pat.subn(INJECTION_REMOVED_MARKER, out)
        total += n
    return out, total


# ==============================================================================
# #11 PERFORMANCE & RESILIENCE
# ==============================================================================

class TTLCache:
    """Thread-safe in-process TTL + LRU cache for full RAG responses."""

    def __init__(self, ttl_seconds: int, max_entries: int = 512):
        self.ttl_seconds = ttl_seconds
        self.max_entries = max_entries
        self._store: "OrderedDict[str, Tuple[float, Any]]" = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: str) -> Optional[Any]:
        with self._lock:
            item = self._store.get(key)
            if item is None:
                return None
            expires_at, value = item
            if time.monotonic() > expires_at:
                self._store.pop(key, None)
                return None
            self._store.move_to_end(key)
            return value

    def set(self, key: str, value: Any) -> None:
        if self.ttl_seconds <= 0:
            return
        with self._lock:
            self._store[key] = (time.monotonic() + self.ttl_seconds, value)
            self._store.move_to_end(key)
            while len(self._store) > self.max_entries:
                self._store.popitem(last=False)

    def clear(self) -> int:
        with self._lock:
            n = len(self._store)
            self._store.clear()
            return n

    def size(self) -> int:
        with self._lock:
            return len(self._store)


class SlidingWindowRateLimiter:
    """Per-client sliding-window limiter (requests per window_seconds)."""

    def __init__(self, max_requests: int, window_seconds: int = 60):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: Dict[str, Deque[float]] = {}
        self._lock = threading.Lock()

    def allow(self, client_key: str) -> Tuple[bool, int]:
        """Returns (allowed, retry_after_seconds)."""
        if self.max_requests <= 0:
            return True, 0
        now = time.monotonic()
        with self._lock:
            q = self._hits.setdefault(client_key, deque())
            while q and now - q[0] > self.window_seconds:
                q.popleft()
            if len(q) >= self.max_requests:
                retry_after = max(1, int(self.window_seconds - (now - q[0])))
                return False, retry_after
            q.append(now)
            return True, 0


class CircuitBreaker:
    """Per-key breaker: opens after N consecutive failures, half-opens after cooldown."""

    def __init__(self, failure_threshold: int = 2, cooldown_seconds: int = 60):
        self.failure_threshold = failure_threshold
        self.cooldown_seconds = cooldown_seconds
        self._failures: Dict[str, int] = {}
        self._open_until: Dict[str, float] = {}
        self._lock = threading.Lock()

    def is_open(self, key: str) -> bool:
        with self._lock:
            until = self._open_until.get(key)
            if until is None:
                return False
            if time.monotonic() >= until:
                # Half-open: allow one trial request
                self._open_until.pop(key, None)
                self._failures[key] = self.failure_threshold - 1
                return False
            return True

    def record_success(self, key: str) -> None:
        with self._lock:
            self._failures[key] = 0
            self._open_until.pop(key, None)

    def record_failure(self, key: str) -> None:
        with self._lock:
            self._failures[key] = self._failures.get(key, 0) + 1
            if self._failures[key] >= self.failure_threshold:
                self._open_until[key] = time.monotonic() + self.cooldown_seconds

    def state(self) -> Dict[str, str]:
        with self._lock:
            now = time.monotonic()
            keys = set(self._failures) | set(self._open_until)
            return {
                k: ("OPEN" if self._open_until.get(k, 0) > now else "CLOSED")
                for k in sorted(keys)
            }


# ==============================================================================
# #9 / #15 OBSERVABILITY & COST
# ==============================================================================

def estimate_tokens(text: str) -> int:
    """~4 characters per token heuristic (used when the provider returns no usage metadata)."""
    return (len(text or "") + 3) // 4


def estimate_cost_usd(input_tokens: int, output_tokens: int) -> float:
    in_rate = _env_float("RAG_COST_PER_1K_INPUT_TOKENS", 0.0001)
    out_rate = _env_float("RAG_COST_PER_1K_OUTPUT_TOKENS", 0.0004)
    return round((input_tokens / 1000.0) * in_rate + (output_tokens / 1000.0) * out_rate, 8)


def _percentile(values: List[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((pct / 100.0) * (len(ordered) - 1)))))
    return round(ordered[idx], 2)


class RagMetricsRegistry:
    """In-memory request telemetry with running totals and a rolling latency window."""

    def __init__(self, window: int = 1000):
        self._recent: Deque[Dict[str, Any]] = deque(maxlen=window)
        self._lock = threading.Lock()
        self._reset_totals()

    def _reset_totals(self) -> None:
        self.total_requests = 0
        self.cache_hits = 0
        self.blocked_injections = 0
        self.pii_events = 0
        self.input_tokens = 0
        self.output_tokens = 0
        self.total_cost_usd = 0.0
        self.status_counts: Counter = Counter()
        self.model_counts: Counter = Counter()
        self._daily_cost: Dict[str, float] = {}

    def record(self, rec: Dict[str, Any]) -> None:
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        with self._lock:
            self._recent.append(rec)
            self.total_requests += 1
            self.cache_hits += 1 if rec.get("cacheHit") else 0
            self.blocked_injections += 1 if rec.get("status") == "BLOCKED_PROMPT_INJECTION" else 0
            self.pii_events += 1 if rec.get("piiRedacted") else 0
            self.input_tokens += int(rec.get("inputTokens", 0))
            self.output_tokens += int(rec.get("outputTokens", 0))
            cost = float(rec.get("estCostUsd", 0.0))
            self.total_cost_usd += cost
            self._daily_cost[day] = self._daily_cost.get(day, 0.0) + cost
            self.status_counts[rec.get("status", "UNKNOWN")] += 1
            if rec.get("model"):
                self.model_counts[rec["model"]] += 1
        logger.info(json.dumps({"event": "rag_request", **rec}, default=str))

    def daily_cost_usd(self) -> float:
        day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        with self._lock:
            return self._daily_cost.get(day, 0.0)

    def summary(self) -> Dict[str, Any]:
        budget = _env_float("RAG_DAILY_BUDGET_USD", 5.0)
        alert_pct = _env_float("RAG_BUDGET_ALERT_PCT", 80.0)
        daily = self.daily_cost_usd()
        with self._lock:
            recent = list(self._recent)
            retrieval = [r["retrievalMs"] for r in recent if r.get("retrievalMs") is not None]
            llm = [r["llmMs"] for r in recent if r.get("llmMs")]
            total = [r["totalMs"] for r in recent if r.get("totalMs") is not None]
            used_pct = round((daily / budget) * 100.0, 2) if budget > 0 else 0.0
            return {
                "totalRequests": self.total_requests,
                "statusCounts": dict(self.status_counts),
                "cacheHits": self.cache_hits,
                "cacheHitRate": round(self.cache_hits / self.total_requests, 4) if self.total_requests else 0.0,
                "blockedInjections": self.blocked_injections,
                "piiRedactionEvents": self.pii_events,
                "latencyMs": {
                    "retrieval": {"p50": _percentile(retrieval, 50), "p95": _percentile(retrieval, 95)},
                    "llm": {"p50": _percentile(llm, 50), "p95": _percentile(llm, 95)},
                    "total": {"p50": _percentile(total, 50), "p95": _percentile(total, 95)},
                },
                "tokens": {"input": self.input_tokens, "output": self.output_tokens},
                "estimatedCostUsd": round(self.total_cost_usd, 6),
                "dailyCostUsd": round(daily, 6),
                "dailyBudgetUsd": budget,
                "budgetUsedPct": used_pct,
                "budgetAlert": used_pct >= alert_pct,
                "modelUsage": dict(self.model_counts),
                "recentRequests": recent[-10:],
            }

    def reset(self) -> None:
        with self._lock:
            self._recent.clear()
            self._reset_totals()


# Process-wide singletons (configurable via environment)
RAG_RESPONSE_CACHE = TTLCache(ttl_seconds=_env_int("RAG_CACHE_TTL_SECONDS", 300))
RAG_RATE_LIMITER = SlidingWindowRateLimiter(max_requests=_env_int("RAG_RATE_LIMIT_PER_MINUTE", 30), window_seconds=60)
GEMINI_BREAKER = CircuitBreaker(
    failure_threshold=_env_int("GEMINI_BREAKER_FAILURES", 2),
    cooldown_seconds=_env_int("GEMINI_BREAKER_COOLDOWN_SECONDS", 60),
)
RAG_METRICS = RagMetricsRegistry()


def is_daily_budget_exceeded() -> bool:
    budget = _env_float("RAG_DAILY_BUDGET_USD", 5.0)
    return budget > 0 and RAG_METRICS.daily_cost_usd() >= budget
