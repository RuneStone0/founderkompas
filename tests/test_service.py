import pytest

from server import db, service
from server.errors import DomainError


def test_seed_demo_is_idempotent():
    service.seed_demo()
    service.seed_demo()
    with db.connect() as conn:
        n = conn.execute("SELECT count(*) FROM users WHERE email = 'demo'").fetchone()[0]
    assert n == 1


def test_create_user_rejects_bad_email():
    with pytest.raises(DomainError) as e:
        service.create_user("nope", "password1")
    assert e.value.code == "bad_email"


def test_create_user_rejects_short_password():
    with pytest.raises(DomainError) as e:
        service.create_user("short@example.com", "abc")
    assert e.value.code == "weak_password"


def test_create_user_duplicate():
    service.create_user("dup@example.com", "password1")
    with pytest.raises(DomainError) as e:
        service.create_user("dup@example.com", "password1")
    assert e.value.code == "email_taken"


def test_password_roundtrip():
    h = service.hash_password("hunter22")
    assert service.verify_password("hunter22", h)
    assert not service.verify_password("hunter23", h)


def test_authenticate_wrong_password():
    service.create_user("auth@example.com", "password1")
    with pytest.raises(DomainError) as e:
        service.authenticate("auth@example.com", "wrongpass")
    assert e.value.code == "bad_credentials"


def test_progress_set_and_clear():
    u = service.create_user("prog@example.com", "password1")
    assert service.set_progress(u["id"], "FK-1", True)["done"] is True
    assert "FK-1" in service.progress_for(u["id"])
    service.set_progress(u["id"], "FK-1", False)
    assert "FK-1" not in service.progress_for(u["id"])


def test_progress_unknown_control():
    u = service.create_user("prog2@example.com", "password1")
    with pytest.raises(DomainError) as e:
        service.set_progress(u["id"], "FK-999", True)
    assert e.value.code == "unknown_control"


def test_export_counts():
    u = service.create_user("exp@example.com", "password1")
    service.set_progress(u["id"], "FK-1", True)
    service.set_progress(u["id"], "FK-2", True)
    out = service.export_payload(u["id"])
    assert out["score"] == "2/18"
    assert {p["control_id"] for p in out["passing"]} == {"FK-1", "FK-2"}


def test_delete_user_removes_progress():
    u = service.create_user("del@example.com", "password1")
    service.set_progress(u["id"], "FK-3", True)
    service.delete_user(u["id"])
    assert service.get_user(u["id"]) is None


def test_feedback_stored_without_smtp(monkeypatch):
    monkeypatch.setattr(service.mail, "send", lambda *a, **k: (False, "smtp_not_configured"))
    out = service.record_feedback("A vendor link is dead", "x@example.com", "/vendors", "en", "1.2.3.4")
    assert out["ok"] and out["emailed"] is False
    with db.connect() as conn:
        row = conn.execute("SELECT message, emailed, error FROM feedback WHERE id = ?", (out["id"],)).fetchone()
    assert row["message"] == "A vendor link is dead"
    assert row["emailed"] == 0
    assert row["error"] == "smtp_not_configured"


def test_feedback_marks_sent_when_mail_works(monkeypatch):
    monkeypatch.setattr(service.mail, "send", lambda *a, **k: (True, ""))
    out = service.record_feedback("Looks good", "", "/", "da", "1.2.3.4")
    assert out["emailed"] is True


def test_control_ids_are_fk_and_old_sc_rows_migrate():
    """IDs are the permanent key of a tick, so a rename has to carry the data with it."""
    from server import db, service

    assert all(c.startswith("FK-") for c in service.CONTROL_IDS)
    assert len(service.CONTROL_IDS) == 18

    u = service.create_user("mig@example.com", "password1")
    pid = service.project_for(u["id"])["id"]
    with db.connect() as conn:
        conn.execute(
            "INSERT INTO project_progress (project_id, control_id, done, updated_at, updated_by) "
            "VALUES (?,?,1,?,?)", (pid, "SC-7", "2026-01-01T00:00:00Z", u["id"]))
        conn.execute(
            "INSERT INTO progress (user_id, control_id, done, updated_at) VALUES (?,?,1,?)",
            (u["id"], "SC-8", "2026-01-01T00:00:00Z"))

    db.migrate()  # idempotent, runs on every boot

    with db.connect() as conn:
        old = conn.execute("SELECT COUNT(*) c FROM project_progress WHERE control_id LIKE 'SC-%'").fetchone()["c"]
        new = {r["control_id"] for r in conn.execute(
            "SELECT control_id FROM project_progress WHERE project_id = ?", (pid,))}
        old_legacy = conn.execute("SELECT COUNT(*) c FROM progress WHERE control_id LIKE 'SC-%'").fetchone()["c"]
    assert old == 0 and old_legacy == 0
    assert "FK-7" in new
    assert "FK-7" in service.progress_for(u["id"])
