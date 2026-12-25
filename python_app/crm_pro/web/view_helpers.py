from __future__ import annotations

import csv
import io
import math
from functools import wraps
from typing import Any, Callable, Optional

from flask import Response, current_app, flash, g, jsonify, redirect, render_template, request, session, url_for

from ..data_structures import merge_sort
from ..errors import AppError, ForbiddenError
from ..models import Role, User
from ..security import csv_safe
from ..tenancy import Tenant
from .app_state import AppServices
from .http_security import csrf_token

def services() -> AppServices:
    return current_app.extensions["crm_services"]

def current_user() -> Optional[User]:
    if hasattr(g, "_current_user"):
        return g._current_user
    sid = session.get("sid")
    uid = session.get("user_id")
    bid = session.get("business_id")
    svc = services()
    user: Optional[User] = None
    if sid and sid in svc.registry.active_sessions and uid is not None and bid is not None:
        candidate = svc.registry.get_user(bid, uid)
        if candidate is not None and candidate.active and not candidate.is_deleted:
            if candidate.is_platform_owner:
                user = candidate
                svc.registry.touch_session(sid)
            else:
                tenant = svc.registry.get(bid)
                if tenant is not None and not tenant.business.is_suspended:
                    user = candidate
                    svc.registry.touch_session(sid)
                else:
                    session.clear()
        else:
            session.clear()
    g._current_user = user
    return user

def current_tenant() -> Optional[Tenant]:
    user = current_user()
    if user is None or user.is_platform_owner:
        return None
    return services().registry.get(user.business_id)

def start_session(user: User) -> str:
    import secrets

    svc = services()
    old_sid = session.get("sid")
    if old_sid:
        svc.registry.revoke_session(old_sid)
    session.clear()
    sid = secrets.token_urlsafe(24)
    session["sid"] = sid
    session["user_id"] = user.id
    session["business_id"] = user.business_id
    session["csrf_token"] = secrets.token_hex(32)
    session.permanent = True
    svc.registry.register_session(sid, user, request.remote_addr or "", request.headers.get("User-Agent", ""))
    return sid

def end_session() -> None:
    sid = session.get("sid")
    if sid:
        services().registry.revoke_session(sid)
    session.clear()

def login_required(fn: Callable) -> Callable:
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if current_user() is None:
            if request.path.startswith("/api/"):
                return jsonify({"error": "Your session expired. Please sign in again."}), 401
            return redirect(url_for("auth.login"))
        return fn(*args, **kwargs)

    return wrapper

def business_required(fn: Callable) -> Callable:
    @wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if user is None:
            return redirect(url_for("auth.login"))
        if user.is_platform_owner:
            return redirect(url_for("support.platform"))
        if current_tenant() is None:
            end_session()
            return redirect(url_for("auth.login"))
        return fn(*args, **kwargs)

    return wrapper

def owner_required(fn: Callable) -> Callable:
    @wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if user is None:
            return redirect(url_for("auth.login"))
        if user.is_platform_owner:
            return redirect(url_for("support.platform"))
        if not user.is_owner:
            return render_error("Access denied", "Only the business owner can access this page.", 403)
        return fn(*args, **kwargs)

    return wrapper

def operator_required(fn: Callable) -> Callable:
    @wraps(fn)
    def wrapper(*args, **kwargs):
        user = current_user()
        if user is None:
            return redirect(url_for("auth.login"))
        if not user.is_platform_owner:
            return render_error("Access denied", "This console is restricted to the Platform Owner.", 403)
        return fn(*args, **kwargs)

    return wrapper

def base_context() -> dict[str, Any]:
    svc = services()
    user = current_user()
    tenant = current_tenant()
    pending_count = 0
    if user is not None:
        if user.is_platform_owner:
            pending_count = sum(len([m for m in t.tickets.platform_messages() if m.status == "open"]) for t in svc.registry.all())
        elif tenant is not None:
            pending_count = len(tenant.workspace.followups.pending(user))
            if user.is_owner:
                pending_count += len([t for t in tenant.tickets.visible_to(user) if t.status == "open"])
    return {
        "user": user,
        "tenant": tenant,
        "business": tenant.business if tenant else None,
        "csrf_token": csrf_token(),
        "is_owner": bool(user and user.is_owner),
        "is_operator": bool(user and user.is_platform_owner),
        "is_employee": bool(user and user.is_employee),
        "role_label": user.role_label if user else "",
        "pending_notifications": pending_count,
        "maintenance_banner": svc.registry.technical_settings.get("maintenance_banner", ""),
        "chatbot_enabled": svc.settings.chatbot_enabled,
        "chatbot_bot_id": svc.settings.chatbot_bot_id,
        "chatbot_host": svc.settings.chatbot_host,
        "request_path": request.path,
    }

def render_page(template: str, title: str, active: str = "", **context: Any) -> str:
    ctx = {**base_context(), "title": title, "active": active, **context}
    inner = render_template(f"pages/{template}", **ctx)
    return render_template("layout.html", inner=inner, **ctx)

def render_auth(template: str, title: str, **context: Any) -> str:
    ctx = {
        **base_context(),
        "title": title,
        "sub": context.pop("sub", "Sign in to your CRM Pro workspace"),
        "show_owl": template == "login.html",
        **context,
    }
    inner = render_template(f"pages/{template}", **ctx)
    return render_template("auth_layout.html", inner=inner, **ctx)

def render_error(heading: str, message: str, status: int = 400):
    ctx = {
        **base_context(),
        "title": heading,
        "sub": message,
        "show_owl": False,
        "active": "",
        "heading": heading,
        "message": message,
        "status": status,
    }
    inner = render_template("pages/error.html", **ctx)
    if current_user() is not None:
        return render_template("layout.html", inner=inner, **ctx), status
    return render_template("auth_layout.html", inner=inner, **ctx), status

def run_action(fn: Callable[[], Optional[str]], redirect_to: str, success_message: Optional[str] = None):
    try:
        result = fn()
        msg = result if isinstance(result, str) else success_message
        if msg:
            flash(msg, "success")
    except AppError as exc:
        flash(exc.message, "error")
    except Exception as exc:
        services().registry.log_error(str(exc), request.path)
        flash("Something went wrong. Please try again.", "error")
    return redirect(redirect_to)

def csv_response(filename: str, headers: list[str], rows: list[list[Any]]) -> Response:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([csv_safe(h) for h in headers])
    for row in rows:
        writer.writerow([csv_safe(cell) for cell in row])
    return Response(
        buf.getvalue(),
        mimetype="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )

def assignee_name(tenant: Tenant, user_id: Optional[int]) -> str:
    if not user_id:
        return "Unassigned"
    u = tenant.crm.users.get(user_id, include_deleted=True)
    return u.name if u else "Unknown"

def format_money(amount: float | int, currency: str = "USD") -> str:
    symbols = {"USD": "$", "EUR": "€", "GBP": "£", "PKR": "Rs ", "AED": "AED "}
    sym = symbols.get(currency, f"{currency} ")
    try:
        num = float(amount)
    except (TypeError, ValueError):
        return f"{sym}0"
    if math.isfinite(num) and num.is_integer():
        return f"{sym}{int(num):,}"
    return f"{sym}{num:,.2f}"

def sorted_leads(tenant: Tenant, user: User, sort_by: str = "value") -> list:
    leads = tenant.workspace.pipeline.visible_to(user)
    key_map = {
        "name": lambda l: l.name.lower(),
        "company": lambda l: l.company.lower(),
        "stage": lambda l: l.stage.lower(),
        "value": lambda l: -l.value,
        "date": lambda l: l.created,
    }
    return merge_sort(leads, key=key_map.get(sort_by, key_map["value"]))

def scoped_search(tenant: Tenant, user: User, query: str) -> dict[str, list]:
    q = query.strip()
    empty = {"leads": [], "contacts": [], "invoices": [], "followups": [], "notes": [], "users": []}
    if not q:
        return empty
    cache_key = f"{user.id}:{user.role.value}:{q.lower()}"
    cached = tenant.search_cache.get(cache_key)
    if cached is not None:
        return cached

    ql = q.lower()
    leads = [l for l in tenant.workspace.pipeline.visible_to(user) if ql in f"{l.name} {l.company} {l.stage} {l.source}".lower()]
    contacts = tenant.workspace.contacts.listing(q, user)
    invoices = [
        i
        for i in tenant.workspace.invoices.visible_to(user)
        if ql in f"{i.number} {i.customer_name} {i.description} {i.status}".lower()
    ]
    followups = [
        f
        for f in tenant.workspace.followups.visible_to(user)
        if ql in f"{f.title} {f.lead} {f.due}".lower()
    ]
    notes = tenant.workspace.notes.listing(q, user)
    users = tenant.crm.users.search_prefix(q) if user.is_owner else []

    results = {
        "leads": leads,
        "contacts": contacts,
        "invoices": invoices,
        "followups": followups,
        "notes": notes,
        "users": users,
    }
    tenant.search_cache.put(cache_key, results)
    return results

def validate_same_business_assignee(tenant: Tenant, raw_id: Optional[str]) -> Optional[int]:
    if not raw_id or str(raw_id).strip() in ("", "0", "none"):
        return None
    try:
        aid = int(str(raw_id).strip())
    except ValueError:
        raise ForbiddenError("Invalid assignee.") from None
    member = tenant.crm.users.get(aid)
    if member is None or member.is_deleted or not member.active or member.business_id != tenant.business.id:
        raise ForbiddenError("Selected employee does not belong to this business.")
    return member.id

def parse_permissions_form(form) -> dict[str, bool]:
    keys = ("can_edit_leads", "can_edit_customers", "can_view_sales", "can_create_invoices", "can_view_reports")
    return {k: form.get(k) in ("1", "on", "true", "yes") for k in keys}

def is_safe_next(target: Optional[str]) -> bool:
    return bool(target and target.startswith("/") and not target.startswith("//"))
