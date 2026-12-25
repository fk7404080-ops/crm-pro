from __future__ import annotations

from datetime import date

from flask import Blueprint, jsonify, request, url_for

from ...errors import AppError, ForbiddenError
from ...models import INVOICE_STATUSES, STAGES
from ...security import InputCleaner
from ..view_helpers import (
    assignee_name,
    business_required,
    csv_response,
    current_tenant,
    current_user,
    owner_required,
    render_error,
    render_page,
    run_action,
    services,
    sorted_leads,
    validate_same_business_assignee,
)

bp = Blueprint("workspace", __name__)

def _employees(tenant):
    return tenant.crm.users.all()

def _resolve_assignee_for_create(tenant, actor, raw_value):
    if actor.is_owner:
        return validate_same_business_assignee(tenant, raw_value)
    return actor.id

@bp.route("/leads")
@business_required
def leads():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    sort_by = request.args.get("sort", "value")
    items = sorted_leads(tenant, user, sort_by)
    scorer = services().risk_scorer
    today = date.today()
    risks = {l.id: scorer.score(l, today) for l in items}
    return render_page(
        "leads.html",
        "Leads",
        "leads",
        leads=items,
        risks=risks,
        stages=STAGES,
        sort_by=sort_by,
        team=_employees(tenant) if user.is_owner else [],
        assignee_name=lambda uid: assignee_name(tenant, uid),
        currency=tenant.business.currency,
    )

@bp.route("/pipeline")
@business_required
def pipeline():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    return render_page(
        "pipeline.html",
        "Pipeline",
        "pipeline",
        columns=tenant.workspace.pipeline.columns(user),
        totals=tenant.workspace.pipeline.totals(user),
        grand_total=tenant.workspace.pipeline.grand_total(user),
        stages=STAGES,
        team=_employees(tenant) if user.is_owner else [],
        assignee_name=lambda uid: assignee_name(tenant, uid),
        currency=tenant.business.currency,
    )

@bp.route("/pipeline/add", methods=["POST"])
@business_required
def add_lead():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    back = request.form.get("back") or url_for("workspace.leads")
    if back not in (url_for("workspace.leads"), url_for("workspace.pipeline")):
        back = url_for("workspace.leads")

    def _do():
        if not actor.is_owner and not actor.has_permission("can_edit_leads"):
            raise ForbiddenError("You do not have permission to add leads.")
        name = InputCleaner.text(request.form.get("name"), 80, "Lead name")
        company = InputCleaner.text(request.form.get("company"), 80, "Company")
        value = InputCleaner.integer(request.form.get("value"), 0, 100_000_000, "Deal value")
        stage = request.form.get("stage", "New").strip()
        source = InputCleaner.text(request.form.get("source") or "Direct", 40, "Source")
        assigned_to = _resolve_assignee_for_create(tenant, actor, request.form.get("assigned_to"))
        with services().lock:
            lead = tenant.workspace.pipeline.add_lead(name, company, value, stage, source, assigned_to=assigned_to)
            tenant.crm.log.record_audit(
                action="lead.created",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="lead",
                target_id=lead.id,
                details=f"Added lead {lead.name} ({lead.company})",
                user_id=assigned_to,
            )
        return f"Lead '{lead.name}' added."

    return run_action(_do, back)

@bp.route("/pipeline/<int:lead_id>/move", methods=["POST"])
@business_required
def move_lead(lead_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    is_json = request.is_json
    stage = ((request.get_json(silent=True) or {}).get("stage") if is_json else request.form.get("stage", "")).strip()
    try:
        with services().lock:
            lead = tenant.workspace.pipeline.move(lead_id, stage, actor)
            tenant.crm.log.record_audit(
                action="lead.stage_changed",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="lead",
                target_id=lead.id,
                details=f"Moved lead {lead.name} to {stage}",
                user_id=lead.assigned_to,
            )
        if is_json:
            return jsonify({"ok": True, "stage": lead.stage})
        return run_action(lambda: f"Moved '{lead.name}' to {stage}.", url_for("workspace.pipeline"))
    except AppError as exc:
        if is_json:
            return jsonify({"ok": False, "error": exc.message}), exc.status
        return run_action(lambda: (_ for _ in ()).throw(exc), url_for("workspace.pipeline"))

@bp.route("/pipeline/<int:lead_id>/assign", methods=["POST"])
@owner_required
def assign_lead(lead_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    back = request.referrer if request.referrer and request.referrer.startswith(request.host_url) else url_for("workspace.leads")

    def _do():
        assignee_id = validate_same_business_assignee(tenant, request.form.get("assigned_to"))
        with services().lock:
            lead = tenant.workspace.pipeline.assign(lead_id, assignee_id, actor)
            tenant.crm.log.record_audit(
                action="lead.assigned",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="lead",
                target_id=lead.id,
                details=f"Assigned lead {lead.name} to {assignee_name(tenant, assignee_id)}",
                user_id=assignee_id,
            )
        return f"Lead '{lead.name}' assigned to {assignee_name(tenant, assignee_id)}."

    return run_action(_do, back)

@bp.route("/pipeline/<int:lead_id>/delete", methods=["POST"])
@owner_required
def delete_lead(lead_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    back = request.referrer if request.referrer and request.referrer.startswith(request.host_url) else url_for("workspace.leads")

    def _do():
        with services().lock:
            lead = tenant.workspace.pipeline.soft_delete_lead(lead_id, actor)
            tenant.crm.log.record_audit(
                action="lead.soft_deleted",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="lead",
                target_id=lead.id,
                details=f"Soft-deleted lead {lead.name}",
            )
        return f"Moved lead '{lead.name}' to trash."

    return run_action(_do, back)

@bp.route("/contacts")
@business_required
def contacts():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    q = request.args.get("q", "").strip()
    items = tenant.workspace.contacts.listing(q, user)
    return render_page(
        "contacts.html",
        "Customers & Contacts",
        "contacts",
        contacts=items,
        q=q,
        team=_employees(tenant) if user.is_owner else [],
        assignee_name=lambda uid: assignee_name(tenant, uid),
    )

@bp.route("/contacts/add", methods=["POST"])
@business_required
def add_contact():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        if not actor.is_owner and not actor.has_permission("can_edit_customers"):
            raise ForbiddenError("You do not have permission to add customers.")
        name = InputCleaner.text(request.form.get("name"), 80, "Name")
        email = InputCleaner.email(request.form.get("email"))
        phone = InputCleaner.text(request.form.get("phone"), 30, "Phone", required=False)
        company = InputCleaner.text(request.form.get("company"), 80, "Company")
        assigned_to = _resolve_assignee_for_create(tenant, actor, request.form.get("assigned_to"))
        with services().lock:
            c = tenant.workspace.contacts.add_contact(name, email, phone, company, assigned_to)
            tenant.crm.log.record_audit(
                action="contact.created",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="contact",
                target_id=c.id,
                details=f"Added customer {c.name} ({c.company})",
                user_id=assigned_to,
            )
        return f"Customer '{c.name}' added."

    return run_action(_do, url_for("workspace.contacts"))

@bp.route("/contacts/<int:contact_id>/assign", methods=["POST"])
@owner_required
def assign_contact(contact_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        assignee_id = validate_same_business_assignee(tenant, request.form.get("assigned_to"))
        with services().lock:
            c = tenant.workspace.contacts.assign(contact_id, assignee_id, actor)
            tenant.crm.log.record_audit(
                action="contact.assigned",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="contact",
                target_id=c.id,
                details=f"Assigned customer {c.name} to {assignee_name(tenant, assignee_id)}",
                user_id=assignee_id,
            )
        return f"Customer '{c.name}' assigned to {assignee_name(tenant, assignee_id)}."

    return run_action(_do, url_for("workspace.contacts"))

@bp.route("/contacts/<int:contact_id>/delete", methods=["POST"])
@owner_required
def delete_contact(contact_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        with services().lock:
            c = tenant.workspace.contacts.soft_delete(contact_id)
            tenant.crm.log.record_audit(
                action="contact.soft_deleted",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="contact",
                target_id=c.id,
                details=f"Soft-deleted customer {c.name}",
            )
        return f"Moved customer '{c.name}' to trash."

    return run_action(_do, url_for("workspace.contacts"))

@bp.route("/invoices")
@business_required
def invoices():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    if not user.is_owner and not user.has_permission("can_view_sales") and not user.has_permission("can_create_invoices"):
        return render_error("Access denied", "You do not have permission to view invoices.", 403)
    items = tenant.workspace.invoices.visible_to(user)
    summary = tenant.workspace.invoices.summary(user)
    return render_page(
        "invoices.html",
        "Invoices & Sales",
        "invoices",
        invoices=items,
        summary=summary,
        statuses=INVOICE_STATUSES,
        team=_employees(tenant) if user.is_owner else [],
        assignee_name=lambda uid: assignee_name(tenant, uid),
        currency=tenant.business.currency,
        tax_rate=tenant.business.tax_rate,
        can_create=user.is_owner or user.has_permission("can_create_invoices"),
        today=date.today().isoformat(),
    )

@bp.route("/invoices/add", methods=["POST"])
@business_required
def add_invoice():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        if not actor.is_owner and not actor.has_permission("can_create_invoices"):
            raise ForbiddenError("You do not have permission to create invoices.")
        customer_name = InputCleaner.text(request.form.get("customer_name"), 80, "Customer name")
        description = InputCleaner.text(request.form.get("description"), 200, "Description")
        amount = InputCleaner.integer(request.form.get("amount"), 1, 100_000_000, "Amount")
        due_date = InputCleaner.text(request.form.get("due_date"), 10, "Due date")
        status = request.form.get("status", "sent").strip()
        assigned_to = _resolve_assignee_for_create(tenant, actor, request.form.get("assigned_to"))
        with services().lock:
            inv = tenant.workspace.invoices.add_invoice(
                customer_name,
                description,
                amount,
                due_date,
                status,
                assigned_to,
                tenant.business.tax_rate,
                actor.id,
            )
            tenant.crm.log.record_audit(
                action="invoice.created",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="invoice",
                target_id=inv.id,
                details=f"Created invoice {inv.number} for {inv.customer_name}",
                user_id=assigned_to,
            )
        return f"Invoice {inv.number} created."

    return run_action(_do, url_for("workspace.invoices"))

@bp.route("/invoices/<int:inv_id>/status", methods=["POST"])
@business_required
def invoice_status(inv_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        status = request.form.get("status", "").strip()
        with services().lock:
            inv = tenant.workspace.invoices.update_status(inv_id, status, actor)
            tenant.crm.log.record_audit(
                action="invoice.status_changed",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="invoice",
                target_id=inv.id,
                details=f"Marked {inv.number} as {status}",
                user_id=inv.assigned_to,
            )
        return f"Invoice {inv.number} marked {status}."

    return run_action(_do, url_for("workspace.invoices"))

@bp.route("/invoices/<int:inv_id>/assign", methods=["POST"])
@owner_required
def assign_invoice(inv_id: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        assignee_id = validate_same_business_assignee(tenant, request.form.get("assigned_to"))
        with services().lock:
            inv = tenant.workspace.invoices.assign(inv_id, assignee_id, actor)
        return f"Invoice {inv.number} assigned to {assignee_name(tenant, assignee_id)}."

    return run_action(_do, url_for("workspace.invoices"))

@bp.route("/invoices/<int:inv_id>/delete", methods=["POST"])
@owner_required
def delete_invoice(inv_id: int):
    tenant = current_tenant()
    actor = current_user()
    assert tenant is not None and actor is not None

    def _do():
        with services().lock:
            inv = tenant.workspace.invoices.soft_delete(inv_id)
            tenant.crm.log.record_audit(
                action="invoice.soft_deleted",
                actor_id=actor.id,
                actor_name=actor.name,
                actor_role=actor.role.value,
                target_type="invoice",
                target_id=inv.id,
                details=f"Soft-deleted invoice {inv.number}",
            )
        return f"Moved invoice {inv.number} to trash."

    return run_action(_do, url_for("workspace.invoices"))

@bp.route("/export/invoices.csv")
@business_required
def export_invoices_csv():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    if not user.is_owner and not user.has_permission("can_view_sales") and not user.has_permission("can_create_invoices"):
        return render_error("Access denied", "You do not have permission to export invoices.", 403)
    rows = [
        [i.number, i.customer_name, i.description, i.amount, i.tax_amount, i.total, i.due_date, i.status, assignee_name(tenant, i.assigned_to)]
        for i in tenant.workspace.invoices.visible_to(user)
    ]
    return csv_response("invoices.csv", ["Number", "Customer", "Description", "Amount", "Tax", "Total", "Due", "Status", "Assigned To"], rows)

@bp.route("/followups")
@business_required
def followups():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    items = sorted(tenant.workspace.followups.visible_to(user), key=lambda f: (f.done, f.due, f.id))
    return render_page(
        "followups.html",
        "Follow-ups & Tasks",
        "followups",
        followups=items,
        today=date.today().isoformat(),
        team=_employees(tenant) if user.is_owner else [],
        assignee_name=lambda uid: assignee_name(tenant, uid),
    )

@bp.route("/followups/add", methods=["POST"])
@business_required
def add_followup():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        title = InputCleaner.text(request.form.get("title"), 200, "Task title")
        due = InputCleaner.text(request.form.get("due"), 10, "Due date")
        lead = InputCleaner.text(request.form.get("lead"), 80, "Lead", required=False)
        assigned_to = _resolve_assignee_for_create(tenant, actor, request.form.get("assigned_to"))
        with services().lock:
            tenant.workspace.followups.add_followup(title, due, lead, assigned_to, actor.id)
        return "Follow-up task added."

    return run_action(_do, url_for("workspace.followups"))

@bp.route("/followups/<int:fid>/done", methods=["POST"])
@business_required
def complete_followup(fid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    return run_action(lambda: (tenant.workspace.followups.complete(fid, actor) and "Task marked done."), url_for("workspace.followups"))

@bp.route("/notes")
@business_required
def notes():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    q = request.args.get("q", "").strip()
    return render_page("notes.html", "Notes", "notes", notes=tenant.workspace.notes.listing(q, user), q=q)

@bp.route("/notes/add", methods=["POST"])
@business_required
def add_note():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        text = InputCleaner.text(request.form.get("text"), 1000, "Note")
        with services().lock:
            tenant.workspace.notes.add_note(text, actor.name, actor.id)
        return "Note saved."

    return run_action(_do, url_for("workspace.notes"))

@bp.route("/notes/<int:nid>/pin", methods=["POST"])
@business_required
def pin_note(nid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    return run_action(lambda: (tenant.workspace.notes.toggle_pin(nid, actor) and "Note updated."), url_for("workspace.notes"))

@bp.route("/complaints")
@business_required
def complaints():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    items = [c for c in tenant.crm.complaints.all() if user.is_owner or c.user_id == user.id]
    return render_page("complaints.html", "Complaints", "complaints", complaints=items)

@bp.route("/complaints/add", methods=["POST"])
@business_required
def add_complaint():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        text = InputCleaner.text(request.form.get("text"), 500, "Complaint")
        severity = InputCleaner.integer(request.form.get("severity"), 1, 5, "Severity")
        with services().lock:
            tenant.crm.file_complaint(actor, text, severity)
        return "Complaint submitted."

    return run_action(_do, url_for("workspace.complaints"))

@bp.route("/complaints/resolve-oldest", methods=["POST"])
@owner_required
def resolve_oldest():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    return run_action(lambda: f"Resolved complaint #{tenant.crm.resolve_oldest(actor).id}.", url_for("workspace.complaints"))

@bp.route("/complaints/resolve-severe", methods=["POST"])
@owner_required
def resolve_severe():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    return run_action(lambda: f"Resolved complaint #{tenant.crm.resolve_most_severe(actor).id}.", url_for("workspace.complaints"))

@bp.route("/export/complaints.csv")
@owner_required
def export_complaints_csv():
    tenant = current_tenant()
    assert tenant is not None
    rows = [[c.id, c.user_name, c.text, c.severity, c.status.value] for c in tenant.crm.complaints.all()]
    return csv_response("complaints.csv", ["ID", "Submitted By", "Details", "Severity", "Status"], rows)

@bp.route("/surveys")
@business_required
def surveys():
    user = current_user()
    tenant = current_tenant()
    assert user is not None and tenant is not None
    return render_page("surveys.html", "Surveys", "surveys", surveys=tenant.crm.surveys.all())

@bp.route("/surveys/add", methods=["POST"])
@owner_required
def add_survey():
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        title = InputCleaner.text(request.form.get("title"), 120, "Survey title")
        raw_opts = request.form.get("options", "")
        opts = [o.strip() for o in raw_opts.splitlines() if o.strip()]
        with services().lock:
            tenant.crm.create_survey(title, opts, actor)
        return "Survey created."

    return run_action(_do, url_for("workspace.surveys"))

@bp.route("/surveys/<int:sid>/vote", methods=["POST"])
@business_required
def vote_survey(sid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None

    def _do():
        idx = InputCleaner.integer(request.form.get("option"), 0, 50, "Option")
        with services().lock:
            tenant.crm.vote(actor, sid, idx)
        return "Vote recorded."

    return run_action(_do, url_for("workspace.surveys"))

@bp.route("/surveys/<int:sid>/delete", methods=["POST"])
@owner_required
def delete_survey(sid: int):
    actor = current_user()
    tenant = current_tenant()
    assert actor is not None and tenant is not None
    return run_action(lambda: (tenant.crm.delete_survey(sid, actor) or "Survey moved to trash."), url_for("workspace.surveys"))

@bp.route("/surveys/<int:sid>/share")
@business_required
def share_survey(sid: int):
    tenant = current_tenant()
    assert tenant is not None
    try:
        text = tenant.crm.share_text(sid)
    except AppError as exc:
        return render_error("Not found", exc.message, exc.status)
    return render_page("share.html", "Share Survey", "surveys", share_text=text)
