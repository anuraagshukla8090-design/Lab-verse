"""
LabVerse — in-memory rate limiter  (backend/rate_limit.py)

Sliding-window limit per client IP, used as a FastAPI dependency on the AI
endpoints. Protects the free Groq quota from abuse and runaway clients.

In-memory is fine for a single Render instance; with several instances
you would move this to Redis.
"""

import os
import threading
import time
from collections import defaultdict, deque

from fastapi import HTTPException, Request


class RateLimiter:
    def __init__(self, name: str, limit: int, window_s: float = 60.0):
        self.name = name
        self.limit = limit
        self.window = window_s
        self._hits: dict[str, deque] = defaultdict(deque)
        self._lock = threading.Lock()

    @staticmethod
    def client_ip(request: Request) -> str:
        # Render / Vercel sit behind a proxy: first X-Forwarded-For hop is the client
        fwd = request.headers.get("x-forwarded-for", "")
        if fwd:
            return fwd.split(",")[0].strip()
        return request.client.host if request.client else "unknown"

    def check(self, key: str) -> float | None:
        """Record a hit. Returns seconds to wait if over the limit, else None."""
        now = time.monotonic()
        with self._lock:
            hits = self._hits[key]
            while hits and now - hits[0] > self.window:
                hits.popleft()
            if len(hits) >= self.limit:
                return self.window - (now - hits[0])
            hits.append(now)
            if len(self._hits) > 10_000:          # bound memory
                self._hits = defaultdict(deque, {k: v for k, v in self._hits.items() if v})
            return None

    def __call__(self, request: Request) -> None:
        wait = self.check(self.client_ip(request))
        if wait is not None:
            raise HTTPException(
                status_code=429,
                detail=f"Too many requests — please wait {int(wait) + 1} seconds and try again.",
                headers={"Retry-After": str(int(wait) + 1)},
            )


chat_limiter = RateLimiter("chat", int(os.getenv("CHAT_RATE_LIMIT_PER_MIN", "10")))
plan_limiter = RateLimiter("plan", int(os.getenv("PLAN_RATE_LIMIT_PER_MIN", "4")))
