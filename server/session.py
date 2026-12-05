"""Signed session cookie: `<uid>.<issued_at>.<hmac>`. No server-side session table, no JWT
library — 30 days, stateless, and the signature is checked in constant time."""

import hashlib
import hmac
import time

from fastapi import Request

from .settings import settings

COOKIE = "sc_session"
MAX_AGE = 60 * 60 * 24 * 30


def sign(value: str) -> str:
    return hmac.new(settings.secret.encode(), value.encode(), hashlib.sha256).hexdigest()


def issue(user_id: int) -> str:
    payload = f"{user_id}.{int(time.time())}"
    return f"{payload}.{sign(payload)}"


def read(raw: str | None) -> int | None:
    if not raw:
        return None
    try:
        uid, ts, sig = raw.rsplit(".", 2)
        if not hmac.compare_digest(sign(f"{uid}.{ts}"), sig):
            return None
        if time.time() - int(ts) > MAX_AGE:
            return None
        return int(uid)
    except (ValueError, AttributeError):
        return None


def user_id(request: Request) -> int | None:
    return read(request.cookies.get(COOKIE))


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    if fwd:  # only when a proxy in front sets it; docker's bridge gives the real peer otherwise
        return fwd.split(",")[0].strip()[:64]
    return (request.client.host if request.client else "unknown")[:64]
