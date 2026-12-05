"""Test environment: a throwaway SQLite file and no outbound mail, configured before the app
is imported (settings are read at import time, which is the point)."""

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_tmp = Path(tempfile.mkdtemp(prefix="sc-test-")) / "test.db"
os.environ["SC_DB"] = str(_tmp)
os.environ["SC_SECRET"] = "test-secret-1234"
os.environ["SC_SEED_DEMO"] = "1"
os.environ["SC_SMTP_HOST"] = ""
os.environ["SC_SMTP_USER"] = ""
os.environ["SC_SMTP_PASSWORD"] = ""

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import app  # noqa: E402
from server import ratelimit  # noqa: E402


@pytest.fixture(scope="session")
def client():
    return TestClient(app)


@pytest.fixture(autouse=True)
def _fresh_limits():
    ratelimit.reset()
    yield
    ratelimit.reset()


@pytest.fixture
def auth(client):
    r = client.post("/api/v1/signup", json={"email": "t@example.com", "password": "password1"})
    if r.status_code == 409:
        r = client.post("/api/v1/login", json={"email": "t@example.com", "password": "password1"})
    assert r.status_code == 200, r.text
    return r.json()["user"]
