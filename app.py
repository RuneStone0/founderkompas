"""Startup Controls — bilingual (EN/DA) benchmark + progress app.

Run:  python3 app.py            (or: uvicorn app:app --port 8787)
Env:  see .env.example

Layering, because the API contract depends on it:
    app.py        HTTP shell: middleware, error shape, static files, /health
    server/routes.py    thin adapters, one service call each
    server/service.py   all domain rules and all SQL
    server/db.py        connection factory + schema
"""

import json
import logging
import os
import time
import uuid

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from server import db, service
from server.content import CONTENT, version
from server.errors import DomainError
from server.routes import router
from server.settings import BASE, settings

log = logging.getLogger("startup-controls")
log.setLevel(logging.INFO)
if not log.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("%(message)s"))
    log.addHandler(_h)

app = FastAPI(
    title="Startup Controls",
    version="1.0.0",
    description="18 controls for launching a Danish startup. Content is public; progress is per account.",
)
app.include_router(router, prefix="/api/v1")
app.include_router(router, prefix="/api", include_in_schema=False)

db.init()
service.seed_demo()


# ---------------------------------------------------------------- middleware
@app.middleware("http")
async def access_log(request: Request, call_next):
    rid = uuid.uuid4().hex[:12]
    started = time.perf_counter()
    try:
        response = await call_next(request)
    except Exception:
        log.info(json.dumps({
            "req": rid, "method": request.method, "route": request.url.path,
            "status": 500, "ms": round((time.perf_counter() - started) * 1000, 1),
        }))
        raise
    response.headers["X-Request-ID"] = rid
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "geolocation=(), camera=(), microphone=(), interest-cohort=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
        "script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    )
    path = request.url.path
    if path.startswith("/api"):
        # JSON answers depend on content.json, which changes on deploy: never let a browser
        # or proxy serve yesterday's copy (the SPA would show stale copy until a hard reload).
        response.headers["cache-control"] = "no-store"
    if path != "/health" and not path.startswith("/static"):
        log.info(json.dumps({
            "req": rid, "method": request.method, "route": path,
            "status": response.status_code, "ms": round((time.perf_counter() - started) * 1000, 1),
        }))
    return response


# ---------------------------------------------------------------- errors
@app.exception_handler(DomainError)
async def domain_error(_request: Request, exc: DomainError):
    headers = {}
    if exc.status == 429 and "retry_after" in exc.extra:
        headers["Retry-After"] = str(exc.extra["retry_after"])
    return JSONResponse(exc.payload(), status_code=exc.status, headers=headers)


@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, exc: RequestValidationError):
    """FastAPI's default 422 has its own shape; the contract promises exactly one."""
    first = exc.errors()[0] if exc.errors() else {}
    field = ".".join(str(p) for p in first.get("loc", [])[1:]) or "body"
    return JSONResponse(
        {"ok": False, "error": "bad_request", "message": f"{field}: {first.get('msg', 'invalid')}"},
        status_code=400,
    )


@app.exception_handler(Exception)
async def unhandled(_request: Request, exc: Exception):
    log.info(json.dumps({"error": type(exc).__name__, "detail": str(exc)[:200]}))
    return JSONResponse({"ok": False, "error": "server_error", "message": "Something broke."}, status_code=500)


# ---------------------------------------------------------------- meta
@app.get("/health", tags=["meta"])
async def health():
    ok = db.healthy()
    return {
        "status": "ok" if ok else "degraded",
        "sha": os.environ.get("GIT_SHA", "dev"),
        "built": os.environ.get("BUILD_TIME", ""),
        "db": ok,
    }


@app.get("/api/v1/meta", tags=["meta"])
async def meta():
    return {
        "ok": True,
        "version": "1.0.0",
        "content": version(),
        "langs": list(CONTENT["ui"].keys()),
        "feedback": {"enabled": True, "emailed": settings.mail_ready},
        "demo": {"seeded": settings.seed_demo, "login": "demo", "password": "demo"} if settings.seed_demo else None,
    }


# ---------------------------------------------------------------- pages + static
INDEX_PATH = os.path.join(BASE, "static", "index.html")


def _asset_version() -> str:
    """A token that changes whenever any asset changes.

    `no-cache` alone was not enough: a browser that cached index.html *before* the header
    existed kept asking for app.js with heuristic freshness and never revalidated, so a
    deploy could leave someone on last week's JavaScript with no way to tell. Stamping the
    version into the URLs makes the fetch unconditional.
    """
    parts = [version()]
    for name in ("app.js", "styles.css", "content.js"):
        try:
            parts.append(str(int(os.path.getmtime(os.path.join(BASE, "static", name)))))
        except OSError:
            pass
    return "-".join(parts)[:40]


@app.get("/", include_in_schema=False)
async def index():
    with open(INDEX_PATH, encoding="utf-8") as fh:
        html = fh.read()
    v = _asset_version()
    for name in ("app.js", "styles.css", "content.js"):
        html = html.replace(f'{name}"', f'{name}?v={v}"').replace(f'{name}?v={v}?v={v}"', f'{name}?v={v}"')
    return HTMLResponse(html, headers=NO_CACHE)


@app.get("/manifest.webmanifest", include_in_schema=False)
async def manifest():
    return FileResponse(os.path.join(BASE, "static", "manifest.webmanifest"),
                        media_type="application/manifest+json")


NO_CACHE = {"cache-control": "no-cache, must-revalidate"}


class NoCacheStatic(StaticFiles):
    """Revalidate every asset: a deploy must never leave a browser on yesterday's CSS.
    ETag/Last-Modified still make the revalidation a cheap 304 when nothing changed."""

    async def get_response(self, path: str, scope):
        resp = await super().get_response(path, scope)
        resp.headers["cache-control"] = "no-cache, must-revalidate"
        return resp


@app.get("/{asset}", include_in_schema=False)
async def root_asset(asset: str):
    """Root-level copies so the same HTML works from a single file (preview.html) and over HTTP."""
    for name, mime in (("app.js", "text/javascript"), ("styles.css", "text/css"),
                       ("content.js", "text/javascript")):
        if asset == name:
            return FileResponse(os.path.join(BASE, "static", name), media_type=mime, headers=NO_CACHE)
    return JSONResponse({"ok": False, "error": "not_found"}, status_code=404)


app.mount("/static", NoCacheStatic(directory=os.path.join(BASE, "static")), name="static")


if __name__ == "__main__":
    import uvicorn

    # 0.0.0.0 inside the container: the published port is what controls exposure,
    # and binding loopback makes Docker's port mapping unreachable.
    uvicorn.run(app, host=settings.host, port=settings.port, log_level="info")
