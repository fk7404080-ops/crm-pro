from __future__ import annotations

import hmac
import secrets
from datetime import timedelta
from urllib.parse import urlparse

from flask import Flask, Request, Response, session

from ..config import Settings

THEME_SCRIPT_HASH = "'sha256-7s4vD7YpQRGlswY6edTGIuF8xI8kwhSqBod6N3KKFgQ='"

def build_policy(settings: Settings) -> str:
    script_src = ["'self'", THEME_SCRIPT_HASH]
    style_src = ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]
    img_src = ["'self'", "data:", "https:"]
    font_src = ["'self'", "data:", "https://fonts.gstatic.com"]
    media_src = ["'self'"]
    connect_src = ["'self'"]
    frame_src = ["'none'"]
    if settings.chatbot_enabled:
        host = settings.chatbot_host
        chatbot_hosts = [
            host,
            "https://*.botpress.host",
            "https://*.botpress.cloud",
            "https://*.botpress.com",
            "https://*.bpcontent.cloud",
        ]
        seen: set[str] = set()
        unique_hosts = [h for h in chatbot_hosts if not (h in seen or seen.add(h))]
        script_src += unique_hosts
        style_src += unique_hosts
        img_src += unique_hosts
        font_src += unique_hosts
        media_src += unique_hosts
        connect_src += unique_hosts + ["wss://*.botpress.host", "wss://*.botpress.cloud"]
        frame_src = unique_hosts
    extra = "https://challenges.cloudflare.com"
    script_src += [extra, "https://www.googletagmanager.com"]
    connect_src += [extra, "https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com"]
    frame_src = ([] if frame_src == ["'none'"] else frame_src) + [extra]
    parts = [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
        f"img-src {' '.join(img_src)}",
        f"style-src {' '.join(style_src)}",
        f"font-src {' '.join(font_src)}",
        f"media-src {' '.join(media_src)}",
        f"script-src {' '.join(script_src)}",
        f"connect-src {' '.join(connect_src)}",
        f"frame-src {' '.join(frame_src)}",
    ]
    return "; ".join(parts)

def configure(app: Flask, settings: Settings) -> None:
    app.config["SECRET_KEY"] = settings.secret_key
    app.config["SESSION_COOKIE_HTTPONLY"] = True
    app.config["SESSION_COOKIE_SAMESITE"] = "Lax"
    app.config["SESSION_COOKIE_SECURE"] = settings.https
    app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(hours=8)
    app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024
    app.config["CSP_POLICY"] = build_policy(settings)

def csrf_token() -> str:
    tok = session.get("csrf_token")
    if not tok:
        tok = secrets.token_hex(32)
        session["csrf_token"] = tok
    return tok

def _origin_matches(request: Request) -> bool:
    origin = request.headers.get("Origin")
    if not origin:
        return True
    parsed = urlparse(origin)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return False
    forwarded_host = (request.headers.get("X-Forwarded-Host") or "").split(",")[0].strip()
    req_host = (forwarded_host or request.host).split(":")[0].lower()
    orig_host = (parsed.hostname or "").lower()
    return orig_host == req_host

def check_csrf(request: Request) -> bool:
    if request.method not in ("POST", "PUT", "PATCH", "DELETE"):
        return True
    if not _origin_matches(request):
        return False
    expected = session.get("csrf_token", "")
    if not expected:
        return False
    supplied = (
        request.form.get("csrf_token")
        or request.headers.get("X-CSRF-Token")
        or (request.get_json(silent=True) or {}).get("csrf_token")
        or ""
    )
    return isinstance(supplied, str) and hmac.compare_digest(supplied, expected)

def apply_headers(response: Response, policy: str, https: bool = False) -> Response:
    response.headers["Content-Security-Policy"] = policy
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=()"
    if https:
        response.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return response
