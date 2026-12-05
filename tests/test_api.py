from fastapi.testclient import TestClient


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
