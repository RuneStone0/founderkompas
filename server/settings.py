"""Typed, validated configuration read from the environment.

One place parses env, so a typo in a variable name fails at boot rather than at the first
request. Validators are pydantic's, matching the 'one schema source' rule in the standard.
"""

import os
from typing import Literal

from pydantic import BaseModel, Field, field_validator

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _env(name: str, default: str = "") -> str:
    return (os.environ.get(name) or default).strip()


class Settings(BaseModel):
    # core
    secret: str = Field(min_length=8)
    db_path: str
    host: str = "0.0.0.0"
    port: int = Field(ge=1, le=65535, default=8787)
    seed_demo: bool = False
    # feedback
    feedback_to: str = ""
    smtp_host: str = ""
    smtp_port: int = Field(ge=1, le=65535, default=465)
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_tls: Literal["ssl", "starttls", "none"] = "ssl"

    @field_validator("feedback_to")
    @classmethod
    def _emailish(cls, v: str) -> str:
        if v and "@" not in v:
            raise ValueError("SC_FEEDBACK_TO must be an email address")
        return v

    @property
    def mail_ready(self) -> bool:
        return bool(self.smtp_host and self.smtp_user and self.smtp_password and self.feedback_to)


def load() -> Settings:
    raw = _env("SC_SMTP_TLS", "ssl")
    return Settings(
        secret=_env("SC_SECRET", "dev-only-change-me"),
        db_path=_env("SC_DB", os.path.join(BASE, "data.db")),
        host=_env("HOST", "0.0.0.0"),
        port=int(_env("PORT", "8787")),
        seed_demo=_env("SC_SEED_DEMO", "").lower() in ("1", "true", "yes"),
        feedback_to=_env("SC_FEEDBACK_TO", "rtk@rtk-cv.dk"),
        smtp_host=_env("SC_SMTP_HOST"),
        smtp_port=int(_env("SC_SMTP_PORT", "465")),
        smtp_user=_env("SC_SMTP_USER"),
        smtp_password=_env("SC_SMTP_PASSWORD"),
        smtp_tls=raw if raw in ("ssl", "starttls", "none") else "ssl",
    )


settings = load()
