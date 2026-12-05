"""Per-key sliding-window rate limiting, in memory.

One process, one dict — enough for a single-container app whose writes are a form post and a
checkbox. A restart clears the counters, which is the correct trade at this size (the standard
asks for 429 + Retry-After, not for a Redis).
"""

import time
from collections import deque

from .errors import DomainError

_BUCKETS: dict[tuple[str, str], deque] = {}


def check(bucket: str, key: str, limit: int, window_s: int) -> None:
    """Raise DomainError('rate_limited') when `key` has spent `limit` calls inside the window."""
    now = time.time()
    q = _BUCKETS.setdefault((bucket, key), deque())
    while q and now - q[0] > window_s:
        q.popleft()
    if len(q) >= limit:
        retry = max(1, int(window_s - (now - q[0])))
        raise DomainError("rate_limited", extra={"retry_after": retry})
    q.append(now)


def reset() -> None:
    _BUCKETS.clear()
