from __future__ import annotations

import json
import logging
import random
import urllib.error
import urllib.request
from datetime import date
from typing import Any, Iterator, Optional

from .analytics import LeadRiskScorer, PipelineAnalytics
from .config import DEFAULT_DEPLOY_BASE_URL, DEFAULT_DEPLOY_MODEL, _deploy_base_url
from .models import User
from .tenancy import Tenant, TenantRegistry

DEFAULT_DEPLOY_CHAT_URL = f"{DEFAULT_DEPLOY_BASE_URL}/chat/completions"
MAX_HISTORY_MESSAGES = 16
MAX_HISTORY_CONTENT_CHARS = 2000
MAX_QUESTION_CHARS = 1000
REQUEST_TIMEOUT_SECONDS = 45

log = logging.getLogger("crm_pro.assistant")

class AssistantError(Exception):

    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.message = message
        self.status = status

def _month_key(d: date) -> str:
    return d.strftime("%Y-%m")

def _prev_month_key(d: date) -> str:
    year = d.year
    month = d.month - 1
    if month == 0:
        year -= 1
        month = 12
    return f"{year:04d}-{month:02d}"

def get_suggestions(user: User, refresh: bool = False) -> dict[str, Any]:
    if user.is_platform_owner:
        canonical = [
            ("Platform Overview", "How many businesses are registered?"),
            ("Platform Overview", "How many users are currently active?"),
            ("Platform Overview", "Show overall platform statistics."),
            ("Business Activity & Growth", "Which businesses have the highest activity?"),
            ("Business Activity & Growth", "How many new businesses registered this month?"),
            ("Subscriptions & Support", "Show the breakdown by subscription plan."),
            ("Subscriptions & Support", "Which businesses are currently suspended?"),
            ("Subscriptions & Support", "Which businesses have open support tickets?"),
            ("Subscriptions & Support", "Show total subscription deal value across businesses."),
        ]
        primary_count = 5
    elif user.is_owner:
        canonical = [
            ("Sales & Pipeline", "How many leads do I have?"),
            ("Sales & Pipeline", "Show this month's sales."),
            ("Invoices & Customers", "Which invoices are pending?"),
            ("Follow-ups & Performance", "Show my overdue follow-ups."),
            ("Invoices & Customers", "Who are my top customers?"),
            ("Follow-ups & Performance", "How is my business performing?"),
            ("Follow-ups & Performance", "Compare this month with last month."),
            ("Sales & Pipeline", "Which leads need immediate attention?"),
            ("Team & Operations", "Show my pipeline breakdown by stage."),
            ("Invoices & Customers", "Which invoices are overdue?"),
            ("Team & Operations", "How is my team performing?"),
            ("Follow-ups & Performance", "What follow-ups are due today?"),
            ("Team & Operations", "Show my recent business activity."),
            ("Team & Operations", "Which lead sources convert best?"),
        ]
        primary_count = 8
    else:
        canonical = [
            ("My Leads", "Show my assigned leads."),
            ("My Tasks & Follow-ups", "Which tasks are pending?"),
            ("My Tasks & Follow-ups", "What follow-ups are due today?"),
            ("My Activity", "Show my recent activities."),
            ("My Leads", "Which leads need attention?"),
            ("My Tasks & Follow-ups", "Show my overdue follow-ups."),
            ("My Leads", "Show my lead pipeline summary."),
        ]
        if user.has_permission("can_edit_customers"):
            canonical.append(("My Activity", "Show my assigned customers."))
        if user.has_permission("can_view_sales") or user.has_permission("can_create_invoices"):
            canonical.append(("My Activity", "Which of my invoices are pending?"))
        if user.has_permission("can_view_sales"):
            canonical.append(("My Activity", "Show my sales summary."))
        primary_count = 5

    items = [{"category": cat, "question": q} for cat, q in canonical]
    if refresh and len(items) > 1:
        random.SystemRandom().shuffle(items)

    primary = items[:primary_count]
    more = items[primary_count:]

    categories: list[dict[str, Any]] = []
    idx_by_cat: dict[str, int] = {}
    for item in primary:
        cat = item["category"]
        if cat not in idx_by_cat:
            idx_by_cat[cat] = len(categories)
            categories.append({"name": cat, "questions": []})
        categories[idx_by_cat[cat]]["questions"].append(item["question"])

    return {
        "role": user.role_label,
        "categories": categories,
        "primary": primary,
        "more": more,
        "all": items,
    }

def build_crm_context(
    registry: TenantRegistry,
    user: User,
    tenant: Optional[Tenant] = None,
    today: Optional[date] = None,
) -> dict[str, Any]:
    ref_day = today or date.today()
    this_month = _month_key(ref_day)
    last_month = _prev_month_key(ref_day)

    if user.is_platform_owner:
        overview = registry.platform_overview()
        tenants = registry.all()
        active_users = 0
        total_users = 0
        for t in tenants:
            for u in t.crm.users.all():
                total_users += 1
                if u.active and not u.is_deleted and not t.business.is_suspended:
                    active_users += 1
        if registry.platform_owner is not None and registry.platform_owner.active:
            active_users += 1
            total_users += 1

        by_plan: dict[str, dict[str, int]] = {}
        for b in overview:
            entry = by_plan.setdefault(b["plan"], {"businesses": 0, "active": 0, "deal_value": 0})
            entry["businesses"] += 1
            entry["deal_value"] += b["deal_value"]
            if b["status"] == "active":
                entry["active"] += 1

        ranked = sorted(
            overview,
            key=lambda b: (b["leads"] + b["complaints"] + b["open_tickets"] + b["employees"]),
            reverse=True,
        )
        new_this_month = [b for b in overview if str(b.get("created_at", "")).startswith(this_month)]

        return {
            "scope": "platform_owner",
            "today": ref_day.isoformat(),
            "current_month": this_month,
            "user_name": user.name,
            "role": "Platform Owner",
            "access_notes": (
                "Aggregate platform-level business metrics only. "
                "You do NOT have access to private customer contacts, leads, or invoices inside individual businesses."
            ),
            "platform_totals": {
                "total_businesses": len(overview),
                "active_businesses": sum(1 for b in overview if b["status"] == "active"),
                "trial_businesses": sum(1 for b in overview if b["status"] == "trial"),
                "suspended_businesses": sum(1 for b in overview if b["status"] == "suspended"),
                "new_businesses_this_month": len(new_this_month),
                "active_users": active_users,
                "total_users": total_users,
                "live_sessions": len(registry.active_sessions),
                "total_leads_platform": sum(b["leads"] for b in overview),
                "total_complaints": sum(b["complaints"] for b in overview),
                "total_open_support_tickets": sum(b["open_tickets"] for b in overview),
                "total_subscription_deal_value": sum(b["deal_value"] for b in overview),
            },
            "subscription_plans": by_plan,
            "businesses": [
                {
                    "id": b["business_id"],
                    "name": b["name"],
                    "plan": b["plan"],
                    "status": b["status"],
                    "employees": b["employees"],
                    "leads": b["leads"],
                    "complaints": b["complaints"],
                    "open_tickets": b["open_tickets"],
                    "deal_value": b["deal_value"],
                    "registered_on": b["created_at"],
                }
                for b in ranked[:25]
            ],
        }

    if tenant is None:
        return {"scope": "unavailable", "today": ref_day.isoformat(), "error": "Workspace unavailable"}

    ws = tenant.workspace
    cur = tenant.business.currency
    scorer = LeadRiskScorer()

    def _assignee(uid: Optional[int]) -> str:
        if not uid:
            return "Unassigned"
        m = tenant.crm.users.get(uid, include_deleted=True)
        return m.name if m else "Unknown"

    if user.is_owner:
        analytics = PipelineAnalytics(ws)
        summary = analytics.summary(ref_day, user)
        leads = ws.pipeline.visible_to(user)
        invoices = ws.invoices.visible_to(user)
        contacts = ws.contacts.all()
        pending_fus = ws.followups.pending(user)
        overdue_fus = sorted([f for f in pending_fus if f.is_overdue(ref_day)], key=lambda f: f.due)
        due_today_fus = [f for f in pending_fus if f.due == ref_day.isoformat()]

        def _sales_for_month(mkey: str) -> dict[str, Any]:
            paid = [i for i in invoices if i.status == "paid" and (i.paid_at or i.created_at or i.due_date)[:7] == mkey]
            month_all = [i for i in invoices if (i.created_at or i.due_date)[:7] == mkey]
            month_leads = [l for l in leads if (l.created or "")[:7] == mkey]
            return {
                "month": mkey,
                "paid_invoice_revenue": round(sum(i.total for i in paid), 2),
                "paid_invoices_count": len(paid),
                "total_invoiced": round(sum(i.total for i in month_all), 2),
                "new_leads_count": len(month_leads),
                "won_leads_value": sum(l.value for l in month_leads if l.stage == "Won"),
            }

        risk_leads = []
        for l in leads:
            if l.stage != "Won":
                score, label = scorer.score(l, ref_day)
                risk_leads.append((score, label, l))
        risk_leads.sort(key=lambda x: (x[0], x[2].value), reverse=True)

        customer_totals: dict[str, dict[str, Any]] = {}
        for i in invoices:
            entry = customer_totals.setdefault(i.customer_name, {"paid": 0.0, "billed": 0.0, "invoices": 0})
            entry["billed"] = round(entry["billed"] + i.total, 2)
            entry["invoices"] += 1
            if i.status == "paid":
                entry["paid"] = round(entry["paid"] + i.total, 2)
        for l in leads:
            if l.stage == "Won":
                entry = customer_totals.setdefault(l.company, {"paid": 0.0, "billed": 0.0, "invoices": 0})
                if entry["invoices"] == 0:
                    entry["billed"] += l.value
        top_customers = sorted(
            [{"customer": name, **vals} for name, vals in customer_totals.items()],
            key=lambda x: (x["paid"], x["billed"]),
            reverse=True,
        )[:10]

        pending_invs = sorted(
            [i for i in invoices if i.status in ("draft", "sent", "overdue")],
            key=lambda i: (i.status != "overdue", i.due_date),
        )
        emp_rows = analytics.employee_performance(tenant.crm.users.all(), ref_day)
        emp_rows.sort(key=lambda r: (r["won_value"], r["pipeline_value"]), reverse=True)
        stage_totals = {st: {"count": cnt, "value": val} for st, (cnt, val) in ws.pipeline.totals(user).items()}

        return {
            "scope": "business_owner",
            "today": ref_day.isoformat(),
            "current_month": this_month,
            "previous_month": last_month,
            "user_name": user.name,
            "role": "Business Owner",
            "business": {
                "name": tenant.business.name,
                "plan": tenant.business.plan,
                "status": tenant.business.status,
                "currency": cur,
                "tax_rate_pct": tenant.business.tax_rate,
            },
            "performance": {
                "health_score": summary["health"],
                "health_label": summary["health_label"],
                "total_leads": summary["total"],
                "won_leads": summary["won_count"],
                "won_value": summary["won"],
                "pipeline_value": summary["pipeline"],
                "win_rate_pct": summary["win_rate"],
                "followup_done_pct": summary["followup_done_pct"],
                "total_customers": len(contacts),
                "observations": summary["observations"],
            },
            "monthly_comparison": {
                "this_month": _sales_for_month(this_month),
                "last_month": _sales_for_month(last_month),
            },
            "pipeline_by_stage": stage_totals,
            "lead_sources": [
                {"source": s["name"], "count": s["count"], "share_pct": round(s["share"], 1)}
                for s in summary["sources"]
            ],
            "high_priority_leads": [
                {
                    "name": l.name,
                    "company": l.company,
                    "stage": l.stage,
                    "value": l.value,
                    "source": l.source,
                    "risk_score": score,
                    "risk_label": label,
                    "assigned_to": _assignee(l.assigned_to),
                    "created": l.created,
                }
                for score, label, l in risk_leads[:12]
            ],
            "invoices_summary": summary["invoices"],
            "pending_invoices": [
                {
                    "number": i.number,
                    "customer": i.customer_name,
                    "total": i.total,
                    "due_date": i.due_date,
                    "status": i.status,
                    "assigned_to": _assignee(i.assigned_to),
                }
                for i in pending_invs[:15]
            ],
            "top_customers": top_customers,
            "followups_summary": {
                "pending_count": len(pending_fus),
                "overdue_count": len(overdue_fus),
                "due_today_count": len(due_today_fus),
            },
            "overdue_followups": [
                {"title": f.title, "lead": f.lead, "due": f.due, "assigned_to": _assignee(f.assigned_to)}
                for f in overdue_fus[:12]
            ],
            "due_today_followups": [
                {"title": f.title, "lead": f.lead, "due": f.due, "assigned_to": _assignee(f.assigned_to)}
                for f in due_today_fus[:10]
            ],
            "team_performance": [
                {
                    "name": r["user"].name,
                    "role": r["user"].role_label,
                    "leads": r["leads_count"],
                    "won": r["won_count"],
                    "pipeline_value": r["pipeline_value"],
                    "customers": r["customers_count"],
                    "open_tasks": r["open_tasks"],
                    "overdue_tasks": r["overdue_tasks"],
                    "invoices_collected": r["invoices_collected"],
                }
                for r in emp_rows[:15]
            ],
            "recent_activity": [
                {"time": a["time"], "actor": a["actor_name"], "action": a["action"], "details": a["details"]}
                for a in tenant.crm.log.visible_audit(user, limit=12)
            ],
        }

    my_leads = ws.pipeline.visible_to(user)
    my_pending = ws.followups.pending(user)
    my_overdue = sorted([f for f in my_pending if f.is_overdue(ref_day)], key=lambda f: f.due)
    my_due_today = [f for f in my_pending if f.due == ref_day.isoformat()]
    can_customers = user.has_permission("can_edit_customers")
    can_sales = user.has_permission("can_view_sales") or user.has_permission("can_create_invoices")
    can_reports = user.has_permission("can_view_reports")
    restricted: list[str] = []
    if not can_customers:
        restricted.append("customers/contacts")
    if not can_sales:
        restricted.append("sales/invoices")
    if not can_reports:
        restricted.append("business-wide reports and team metrics")
    else:
        restricted.append("other employees' private records")

    risk_leads_emp = []
    for l in my_leads:
        if l.stage != "Won":
            score, label = scorer.score(l, ref_day)
            risk_leads_emp.append((score, label, l))
    risk_leads_emp.sort(key=lambda x: (x[0], x[2].value), reverse=True)

    ctx: dict[str, Any] = {
        "scope": "employee",
        "today": ref_day.isoformat(),
        "current_month": this_month,
        "user_name": user.name,
        "role": "Employee",
        "business": {"name": tenant.business.name, "currency": cur},
        "permissions": dict(user.permissions),
        "restricted_data": restricted,
        "my_leads_summary": {
            "total_assigned": len(my_leads),
            "pipeline_value": sum(l.value for l in my_leads),
            "won_count": sum(1 for l in my_leads if l.stage == "Won"),
            "by_stage": {st: {"count": cnt, "value": val} for st, (cnt, val) in ws.pipeline.totals(user).items()},
        },
        "my_assigned_leads": [
            {
                "name": l.name,
                "company": l.company,
                "stage": l.stage,
                "value": l.value,
                "source": l.source,
                "created": l.created,
            }
            for l in sorted(my_leads, key=lambda x: x.value, reverse=True)[:15]
        ],
        "my_leads_needing_attention": [
            {
                "name": l.name,
                "company": l.company,
                "stage": l.stage,
                "value": l.value,
                "risk_score": score,
                "risk_label": label,
            }
            for score, label, l in risk_leads_emp[:10]
        ],
        "my_followups_summary": {
            "pending_count": len(my_pending),
            "overdue_count": len(my_overdue),
            "due_today_count": len(my_due_today),
        },
        "my_pending_tasks": [
            {"title": f.title, "lead": f.lead, "due": f.due, "overdue": f.is_overdue(ref_day)}
            for f in sorted(my_pending, key=lambda x: x.due)[:15]
        ],
        "my_recent_activity": [
            {"time": a["time"], "action": a["action"], "details": a["details"]}
            for a in tenant.crm.log.visible_audit(user, limit=12)
        ],
    }

    if can_customers:
        my_contacts = ws.contacts.visible_to(user)
        ctx["my_assigned_customers"] = [
            {"name": c.name, "company": c.company, "email": c.email, "phone": c.phone}
            for c in my_contacts[:15]
        ]
        ctx["my_assigned_customers_count"] = len(my_contacts)

    if can_sales:
        my_invoices = ws.invoices.visible_to(user)
        ctx["my_invoices_summary"] = {
            "total_count": len(my_invoices),
            "paid_total": round(sum(i.total for i in my_invoices if i.status == "paid"), 2),
            "pending_total": round(sum(i.total for i in my_invoices if i.status in ("draft", "sent", "overdue")), 2),
            "overdue_count": sum(1 for i in my_invoices if i.status == "overdue"),
        }
        ctx["my_invoices"] = [
            {"number": i.number, "customer": i.customer_name, "total": i.total, "due_date": i.due_date, "status": i.status}
            for i in my_invoices[:15]
        ]

    return ctx

def _build_system_prompt(user: User, context: dict[str, Any]) -> str:
    ctx_json = json.dumps(context, ensure_ascii=False, separators=(",", ":"))
    return (
        "You are CRM Pro Smart AI Assistant — a helpful, conversational AI analyst embedded inside CRM Pro.\n"
        f"You are speaking with {user.name} (Role: {user.role_label}).\n"
        "Strict rules:\n"
        "1. Always respond clearly and naturally in English using clean Markdown (short paragraphs, bullet lists, bold numbers, and compact tables when helpful).\n"
        "2. Base every factual claim, count, revenue figure, lead, invoice, follow-up, customer, or business metric STRICTLY on the authorized live CRM JSON snapshot below. Never fabricate or guess missing records.\n"
        "3. Enforce role and tenant privacy strictly: NEVER speculate about or claim access to other businesses' private data, restricted permissions, passwords, tokens, or unprovided records. If a user asks for data outside their role/permissions, politely explain that access is restricted.\n"
        "4. You are strictly READ-ONLY. Never execute SQL and never claim you created, edited, updated, or deleted any CRM record.\n"
        "5. Support follow-up questions smoothly using the conversation history.\n"
        "6. Do not dump the raw JSON context unless specifically asked; synthesize actionable insights like ChatGPT or Gemini.\n\n"
        f"AUTHORIZED_LIVE_CRM_CONTEXT:\n{ctx_json}"
    )

def _sanitize_history(raw_history: Any) -> list[dict[str, str]]:
    if not isinstance(raw_history, list):
        return []
    cleaned: list[dict[str, str]] = []
    for entry in raw_history[-MAX_HISTORY_MESSAGES:]:
        if not isinstance(entry, dict):
            continue
        role = entry.get("role")
        content = entry.get("content")
        if role not in ("user", "assistant") or not isinstance(content, str):
            continue
        text = content.strip()
        if not text:
            continue
        cleaned.append({"role": role, "content": text[:MAX_HISTORY_CONTENT_CHARS]})
    return cleaned

def resolve_deploy_chat_url(base_url: str = "") -> str:
    safe_base = _deploy_base_url(base_url)
    return f"{safe_base}/chat/completions"

def _build_deploy_request(
    api_key: str,
    model: str,
    registry: TenantRegistry,
    user: User,
    question: str,
    base_url: str = "",
    history: Any = None,
    tenant: Optional[Tenant] = None,
    today: Optional[date] = None,
    stream: bool = False,
) -> tuple[urllib.request.Request, str]:
    clean_key = (api_key or "").strip()
    if not clean_key:
        raise AssistantError(
            "Deploy.com AI is not configured yet. Please set the DEPLOY_API_KEY environment variable on the server and redeploy.",
            status=503,
        )

    clean_q = (question or "").strip()
    if not clean_q:
        raise AssistantError("Please enter a message.", status=400)
    if len(clean_q) > MAX_QUESTION_CHARS:
        raise AssistantError(f"Message is too long (max {MAX_QUESTION_CHARS} characters).", status=400)

    context = build_crm_context(registry, user, tenant=tenant, today=today)
    chosen_model = (model or "").strip() or DEFAULT_DEPLOY_MODEL
    chat_url = resolve_deploy_chat_url(base_url)

    messages: list[dict[str, str]] = [{"role": "system", "content": _build_system_prompt(user, context)}]
    messages.extend(_sanitize_history(history))
    messages.append({"role": "user", "content": clean_q})

    body = json.dumps(
        {
            "model": chosen_model,
            "messages": messages,
            "temperature": 0.3,
            "max_completion_tokens": 2048,
            "stream": stream,
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        chat_url,
        data=body,
        headers={
            "Authorization": f"Bearer {clean_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if stream else "application/json",
            "User-Agent": "CRMPro-SmartAssistant/2.0",
        },
        method="POST",
    )
    return req, chosen_model

def _map_deploy_http_error(exc: urllib.error.HTTPError, chosen_model: str) -> AssistantError:
    err_body = ""
    try:
        err_body = exc.read().decode("utf-8", errors="replace")
    except Exception:
        err_body = ""
    err_msg = ""
    try:
        parsed_err = json.loads(err_body)
        err_msg = str(parsed_err.get("error", {}).get("message", ""))
    except Exception:
        err_msg = ""
    log.warning("Deploy.com API HTTP %s for model %s: %s", exc.code, chosen_model, err_msg[:200])
    lower_msg = err_msg.lower()
    if exc.code in (401, 403):
        return AssistantError(
            "Deploy.com authentication failed. Please verify the DEPLOY_API_KEY configured on the server.",
            status=502,
        )
    if exc.code in (402, 405) or "insufficient_credit" in lower_msg or "out of balance" in lower_msg:
        return AssistantError(
            "Deploy.com account credits are exhausted. Please top up your Deploy.com balance.",
            status=502,
        )
    if exc.code == 429:
        return AssistantError(
            "Deploy.com rate limit reached. Please wait a moment and try again.",
            status=429,
        )
    if exc.code == 404:
        return AssistantError(
            f"The configured Deploy.com model '{chosen_model}' or endpoint was not found. Verify DEPLOY_MODEL and DEPLOY_BASE_URL.",
            status=502,
        )
    return AssistantError(
        "Deploy.com AI could not generate a response right now. Please try again shortly.",
        status=502,
    )

def _open_deploy_connection(req: urllib.request.Request, chosen_model: str):
    try:
        return urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SECONDS)
    except urllib.error.HTTPError as exc:
        raise _map_deploy_http_error(exc, chosen_model) from None
    except urllib.error.URLError as exc:
        log.warning("Deploy.com API network error: %s", exc.reason)
        raise AssistantError(
            "Could not reach Deploy.com AI service. Please check server connectivity and try again.",
            status=504,
        ) from None
    except TimeoutError:
        raise AssistantError("Deploy.com AI took too long to respond. Please try again.", status=504) from None

def _sse_frame(payload: dict[str, Any]) -> str:
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"

def open_deploy_stream(
    api_key: str,
    model: str,
    registry: TenantRegistry,
    user: User,
    question: str,
    base_url: str = "",
    history: Any = None,
    tenant: Optional[Tenant] = None,
    today: Optional[date] = None,
) -> tuple[Any, str]:
    req, chosen_model = _build_deploy_request(
        api_key=api_key,
        model=model,
        registry=registry,
        user=user,
        question=question,
        base_url=base_url,
        history=history,
        tenant=tenant,
        today=today,
        stream=True,
    )
    resp = _open_deploy_connection(req, chosen_model)
    return resp, chosen_model

def iter_deploy_sse(resp: Any, chosen_model: str, role_label: str) -> Iterator[str]:
    used_model = chosen_model
    emitted_any = False
    try:
        yield _sse_frame({"type": "start", "model": used_model, "role": role_label})
        for raw_line in resp:
            if isinstance(raw_line, bytes):
                line = raw_line.decode("utf-8", errors="replace").strip()
            else:
                line = str(raw_line).strip()
            if not line or line.startswith(":") or not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if not data_str:
                continue
            if data_str == "[DONE]":
                break
            try:
                chunk = json.loads(data_str)
            except ValueError:
                continue
            if chunk.get("error"):
                msg = str(chunk["error"].get("message") if isinstance(chunk["error"], dict) else chunk["error"])
                log.warning("Deploy.com mid-stream error for model %s: %s", chosen_model, msg[:200])
                yield _sse_frame({"type": "error", "error": "Deploy.com AI stopped unexpectedly. Please try again."})
                return
            if chunk.get("model"):
                used_model = str(chunk["model"])
            choices = chunk.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            content = delta.get("content")
            if isinstance(content, str) and content:
                emitted_any = True
                yield _sse_frame({"type": "delta", "content": content})
        if not emitted_any:
            yield _sse_frame(
                {"type": "error", "error": "Deploy.com AI returned an empty response. Please try rephrasing your question."}
            )
            return
        yield _sse_frame({"type": "done", "model": used_model, "role": role_label})
    except TimeoutError:
        yield _sse_frame({"type": "error", "error": "Deploy.com AI stream timed out. Please try again."})
    except Exception as exc:
        log.warning("Deploy.com stream read error: %s", exc)
        yield _sse_frame({"type": "error", "error": "Connection interrupted while streaming from Deploy.com AI."})
    finally:
        try:
            resp.close()
        except Exception:
            pass

def ask_deploy(
    api_key: str,
    model: str,
    registry: TenantRegistry,
    user: User,
    question: str,
    base_url: str = "",
    history: Any = None,
    tenant: Optional[Tenant] = None,
    today: Optional[date] = None,
) -> dict[str, Any]:
    req, chosen_model = _build_deploy_request(
        api_key=api_key,
        model=model,
        registry=registry,
        user=user,
        question=question,
        base_url=base_url,
        history=history,
        tenant=tenant,
        today=today,
        stream=False,
    )
    with _open_deploy_connection(req, chosen_model) as resp:
        raw_resp = resp.read().decode("utf-8", errors="replace")

    try:
        data = json.loads(raw_resp)
        choices = data.get("choices") or []
        reply = str(choices[0]["message"]["content"] or "").strip() if choices else ""
        used_model = str(data.get("model") or chosen_model)
    except Exception as exc:
        log.warning("Unexpected Deploy.com response structure: %s", exc)
        raise AssistantError("Received an unexpected response format from Deploy.com AI.", status=502) from None

    if not reply:
        raise AssistantError("Deploy.com AI returned an empty response. Please try rephrasing your question.", status=502)

    return {
        "reply": reply,
        "model": used_model,
        "role": user.role_label,
    }
