"""Outbound mail for the feedback form.

Plain smtplib, no SDK. If the SMTP variables are absent the app still records the message in
SQLite and reports emailed=false — the feedback is never lost to a missing credential, and a
local dev run never tries to talk to Gmail.
"""

import smtplib
import ssl
from email.message import EmailMessage

from .settings import settings


def _message(to: str, subject: str, body: str, reply_to: str = "") -> EmailMessage:
    msg = EmailMessage()
    msg["From"] = settings.smtp_user
    msg["To"] = to
    msg["Subject"] = subject
    if reply_to:
        msg["Reply-To"] = reply_to
    msg.set_content(body)
    return msg


def send(subject: str, body: str, reply_to: str = "") -> tuple[bool, str]:
    """Return (sent, error). Never raises: a mail failure must not lose stored feedback."""
    if not settings.mail_ready:
        return False, "smtp_not_configured"
    try:
        msg = _message(settings.feedback_to, subject, body, reply_to)
        if settings.smtp_tls == "ssl":
            ctx = ssl.create_default_context()
            with smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, context=ctx, timeout=20) as s:
                s.login(settings.smtp_user, settings.smtp_password)
                s.send_message(msg)
        elif settings.smtp_tls == "starttls":
            with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=20) as s:
                s.starttls(context=ssl.create_default_context())
                s.login(settings.smtp_user, settings.smtp_password)
                s.send_message(msg)
        else:
            with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=20) as s:
                if settings.smtp_user:
                    s.login(settings.smtp_user, settings.smtp_password)
                s.send_message(msg)
        return True, ""
    except Exception as exc:  # smtplib raises a wide family; the caller only needs a verdict
        return False, f"{type(exc).__name__}: {exc}"[:300]
