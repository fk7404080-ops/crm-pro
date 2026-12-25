from __future__ import annotations

from datetime import date

from flask import Blueprint, Response, jsonify, redirect, render_template, request, session, stream_with_context, url_for

from ...analytics import PipelineAnalytics
from ...assistant import AssistantError, ask_deploy, get_suggestions, iter_deploy_sse, open_deploy_stream
from ...errors import ForbiddenError, NotFoundError, ValidationError
from ...models import DEFAULT_EMPLOYEE_PERMISSIONS
from ...security import InputCleaner, PasswordHasher, PasswordPolicy
from ..view_helpers import (
    assignee_name,
    business_required,
    csv_response,
    current_tenant,
    current_user,
    login_required,
    owner_required,
    parse_permissions_form,
    render_error,
    render_page,
    run_action,
    scoped_search,
    services,
)

bp = Blueprint("accounts", __name__)

def landing_target(user) -> str:
    if user is not None and user.is_platform_owner:
        return url_for("support.platform")
    return url_for("accounts.dashboard")

@bp.route("/")
def index():
    user = current_user()
    if user is not None:
        return redirect(landing_target(user))
    return render_template("landing.html", title="CRM Pro")

@bp.route("/health")
def health():
    svc = services()
    alive = svc.storage.is_alive()
    return jsonify({"status": "ok" if alive else "degraded", "storage": svc.storage.dialect}), (200 if alive else 503)

@bp.route("/dashboard")
@business_required
def dashboard():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    analytics = PipelineAnalytics(tenant.workspace)
    summary = analytics.summary(date.today(), user)
    open_complaints = sum(
        1 for c in tenant.crm.complaints.all() if c.is_open and (user.is_owner or c.user_id == user.id)
    )
    pending_followups = tenant.workspace.followups.pending(user)[:5]
    team_count = len(tenant.crm.users.all()) if user.is_owner else None
    team_perf = analytics.employee_performance(tenant.crm.users.sorted_by_name(), date.today()) if user.is_owner else []
    recent_audit = tenant.crm.log.visible_audit(user, limit=6)
    return render_page(
        "dashboard.html",
        "Dashboard",
        "dashboard",
        summary=summary,
        open_complaints=open_complaints,
        pending_followups=pending_followups,
        team_count=team_count,
        team_perf=team_perf,
        recent_audit=recent_audit,
        currency=tenant.business.currency,
        assignee_name=lambda uid: assignee_name(tenant, uid),
        today=date.today().isoformat(),
    )

@bp.route("/users")
@owner_required
def users():
    tenant = current_tenant()
    assert tenant is not None
    q = request.args.get("q", "").strip()
    members = tenant.crm.users.search_prefix(q) if q else tenant.crm.users.sorted_by_name()
    deleted_members = [u for u in tenant.crm.users.all(include_deleted=True) if u.is_deleted]
    pending_invites = [inv for inv in tenant.crm.invitations.values() if not inv.is_accepted and not inv.is_expired]
    return render_page(
        "users.html",
        "Team & Permissions",
        "users",
        members=members,
        deleted_members=deleted_members,
        pending_invites=pending_invites,
        q=q,
        perm_keys=list(DEFAULT_EMPLOYEE_PERMISSIONS.keys()),
    )

@bp.route("/users/add", methods=["POST"])
@owner_required
def add_user():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        name = InputCleaner.text(request.form.get("name"), 80, "Name")
        email = InputCleaner.email(request.form.get("email"))
        password = InputCleaner.text(request.form.get("password"), 128, "Temporary password")
        perms = parse_permissions_form(request.form)
        employee_code = InputCleaner.text(request.form.get("employee_code", ""), 24, "Employee ID", required=False)
        username = InputCleaner.text(request.form.get("username", ""), 40, "Username", required=False)
        department = InputCleaner.text(request.form.get("department", ""), 60, "Department", required=False)
        job_title = InputCleaner.text(request.form.get("job_title", ""), 60, "Job title", required=False)
        phone = InputCleaner.text(request.form.get("phone", ""), 30, "Phone", required=False)
        with services().lock:
            u = tenant.crm.add_employee(
                actor,
                name,
                email,
                password,
                perms,
                employee_code=employee_code,
                username=username,
                department=department,
                job_title=job_title,
                phone=phone,
            )
        return f"Added employee {u.name}."

    return run_action(_do, url_for("accounts.users"))

@bp.route("/users/invite", methods=["POST"])
@owner_required
def invite_user():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        name = InputCleaner.text(request.form.get("name"), 80, "Name")
        email = InputCleaner.email(request.form.get("email"))
        perms = parse_permissions_form(request.form)
        with services().lock:
            inv = tenant.crm.create_invitation(actor, name, email, perms)
        link = url_for("auth.accept_invite", token=inv.token, _external=True)
        return f"Invitation created for {inv.email}. Share link: {link}"

    return run_action(_do, url_for("accounts.users"))

@bp.route("/users/<int:uid>/permissions", methods=["POST"])
@owner_required
def update_permissions(uid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        perms = parse_permissions_form(request.form)
        with services().lock:
            target = tenant.crm.update_employee_permissions(actor, uid, perms)
        return f"Updated permissions for {target.name}."

    return run_action(_do, url_for("accounts.users"))

@bp.route("/users/<int:uid>/delete", methods=["POST"])
@owner_required
def delete_user(uid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        with services().lock:
            target = tenant.crm.delete_user(actor, uid)
            services().registry.revoke_user_sessions(tenant.business.id, target.id)
        return f"Removed {target.name}. You can restore them from Trash or Undo."

    return run_action(_do, url_for("accounts.users"))

@bp.route("/users/<int:uid>/restore", methods=["POST"])
@owner_required
def restore_user(uid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        with services().lock:
            restored = tenant.crm.restore_user(actor, uid)
        return f"Restored {restored.name}."

    return run_action(_do, url_for("accounts.users"))

@bp.route("/reports")
@business_required
def reports():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    if not user.is_owner and not user.has_permission("can_view_reports"):
        return render_error("Access denied", "You do not have permission to view business reports.", 403)
    analytics = PipelineAnalytics(tenant.workspace)
    summary = analytics.summary(date.today(), user)
    emp_rows = analytics.employee_performance(tenant.crm.users.all(), date.today()) if user.is_owner else []
    return render_page(
        "reports.html",
        "Business Reports",
        "reports",
        summary=summary,
        emp_rows=emp_rows,
        currency=tenant.business.currency,
    )

@bp.route("/undo", methods=["POST"])
@business_required
def undo():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    back = request.referrer if request.referrer and request.referrer.startswith(request.host_url) else url_for("accounts.dashboard")
    return run_action(lambda: tenant.crm.undo_last(actor), back)

@bp.route("/activity")
@business_required
def activity():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    return render_page(
        "activity.html",
        "Activity & Audit Logs",
        "activity",
        feed=tenant.crm.log.to_list()[:100] if user.is_owner else [],
        audit=tenant.crm.log.visible_audit(user, limit=120),
        logins=tenant.crm.log.visible_logins(user, limit=60),
    )

@bp.route("/settings")
@login_required
def settings():
    user = current_user()
    tenant = current_tenant()
    assert user is not None
    svc = services()
    sessions = svc.registry.sessions_for_user(user)
    current_sid = session.get("sid", "")
    trash = {"leads": [], "contacts": [], "invoices": [], "users": []}
    if user.is_owner and tenant is not None:
        trash["leads"] = [l for l in tenant.workspace.pipeline.all(include_deleted=True) if l.is_deleted]
        trash["contacts"] = [c for c in tenant.workspace.contacts.all(include_deleted=True) if c.is_deleted]
        trash["invoices"] = [i for i in tenant.workspace.invoices.all(include_deleted=True) if i.is_deleted]
        trash["users"] = [u for u in tenant.crm.users.all(include_deleted=True) if u.is_deleted]
    return render_page(
        "settings.html",
        "Settings",
        "settings",
        sessions=sessions,
        current_sid=current_sid,
        trash=trash,
        currencies=("USD", "EUR", "GBP", "PKR", "AED"),
    )

@bp.route("/settings/password", methods=["POST"])
@login_required
def change_password():
    user = current_user()
    tenant = current_tenant()
    assert user is not None

    def _do():
        current_pw = request.form.get("current_password", "")
        new_pw = request.form.get("new_password", "")
        confirm = request.form.get("confirm", "")
        with services().lock:
            if user.is_platform_owner:
                if new_pw != confirm:
                    raise ValidationError("The new passwords do not match.")
                PasswordPolicy.check(new_pw)
                user.change_password(current_pw, PasswordHasher.hash(new_pw))
                services().registry.log_platform("platform.password_changed", "Platform Owner changed password", user.name)
            elif tenant is not None:
                tenant.crm.change_own_password(user, current_pw, new_pw, confirm)
            services().registry.revoke_user_sessions(user.business_id, user.id, except_sid=session.get("sid"))
        return "Password changed successfully. Other sessions have been signed out."

    return run_action(_do, url_for("accounts.settings"))

@bp.route("/settings/business", methods=["POST"])
@owner_required
def update_business():
    tenant = current_tenant()
    actor = current_user()
    assert tenant is not None and actor is not None

    def _do():
        name = InputCleaner.text(request.form.get("name"), 80, "Business name")
        currency = request.form.get("currency", "USD").strip().upper()
        if currency not in ("USD", "EUR", "GBP", "PKR", "AED"):
            raise ValidationError("Unsupported currency.")
        tax_rate = InputCleaner.integer(request.form.get("tax_rate", "0"), 0, 50, "Tax rate")
        with services().lock:
            tenant.business.name = name
            tenant.business.currency = currency
            tenant.business.tax_rate = tax_rate
            tenant.crm.log.record_audit(
                action="business.settings_updated",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="business",
                target_id=tenant.business.id,
                details=f"Updated settings: {name}, {currency}, tax={tax_rate}%",
            )
        return "Business settings updated."

    return run_action(_do, url_for("accounts.settings"))

@bp.route("/settings/sessions/<sid>/revoke", methods=["POST"])
@login_required
def revoke_session(sid: str):
    user = current_user()
    assert user is not None
    svc = services()

    def _do():
        meta = svc.registry.active_sessions.get(sid)
        if meta is None:
            raise NotFoundError("Session not found.")
        allowed = (
            user.is_platform_owner
            or (user.is_owner and meta["business_id"] == user.business_id)
            or (meta["business_id"] == user.business_id and meta["user_id"] == user.id)
        )
        if not allowed:
            raise ForbiddenError("You cannot revoke this session.")
        svc.registry.revoke_session(sid)
        return "Session revoked."

    return run_action(_do, url_for("accounts.settings"))

@bp.route("/settings/restore/<item_type>/<int:item_id>", methods=["POST"])
@owner_required
def restore_item(item_type: str, item_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        with services().lock:
            if item_type == "lead":
                item = tenant.workspace.pipeline.restore_item(item_id)
            elif item_type == "contact":
                item = tenant.workspace.contacts.restore_item(item_id)
            elif item_type == "invoice":
                item = tenant.workspace.invoices.restore_item(item_id)
            elif item_type == "user":
                item = tenant.crm.restore_user(actor, item_id)
            else:
                raise ValidationError("Invalid record type.")
            tenant.crm.log.record_audit(
                action=f"{item_type}.restored",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type=item_type,
                target_id=item.id,
                details=f"Restored {item_type} #{item.id}",
            )
        return f"Restored {item_type} #{item_id}."

    return run_action(_do, url_for("accounts.settings"))

@bp.route("/export/users.csv")
@owner_required
def export_users_csv():
    tenant = current_tenant()
    assert tenant is not None
    rows = [
        [
            u.id,
            u.employee_code or ("OWN-001" if u.is_owner else ""),
            u.username,
            u.name,
            u.email,
            u.department,
            u.job_title,
            u.role_label,
            "Active" if u.active else "Disabled",
        ]
        for u in tenant.crm.users.sorted_by_name()
    ]
    return csv_response(
        "team.csv",
        ["ID", "Employee Code", "Username", "Name", "Email", "Department", "Job Title", "Role", "Status"],
        rows,
    )

@bp.route("/search")
@login_required
def search():
    user = current_user()
    assert user is not None
    q = request.args.get("q", "").strip()
    if user.is_platform_owner:
        rows = [
            b
            for b in services().registry.platform_overview()
            if not q or q.lower() in f"{b['name']} {b['owner_email']} {b['plan']} {b['status']}".lower()
        ]
        return render_page("search.html", "Global Search", "search", q=q, platform_businesses=rows, results=None)
    tenant = current_tenant()
    assert tenant is not None
    results = scoped_search(tenant, user, q)
    return render_page(
        "search.html",
        "Global Search",
        "search",
        q=q,
        results=results,
        platform_businesses=None,
        currency=tenant.business.currency,
        assignee_name=lambda uid: assignee_name(tenant, uid),
    )

@bp.route("/assistant")
@login_required
def assistant():
    user = current_user()
    assert user is not None
    suggestions = get_suggestions(user, refresh=False)
    return render_page(
        "assistant.html",
        "Smart AI Assistant",
        "assistant",
        suggestions=suggestions,
    )

@bp.route("/api/assistant/suggestions")
@login_required
def assistant_suggestions():
    user = current_user()
    assert user is not None
    refresh = request.args.get("refresh", "") in ("1", "true", "yes")
    return jsonify(get_suggestions(user, refresh=refresh))

@bp.route("/api/assistant/ask", methods=["POST"])
@login_required
def assistant_ask():
    user = current_user()
    assert user is not None
    payload = request.get_json(silent=True) or {}
    if isinstance(payload, dict):
        raw_q = payload.get("question")
        raw_history = payload.get("history")
    else:
        raw_q = request.form.get("question")
        raw_history = []
    question = str(raw_q or "").strip()
    if not question:
        return jsonify({"error": "Please enter a message."}), 400
    tenant = None if user.is_platform_owner else current_tenant()
    if not user.is_platform_owner and tenant is None:
        return jsonify({"error": "Workspace unavailable."}), 403
    svc = services()
    if not svc.ai_limiter.allow(f"user:{user.business_id}:{user.id}"):
        return jsonify({"error": "Too many assistant requests. Please wait a moment and try again."}), 429
    try:
        answer = ask_deploy(
            api_key=svc.settings.deploy_api_key,
            base_url=svc.settings.deploy_base_url,
            model=svc.settings.deploy_model,
            registry=svc.registry,
            user=user,
            question=question,
            history=raw_history,
            tenant=tenant,
            today=date.today(),
        )
    except AssistantError as exc:
        return jsonify({"error": exc.message}), exc.status
    return jsonify(answer)

@bp.route("/api/assistant/stream", methods=["POST"])
@login_required
def assistant_stream():
    user = current_user()
    assert user is not None
    payload = request.get_json(silent=True) or {}
    if isinstance(payload, dict):
        raw_q = payload.get("question")
        raw_history = payload.get("history")
    else:
        raw_q = request.form.get("question")
        raw_history = []
    question = str(raw_q or "").strip()
    if not question:
        return jsonify({"error": "Please enter a message."}), 400
    tenant = None if user.is_platform_owner else current_tenant()
    if not user.is_platform_owner and tenant is None:
        return jsonify({"error": "Workspace unavailable."}), 403
    svc = services()
    if not svc.ai_limiter.allow(f"user:{user.business_id}:{user.id}"):
        return jsonify({"error": "Too many assistant requests. Please wait a moment and try again."}), 429
    try:
        upstream_resp, chosen_model = open_deploy_stream(
            api_key=svc.settings.deploy_api_key,
            base_url=svc.settings.deploy_base_url,
            model=svc.settings.deploy_model,
            registry=svc.registry,
            user=user,
            question=question,
            history=raw_history,
            tenant=tenant,
            today=date.today(),
        )
    except AssistantError as exc:
        return jsonify({"error": exc.message}), exc.status

    gen = iter_deploy_sse(upstream_resp, chosen_model, user.role_label)
    return Response(
        stream_with_context(gen),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
