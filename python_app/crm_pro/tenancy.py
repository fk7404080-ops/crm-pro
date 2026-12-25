from __future__ import annotations

import json
import secrets
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional

from .data_structures import HashTable, LRUCache
from .errors import ConflictError, ForbiddenError, NotFoundError, ValidationError
from .identity import Profile
from .models import (
    BUSINESS_STATUSES,
    SUBSCRIPTION_PLANS,
    Business,
    PasswordResetToken,
    Role,
    User,
)
from .security import PasswordHasher, PasswordPolicy
from .services import CRMService
from .support import Tickets
from .workspace import Workspace

def _now_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

class EmailDirectory:
    def __init__(self) -> None:
        self._business_of: HashTable[str, int] = HashTable()

    def claim(self, email: str, business_id: int) -> None:
        clean = email.strip().lower()
        if clean in self._business_of:
            raise ConflictError("This email is already registered.")
        self._business_of.put(clean, business_id)

    def release(self, email: str) -> None:
        self._business_of.remove(email.strip().lower())

    def business_of(self, email: str) -> Optional[int]:
        return self._business_of.get(email.strip().lower())

    def __contains__(self, email: str) -> bool:
        return email.strip().lower() in self._business_of

@dataclass
class Tenant:
    business: Business
    crm: CRMService
    workspace: Workspace = field(default_factory=Workspace)
    tickets: Tickets = field(default_factory=Tickets)
    search_cache: LRUCache = field(default_factory=lambda: LRUCache(64))

class TenantRegistry:
    def __init__(self, operator_email: str = "admin@crm.com") -> None:
        self._tenants: dict[int, Tenant] = {}
        self._next_id = 1
        self.directory = EmailDirectory()
        self.operator_email = (operator_email or "admin@crm.com").strip().lower()
        self.platform_owner: Optional[User] = None
        self.platform_logs: list[dict[str, str]] = []
        self.login_history: list[dict[str, Any]] = []
        self.system_errors: list[dict[str, str]] = []
        self.active_sessions: dict[str, dict[str, Any]] = {}
        self.reset_tokens: dict[str, PasswordResetToken] = {}
        self.backups: list[dict[str, Any]] = []
        self.technical_settings: dict[str, Any] = {
            "allow_new_signups": True,
            "maintenance_banner": "",
            "session_timeout_hours": 8,
        }

    def ensure_platform_owner(self, default_password: str) -> User:
        if self.platform_owner is not None:
            return self.platform_owner
        owner = User(0, "Platform Admin", self.operator_email, PasswordHasher.hash(default_password), 0, Role.PLATFORM_OWNER)
        self.platform_owner = owner
        if owner.email not in self.directory:
            self.directory.claim(owner.email, 0)
        return owner

    def is_operator(self, user: Optional[User]) -> bool:
        return bool(user is not None and user.is_platform_owner)

    def log_platform(self, action: str, details: str = "", actor: str = "Platform") -> None:
        self.platform_logs.insert(0, {"time": _now_str(), "actor": actor, "action": action, "details": details})
        del self.platform_logs[300:]

    def log_error(self, message: str, route: str = "") -> None:
        self.system_errors.insert(0, {"time": _now_str(), "route": route, "message": message[:300]})
        del self.system_errors[200:]

    def register_session(self, sid: str, user: User, ip: str, user_agent: str) -> None:
        self.active_sessions[sid] = {
            "session_id": sid,
            "user_id": user.id,
            "user_name": user.name,
            "email": user.email,
            "role": user.role.value,
            "business_id": user.business_id,
            "ip": ip or "unknown",
            "user_agent": (user_agent or "")[:120],
            "created_at": _now_str(),
            "last_seen_at": _now_str(),
        }

    def touch_session(self, sid: str) -> None:
        if sid in self.active_sessions:
            self.active_sessions[sid]["last_seen_at"] = _now_str()

    def revoke_session(self, sid: str) -> None:
        self.active_sessions.pop(sid, None)

    def revoke_user_sessions(self, business_id: int, user_id: int, except_sid: Optional[str] = None) -> None:
        for sid in list(self.active_sessions):
            meta = self.active_sessions[sid]
            if meta["business_id"] == business_id and meta["user_id"] == user_id and sid != except_sid:
                del self.active_sessions[sid]

    def sessions_for_user(self, user: User) -> list[dict[str, Any]]:
        if user.is_platform_owner:
            return list(self.active_sessions.values())
        if user.is_owner:
            return [s for s in self.active_sessions.values() if s["business_id"] == user.business_id]
        return [
            s
            for s in self.active_sessions.values()
            if s["business_id"] == user.business_id and s["user_id"] == user.id
        ]

    def peek_next_id(self) -> int:
        return self._next_id

    def restore_next_id(self, value: int) -> None:
        self._next_id = max(self._next_id, value)

    def get(self, business_id: Optional[int]) -> Optional[Tenant]:
        return self._tenants.get(int(business_id)) if business_id else None

    def all(self) -> list[Tenant]:
        return list(self._tenants.values())

    def __len__(self) -> int:
        return len(self._tenants)

    def get_user(self, business_id: Optional[int], user_id: Optional[int]) -> Optional[User]:
        if business_id == 0 and user_id == 0:
            return self.platform_owner
        tenant = self.get(business_id)
        if tenant is None or user_id is None:
            return None
        return tenant.crm.users.get(user_id)

    def add_tenant(self, business: Business) -> Tenant:
        tenant = Tenant(business, CRMService(business.id, self.directory))
        self._tenants[business.id] = tenant
        self.restore_next_id(business.id + 1)
        return tenant

    def platform_overview(self) -> list[dict[str, Any]]:
        rows = []
        for t in self.all():
            users = t.crm.users.all()
            owner = next((u.email for u in users if u.is_owner), "")
            rows.append(
                {
                    "business_id": t.business.id,
                    "name": t.business.name,
                    "owner_email": owner,
                    "employees": sum(1 for u in users if u.is_employee),
                    "leads": len(t.workspace.pipeline),
                    "complaints": len(t.crm.complaints),
                    "open_tickets": t.tickets.open_count(),
                    "deal_value": t.business.deal_value,
                    "plan": t.business.plan,
                    "status": t.business.status,
                    "created_at": t.business.created_at[:10],
                }
            )
        return sorted(rows, key=lambda r: r["business_id"])

    def set_subscription(
        self,
        business_id: int,
        plan: Optional[str] = None,
        status: Optional[str] = None,
        deal_value: Optional[int] = None,
    ) -> Business:
        tenant = self.get(business_id)
        if tenant is None:
            raise NotFoundError("Business not found.")
        if plan is not None:
            if plan not in SUBSCRIPTION_PLANS:
                raise ValidationError("Invalid plan.")
            tenant.business.plan = plan
        if status is not None:
            if status not in BUSINESS_STATUSES:
                raise ValidationError("Invalid status.")
            tenant.business.status = status
            if status == "suspended":
                for sid in list(self.active_sessions):
                    if self.active_sessions[sid]["business_id"] == tenant.business.id:
                        del self.active_sessions[sid]
        if deal_value is not None:
            tenant.business.deal_value = max(0, int(deal_value))
        self.log_platform(
            "business.updated",
            f"Updated {tenant.business.name}: plan={tenant.business.plan}, status={tenant.business.status}, worth={tenant.business.deal_value}",
        )
        return tenant.business

    def open_business(
        self,
        business_name: str,
        owner_name: str,
        email: str,
        password: str,
        plan: str = "Starter",
        status: str = "active",
        deal_value: int = 0,
        bypass_signup_toggle: bool = False,
    ) -> User:
        if not self.technical_settings["allow_new_signups"] and not bypass_signup_toggle:
            raise ForbiddenError("New business registrations are currently paused.")
        clean_name = business_name.strip() or f"{owner_name.strip() or 'My'}'s business"
        if len(clean_name) > 80:
            raise ValidationError("Business name is too long.")
        business = Business(self._next_id, clean_name, deal_value=deal_value, plan=plan, status=status)
        tenant = Tenant(business, CRMService(business.id, self.directory))
        owner = tenant.crm.register(owner_name, email, password, Role.OWNER)
        self._tenants[business.id] = tenant
        self._next_id = business.id + 1
        self.log_platform("business.registered", f"Registered business '{business.name}' ({owner.email})")
        return owner

    def login(self, email: str, password: str, ip: str = "", user_agent: str = "") -> User:
        clean_email = email.strip().lower()
        bid = self.directory.business_of(clean_email)
        if bid == 0 and self.platform_owner is not None and self.platform_owner.email == clean_email:
            if not self.platform_owner.check_password(password):
                self.login_history.insert(0, {"time": _now_str(), "email": clean_email, "business": "Platform", "ip": ip, "success": False, "reason": "Invalid credentials"})
                raise ForbiddenError("Wrong email or password.")
            self.login_history.insert(0, {"time": _now_str(), "email": clean_email, "business": "Platform", "ip": ip, "success": True, "reason": "Platform Owner sign-in"})
            self.log_platform("platform.login", f"Platform Owner signed in from {ip or 'unknown'}", self.platform_owner.name)
            return self.platform_owner
        tenant = self.get(bid)
        if tenant is None:
            self.login_history.insert(0, {"time": _now_str(), "email": clean_email, "business": "-", "ip": ip, "success": False, "reason": "Unknown email"})
            raise ForbiddenError("Wrong email or password.")
        if tenant.business.is_suspended:
            self.login_history.insert(0, {"time": _now_str(), "email": clean_email, "business": tenant.business.name, "ip": ip, "success": False, "reason": "Business suspended"})
            raise ForbiddenError("This business account is suspended. Contact platform support.")
        user = tenant.crm.login(clean_email, password, ip=ip, user_agent=user_agent)
        self.login_history.insert(0, {"time": _now_str(), "email": user.email, "business": tenant.business.name, "ip": ip, "success": True, "reason": f"{user.role_label} sign-in"})
        del self.login_history[300:]
        return user

    def sign_in_with_identity(self, profile: Profile) -> User:
        clean_email = profile.email.strip().lower()
        bid = self.directory.business_of(clean_email)
        if bid == 0 and self.platform_owner is not None and self.platform_owner.email == clean_email:
            return self.platform_owner
        existing = self.get(bid)
        if existing is not None:
            if existing.business.is_suspended:
                raise ForbiddenError("This business account is suspended. Contact platform support.")
            return existing.crm.sign_in_with_identity(profile)
        if not self.technical_settings["allow_new_signups"]:
            raise ForbiddenError("New business registrations are currently paused.")
        name = profile.name or clean_email.split("@")[0]
        business = Business(self._next_id, f"{name}'s business")
        tenant = Tenant(business, CRMService(business.id, self.directory))
        owner = tenant.crm.sign_in_with_identity(profile, Role.OWNER)
        self._tenants[business.id] = tenant
        self._next_id = business.id + 1
        return owner

    def request_password_reset(self, email: str) -> Optional[PasswordResetToken]:
        clean_email = email.strip().lower()
        bid = self.directory.business_of(clean_email)
        if bid is None:
            return None
        user = self.platform_owner if bid == 0 else self.get(bid).crm.users.by_email(clean_email)  # type: ignore[union-attr]
        if user is None:
            return None
        token = secrets.token_urlsafe(24)
        rec = PasswordResetToken(token=token, user_id=user.id, business_id=user.business_id, email=user.email, expires_at=time.time() + 1800)
        self.reset_tokens[token] = rec
        self.log_platform("auth.reset_requested", f"Password reset requested for business #{user.business_id}")
        return rec

    def complete_password_reset(self, token: str, new_password: str, confirm: str) -> User:
        rec = self.reset_tokens.get(token)
        if rec is None or not rec.is_valid:
            raise ValidationError("This password reset link is invalid or expired.")
        if new_password != confirm:
            raise ValidationError("The new passwords do not match.")
        PasswordPolicy.check(new_password)
        user = self.get_user(rec.business_id, rec.user_id)
        if user is None:
            raise NotFoundError("Account not found.")
        user.set_password_hash(PasswordHasher.hash(new_password))
        rec.used_at = _now_str()
        self.revoke_user_sessions(user.business_id, user.id)
        return user

    def find_invitation(self, token: str):
        for t in self.all():
            if token in t.crm.invitations:
                return t, t.crm.invitations[token]
        return None

    def create_backup(self, actor_name: str = "Platform Owner") -> dict[str, Any]:
        payload_obj = {
            "created_at": datetime.now(timezone.utc).isoformat(),
            "created_by": actor_name,
            "version": "3.0.0",
            "businesses": [
                {
                    "id": t.business.id,
                    "name": t.business.name,
                    "plan": t.business.plan,
                    "status": t.business.status,
                    "deal_value": t.business.deal_value,
                    "users_count": len(t.crm.users.all()),
                    "leads_count": len(t.workspace.pipeline.all()),
                    "contacts_count": len(t.workspace.contacts.all()),
                    "invoices_count": len(t.workspace.invoices.all()),
                    "complaints_count": len(t.crm.complaints.all()),
                }
                for t in self.all()
            ],
        }
        snap = {
            "id": f"BKP-{len(self.backups) + 1:04d}",
            "created_at": _now_str(),
            "business_count": len(payload_obj["businesses"]),
            "user_count": sum(b["users_count"] for b in payload_obj["businesses"]),
            "payload": json.dumps(payload_obj, indent=2),
        }
        self.backups.insert(0, snap)
        del self.backups[20:]
        self.log_platform("backup.created", f"Created backup {snap['id']} ({snap['business_count']} businesses)", actor_name)
        return snap

    def open_demo_businesses(self, password: str) -> bool:
        created_any = False

        if "ali@crm.com" not in self.directory:
            owner = self.open_business(
                "Nexus Enterprise Group",
                "Ali Raza",
                "ali@crm.com",
                password,
                plan="Enterprise",
                status="active",
                deal_value=48000,
                bypass_signup_toggle=True,
            )
            owner.employee_code = "OWN-001"
            owner.username = "ali.raza"
            owner.department = "Executive"
            owner.job_title = "Managing Director"
            owner.phone = "+1 415 555 0001"

            t1 = self._tenants[owner.business_id]
            specs = [
                ("Sara Ahmed", "sara@crm.com", "EMP-1001", "sara.ahmed", "Enterprise Sales", "Senior Account Executive", "+1 415 555 1001", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": True, "can_view_reports": False}),
                ("Bilal Khan", "bilal@crm.com", "EMP-1002", "bilal.khan", "Key Accounts", "Account Executive", "+1 415 555 1002", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": False, "can_view_reports": False}),
                ("Ayesha Siddiqui", "ayesha@crm.com", "EMP-1003", "ayesha.siddiqui", "Enterprise Sales", "Regional Sales Manager", "+1 415 555 1003", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": True, "can_view_reports": True}),
                ("Hamza Tariq", "hamza@crm.com", "EMP-1004", "hamza.tariq", "Mid-Market Sales", "Sales Specialist", "+1 415 555 1004", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": False, "can_view_reports": False}),
                ("Zainab Noor", "zainab@crm.com", "EMP-1005", "zainab.noor", "Customer Success", "CS Team Lead", "+1 415 555 1005", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": True, "can_view_reports": False}),
                ("Omar Farooq", "omar@crm.com", "EMP-1006", "omar.farooq", "Strategic Partnerships", "Partner Manager", "+1 415 555 1006", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": False, "can_view_reports": False}),
                ("Maham Iqbal", "maham@crm.com", "EMP-1007", "maham.iqbal", "Inside Sales", "Business Development Rep", "+1 415 555 1007", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": False, "can_view_reports": False}),
                ("Usman Malik", "usman@crm.com", "EMP-1008", "usman.malik", "Enterprise Sales", "Solutions Consultant", "+1 415 555 1008", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": False, "can_view_reports": True}),
                ("Hira Javed", "hira@crm.com", "EMP-1009", "hira.javed", "Finance & Billing", "Billing Specialist", "+1 415 555 1009", {"can_edit_leads": False, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": True, "can_view_reports": True}),
                ("Daniyal Raza", "daniyal@crm.com", "EMP-1010", "daniyal.raza", "Mid-Market Sales", "Account Executive", "+1 415 555 1010", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": False, "can_view_reports": False}),
                ("Fatima Shah", "fatima@crm.com", "EMP-1011", "fatima.shah", "Customer Success", "Renewal Manager", "+1 415 555 1011", {"can_edit_leads": True, "can_edit_customers": True, "can_view_sales": True, "can_create_invoices": True, "can_view_reports": False}),
                ("Saad Qureshi", "saad@crm.com", "EMP-1012", "saad.qureshi", "Inside Sales", "Lead Qualifier", "+1 415 555 1012", {"can_edit_leads": True, "can_edit_customers": False, "can_view_sales": False, "can_create_invoices": False, "can_view_reports": False}),
            ]
            employees = []
            for name, email, code, uname, dept, title, phone, perms in specs:
                if email in self.directory:
                    continue
                employees.append(
                    t1.crm.add_employee(
                        owner,
                        name,
                        email,
                        password,
                        perms,
                        employee_code=code,
                        username=uname,
                        department=dept,
                        job_title=title,
                        phone=phone,
                    )
                )
            t1.workspace.seed_demo_records(owner.id, [e.id for e in employees])

            if len(employees) > 10:
                t1.crm.file_complaint(employees[0], "Export CSV button wraps on narrow tablet viewports", 2)
                t1.crm.file_complaint(employees[1], "Customer phone search needs country code normalization", 3)
                t1.crm.file_complaint(employees[3], "Bulk stage update confirmation modal missing keyboard Esc", 1)
                t1.crm.file_complaint(employees[4], "Delayed webhook notification on overdue invoice", 4)
                t1.crm.file_complaint(employees[8], "Tax rounding preview differs by $0.01 on split billing", 5)
                t1.crm.file_complaint(employees[10], "Follow-up reminder email arrived 10 minutes late", 2)
            t1.crm.create_survey("Q1 Platform Feature Priority", ["Mobile push alerts", "Automated invoice reminders", "Calendar sync", "Custom dashboards"], owner)
            t1.crm.create_survey("Team Workflow Check-In", ["Very smooth", "Needs minor tweaks", "Too many manual steps"], owner)
            if len(employees) > 8:
                t1.tickets.file(employees[0], "Read-only access to quarterly reports", "Can I receive read-only visibility into the Q4 sales summary?")
                t1.tickets.file(employees[2], "Regional territory filter request", "Helpful to filter leads by EMEA vs APAC regions.")
                t1.tickets.file(employees[8], "Recurring invoice template", "Can we save default payment terms for Enterprise renewals?")
                t1.tickets.file(employees[5], "Partner portal SSO setup", "Checking timeline for SAML 2.0 partner logins.")
            t1.tickets.file(owner, "Custom domain mapping", "How do we connect crm.nexusenterprise.example?")
            created_any = True

        if "zain@apex.com" not in self.directory:
            owner2 = self.open_business("Apex Logistics", "Zain", "zain@apex.com", password, plan="Enterprise", status="active", deal_value=12000, bypass_signup_toggle=True)
            owner2.employee_code = "OWN-001"
            owner2.username = "zain.apex"
            owner2.department = "Executive"
            owner2.job_title = "Operations Director"
            t2 = self._tenants[owner2.business_id]
            t2.workspace.pipeline.add_lead("Omar Tariq", "NorthStar Freight", 280000, "Proposal", "Website", assigned_to=owner2.id)
            t2.workspace.contacts.add_contact("Omar Tariq", "omar@northstar.co", "+1 555 0240", "NorthStar Freight", assigned_to=owner2.id)
            t2.workspace.invoices.add_invoice("NorthStar Freight", "Q4 Fleet Tracking Plan", 64000, "2026-12-29", "sent", owner2.id, 0, owner2.id)
            created_any = True

        return created_any
