from fastapi.testclient import TestClient

from app import app


def test_health(client):
    r = client.get("/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok" and body["db"] is True
    assert "secret" not in str(body).lower()


def test_content_contract(client):
    r = client.get("/api/v1/content")
    body = r.json()
    assert body["ok"] and len(body["content"]["controls"]) == 18
    assert set(body["content"]["ui"]) == {"en", "da"}
    assert body["content"]["ui"]["en"].keys() == body["content"]["ui"]["da"].keys()


def test_openapi_is_generated(client):
    paths = client.get("/openapi.json").json()["paths"]
    assert "/api/v1/feedback" in paths
    assert "/api/v1/progress/{control_id}" in paths


def test_meta(client):
    body = client.get("/api/v1/meta").json()
    assert body["feedback"]["enabled"] is True


def test_progress_requires_auth(client):
    r = client.put("/api/v1/progress/FK-1", json={"done": True})
    assert r.status_code == 401
    assert r.json() == {"ok": False, "error": "not_signed_in", "message": "Sign in first."}


def test_signup_then_me(client):
    r = client.post("/api/v1/signup", json={"email": "flow@example.com", "password": "password1"})
    assert r.status_code == 200
    body = r.json()
    assert body["user"]["email"] == "flow@example.com"
    assert body["project"]["name"] == ""  # asked for on the next screen, not at signup
    assert [m["email"] for m in body["project"]["members"]] == ["flow@example.com"]
    me = client.get("/api/v1/me").json()
    assert me["user"]["email"] == "flow@example.com" and me["project"]["id"] == body["project"]["id"]


def test_project_is_named_after_signup(client, auth):
    r = client.post("/api/v1/project", json={"name": "  Bluebird  "})
    assert r.status_code == 200 and r.json()["project"]["name"] == "Bluebird"
    assert client.get("/api/v1/me").json()["project"]["name"] == "Bluebird"


def test_inviting_an_existing_account_adds_them_and_shares_progress(client, auth):
    # the owner ticks something first
    assert client.put("/api/v1/progress/FK-2", json={"done": True}).json()["ok"]

    other = TestClient(client.app)
    assert other.post("/api/v1/signup", json={"email": "mate@example.com", "password": "password1"}).status_code == 200
    other.post("/api/v1/project", json={"name": "Their own thing"})

    r = client.post("/api/v1/project/invite", json={"email": "mate@example.com"})
    assert r.status_code == 200 and r.json()["added"] is True
    assert {m["email"] for m in r.json()["members"]} == {"t@example.com", "mate@example.com"}

    # equal rights: the invitee sees the same checklist and can tick it
    assert "FK-2" in other.get("/api/v1/progress").json()["progress"]
    assert other.put("/api/v1/progress/FK-3", json={"done": True}).json()["ok"]
    assert "FK-3" in client.get("/api/v1/progress").json()["progress"]


def test_inviting_an_unknown_address_returns_a_link(client, auth):
    r = client.post("/api/v1/project/invite", json={"email": "new@example.com"})
    body = r.json()
    assert body["added"] is False and body["token"] and "/#/join/" in body["link"]
    assert body["emailed"] is False  # no SMTP in tests

    preview = TestClient(client.app).get(f"/api/v1/invite/{body['token']}").json()
    assert preview["email"] == "new@example.com" and preview["accepted"] is False and preview["members"] >= 1


def test_invite_link_is_accepted_by_a_new_account(client, auth):
    token = client.post("/api/v1/project/invite", json={"email": "joiner@example.com"}).json()["token"]
    joiner = TestClient(client.app)
    joiner.post("/api/v1/signup", json={"email": "joiner@example.com", "password": "password1"})
    r = joiner.post(f"/api/v1/invite/{token}/accept")
    assert r.status_code == 200
    assert r.json()["project"]["id"] == client.get("/api/v1/me").json()["project"]["id"]
    assert joiner.get("/api/v1/me").json()["project"]["id"] == client.get("/api/v1/me").json()["project"]["id"]


def test_invite_rejects_non_email_and_self(client, auth):
    assert client.post("/api/v1/project/invite", json={"email": "nope"}).json()["error"] == "bad_email"
    assert client.post("/api/v1/project/invite", json={"email": "t@example.com"}).json()["error"] == "already_member"


def test_signup_validation_shape(client):
    r = client.post("/api/v1/signup", json={"email": "notanemail", "password": "password1"})
    assert r.status_code == 400
    assert r.json()["error"] == "bad_email"


def test_progress_roundtrip(client, auth):
    assert client.put("/api/v1/progress/FK-4", json={"done": True}).json()["ok"]
    assert "FK-4" in client.get("/api/v1/progress").json()["progress"]
    client.put("/api/v1/progress/FK-4", json={"done": False})
    assert "FK-4" not in client.get("/api/v1/progress").json()["progress"]


def test_feedback_validation(client):
    r = client.post("/api/v1/feedback", json={"message": "x"})
    assert r.status_code == 400
    assert r.json()["error"] == "bad_request"


def test_feedback_rate_limited(client):
    for i in range(5):
        assert client.post("/api/v1/feedback", json={"message": f"note {i}"}).status_code == 200
    r = client.post("/api/v1/feedback", json={"message": "one too many"})
    assert r.status_code == 429
    assert int(r.headers["retry-after"]) > 0
    assert r.json()["error"] == "rate_limited"


def test_feedback_honeypot_is_silent(client):
    r = client.post("/api/v1/feedback", json={"message": "spam", "website": "http://spam"})
    assert r.status_code == 200 and r.json()["emailed"] is False


def test_legacy_alias(client):
    assert client.get("/api/me").status_code == 200


def test_sheets_round_trip_and_are_shared_with_members(client, auth):
    r = client.put("/api/v1/sheets/FK-4", json={"answers": {"0": 1, "1": 2}, "notes": "Leaning ApS if we hire."})
    assert r.status_code == 200 and r.json()["ok"]
    got = client.get("/api/v1/sheets").json()["sheets"]["FK-4"]
    assert got["answers"] == {"0": 1, "1": 2}
    assert got["notes"] == "Leaning ApS if we hire."

    # an invitee reads and writes the same worksheet — progress is the project's, not the person's
    other = TestClient(client.app)
    assert other.post("/api/v1/signup", json={"email": "sheet@example.com", "password": "password1"}).status_code == 200
    client.post("/api/v1/project/invite", json={"email": "sheet@example.com"})
    assert other.get("/api/v1/sheets").json()["sheets"]["FK-4"]["notes"] == "Leaning ApS if we hire."
    other.put("/api/v1/sheets/FK-4", json={"answers": {"0": 1}, "notes": "Second opinion: stay ENK."})
    assert client.get("/api/v1/sheets").json()["sheets"]["FK-4"]["notes"] == "Second opinion: stay ENK."


def test_sheets_reject_unknown_control_and_clean_input(client, auth):
    assert client.put("/api/v1/sheets/FK-999", json={"answers": {}, "notes": ""}).status_code == 404
    r = client.put("/api/v1/sheets/FK-1", json={"answers": {"0": 99, "x": 1, "1": 2}, "notes": "  hi  "})
    assert r.json()["sheet"]["answers"] == {"1": 2}
    assert r.json()["sheet"]["notes"] == "hi"


def test_sheets_require_auth(client):
    anon = TestClient(client.app)  # its own cookie jar: no session
    assert anon.get("/api/v1/sheets").json()["sheets"] == {}
    assert anon.put("/api/v1/sheets/FK-1", json={"answers": {}, "notes": ""}).status_code == 401


def _fresh(email: str, project: str | None = None):
    """A brand-new browser: its own cookie jar, its own account."""
    c = TestClient(app)
    r = c.post("/api/v1/signup", json={"email": email, "password": "password1"})
    assert r.status_code == 200, r.text
    if project:
        assert c.post("/api/v1/project", json={"name": project}).status_code == 200
    return c


def test_investor_link_round_trip():
    me = _fresh("link@example.com", "Link Co")
    assert me.get("/api/v1/me").json()["share"] is None
    me.put("/api/v1/progress/FK-2", json={"done": True})

    made = me.post("/api/v1/share").json()
    assert made["ok"] and len(made["token"]) >= 30
    token = made["token"]
    assert me.get("/api/v1/me").json()["share"]["token"] == token

    anon = TestClient(app)
    rep = anon.get(f"/api/v1/public/{token}").json()
    assert rep["ok"] and rep["project"] == "Link Co" and rep["total"] == 18
    assert [c["id"] for c in rep["controls"]] == ["FK-2"]
    assert "@" not in str(rep) and "notes" not in str(rep)

    # rotating kills the old link in the same call
    second = me.post("/api/v1/share").json()["token"]
    assert second != token
    assert anon.get(f"/api/v1/public/{token}").status_code == 404
    assert anon.get(f"/api/v1/public/{second}").json()["ok"]

    # revoking ends it for good
    assert me.delete("/api/v1/share").status_code == 200
    assert me.get("/api/v1/me").json()["share"] is None
    assert anon.get(f"/api/v1/public/{second}").status_code == 404


def test_investor_link_is_per_project():
    hers = _fresh("hers@example.com", "Hers")
    assert hers.post("/api/v1/share").json()["ok"]
    mine = hers.get("/api/v1/me").json()["share"]["token"]

    his = _fresh("his@example.com", "His")
    assert his.get("/api/v1/me").json()["share"] is None
    assert his.get(f"/api/v1/public/{mine}").json()["project"] == "Hers"
    assert his.post("/api/v1/share").status_code == 200
    assert his.get("/api/v1/me").json()["share"]["token"] != mine


def test_share_requires_auth():
    anon = TestClient(app)
    assert anon.post("/api/v1/share").status_code == 401
    assert anon.delete("/api/v1/share").status_code == 401
    assert anon.get("/api/v1/public/nope").status_code == 404

def test_migrate_renames_the_old_demo_project():
    """The seeded project used to be called "Demo Startup" and the header prints the project name, so a
    database seeded by an older build has to be renamed on boot — but only the demo account's project,
    because a real customer may have used that name for their own."""
    from server import db

    stamp = "2026-01-01T00:00:00Z"
    with db.connect() as conn:
        def user(email):
            row = conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
            if row:
                return row["id"]
            return conn.execute(
                "INSERT INTO users (email, pw_hash, lang, created_at) VALUES (?, 'x', 'en', ?)", (email, stamp)
            ).lastrowid

        def project(name, owner):
            pid = conn.execute(
                "INSERT INTO projects (name, created_by, created_at) VALUES (?, ?, ?)", (name, owner, stamp)
            ).lastrowid
            conn.execute(
                "INSERT INTO members (project_id, user_id, role, joined_at) VALUES (?, ?, 'admin', ?)",
                (pid, owner, stamp),
            )
            conn.execute("UPDATE users SET project_id = ? WHERE id = ?", (pid, owner))
            return pid

        seeded = project("Demo Startup", user("demo"))
        customer = project("Demo Startup", user("real@example.com"))

    db.migrate()

    with db.connect() as conn:
        rows = {r["id"]: r["name"] for r in conn.execute("SELECT id, name FROM projects").fetchall()}
    assert rows[seeded] == "Demo Account"
    assert rows[customer] == "Demo Startup", "a customer's project must keep its name"
