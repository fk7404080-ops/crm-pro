from __future__ import annotations

import logging
import os
import re
import secrets
from dataclasses import dataclass
from urllib.parse import urlparse

MIN_SECRET_LENGTH = 32
DEFAULT_CHATBOT_HOST = "https://vdk-viber-runtime-prod.bot.botpress.host"
CHATBOT_HOST_SUFFIXES = (".botpress.host", ".botpress.cloud")
DEFAULT_DEPLOY_BASE_URL = "https://api.deploy.com/api/v1"
DEFAULT_DEPLOY_MODEL = "deepseek-ai/deepseek-v4.1-flash-1017"
DEPLOY_HOST_SUFFIXES = (".deploy.com",)
_BOT_ID = re.compile(r"^[0-9a-fA-F-]{36}$")

log = logging.getLogger("crm_pro.config")

def _chatbot_host(value: str) -> str:
    value = (value or DEFAULT_CHATBOT_HOST).strip().rstrip("/")
    parsed = urlparse(value)
    ok = parsed.scheme == "https" and parsed.hostname and parsed.hostname.endswith(CHATBOT_HOST_SUFFIXES)
    if not ok or parsed.path not in ("", "/"):
        log.warning("BOTPRESS_HOST ignored: must be an https address on a Botpress domain")
        return DEFAULT_CHATBOT_HOST
    return f"https://{parsed.hostname}"

def _chatbot_bot_id(value: str) -> str:
    clean = (value or "").strip()
    if clean and not _BOT_ID.match(clean):
        log.warning("BOTPRESS_BOT_ID ignored: invalid UUID format")
        return ""
    return clean

def _deploy_base_url(value: str) -> str:
    raw = (value or DEFAULT_DEPLOY_BASE_URL).strip().rstrip("/")
    parsed = urlparse(raw)
    host = (parsed.hostname or "").lower()
    host_ok = host == "deploy.com" or host.endswith(DEPLOY_HOST_SUFFIXES)
    no_extras = not parsed.username and not parsed.password and not parsed.query and not parsed.fragment
    if parsed.scheme != "https" or not host_ok or not no_extras:
        log.warning("DEPLOY_BASE_URL ignored: must be an https URL on deploy.com")
        return DEFAULT_DEPLOY_BASE_URL
    path = parsed.path.rstrip("/") or "/api/v1"
    return f"https://{host}{path}"

@dataclass(frozen=True)
class Settings:
    secret_key: str
    database_url: str
    trust_proxy: bool
    https: bool
    seed_demo_users: bool
    oauth_redirect_uri: str | None
    google_client_id: str
    google_client_secret: str
    platform_operator_email: str = "admin@crm.com"
    support_email: str = ""
    chatbot_bot_id: str = ""
    chatbot_host: str = DEFAULT_CHATBOT_HOST
    deploy_api_key: str = ""
    deploy_base_url: str = DEFAULT_DEPLOY_BASE_URL
    deploy_model: str = DEFAULT_DEPLOY_MODEL
    admin_password: str = ""
    smtp_host: str = ""
    smtp_port: int = 587
    smtp_user: str = ""
    smtp_password: str = ""
    smtp_from: str = ""

    @classmethod
    def from_env(cls, env: dict[str, str] | None = None) -> Settings:
        e = os.environ if env is None else env
        secret = e.get("SECRET_KEY", "")
        if len(secret) < MIN_SECRET_LENGTH:
            log.warning("SECRET_KEY unset or shorter than 32 chars; using ephemeral runtime key.")
            secret = secrets.token_hex(32)
        seed_raw = (e.get("SEED_DEMO_USERS") or "").strip().lower()
        if not seed_raw or seed_raw in ("1", "true", "yes", "on"):
            seed_demo = True
        elif seed_raw in ("0", "false", "no", "off"):
            seed_demo = False
        else:
            log.warning("SEED_DEMO_USERS=%r is not '1' or '0'; treating as disabled.", seed_raw)
            seed_demo = False
        raw_op = (e.get("PLATFORM_OPERATOR_EMAIL") or "").strip().lower()
        platform_operator_email = raw_op if re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", raw_op) else "admin@crm.com"
        try:
            smtp_port = int((e.get("SMTP_PORT") or "587").strip())
        except ValueError:
            smtp_port = 587
        if not 1 <= smtp_port <= 65535:
            smtp_port = 587
        smtp_user = (e.get("SMTP_USER") or "").strip()
        smtp_from = (e.get("SMTP_FROM") or "").strip() or smtp_user
        return cls(
            secret_key=secret,
            database_url=e.get("DATABASE_URL", "").strip(),
            trust_proxy=e.get("TRUST_PROXY") == "1",
            https=e.get("HTTPS") == "1",
            seed_demo_users=seed_demo,
            oauth_redirect_uri=e.get("OAUTH_REDIRECT_URI") or None,
            google_client_id=e.get("GOOGLE_CLIENT_ID", ""),
            google_client_secret=e.get("GOOGLE_CLIENT_SECRET", ""),
            platform_operator_email=platform_operator_email,
            support_email=e.get("SUPPORT_EMAIL", "").strip(),
            chatbot_bot_id=_chatbot_bot_id(e.get("BOTPRESS_BOT_ID", "")),
            chatbot_host=_chatbot_host(e.get("BOTPRESS_HOST", "")),
            deploy_api_key=(e.get("DEPLOY_API_KEY") or "").strip(),
            deploy_base_url=_deploy_base_url(e.get("DEPLOY_BASE_URL", "")),
            deploy_model=(e.get("DEPLOY_MODEL") or "").strip() or DEFAULT_DEPLOY_MODEL,
            admin_password=(e.get("ADMIN_PASSWORD") or "").strip(),
            smtp_host=(e.get("SMTP_HOST") or "").strip(),
            smtp_port=smtp_port,
            smtp_user=smtp_user,
            smtp_password=e.get("SMTP_PASSWORD") or "",
            smtp_from=smtp_from,
        )

    @property
    def chatbot_enabled(self) -> bool:
        return bool(self.chatbot_bot_id)

    @property
    def deploy_enabled(self) -> bool:
        return bool(self.deploy_api_key)

    @property
    def smtp_enabled(self) -> bool:
        return bool(self.smtp_host and self.smtp_from)
