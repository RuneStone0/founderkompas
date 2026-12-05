"""HTTP adapters. Each handler validates with a pydantic model, calls one service function and
returns. No SQL, no business rules, no HTML — that is the whole point of the split."""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from . import ratelimit, service, session
from .content import CONTENT, GROUPS, version
from .errors import DomainError
from .models import (
    FeedbackIn, InviteIn, LoginIn, ProgressIn, ProjectIn, SheetIn, SignupIn, UpdateMeIn,
)

# Prefixes are applied in app.py, which mounts this router at /api/v1 and (for older clients)
# at /api — the versioned path is the contract, the unversioned one is a courtesy alias.
router = APIRouter()

WRITE_LIMITS = {
    "signup": (20, 3600),
    "login": (12, 900),
    "feedback": (5, 3600),
    "invite": (30, 3600),
    "join": (20, 900),
    "public": (120, 900),
}


def _limit(bucket: str, request: Request) -> None:
    limit, window = WRITE_LIMITS[bucket]
    ratelimit.check(bucket, session.client_ip(request), limit, window)


def _signed_in(request: Request) -> int:
    uid = session.user_id(request)
    if uid is None or service.get_user(uid) is None:
        raise DomainError("not_signed_in")
    return uid


def _signed_in_response(payload: dict, user: dict) -> JSONResponse:
    resp = JSONResponse({"ok": True, **payload})
    resp.set_cookie(session.COOKIE, session.issue(user["id"]), httponly=True,
                    samesite="lax", max_age=session.MAX_AGE)
    return resp


# ------------------------------------------------------------------ content
@router.get("/content", tags=["content"])
async def content():
    """Everything the UI renders, in one payload: controls, vendors, entity table, UI strings."""
    return {"ok": True, "version": version(), "content": CONTENT}


@router.get("/groups", tags=["content"])
async def groups():
    return {"ok": True, "groups": list(GROUPS.values())}


# ------------------------------------------------------------------ auth
@router.post("/signup", tags=["auth"])
async def signup(body: SignupIn, request: Request):
    _limit("signup", request)
    user = service.create_user(body.email, body.password, body.lang)
    return _signed_in_response({"user": user, **service.account(user["id"])}, user)


@router.post("/login", tags=["auth"])
async def login(body: LoginIn, request: Request):
    _limit("login", request)
    user = service.authenticate(body.email, body.password)
    return _signed_in_response({"user": user, **service.account(user["id"])}, user)


@router.post("/logout", tags=["auth"])
async def logout():
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(session.COOKIE)
    return resp


@router.get("/me", tags=["auth"])
async def me(request: Request):
    uid = session.user_id(request)
    if not uid or not service.get_user(uid):
        return {"ok": True, "user": None, "project": None, "invites": []}
    return {"ok": True, **service.account(uid)}


@router.put("/me", tags=["auth"])
async def update_me(body: UpdateMeIn, request: Request):
    return {"ok": True, "user": service.update_user(_signed_in(request), body.lang)}


@router.delete("/me", tags=["auth"])
async def delete_me(request: Request):
    uid = _signed_in(request)
    service.delete_user(uid)
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(session.COOKIE)
    return resp


# ------------------------------------------------------------------ project
@router.post("/project", tags=["project"])
async def rename_project(body: ProjectIn, request: Request):
    uid = _signed_in(request)
    project = service.rename_project(uid, body.name)
    return {"ok": True, "project": {**project, "members": service.members_of(project["id"])}}


@router.post("/project/invite", tags=["project"])
async def invite(body: InviteIn, request: Request):
    """Existing accounts are added straight away; new addresses get a join link (and an email
    when SMTP is configured). Everyone on a project is an admin."""
    _limit("invite", request)
    uid = _signed_in(request)
    base = str(request.base_url).rstrip("/")
    fwd_proto = request.headers.get("x-forwarded-proto")
    if fwd_proto:  # behind the Umbrel proxy the app sees http even when the browser does not
        base = base.replace("http://", f"{fwd_proto}://", 1)
    out = service.add_member(uid, body.email, base)
    return {"ok": True, **out, "members": service.members_of(out["project"]["id"])}


@router.get("/invite/{token}", tags=["project"])
async def invite_info(token: str, request: Request):
    _limit("join", request)
    return service.invite_preview(token)


@router.post("/invite/{token}/accept", tags=["project"])
async def accept(token: str, request: Request):
    _limit("join", request)
    return {"ok": True, **service.accept_invite(_signed_in(request), token)}


# ------------------------------------------------------------------ progress
@router.get("/progress", tags=["progress"])
async def get_progress(request: Request):
    uid = session.user_id(request)
    if not uid:
        return {"ok": True, "user": None, "progress": {}}
    user = service.get_user(uid)
    if not user:
        return {"ok": True, "user": None, "progress": {}}
    return {"ok": True, "user": user, "project": service.project_for(uid),
            "progress": service.progress_for(uid)}


@router.put("/progress/{control_id}", tags=["progress"])
async def put_progress(control_id: str, body: ProgressIn, request: Request):
    out = service.set_progress(_signed_in(request), control_id, body.done)
    return {"ok": True, **out}


# ------------------------------------------------------------------ investor link
@router.post("/share", tags=["share"])
async def create_share(request: Request):
    """Create or rotate the project's read-only link. The old token dies in the same statement."""
    return {"ok": True, **service.rotate_share(_signed_in(request))}


@router.delete("/share", tags=["share"])
async def revoke_share(request: Request):
    return {"ok": True, **service.revoke_share(_signed_in(request))}


@router.get("/public/{token}", tags=["share"])
async def public_report(token: str, request: Request):
    """What an investor opens. No session, no account, no email addresses."""
    _limit("public", request)
    return service.public_report(token)


# ------------------------------------------------------------------ worksheets
@router.get("/sheets", tags=["progress"])
async def get_sheets(request: Request):
    """Answers and notes per control for the caller's project. Empty object when signed out."""
    uid = session.user_id(request)
    if uid is None or service.get_user(uid) is None:
        return {"ok": True, "user": None, "sheets": {}}
    return {"ok": True, "sheets": service.sheets_for(uid)}


@router.put("/sheets/{control_id}", tags=["progress"])
async def put_sheet(control_id: str, body: SheetIn, request: Request):
    out = service.save_sheet(_signed_in(request), control_id, body.answers, body.notes)
    return {"ok": True, **out}


@router.get("/export", tags=["progress"])
async def export(request: Request):
    return service.export_payload(_signed_in(request))


# ------------------------------------------------------------------ feedback
@router.post("/feedback", tags=["feedback"])
async def feedback(body: FeedbackIn, request: Request):
    """Store the message, then mail it to SC_FEEDBACK_TO. Honeypot hits are stored as spam=false
    and never mailed."""
    if body.website:
        return {"ok": True, "id": 0, "emailed": False}
    _limit("feedback", request)
    return service.record_feedback(
        body.message, body.email, body.page, body.lang, session.client_ip(request)
    )
