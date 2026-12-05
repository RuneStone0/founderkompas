"""One error type for the whole service layer, one JSON shape at the edge.

Every handler returns {"ok": false, "error": "<code>", "message": "<human text>"} with an HTTP
status taken from STATUS. The UI switches on `error`, never on the message, so the codes are
part of the contract and must stay stable.
"""

STATUS = {
    "bad_email": 400,
    "weak_password": 400,
    "bad_request": 400,
    "too_long": 400,
    "email_taken": 409,
    "bad_credentials": 401,
    "not_signed_in": 401,
    "unknown_control": 404,
    "invite_not_found": 404,
    "share_not_found": 404,
    "already_member": 409,
    "rate_limited": 429,
    "mail_failed": 502,
}

MESSAGES = {
    "bad_email": "That does not look like an email address.",
    "weak_password": "Use at least 8 characters.",
    "bad_request": "Missing or malformed input.",
    "too_long": "That is longer than we accept.",
    "email_taken": "An account with that email already exists.",
    "bad_credentials": "Wrong email or password.",
    "not_signed_in": "Sign in first.",
    "unknown_control": "Unknown control id.",
    "invite_not_found": "That invite link is not valid any more.",
    "share_not_found": "That progress link is not active any more.",
    "already_member": "That person is already on this project.",
    "rate_limited": "Too many attempts. Try again shortly.",
    "mail_failed": "Could not send the email right now.",
}


class DomainError(Exception):
    def __init__(self, code: str, extra: dict | None = None):
        super().__init__(code)
        self.code = code
        self.status = STATUS.get(code, 400)
        self.message = MESSAGES.get(code, "")
        self.extra = extra or {}

    def payload(self) -> dict:
        body = {"ok": False, "error": self.code, "message": self.message}
        body.update({k: v for k, v in self.extra.items() if k != "retry_after"})
        return body
