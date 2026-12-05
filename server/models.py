"""Request/response schemas. FastAPI derives /openapi.json from these, so the contract is
generated rather than hand-written (standard item 8). Handlers never parse raw JSON."""

from typing import Literal

from pydantic import BaseModel, Field, field_validator

Lang = Literal["en", "da"]


def _clean(v: str, limit: int) -> str:
    return (v or "").strip()[:limit]


class SignupIn(BaseModel):
    """Email and password only. The project name is asked for after sign-in."""

    email: str = Field(max_length=254)
    password: str = Field(min_length=1, max_length=200)
    lang: Lang = "en"

    @field_validator("email")
    @classmethod
    def _lower(cls, v: str) -> str:
        return (v or "").strip().lower()


class LoginIn(BaseModel):
    email: str = Field(max_length=254)
    password: str = Field(max_length=200)

    @field_validator("email")
    @classmethod
    def _lower(cls, v: str) -> str:
        return (v or "").strip().lower()


class UpdateMeIn(BaseModel):
    lang: Lang | None = None


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        return _clean(v, 80)


class InviteIn(BaseModel):
    email: str = Field(max_length=254)

    @field_validator("email")
    @classmethod
    def _lower(cls, v: str) -> str:
        return (v or "").strip().lower()


class ProgressIn(BaseModel):
    done: bool = True


class FeedbackIn(BaseModel):
    message: str = Field(min_length=3, max_length=4000)
    email: str = Field(default="", max_length=254)
    page: str = Field(default="", max_length=120)
    lang: Lang = "en"
    # bots fill every field; humans never see this one
    website: str = Field(default="", max_length=200)

    @field_validator("message", "email", "page")
    @classmethod
    def _trim(cls, v: str) -> str:
        return (v or "").strip()


class UserOut(BaseModel):
    id: int
    email: str
    lang: Lang


class ErrorOut(BaseModel):
    ok: bool = False
    error: str
    message: str = ""


class OkOut(BaseModel):
    ok: bool = True
