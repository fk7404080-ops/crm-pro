from __future__ import annotations

import json
import logging
from abc import ABC, abstractmethod
from typing import Any, Optional

from .models import (
    Business,
    Complaint,
    ComplaintStatus,
    Contact,
    FollowUp,
    Invoice,
    Lead,
    Note,
    Role,
    Survey,
    Ticket,
    TicketTarget,
    User,
)
from .tenancy import TenantRegistry

log = logging.getLogger("crm_pro.storage")
Rows = dict[str, list[dict[str, Any]]]
PLATFORM = 0

def _normalize_url(url: str) -> str:
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg2://" + url[len("postgresql://") :]
    return url

class StateStorage(ABC):
    def save(self, registry: TenantRegistry) -> None:
        self._write(self._rows_for(registry))

    def load(self, registry: TenantRegistry) -> bool:
        rows = self._read()
        if rows is None:
            return False
        self._restore(rows, registry)
        return True

    @abstractmethod
    def _write(self, rows: Rows) -> None: ...

    @abstractmethod
    def _read(self) -> Optional[Rows]: ...

    @abstractmethod
    def is_alive(self) -> bool: ...

    @property
    @abstractmethod
    def dialect(self) -> str: ...

    @staticmethod
    def _rows_for(registry: TenantRegistry) -> Rows:
        rows: Rows = {
            "businesses": [],
            "users": [],
            "complaints": [],
            "surveys": [],
            "survey_options": [],
            "survey_voters": [],
            "leads": [],
            "notes": [],
            "followups": [],
            "contacts": [],
            "invoices": [],
            "tickets": [],
            "meta": [],
        }
        for tenant in registry.all():
            bid, crm, ws = tenant.business.id, tenant.crm, tenant.workspace
            rows["businesses"].append(
                {
                    "id": bid,
                    "name": tenant.business.name,
                    "deal_value": tenant.business.deal_value,
                    "plan": tenant.business.plan,
                    "status": tenant.business.status,
                    "currency": tenant.business.currency,
                    "tax_rate": tenant.business.tax_rate,
                }
            )
            rows["users"] += [
                {
                    "business_id": bid,
                    "id": u.id,
                    "name": u.name,
                    "email": u.email,
                    "password_hash": u.password_hash,
                    "role": u.role.value,
                    "permissions_json": json.dumps(u.permissions),
                    "active": u.active,
                    "deleted_at": u.deleted_at,
                    "employee_code": u.employee_code,
                    "username": u.username,
                    "department": u.department,
                    "job_title": u.job_title,
                    "phone": u.phone,
                }
                for u in crm.users.all(include_deleted=True)
            ]
            rows["complaints"] += [
                {
                    "business_id": bid,
                    "id": c.id,
                    "user_id": c.user_id,
                    "user_name": c.user_name,
                    "text": c.text,
                    "severity": c.severity,
                    "status": c.status.value,
                }
                for c in crm.complaints.all(include_deleted=True)
            ]
            for s in crm.surveys.all(include_deleted=True):
                rows["surveys"].append({"business_id": bid, "id": s.id, "title": s.title, "deleted_at": s.deleted_at})
                for i, label in enumerate(s.options):
                    rows["survey_options"].append({"business_id": bid, "survey_id": s.id, "position": i, "label": label, "votes": s.votes[i]})
                for uid in sorted(s.voters):
                    rows["survey_voters"].append({"business_id": bid, "survey_id": s.id, "user_id": uid})
            rows["leads"] += [
                {
                    "business_id": bid,
                    "id": l.id,
                    "name": l.name,
                    "company": l.company,
                    "value": l.value,
                    "stage": l.stage,
                    "created": l.created,
                    "source": l.source,
                    "assigned_to": l.assigned_to,
                    "deleted_at": l.deleted_at,
                }
                for l in ws.pipeline.all(include_deleted=True)
            ]
            rows["notes"] += [
                {
                    "business_id": bid,
                    "id": n.id,
                    "text": n.text,
                    "author": n.author,
                    "author_id": n.author_id,
                    "pinned": n.pinned,
                    "deleted_at": n.deleted_at,
                }
                for n in ws.notes.all(include_deleted=True)
            ]
            rows["followups"] += [
                {
                    "business_id": bid,
                    "id": f.id,
                    "title": f.title,
                    "due": f.due,
                    "lead": f.lead,
                    "done": f.done,
                    "assigned_to": f.assigned_to,
                    "created_by": f.created_by,
                }
                for f in ws.followups.all(include_deleted=True)
            ]
            rows["contacts"] += [
                {
                    "business_id": bid,
                    "id": c.id,
                    "name": c.name,
                    "email": c.email,
                    "phone": c.phone,
                    "company": c.company,
                    "assigned_to": c.assigned_to,
                    "deleted_at": c.deleted_at,
                }
                for c in ws.contacts.all(include_deleted=True)
            ]
            rows["invoices"] += [
                {
                    "business_id": bid,
                    "id": inv.id,
                    "number": inv.number,
                    "customer_name": inv.customer_name,
                    "description": inv.description,
                    "amount": inv.amount,
                    "tax_amount": inv.tax_amount,
                    "due_date": inv.due_date,
                    "status": inv.status,
                    "assigned_to": inv.assigned_to,
                    "created_by": inv.created_by,
                    "deleted_at": inv.deleted_at,
                }
                for inv in ws.invoices.all(include_deleted=True)
            ]
            rows["tickets"] += [
                {
                    "business_id": bid,
                    "id": t.id,
                    "author_id": t.author_id,
                    "author_name": t.author_name,
                    "target": t.target.value,
                    "subject": t.subject,
                    "body": t.body,
                    "status": t.status,
                    "reply": t.reply,
                    "replied_by": t.replied_by,
                }
                for t in tenant.tickets.all()
            ]
            for key, repo in (
                ("next_user", crm.users),
                ("next_complaint", crm.complaints),
                ("next_survey", crm.surveys),
                ("next_lead", ws.pipeline),
                ("next_note", ws.notes),
                ("next_followup", ws.followups),
                ("next_contact", ws.contacts),
                ("next_invoice", ws.invoices),
                ("next_ticket", tenant.tickets),
            ):
                rows["meta"].append({"business_id": bid, "key": key, "value": repo.peek_next_id()})
        rows["meta"].append({"business_id": PLATFORM, "key": "next_business", "value": registry.peek_next_id()})
        return rows

    @staticmethod
    def _restore(rows: Rows, registry: TenantRegistry) -> None:
        for r in rows.get("businesses", []):
            registry.add_tenant(
                Business(
                    r["id"],
                    r["name"],
                    r.get("deal_value", 0),
                    plan=r.get("plan", "Starter"),
                    status=r.get("status", "active"),
                    currency=r.get("currency", "USD"),
                    tax_rate=r.get("tax_rate", 0),
                )
            )

        def by_bid(table: str) -> dict[int, list[dict[str, Any]]]:
            out: dict[int, list[dict[str, Any]]] = {}
            for row in rows.get(table, []):
                out.setdefault(row["business_id"], []).append(row)
            return out

        users_b = by_bid("users")
        complaints_b = by_bid("complaints")
        surveys_b = by_bid("surveys")
        options_b = by_bid("survey_options")
        voters_b = by_bid("survey_voters")
        leads_b = by_bid("leads")
        notes_b = by_bid("notes")
        followups_b = by_bid("followups")
        contacts_b = by_bid("contacts")
        invoices_b = by_bid("invoices")
        tickets_b = by_bid("tickets")
        meta_b = by_bid("meta")

        for tenant in registry.all():
            bid, crm, ws = tenant.business.id, tenant.crm, tenant.workspace
            for r in users_b.get(bid, []):
                role = Role.OWNER if r["role"] == "owner" else Role.EMPLOYEE
                perms = json.loads(r.get("permissions_json") or "{}")
                u = User(
                    r["id"],
                    r["name"],
                    r["email"],
                    r["password_hash"],
                    bid,
                    role,
                    perms,
                    bool(r.get("active", True)),
                    employee_code=r.get("employee_code") or "",
                    username=r.get("username") or "",
                    department=r.get("department") or "",
                    job_title=r.get("job_title") or "",
                    phone=r.get("phone") or "",
                )
                if r.get("deleted_at"):
                    u.deleted_at = r["deleted_at"]
                registry.directory.claim(u.email, bid)
                crm.users.add(u)
            for r in complaints_b.get(bid, []):
                crm.complaints.add(Complaint(r["id"], r["user_id"], r["user_name"], r["text"], r["severity"], ComplaintStatus(r["status"])))
            labels: dict[int, list[tuple[str, int]]] = {}
            for r in sorted(options_b.get(bid, []), key=lambda x: (x["survey_id"], x["position"])):
                labels.setdefault(r["survey_id"], []).append((r["label"], r["votes"]))
            voted: dict[int, set[int]] = {}
            for r in voters_b.get(bid, []):
                voted.setdefault(r["survey_id"], set()).add(r["user_id"])
            for r in surveys_b.get(bid, []):
                pairs = labels.get(r["id"], [])
                s = Survey(r["id"], r["title"], [lbl for lbl, _ in pairs])
                s.votes = [cnt for _, cnt in pairs]
                s.voters = voted.get(r["id"], set())
                if r.get("deleted_at"):
                    s.deleted_at = r["deleted_at"]
                crm.surveys.add(s)
            for r in leads_b.get(bid, []):
                l = Lead(r["id"], r["name"], r["company"], r["value"], r["stage"], r["created"], r["source"], r.get("assigned_to"))
                if r.get("deleted_at"):
                    l.deleted_at = r["deleted_at"]
                ws.pipeline.add(l)
            for r in notes_b.get(bid, []):
                n = Note(r["id"], r["text"], r["author"], bool(r["pinned"]), r.get("author_id"))
                if r.get("deleted_at"):
                    n.deleted_at = r["deleted_at"]
                ws.notes.add(n)
            for r in followups_b.get(bid, []):
                ws.followups.add(FollowUp(r["id"], r["title"], r["due"], r["lead"], bool(r["done"]), r.get("assigned_to"), r.get("created_by")))
            for r in contacts_b.get(bid, []):
                c = Contact(r["id"], r["name"], r["email"], r["phone"], r["company"], r.get("assigned_to"))
                if r.get("deleted_at"):
                    c.deleted_at = r["deleted_at"]
                ws.contacts.add(c)
            for r in invoices_b.get(bid, []):
                inv = Invoice(r["id"], r["number"], r["customer_name"], r["description"], r["amount"], r["due_date"], r["status"], r.get("assigned_to"), r.get("tax_amount", 0.0), r.get("created_by"))
                if r.get("deleted_at"):
                    inv.deleted_at = r["deleted_at"]
                ws.invoices.add(inv)
            for r in tickets_b.get(bid, []):
                tenant.tickets.add(Ticket(r["id"], bid, r["author_id"], r["author_name"], TicketTarget(r["target"]), r["subject"], r["body"], r["status"], r["reply"], r["replied_by"]))
            counters = {r["key"]: r["value"] for r in meta_b.get(bid, [])}
            for key, repo in (
                ("next_user", crm.users),
                ("next_complaint", crm.complaints),
                ("next_survey", crm.surveys),
                ("next_lead", ws.pipeline),
                ("next_note", ws.notes),
                ("next_followup", ws.followups),
                ("next_contact", ws.contacts),
                ("next_invoice", ws.invoices),
                ("next_ticket", tenant.tickets),
            ):
                if key in counters:
                    repo.restore_next_id(counters[key])
        plat = {r["key"]: r["value"] for r in meta_b.get(PLATFORM, [])}
        registry.restore_next_id(plat.get("next_business", 1))

class InMemoryStorage(StateStorage):
    def __init__(self) -> None:
        self._rows: Optional[Rows] = None

    @property
    def dialect(self) -> str:
        return "memory"

    def is_alive(self) -> bool:
        return True

    def _write(self, rows: Rows) -> None:
        self._rows = {k: [dict(r) for r in v] for k, v in rows.items()}

    def _read(self) -> Optional[Rows]:
        if self._rows is None:
            return None
        return {k: [dict(r) for r in v] for k, v in self._rows.items()}

class SqlStorage(StateStorage):

    def __init__(self, url: str) -> None:
        from sqlalchemy import (
            Boolean,
            Column,
            Float,
            ForeignKey,
            ForeignKeyConstraint,
            Integer,
            MetaData,
            String,
            Table,
            Text,
            create_engine,
            inspect,
            text,
        )

        self._metadata = MetaData()

        def biz_col():
            return Column("business_id", Integer, ForeignKey("businesses.id", ondelete="CASCADE"), primary_key=True)

        self._tables = [
            Table("businesses", self._metadata, Column("id", Integer, primary_key=True, autoincrement=False), Column("name", String(80), nullable=False), Column("deal_value", Integer, nullable=False, default=0), Column("plan", String(20), nullable=False, default="Starter"), Column("status", String(20), nullable=False, default="active"), Column("currency", String(10), nullable=False, default="USD"), Column("tax_rate", Integer, nullable=False, default=0)),
            Table("users", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("name", String(80), nullable=False), Column("email", String(254), nullable=False, unique=True), Column("password_hash", Text, nullable=False), Column("role", String(20), nullable=False, default="employee"), Column("permissions_json", Text, nullable=False, default="{}"), Column("active", Boolean, nullable=False, default=True), Column("deleted_at", String(40), nullable=True), Column("employee_code", String(24), nullable=False, default=""), Column("username", String(40), nullable=False, default=""), Column("department", String(60), nullable=False, default=""), Column("job_title", String(60), nullable=False, default=""), Column("phone", String(30), nullable=False, default="")),
            Table("complaints", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("user_id", Integer, nullable=False), Column("user_name", String(80), nullable=False), Column("text", Text, nullable=False), Column("severity", Integer, nullable=False), Column("status", String(20), nullable=False)),
            Table("surveys", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("title", String(200), nullable=False), Column("deleted_at", String(40), nullable=True)),
            Table("survey_options", self._metadata, Column("business_id", Integer, primary_key=True), Column("survey_id", Integer, primary_key=True), Column("position", Integer, primary_key=True), Column("label", String(200), nullable=False), Column("votes", Integer, nullable=False, default=0), ForeignKeyConstraint(["business_id", "survey_id"], ["surveys.business_id", "surveys.id"], ondelete="CASCADE")),
            Table("survey_voters", self._metadata, Column("business_id", Integer, primary_key=True), Column("survey_id", Integer, primary_key=True), Column("user_id", Integer, primary_key=True), ForeignKeyConstraint(["business_id", "survey_id"], ["surveys.business_id", "surveys.id"], ondelete="CASCADE")),
            Table("leads", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("name", String(80), nullable=False), Column("company", String(80), nullable=False), Column("value", Integer, nullable=False), Column("stage", String(20), nullable=False), Column("created", String(10), nullable=False), Column("source", String(40), nullable=False), Column("assigned_to", Integer, nullable=True), Column("deleted_at", String(40), nullable=True)),
            Table("notes", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("text", Text, nullable=False), Column("author", String(80), nullable=False), Column("author_id", Integer, nullable=True), Column("pinned", Boolean, nullable=False, default=False), Column("deleted_at", String(40), nullable=True)),
            Table("followups", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("title", String(200), nullable=False), Column("due", String(10), nullable=False), Column("lead", String(80), nullable=False), Column("done", Boolean, nullable=False, default=False), Column("assigned_to", Integer, nullable=True), Column("created_by", Integer, nullable=True)),
            Table("contacts", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("name", String(80), nullable=False), Column("email", String(254), nullable=False), Column("phone", String(30), nullable=False), Column("company", String(80), nullable=False), Column("assigned_to", Integer, nullable=True), Column("deleted_at", String(40), nullable=True)),
            Table("invoices", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("number", String(30), nullable=False), Column("customer_name", String(80), nullable=False), Column("description", String(200), nullable=False), Column("amount", Float, nullable=False, default=0), Column("tax_amount", Float, nullable=False, default=0), Column("due_date", String(10), nullable=False), Column("status", String(20), nullable=False, default="sent"), Column("assigned_to", Integer, nullable=True), Column("created_by", Integer, nullable=True), Column("deleted_at", String(40), nullable=True)),
            Table("tickets", self._metadata, biz_col(), Column("id", Integer, primary_key=True, autoincrement=False), Column("author_id", Integer, nullable=False), Column("author_name", String(80), nullable=False), Column("target", String(20), nullable=False), Column("subject", String(120), nullable=False), Column("body", Text, nullable=False), Column("status", String(20), nullable=False, default="open"), Column("reply", Text, nullable=False, default=""), Column("replied_by", String(80), nullable=False, default="")),
            Table("meta", self._metadata, Column("business_id", Integer, primary_key=True), Column("key", String(40), primary_key=True), Column("value", Integer, nullable=False)),
        ]
        self._engine = create_engine(_normalize_url(url), pool_pre_ping=True, future=True)
        self._metadata.create_all(self._engine)
        self._add_missing_columns(inspect, text)

    def _add_missing_columns(self, inspect, text) -> None:
        migrations = {
            "businesses": [("deal_value", "INTEGER NOT NULL DEFAULT 0"), ("plan", "VARCHAR(20) NOT NULL DEFAULT 'Starter'"), ("status", "VARCHAR(20) NOT NULL DEFAULT 'active'"), ("currency", "VARCHAR(10) NOT NULL DEFAULT 'USD'"), ("tax_rate", "INTEGER NOT NULL DEFAULT 0")],
            "users": [
                ("permissions_json", "TEXT NOT NULL DEFAULT '{}'"),
                ("active", "BOOLEAN NOT NULL DEFAULT TRUE"),
                ("deleted_at", "VARCHAR(40)"),
                ("employee_code", "VARCHAR(24) NOT NULL DEFAULT ''"),
                ("username", "VARCHAR(40) NOT NULL DEFAULT ''"),
                ("department", "VARCHAR(60) NOT NULL DEFAULT ''"),
                ("job_title", "VARCHAR(60) NOT NULL DEFAULT ''"),
                ("phone", "VARCHAR(30) NOT NULL DEFAULT ''"),
            ],
            "leads": [("assigned_to", "INTEGER"), ("deleted_at", "VARCHAR(40)")],
            "contacts": [("assigned_to", "INTEGER"), ("deleted_at", "VARCHAR(40)")],
            "notes": [("author_id", "INTEGER"), ("deleted_at", "VARCHAR(40)")],
            "followups": [("assigned_to", "INTEGER"), ("created_by", "INTEGER")],
            "surveys": [("deleted_at", "VARCHAR(40)")],
        }
        insp = inspect(self._engine)
        existing_tables = set(insp.get_table_names())
        with self._engine.begin() as conn:
            for tbl, cols in migrations.items():
                if tbl not in existing_tables:
                    continue
                present = {c["name"] for c in insp.get_columns(tbl)}
                for col_name, ddl in cols:
                    if col_name not in present:
                        conn.execute(text(f"ALTER TABLE {tbl} ADD COLUMN {col_name} {ddl}"))
                        log.info("Added %s.%s", tbl, col_name)

    @property
    def dialect(self) -> str:
        return self._engine.dialect.name

    def is_alive(self) -> bool:
        from sqlalchemy import text

        try:
            with self._engine.connect() as conn:
                conn.execute(text("SELECT 1"))
            return True
        except Exception:
            return False

    def _write(self, rows: Rows) -> None:
        from sqlalchemy import insert

        with self._engine.begin() as conn:
            for table in reversed(self._tables):
                conn.execute(table.delete())
            for table in self._tables:
                batch = rows.get(table.name, [])
                if batch:
                    conn.execute(insert(table), batch)

    def _read(self) -> Optional[Rows]:
        from sqlalchemy import select

        meta_tbl = next(t for t in self._tables if t.name == "meta")
        with self._engine.connect() as conn:
            if not conn.execute(select(meta_tbl.c.key)).first():
                return None
            return {t.name: [dict(r._mapping) for r in conn.execute(select(t))] for t in self._tables}
