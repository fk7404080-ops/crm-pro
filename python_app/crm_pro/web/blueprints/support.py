from __future__ import annotations

from flask import Blueprint, Response, request, url_for

from ...errors import NotFoundError
from ...models import BUSINESS_STATUSES, SUBSCRIPTION_PLANS
from ...security import InputCleaner
from ..view_helpers import (
    business_required,
    current_tenant,
    current_user,
    operator_required,
    owner_required,
    render_page,
    run_action,
    services,
)

bp = Blueprint("support", __name__)

@bp.route("/support")
@business_required
def support():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    return render_page("support.html", "Support", "support", tickets=tenant.tickets.visible_to(user))

@bp.route("/support/add", methods=["POST"])
@business_required
def add_ticket():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        subject = InputCleaner.text(request.form.get("subject"), 120, "Subject")
        body = InputCleaner.text(request.form.get("body"), 1500, "Message")
        with services().lock:
            tenant.tickets.file(actor, subject, body)
        return "Support ticket submitted."

    return run_action(_do, url_for("support.support"))

@bp.route("/support/<int:tid>/reply", methods=["POST"])
@owner_required
def reply_ticket(tid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        reply = InputCleaner.text(request.form.get("reply"), 1500, "Reply")
        with services().lock:
            tenant.tickets.reply_to_report(actor, tid, reply)
        return "Reply sent."

    return run_action(_do, url_for("support.support"))

@bp.route("/platform")
@operator_required
def platform():
    svc = services()
    businesses = svc.registry.platform_overview()
    total_employees = sum(b["employees"] for b in businesses)
    total_revenue = sum(b["deal_value"] for b in businesses)
    active_count = sum(1 for b in businesses if b["status"] == "active")
    suspended_count = sum(1 for b in businesses if b["status"] == "suspended")
    platform_messages = []
    for t in svc.registry.all():
        for msg in t.tickets.platform_messages():
            platform_messages.append({"business_id": t.business.id, "business_name": t.business.name, "ticket": msg})
    return render_page(
        "platform.html",
        "Platform Owner Console",
        "platform",
        businesses=businesses,
        total_businesses=len(businesses),
        active_count=active_count,
        suspended_count=suspended_count,
        total_employees=total_employees,
        total_revenue=total_revenue,
        plans=SUBSCRIPTION_PLANS,
        statuses=BUSINESS_STATUSES,
        messages=platform_messages,
        logs=svc.registry.platform_logs[:50],
        logins=svc.registry.login_history[:50],
        errors=svc.registry.system_errors[:40],
        backups=svc.registry.backups,
        tech=svc.registry.technical_settings,
    )

@bp.route("/platform/<int:bid>/subscription", methods=["POST"])
@operator_required
def update_subscription(bid: int):
    svc = services()

    def _do():
        plan = request.form.get("plan", "").strip()
        deal_value = InputCleaner.integer(request.form.get("deal_value", "0"), 0, 100_000_000, "Contract worth")
        with svc.lock:
            b = svc.registry.set_subscription(bid, plan=plan, deal_value=deal_value)
        return f"Updated subscription for {b.name}."

    return run_action(_do, url_for("support.platform"))

@bp.route("/platform/<int:bid>/status", methods=["POST"])
@operator_required
def update_status(bid: int):
    svc = services()

    def _do():
        status = request.form.get("status", "").strip()
        with svc.lock:
            b = svc.registry.set_subscription(bid, status=status)
        return f"{b.name} status set to {b.status}."

    return run_action(_do, url_for("support.platform"))

@bp.route("/platform/<int:bid>/messages/<int:tid>/reply", methods=["POST"])
@operator_required
def reply_platform_message(bid: int, tid: int):
    svc = services()

    def _do():
        tenant = svc.registry.get(bid)
        if tenant is None:
            raise NotFoundError("Business not found.")
        reply = InputCleaner.text(request.form.get("reply"), 1500, "Reply")
        with svc.lock:
            tenant.tickets.reply_as_platform(tid, reply)
            svc.registry.log_platform("ticket.replied", f"Replied to ticket #{tid} for {tenant.business.name}")
        return "Reply sent to business owner."

    return run_action(_do, url_for("support.platform"))

@bp.route("/platform/settings", methods=["POST"])
@operator_required
def update_platform_settings():
    svc = services()

    def _do():
        allow_signups = request.form.get("allow_new_signups") in ("1", "on", "true", "yes")
        banner = InputCleaner.text(request.form.get("maintenance_banner"), 200, "Maintenance banner", required=False)
        timeout = InputCleaner.integer(request.form.get("session_timeout_hours", "8"), 1, 72, "Session timeout")
        with svc.lock:
            svc.registry.technical_settings["allow_new_signups"] = allow_signups
            svc.registry.technical_settings["maintenance_banner"] = banner
            svc.registry.technical_settings["session_timeout_hours"] = timeout
            svc.registry.log_platform("platform.settings_updated", f"signups={allow_signups}, timeout={timeout}h")
        return "Platform technical settings updated."

    return run_action(_do, url_for("support.platform"))

@bp.route("/platform/backup/create", methods=["POST"])
@operator_required
def create_backup():
    svc = services()
    actor = current_user()
    return run_action(
        lambda: f"Created backup {svc.registry.create_backup(actor.name if actor else 'Platform Owner')['id']}.",
        url_for("support.platform"),
    )

@bp.route("/platform/backup/<backup_id>/download")
@operator_required
def download_backup(backup_id: str):
    svc = services()
    snap = next((b for b in svc.registry.backups if b["id"] == backup_id), None)
    if snap is None:
        return Response("Backup not found", status=404)
    return Response(
        snap["payload"],
        mimetype="application/json; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{snap["id"]}.json"'},
    )
