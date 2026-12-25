from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from enum import Enum
from typing import Optional

from .errors import ForbiddenError, ValidationError
from .security import PasswordHasher

def _iso_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")

class Role(str, Enum):
    PLATFORM_OWNER = "platform_owner"
    OWNER = "owner"
    EMPLOYEE = "employee"

DEFAULT_EMPLOYEE_PERMISSIONS: dict[str, bool] = {
    "can_edit_leads": True,
    "can_edit_customers": True,
    "can_view_sales": True,
    "can_create_invoices": False,
    "can_view_reports": False,
}

ALL_OWNER_PERMISSIONS: dict[str, bool] = {k: True for k in DEFAULT_EMPLOYEE_PERMISSIONS}

SUBSCRIPTION_PLANS = ("Starter", "Growth", "Enterprise")
BUSINESS_STATUSES = ("active", "trial", "suspended")
INVOICE_STATUSES = ("draft", "sent", "paid", "overdue")
STAGES = ("New", "Qualified", "Proposal", "Won")

@dataclass
class Entity:
    id: int
    deleted_at: Optional[str] = field(default=None, init=False)

    @property
    def is_deleted(self) -> bool:
        return self.deleted_at is not None

    def soft_delete(self, iso_now: Optional[str] = None) -> None:
        self.deleted_at = iso_now or _iso_now()

    def restore(self) -> None:
        self.deleted_at = None

@dataclass
class Business(Entity):
    name: str
    deal_value: int = 0
    plan: str = "Starter"
    status: str = "active"
    currency: str = "USD"
    tax_rate: int = 0
    created_at: str = field(default_factory=_iso_now)

    @property
    def is_suspended(self) -> bool:
        return self.status == "suspended"

@dataclass
class User(Entity):
    name: str
    email: str
    password_hash: str
    business_id: int = 0
    role: Role = Role.EMPLOYEE
    permissions: dict[str, bool] = field(default_factory=dict)
    active: bool = True
    employee_code: str = ""
    username: str = ""
    department: str = ""
    job_title: str = ""
    phone: str = ""
    created_at: str = field(default_factory=_iso_now)
    last_login_at: Optional[str] = None

    def __post_init__(self) -> None:
        if self.role in (Role.OWNER, Role.PLATFORM_OWNER):
            self.permissions = dict(ALL_OWNER_PERMISSIONS)
        else:
            merged = dict(DEFAULT_EMPLOYEE_PERMISSIONS)
            merged.update({k: bool(v) for k, v in (self.permissions or {}).items() if k in DEFAULT_EMPLOYEE_PERMISSIONS})
            self.permissions = merged

    @property
    def is_platform_owner(self) -> bool:
        return self.role is Role.PLATFORM_OWNER

    @property
    def is_owner(self) -> bool:
        return self.role is Role.OWNER

    @property
    def is_employee(self) -> bool:
        return self.role is Role.EMPLOYEE

    @property
    def role_label(self) -> str:
        if self.is_platform_owner:
            return "Platform Owner"
        if self.is_owner:
            return "Business Owner"
        return "Employee"

    def has_permission(self, key: str) -> bool:
        if self.is_owner or self.is_platform_owner:
            return True
        return bool(self.permissions.get(key, False))

    def require_owner(self) -> None:
        if not self.is_owner:
            raise ForbiddenError("Only the business owner can do this.")

    def check_password(self, password: str) -> bool:
        return PasswordHasher.verify(self.password_hash, password)

    def change_password(self, current: str, new_hash: str) -> None:
        if not self.check_password(current):
            raise ForbiddenError("Current password is wrong.")
        self.password_hash = new_hash

    def set_password_hash(self, new_hash: str) -> None:
        self.password_hash = new_hash

class ComplaintStatus(str, Enum):
    OPEN = "open"
    RESOLVED = "resolved"

@dataclass
class Complaint(Entity):
    user_id: int
    user_name: str
    text: str
    severity: int
    status: ComplaintStatus = ComplaintStatus.OPEN
    created_at: str = field(default_factory=_iso_now)

    @property
    def is_open(self) -> bool:
        return self.status is ComplaintStatus.OPEN and not self.is_deleted

    def resolve(self) -> None:
        if not self.is_open:
            raise ValidationError("This complaint is already resolved.")
        self.status = ComplaintStatus.RESOLVED

@dataclass
class Survey(Entity):
    title: str
    options: list[str]
    votes: list[int] = field(init=False)
    voters: set[int] = field(default_factory=set)

    def __post_init__(self) -> None:
        self.votes = [0] * len(self.options)

    def cast_vote(self, user_id: int, option_index: int) -> None:
        if not 0 <= option_index < len(self.options):
            raise ValidationError("Invalid option.")
        if user_id in self.voters:
            raise ValidationError("You have already voted in this survey.")
        self.votes[option_index] += 1
        self.voters.add(user_id)

    def share_text(self) -> str:
        return f"Survey: {self.title}\nOptions: {', '.join(self.options)}"

@dataclass
class Lead(Entity):
    name: str
    company: str
    value: int
    stage: str
    created: str = ""
    source: str = "Direct"
    assigned_to: Optional[int] = None
    notes: str = ""

    def age_in_days(self, today: date) -> int:
        if not self.created:
            return 0
        return (today - date.fromisoformat(self.created)).days

@dataclass
class Note(Entity):
    text: str
    author: str
    pinned: bool = False
    author_id: Optional[int] = None
    created_at: str = field(default_factory=_iso_now)

    def toggle_pin(self) -> None:
        self.pinned = not self.pinned

@dataclass
class FollowUp(Entity):
    title: str
    due: str
    lead: str = ""
    done: bool = False
    assigned_to: Optional[int] = None
    created_by: Optional[int] = None

    def complete(self) -> None:
        self.done = True

    def is_overdue(self, today: date) -> bool:
        return not self.done and not self.is_deleted and self.due < today.isoformat()

@dataclass
class Contact(Entity):
    name: str
    email: str
    phone: str
    company: str
    assigned_to: Optional[int] = None

@dataclass
class Invoice(Entity):
    number: str
    customer_name: str
    description: str
    amount: float
    due_date: str
    status: str = "sent"
    assigned_to: Optional[int] = None
    tax_amount: float = 0.0
    created_by: Optional[int] = None
    created_at: str = field(default_factory=_iso_now)
    paid_at: Optional[str] = None

    @property
    def total(self) -> float:
        return round(float(self.amount) + float(self.tax_amount), 2)

    def mark_status(self, status: str) -> None:
        if status not in INVOICE_STATUSES:
            raise ValidationError("Invalid invoice status.")
        self.status = status
        if status == "paid" and not self.paid_at:
            self.paid_at = _iso_now()
        elif status != "paid":
            self.paid_at = None

@dataclass
class Invitation:
    token: str
    business_id: int
    name: str
    email: str
    permissions: dict[str, bool]
    invited_by: str
    expires_at: float
    created_at: str = field(default_factory=_iso_now)
    accepted_at: Optional[str] = None

    @property
    def is_expired(self) -> bool:
        import time

        return time.time() > self.expires_at

    @property
    def is_accepted(self) -> bool:
        return self.accepted_at is not None

@dataclass
class PasswordResetToken:
    token: str
    user_id: int
    business_id: int
    email: str
    expires_at: float
    created_at: str = field(default_factory=_iso_now)
    used_at: Optional[str] = None

    @property
    def is_valid(self) -> bool:
        import time

        return self.used_at is None and time.time() <= self.expires_at

class TicketTarget(str, Enum):
    OWNER = "owner"
    PLATFORM = "platform"

@dataclass
class Ticket(Entity):
    business_id: int
    author_id: int
    author_name: str
    target: TicketTarget
    subject: str
    body: str
    status: str = "open"
    reply: str = ""
    replied_by: str = ""
    created_at: str = field(default_factory=_iso_now)
