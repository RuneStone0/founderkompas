"""The domain layer. Route handlers call these functions and nothing else touches SQL.

Keeping every query here is what makes the API contract honest: the HTML pages and the JSON
endpoints are both thin adapters over the same functions.

Ownership model: a user belongs to a project. Progress is stored per project, so two people
on the same project tick the same boxes. Every member is an admin — inviting someone is the
same act as giving them your checklist.
"""

import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time

from . import db, mail
from .content import CONTROL_IDS
from .errors import DomainError
from .settings import settings

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[a-zA-Z]{2,}$")


def now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# ------------------------------------------------------------------ passwords
def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 240_000)
    return f"pbkdf2${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, salt_hex, hash_hex = stored.split("$")
        dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt_hex), 240_000)
        return hmac.compare_digest(dk.hex(), hash_hex)
    except (ValueError, AttributeError):
        return False


# ------------------------------------------------------------------ users
def _public(row: sqlite3.Row) -> dict:
    return {"id": row["id"], "email": row["email"], "lang": row["lang"]}


def project_for(uid: int) -> dict | None:
    """The project this account is working in (every account has exactly one)."""
    with db.connect() as conn:
        row = conn.execute(
            "SELECT p.id, p.name, p.created_at FROM users u "
            "JOIN projects p ON p.id = u.project_id WHERE u.id = ?",
            (uid,),
        ).fetchone()
    return {"id": row["id"], "name": row["name"], "created_at": row["created_at"]} if row else None


def _new_project(conn: sqlite3.Connection, uid: int, name: str = "") -> int:
    cur = conn.execute(
        "INSERT INTO projects (name, created_by, created_at) VALUES (?,?,?)",
        (name.strip()[:80], uid, now()),
    )
    pid = cur.lastrowid
    conn.execute(
        "INSERT OR IGNORE INTO members (project_id, user_id, role, joined_at) VALUES (?,?,'admin',?)",
        (pid, uid, now()),
    )
    conn.execute("UPDATE users SET project_id = ? WHERE id = ?", (pid, uid))
    return pid


def create_user(email: str, password: str, lang: str = "en") -> dict:
    """Email and password only — the project name is asked for after sign-in."""
    if not EMAIL_RE.match(email or ""):
        raise DomainError("bad_email")
    if len(password or "") < 8:
        raise DomainError("weak_password")
    try:
        with db.connect() as conn:
            cur = conn.execute(
                "INSERT INTO users (email, pw_hash, lang, created_at) VALUES (?,?,?,?)",
                (email, hash_password(password), lang, now()),
            )
            uid = cur.lastrowid
            _new_project(conn, uid, "")
    except sqlite3.IntegrityError:
        raise DomainError("email_taken") from None
    return {"id": uid, "email": email, "lang": lang}


def authenticate(email: str, password: str) -> dict:
    with db.connect() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if not row or not verify_password(password, row["pw_hash"]):
        raise DomainError("bad_credentials")
    return _public(row)


def get_user(uid: int) -> dict | None:
    with db.connect() as conn:
        row = conn.execute("SELECT id, email, lang FROM users WHERE id = ?", (uid,)).fetchone()
    return _public(row) if row else None


def update_user(uid: int, lang: str | None = None) -> dict:
    user = get_user(uid)
    if not user:
        raise DomainError("not_signed_in")
    lang = lang or user["lang"]
    with db.connect() as conn:
        conn.execute("UPDATE users SET lang = ? WHERE id = ?", (lang, uid))
    return {**user, "lang": lang}


def members_of(pid: int) -> list[dict]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT u.id, u.email, m.role, m.joined_at FROM members m "
            "JOIN users u ON u.id = m.user_id WHERE m.project_id = ? ORDER BY m.joined_at",
            (pid,),
        ).fetchall()
    return [dict(r) for r in rows]


def pending_invites(pid: int) -> list[dict]:
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT token, email, created_at FROM invites "
            "WHERE project_id = ? AND accepted_at IS NULL ORDER BY created_at DESC",
            (pid,),
        ).fetchall()
    return [dict(r) for r in rows]


def account(uid: int) -> dict:
    """Everything the account page needs in one call."""
    user = get_user(uid)
    if not user:
        raise DomainError("not_signed_in")
    project = project_for(uid)
    return {
        "user": user,
        "project": {**project, "members": members_of(project["id"])} if project else None,
        "invites": pending_invites(project["id"]) if project else [],
        "share": share_for(uid),
    }


def delete_user(uid: int) -> None:
    with db.connect() as conn:
        row = conn.execute("SELECT project_id FROM users WHERE id = ?", (uid,)).fetchone()
        pid = row["project_id"] if row else None
        conn.execute("DELETE FROM members WHERE user_id = ?", (uid,))
        conn.execute("DELETE FROM users WHERE id = ?", (uid,))
        if pid:
            left = conn.execute("SELECT COUNT(*) c FROM members WHERE project_id = ?", (pid,)).fetchone()["c"]
            if not left:  # last one out turns off the lights
                conn.execute("DELETE FROM project_progress WHERE project_id = ?", (pid,))
                conn.execute("DELETE FROM invites WHERE project_id = ?", (pid,))
                conn.execute("DELETE FROM projects WHERE id = ?", (pid,))


# ------------------------------------------------------------------ project
def rename_project(uid: int, name: str) -> dict:
    project = project_for(uid)
    if not project:
        raise DomainError("not_signed_in")
    name = (name or "").strip()[:80]
    with db.connect() as conn:
        conn.execute("UPDATE projects SET name = ? WHERE id = ?", (name, project["id"]))
    return {**project, "name": name}


def add_member(uid: int, email: str, base_url: str = "") -> dict:
    """Invite by email. Existing accounts join immediately; everyone else gets a link."""
    email = (email or "").strip().lower()
    if not EMAIL_RE.match(email):
        raise DomainError("bad_email")
    project = project_for(uid)
    if not project:
        raise DomainError("not_signed_in")

    me = get_user(uid)
    if me and email == me["email"]:
        raise DomainError("already_member")

    with db.connect() as conn:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
        if row:
            already = conn.execute(
                "SELECT 1 FROM members WHERE project_id = ? AND user_id = ?", (project["id"], row["id"])
            ).fetchone()
            if already:
                raise DomainError("already_member")
            conn.execute(
                "INSERT INTO members (project_id, user_id, role, joined_at) VALUES (?,?,'admin',?)",
                (project["id"], row["id"], now()),
            )
            conn.execute("UPDATE users SET project_id = ? WHERE id = ?", (project["id"], row["id"]))
            # their own untitled, untouched project would otherwise linger
            conn.execute(
                "DELETE FROM projects WHERE id NOT IN (SELECT project_id FROM members)"
            )
            return {"ok": True, "added": True, "email": email, "project": project}

        token = secrets.token_urlsafe(24)
        conn.execute(
            "INSERT INTO invites (token, project_id, email, invited_by, created_at) VALUES (?,?,?,?,?)",
            (token, project["id"], email, uid, now()),
        )

    link = f"{base_url.rstrip('/')}/#/join/{token}" if base_url else f"/#/join/{token}"
    sent, error = mail.send(
        f"{me['email']} invited you to {project['name'] or 'their Founderkompas project'}",
        "You have been added to a Founderkompas project.\n\n"
        f"Open this link to join:\n{link}\n\n"
        "You will get the same rights as everyone else on the project.\n",
        reply_to=me["email"],
    )
    return {"ok": True, "added": False, "email": email, "token": token, "link": link,
            "emailed": bool(sent), "error": error, "project": project}


def invite_preview(token: str) -> dict:
    with db.connect() as conn:
        row = conn.execute(
            "SELECT i.token, i.email, i.accepted_at, p.name, u.email AS inviter "
            "FROM invites i JOIN projects p ON p.id = i.project_id "
            "JOIN users u ON u.id = i.invited_by WHERE i.token = ?",
            (token,),
        ).fetchone()
        members = conn.execute(
            "SELECT COUNT(*) c FROM members WHERE project_id = "
            "(SELECT project_id FROM invites WHERE token = ?)", (token,)
        ).fetchone()["c"] if row else 0
    if not row:
        raise DomainError("invite_not_found")
    return {"ok": True, "project": row["name"] or "", "inviter": row["inviter"],
            "email": row["email"], "accepted": bool(row["accepted_at"]), "members": members}


def accept_invite(uid: int, token: str) -> dict:
    with db.connect() as conn:
        inv = conn.execute("SELECT * FROM invites WHERE token = ?", (token,)).fetchone()
        if not inv:
            raise DomainError("invite_not_found")
        conn.execute(
            "INSERT OR IGNORE INTO members (project_id, user_id, role, joined_at) VALUES (?,?,'admin',?)",
            (inv["project_id"], uid, now()),
        )
        prev = conn.execute("SELECT project_id FROM users WHERE id = ?", (uid,)).fetchone()
        conn.execute("UPDATE users SET project_id = ? WHERE id = ?", (inv["project_id"], uid))
        conn.execute(
            "UPDATE invites SET accepted_at = ?, accepted_by = ? WHERE token = ? AND accepted_at IS NULL",
            (now(), uid, token),
        )
        if prev and prev["project_id"] and prev["project_id"] != inv["project_id"]:
            # drop the empty project they arrived with, keep anything with work in it
            empty = conn.execute(
                "SELECT p.name FROM projects p WHERE p.id = ? AND p.name = '' "
                "AND NOT EXISTS (SELECT 1 FROM project_progress x WHERE x.project_id = p.id)",
                (prev["project_id"],),
            ).fetchone()
            if empty:
                conn.execute("DELETE FROM projects WHERE id = ?", (prev["project_id"],))
    return {"ok": True, "project": project_for(uid)}


# ------------------------------------------------------------------ progress
def progress_for(uid: int) -> dict:
    project = project_for(uid)
    if not project:
        return {}
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT control_id, updated_at FROM project_progress WHERE project_id = ? AND done = 1",
            (project["id"],),
        ).fetchall()
    return {r["control_id"]: r["updated_at"] for r in rows}


def set_progress(uid: int, control_id: str, done: bool) -> dict:
    if control_id not in CONTROL_IDS:
        raise DomainError("unknown_control")
    project = project_for(uid)
    if not project:
        raise DomainError("not_signed_in")
    stamp = now()
    with db.connect() as conn:
        if done:
            conn.execute(
                "INSERT INTO project_progress (project_id, control_id, done, updated_at, updated_by) "
                "VALUES (?,?,1,?,?) ON CONFLICT(project_id, control_id) DO UPDATE SET "
                "done = 1, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
                (project["id"], control_id, stamp, uid),
            )
        else:
            conn.execute(
                "DELETE FROM project_progress WHERE project_id = ? AND control_id = ?",
                (project["id"], control_id),
            )
    return {"control_id": control_id, "done": done, "updated_at": stamp}


def share_for(uid: int) -> dict | None:
    """The project's live read-only link, if one exists. Old tokens stay revoked, not deleted, so
    a link that was shared once cannot quietly start working again."""
    project = project_for(uid)
    if not project:
        return None
    with db.connect() as conn:
        row = conn.execute(
            "SELECT token, created_at FROM shares WHERE project_id = ? AND revoked_at IS NULL "
            "ORDER BY created_at DESC LIMIT 1",
            (project["id"],),
        ).fetchone()
    return {"token": row["token"], "created_at": row["created_at"]} if row else None


def rotate_share(uid: int) -> dict:
    """Create a link, revoking any previous one. Rotation is the only way to un-share."""
    project = project_for(uid)
    if not project:
        raise DomainError("not_signed_in")
    token = secrets.token_urlsafe(24)
    stamp = now()
    with db.connect() as conn:
        conn.execute(
            "UPDATE shares SET revoked_at = ? WHERE project_id = ? AND revoked_at IS NULL",
            (stamp, project["id"]),
        )
        conn.execute(
            "INSERT INTO shares (token, project_id, created_by, created_at) VALUES (?,?,?,?)",
            (token, project["id"], uid, stamp),
        )
    return {"token": token, "created_at": stamp}


def revoke_share(uid: int) -> dict:
    project = project_for(uid)
    if not project:
        raise DomainError("not_signed_in")
    with db.connect() as conn:
        conn.execute(
            "UPDATE shares SET revoked_at = ? WHERE project_id = ? AND revoked_at IS NULL",
            (now(), project["id"]),
        )
    return {"revoked": True}


def public_report(token: str) -> dict:
    """What an investor sees: the score, which controls are passed and when. No emails, no notes,
    no feedback, nothing that is not already on the checklist page."""
    with db.connect() as conn:
        share = conn.execute(
            "SELECT s.project_id, s.created_at, p.name FROM shares s JOIN projects p ON p.id = s.project_id "
            "WHERE s.token = ? AND s.revoked_at IS NULL",
            (token,),
        ).fetchone()
        if not share:
            raise DomainError("share_not_found")
        rows = conn.execute(
            "SELECT control_id, updated_at FROM project_progress WHERE project_id = ? AND done = 1",
            (share["project_id"],),
        ).fetchall()
    passed = sorted(
        ({"id": r["control_id"], "at": r["updated_at"]} for r in rows), key=lambda x: x["id"]
    )
    return {
        "ok": True,
        "project": share["name"],
        "created_at": share["created_at"],
        "controls": passed,
        "total": len(CONTROL_IDS),
        "updated_at": passed[-1]["at"] if passed else share["created_at"],
    }


def sheets_for(uid: int) -> dict:
    """Every worksheet answer and note on the project, keyed by control id.

    One call on boot keeps the controls page a single render, and two members editing different
    controls never race each other because the row is per (project, control)."""
    project = project_for(uid)
    if not project:
        return {}
    with db.connect() as conn:
        rows = conn.execute(
            "SELECT control_id, answers, notes, updated_at FROM worksheets WHERE project_id = ?",
            (project["id"],),
        ).fetchall()
    out = {}
    for r in rows:
        try:
            answers = json.loads(r["answers"] or "{}")
        except ValueError:
            answers = {}
        out[r["control_id"]] = {
            "answers": answers if isinstance(answers, dict) else {},
            "notes": r["notes"] or "",
            "updated_at": r["updated_at"],
        }
    return out


def save_sheet(uid: int, control_id: str, answers: dict, notes: str) -> dict:
    if control_id not in CONTROL_IDS:
        raise DomainError("unknown_control")
    project = project_for(uid)
    if not project:
        raise DomainError("not_signed_in")
    stamp = now()
    payload = json.dumps(answers, separators=(",", ":"))
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO worksheets (project_id, control_id, answers, notes, updated_at, updated_by) "
            "VALUES (?,?,?,?,?,?) ON CONFLICT(project_id, control_id) DO UPDATE SET "
            "answers = excluded.answers, notes = excluded.notes, "
            "updated_at = excluded.updated_at, updated_by = excluded.updated_by",
            (project["id"], control_id, payload, notes, stamp, uid),
        )
    return {"sheet": {"answers": answers, "notes": notes, "updated_at": stamp}}


def export_payload(uid: int) -> dict:
    user = get_user(uid)
    if not user:
        raise DomainError("not_signed_in")
    project = project_for(uid) or {"name": ""}
    passing = progress_for(uid)
    return {
        "ok": True,
        "exported_at": now(),
        "project": {"name": project["name"], "members": [m["email"] for m in members_of(project["id"])] if project.get("id") else []},
        "account": {"email": user["email"], "lang": user["lang"]},
        "framework": "Founderkompas v1.0",
        "passing": [{"control_id": k, "since": v} for k, v in passing.items()],
        "sheets": sheets_for(uid),
        "score": f"{len(passing)}/{len(CONTROL_IDS)}",
    }


# ------------------------------------------------------------------ feedback
def record_feedback(message: str, email: str, page: str, lang: str, ip: str) -> dict:
    """Store first, mail second: a dead SMTP server must not swallow what someone wrote."""
    stamp = now()
    with db.connect() as conn:
        cur = conn.execute(
            "INSERT INTO feedback (created_at, ip, email, message, page, lang) VALUES (?,?,?,?,?,?)",
            (stamp, ip, email, message, page, lang),
        )
        fid = cur.lastrowid

    who = email or "anonymous"
    subject = f"[Founderkompas] feedback from {who}"
    body = (
        f"From:     {email or '(not given)'}\n"
        f"Page:     {page or '/'}\n"
        f"Language: {lang}\n"
        f"Received: {stamp}\n"
        f"IP:       {ip}\n"
        f"\n{message}\n"
    )
    sent, error = mail.send(subject, body, reply_to=email)
    with db.connect() as conn:
        conn.execute(
            "UPDATE feedback SET emailed = ?, error = ? WHERE id = ?",
            (1 if sent else 0, error, fid),
        )
    return {"ok": True, "id": fid, "emailed": sent}


def seed_demo() -> None:
    """Create the shared demo login once, only when SC_SEED_DEMO is set."""
    if not settings.seed_demo:
        return
    with db.connect() as conn:
        if conn.execute("SELECT id FROM users WHERE email = ?", ("demo",)).fetchone():
            return
        cur = conn.execute(
            "INSERT INTO users (email, pw_hash, lang, created_at) VALUES (?,?,?,?)",
            ("demo", hash_password("demo"), "en", now()),
        )
        _new_project(conn, cur.lastrowid, "Demo Account")
