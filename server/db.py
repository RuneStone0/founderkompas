"""SQLite access: one connection factory, one schema, WAL, no ORM.

Every statement in this file is schema DDL only — domain queries live in service.py so the
data layer stays a thin adapter (standard: one service layer per domain).

The unit of work is the *project*, not the user: two people on the same project see the same
checklist. Membership is the join, and every member is an admin (no owner/editor split).
"""

import sqlite3
import time

from .settings import settings

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT UNIQUE NOT NULL,
    pw_hash    TEXT NOT NULL,
    org        TEXT NOT NULL DEFAULT '',
    lang       TEXT NOT NULL DEFAULT 'en',
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL DEFAULT '',
    created_by INTEGER,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role       TEXT NOT NULL DEFAULT 'admin',
    joined_at  TEXT NOT NULL,
    PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS invites (
    token       TEXT PRIMARY KEY,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    email       TEXT NOT NULL DEFAULT '',
    invited_by  INTEGER NOT NULL,
    created_at  TEXT NOT NULL,
    accepted_at TEXT,
    accepted_by INTEGER
);
CREATE INDEX IF NOT EXISTS idx_invites_project ON invites(project_id);
CREATE TABLE IF NOT EXISTS project_progress (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    control_id TEXT NOT NULL,
    done       INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    updated_by INTEGER,
    PRIMARY KEY (project_id, control_id)
);
-- superseded by project_progress; kept so nothing written by the old build is lost
CREATE TABLE IF NOT EXISTS progress (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    control_id TEXT NOT NULL,
    done       INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, control_id)
);
CREATE TABLE IF NOT EXISTS shares (
    token      TEXT PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    created_by INTEGER,
    created_at TEXT NOT NULL,
    revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_shares_project ON shares(project_id);
CREATE TABLE IF NOT EXISTS worksheets (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    control_id TEXT NOT NULL,
    answers    TEXT NOT NULL DEFAULT '{}',
    notes      TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    updated_by INTEGER,
    PRIMARY KEY (project_id, control_id)
);
CREATE TABLE IF NOT EXISTS feedback (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    ip         TEXT NOT NULL DEFAULT '',
    email      TEXT NOT NULL DEFAULT '',
    message    TEXT NOT NULL,
    page       TEXT NOT NULL DEFAULT '',
    lang       TEXT NOT NULL DEFAULT 'en',
    emailed    INTEGER NOT NULL DEFAULT 0,
    error      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);
"""


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(settings.db_path, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def _stamp() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}


def migrate() -> None:
    """Bring an older database forward in place. Idempotent, so it runs on every boot.

    - `users.project_id` records the project the account is working in
    - every account without a project gets one, named after its old `org` value
    - per-user progress is copied into `project_progress`, which is what the app reads now
    """
    with connect() as conn:
        if "project_id" not in _columns(conn, "users"):
            conn.execute("ALTER TABLE users ADD COLUMN project_id INTEGER")

        stamp = _stamp()
        for u in conn.execute("SELECT id, org, project_id FROM users").fetchall():
            if u["project_id"]:
                continue
            cur = conn.execute(
                "INSERT INTO projects (name, created_by, created_at) VALUES (?,?,?)",
                ((u["org"] or "").strip()[:80], u["id"], stamp),
            )
            pid = cur.lastrowid
            conn.execute(
                "INSERT OR IGNORE INTO members (project_id, user_id, role, joined_at) VALUES (?,?,'admin',?)",
                (pid, u["id"], stamp),
            )
            conn.execute("UPDATE users SET project_id = ? WHERE id = ?", (pid, u["id"]))
            conn.execute(
                "INSERT OR IGNORE INTO project_progress (project_id, control_id, done, updated_at, updated_by) "
                "SELECT ?, control_id, done, updated_at, ? FROM progress WHERE user_id = ?",
                (pid, u["id"], u["id"]),
            )

        # Control ids are the permanent key of a tick (SC-1 -> FK-1 on 2026-12-05), so stored
        # rows move with the rename instead of silently orphaning everyone's progress.
        for sql in (
            "INSERT OR REPLACE INTO project_progress "
            "(project_id, control_id, done, updated_at, updated_by) "
            "SELECT project_id, 'FK-' || substr(control_id, 4), done, updated_at, updated_by "
            "FROM project_progress WHERE control_id LIKE 'SC-%'",
            "INSERT OR REPLACE INTO progress "
            "(user_id, control_id, done, updated_at) "
            "SELECT user_id, 'FK-' || substr(control_id, 4), done, updated_at "
            "FROM progress WHERE control_id LIKE 'SC-%'",
        ):
            conn.execute(sql)
        conn.execute("DELETE FROM project_progress WHERE control_id LIKE 'SC-%'")
        conn.execute("DELETE FROM progress WHERE control_id LIKE 'SC-%'")

        # the seeded demo project used to be called "Demo Startup", and the header prints the project
        # name — so a database seeded by an older build keeps showing a label we no longer use.
        # Scoped to the demo account's own membership: a real customer may have used that name.
        conn.execute(
            "UPDATE projects SET name = 'Demo Account' WHERE name = 'Demo Startup' "
            "AND id IN (SELECT m.project_id FROM members m JOIN users u ON u.id = m.user_id "
            "WHERE u.email IN ('demo', 'demo@founderkompas.dk'))"
        )

        # a project with nobody in it is dead weight
        conn.execute("DELETE FROM projects WHERE id NOT IN (SELECT project_id FROM members)")


def init() -> None:
    with connect() as conn:
        conn.executescript(SCHEMA)
    migrate()


def healthy() -> bool:
    try:
        with connect() as conn:
            conn.execute("SELECT 1").fetchone()
        return True
    except Exception:
        return False
