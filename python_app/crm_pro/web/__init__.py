from __future__ import annotations

import logging
from typing import Optional

import json
import time

from flask_compress import Compress
from flask import g
from flask import render_template, Flask, jsonify, request
from werkzeug.middleware.proxy_fix import ProxyFix

from ..config import Settings
from ..storage import StateStorage
from . import http_security
from .app_state import AppServices
from .blueprints.accounts import bp as accounts_bp
from .blueprints.auth import bp as auth_bp
from .blueprints.support import bp as support_bp
from .blueprints.workspace import bp as workspace_bp
from .view_helpers import current_user, format_money, render_error

log = logging.getLogger("crm_pro.web")

def create_app(settings: Optional[Settings] = None, storage: Optional[StateStorage] = None) -> Flask:
    cfg = settings or Settings.from_env()
    app = Flask(__name__, template_folder="templates", static_folder="static", static_url_path="/static")
    if cfg.trust_proxy:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1, x_prefix=1)  # type: ignore[assignment]

    http_security.configure(app, cfg)
    Compress(app)

    @app.before_request
    def _start_timer():
        g.started = time.perf_counter()

    @app.after_request
    def _access_log(response):
        if "started" in g and not request.path.startswith("/static/"):
            # one JSON line per request; no query string, no user data
            print(json.dumps({"route": request.url_rule.rule if request.url_rule else "unmatched", "method": request.method,
                              "status": response.status_code, "ms": round((time.perf_counter() - g.started) * 1000, 1)}), flush=True)
        return response
    svc = AppServices(cfg, storage=storage)
    app.extensions["crm_services"] = svc

    app.jinja_env.filters["money"] = format_money
    app.jinja_env.globals["format_money"] = format_money

    @app.before_request
    def _security_gate():
        if request.path.startswith("/static/") or request.path == "/health":
            return None
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            if not http_security.check_csrf(request):
                wants_json = (
                    request.path.startswith("/api/")
                    or "application/json" in (request.headers.get("Accept") or "")
                    or request.headers.get("X-Requested-With") == "fetch"
                )
                if wants_json:
                    return jsonify(
                        {
                            "ok": False,
                            "csrfToken": http_security.csrf_token(),
                            "error": "Your session or security token expired. Please try again.",
                        }
                    ), 403
                return render_error("Security check failed", "Invalid or missing security token. Please refresh the page and try again.", 403)
        return None

    @app.after_request
    def _post_request(response):
        if request.method in ("POST", "PUT", "PATCH", "DELETE") and 200 <= response.status_code < 400:
            if not request.path.startswith("/static/") and not request.path.startswith("/api/assistant/"):
                user = current_user()
                svc.invalidate_search(user.business_id if user and not user.is_platform_owner else None)
                svc.persist()
        return http_security.apply_headers(response, app.config["CSP_POLICY"], https=cfg.https)

    @app.errorhandler(404)
    def _not_found(_exc):
        if request.path.startswith("/api/"):
            return jsonify({"error": "API endpoint not found. Please ensure the latest backend is deployed."}), 404
        return render_template("404.html"), 404

    @app.errorhandler(403)
    def _forbidden(_exc):
        if request.path.startswith("/api/"):
            return jsonify({"error": "You do not have permission to perform this action."}), 403
        return render_error("Access denied", "You do not have permission to view this resource.", 403)

    @app.errorhandler(500)
    def _server_error(exc):
        svc.registry.log_error(str(exc), request.path)
        if request.path.startswith("/api/"):
            return jsonify({"error": "An unexpected server error occurred. Please check server logs and try again."}), 500
        return render_error("Server error", "An unexpected error occurred. The platform log has recorded it.", 500)

    app.register_blueprint(auth_bp)
    from .blueprints.site import bp as site_bp
    app.register_blueprint(site_bp)
    app.register_blueprint(accounts_bp)
    app.register_blueprint(workspace_bp)
    app.register_blueprint(support_bp)

    return app
