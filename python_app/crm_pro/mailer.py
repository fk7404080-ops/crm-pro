from __future__ import annotations

import logging
import re
import smtplib
from email.message import EmailMessage

from .config import Settings

log = logging.getLogger("crm_pro.mailer")
_HEADER_UNSAFE = re.compile(r"[\r\n]+")


def _clean_header(value: str) -> str:
    return _HEADER_UNSAFE.sub(" ", str(value or "")).strip()


def send_mail(settings: Settings, *, to: str, subject: str, body: str) -> dict[str, object]:
    if not settings.smtp_enabled:
        return {"sent": False, "reason": "smtp_not_configured"}

    recipient = _clean_header(to)
    sender = _clean_header(settings.smtp_from)
    clean_subject = _clean_header(subject)
    if not recipient or not sender:
        return {"sent": False, "reason": "invalid_address"}

    msg = EmailMessage()
    msg["From"] = sender
    msg["To"] = recipient
    msg["Subject"] = clean_subject
    msg.set_content(body)

    if settings.smtp_port == 465:
        with smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=10) as client:
            if settings.smtp_user and settings.smtp_password:
                client.login(settings.smtp_user, settings.smtp_password)
            client.send_message(msg)
    else:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as client:
            client.ehlo()
            if client.has_extn("STARTTLS"):
                client.starttls()
                client.ehlo()
            if settings.smtp_user and settings.smtp_password:
                client.login(settings.smtp_user, settings.smtp_password)
            client.send_message(msg)

    return {"sent": True}


def send_password_reset(settings: Settings, *, to: str, reset_url: str) -> dict[str, object]:
    return send_mail(
        settings,
        to=to,
        subject="CRM Pro — Password reset verification",
        body="\n".join(
            [
                "A password reset was requested for your CRM Pro account.",
                "",
                "Use this link within 30 minutes to set a new password:",
                reset_url,
                "",
                "If you did not request this, you can safely ignore this email.",
            ]
        ),
    )
