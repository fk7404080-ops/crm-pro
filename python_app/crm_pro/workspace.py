from __future__ import annotations

from datetime import date
from typing import Optional

from .data_structures import AVLTree
from .errors import ForbiddenError, ValidationError
from .models import INVOICE_STATUSES, STAGES, Contact, FollowUp, Invoice, Lead, Note, User
from .repositories import Repository

def _can_see_assigned(record_assigned_to: Optional[int], user: Optional[User]) -> bool:
    if user is None:
        return False
    if user.is_owner:
        return True
    return record_assigned_to == user.id

class Pipeline(Repository[Lead]):
    entity_name = "Lead"

    @staticmethod
    def _check_stage(stage: str) -> None:
        if stage not in STAGES:
            raise ValidationError("Invalid stage.")

    def add_lead(
        self,
        name: str,
        company: str,
        value: int,
        stage: str = "New",
        source: str = "Direct",
        created: Optional[str] = None,
        assigned_to: Optional[int] = None,
        notes: str = "",
    ) -> Lead:
        self._check_stage(stage)
        lead = Lead(
            self.next_id(),
            name,
            company,
            int(value),
            stage,
            created or date.today().isoformat(),
            source,
            int(assigned_to) if assigned_to else None,
            notes,
        )
        return self.add(lead)

    def visible_to(self, user: User) -> list[Lead]:
        return [l for l in self.all() if _can_see_assigned(l.assigned_to, user)]

    def require_visible(self, lead_id: int, user: User) -> Lead:
        lead = self.require(lead_id)
        if not _can_see_assigned(lead.assigned_to, user):
            raise ForbiddenError("You do not have access to this lead.")
        return lead

    def move(self, lead_id: int, stage: str, actor: User) -> Lead:
        self._check_stage(stage)
        lead = self.require_visible(lead_id, actor)
        if not actor.is_owner and not actor.has_permission("can_edit_leads"):
            raise ForbiddenError("You do not have permission to update leads.")
        lead.stage = stage
        return lead

    def assign(self, lead_id: int, assignee_id: Optional[int], actor: User) -> Lead:
        actor.require_owner()
        lead = self.require(lead_id)
        lead.assigned_to = int(assignee_id) if assignee_id else None
        return lead

    def soft_delete_lead(self, lead_id: int, actor: User) -> Lead:
        lead = self.require_visible(lead_id, actor)
        if not actor.is_owner:
            raise ForbiddenError("Only the business owner can delete leads.")
        return self.soft_delete(lead.id)

    def totals(self, user: Optional[User] = None) -> dict[str, tuple[int, int]]:
        items = self.visible_to(user) if user else self.all()
        counts = {s: [0, 0] for s in STAGES}
        for l in items:
            counts[l.stage][0] += 1
            counts[l.stage][1] += l.value
        return {s: (counts[s][0], counts[s][1]) for s in STAGES}

    def grand_total(self, user: Optional[User] = None) -> int:
        items = self.visible_to(user) if user else self.all()
        return sum(l.value for l in items)

    def columns(self, user: Optional[User] = None) -> dict[str, list[Lead]]:
        items = self.visible_to(user) if user else self.all()
        board: dict[str, list[Lead]] = {s: [] for s in STAGES}
        for l in items:
            board[l.stage].append(l)
        for s in STAGES:
            board[s].sort(key=lambda x: -x.id)
        return board

class Notes(Repository[Note]):
    entity_name = "Note"

    def add_note(self, text: str, author: str, author_id: Optional[int] = None) -> Note:
        return self.add(Note(self.next_id(), text, author, False, author_id))

    def require_visible(self, note_id: int, user: User) -> Note:
        note = self.require(note_id)
        if not user.is_owner and note.author_id is not None and note.author_id != user.id:
            raise ForbiddenError("You do not have access to this note.")
        return note

    def toggle_pin(self, note_id: int, actor: User) -> Note:
        note = self.require_visible(note_id, actor)
        note.toggle_pin()
        return note

    def listing(self, query: str = "", user: Optional[User] = None) -> list[Note]:
        q = query.strip().lower()
        items = [
            n
            for n in self.all()
            if (user is None or user.is_owner or n.author_id is None or n.author_id == user.id)
            and (not q or q in n.text.lower() or q in n.author.lower())
        ]
        return sorted(items, key=lambda n: (not n.pinned, -n.id))

class FollowUps(Repository[FollowUp]):
    entity_name = "Follow-up"

    def add_followup(
        self,
        title: str,
        due: str,
        lead: str = "",
        assigned_to: Optional[int] = None,
        created_by: Optional[int] = None,
    ) -> FollowUp:
        try:
            date.fromisoformat(due)
        except ValueError:
            raise ValidationError("Enter a valid due date.") from None
        return self.add(
            FollowUp(self.next_id(), title, due, lead, False, int(assigned_to) if assigned_to else None, created_by)
        )

    def visible_to(self, user: User) -> list[FollowUp]:
        if user.is_owner:
            return self.all()
        return [
            f
            for f in self.all()
            if f.assigned_to == user.id or (f.assigned_to is None and f.created_by == user.id)
        ]

    def complete(self, followup_id: int, actor: User) -> FollowUp:
        item = self.require(followup_id)
        if not actor.is_owner and item.assigned_to != actor.id and item.created_by != actor.id:
            raise ForbiddenError("You do not have access to this follow-up.")
        item.complete()
        return item

    def pending(self, user: Optional[User] = None) -> list[FollowUp]:
        items = self.visible_to(user) if user else self.all()
        return sorted((f for f in items if not f.done), key=lambda f: (f.due, f.id))

    def done_percentage(self, user: Optional[User] = None) -> int:
        items = self.visible_to(user) if user else self.all()
        if not items:
            return 0
        return round(sum(1 for f in items if f.done) * 100 / len(items))

class Contacts(Repository[Contact]):
    entity_name = "Contact"

    def __init__(self) -> None:
        super().__init__()
        self._by_name: AVLTree[tuple[str, int], Contact] = AVLTree()

    def add_contact(
        self, name: str, email: str, phone: str, company: str, assigned_to: Optional[int] = None
    ) -> Contact:
        return self.add(Contact(self.next_id(), name, email, phone, company, int(assigned_to) if assigned_to else None))

    def visible_to(self, user: User) -> list[Contact]:
        return [c for c in self._by_name.values() if not c.is_deleted and _can_see_assigned(c.assigned_to, user)]

    def require_visible(self, contact_id: int, user: User) -> Contact:
        c = self.require(contact_id)
        if not _can_see_assigned(c.assigned_to, user):
            raise ForbiddenError("You do not have access to this customer.")
        return c

    def assign(self, contact_id: int, assignee_id: Optional[int], actor: User) -> Contact:
        actor.require_owner()
        c = self.require(contact_id)
        c.assigned_to = int(assignee_id) if assignee_id else None
        return c

    def listing(self, query: str = "", user: Optional[User] = None) -> list[Contact]:
        q = query.strip().lower()
        items = self.visible_to(user) if user else [c for c in self._by_name.values() if not c.is_deleted]
        if not q:
            return items
        return [c for c in items if q in f"{c.name} {c.email} {c.company} {c.phone}".lower()]

    def _on_add(self, c: Contact) -> None:
        if not c.is_deleted:
            self._by_name.insert((c.name.lower(), c.id), c)

    def _on_remove(self, c: Contact) -> None:
        self._by_name.delete((c.name.lower(), c.id))

    def _on_soft_delete(self, c: Contact) -> None:
        self._by_name.delete((c.name.lower(), c.id))

    def _on_restore(self, c: Contact) -> None:
        self._by_name.insert((c.name.lower(), c.id), c)

class Invoices(Repository[Invoice]):
    entity_name = "Invoice"

    def add_invoice(
        self,
        customer_name: str,
        description: str,
        amount: float,
        due_date: str,
        status: str = "sent",
        assigned_to: Optional[int] = None,
        tax_rate: int = 0,
        created_by: Optional[int] = None,
    ) -> Invoice:
        if status not in INVOICE_STATUSES:
            raise ValidationError("Invalid invoice status.")
        try:
            date.fromisoformat(due_date)
        except ValueError:
            raise ValidationError("Enter a valid due date.") from None
        if float(amount) < 0:
            raise ValidationError("Amount must be non-negative.")
        tax_amount = round(float(amount) * float(tax_rate) / 100.0, 2)
        new_id = self.next_id()
        return self.add(
            Invoice(
                id=new_id,
                number=f"INV-{new_id:04d}",
                customer_name=customer_name,
                description=description,
                amount=float(amount),
                due_date=due_date,
                status=status,
                assigned_to=int(assigned_to) if assigned_to else None,
                tax_amount=tax_amount,
                created_by=created_by,
            )
        )

    def visible_to(self, user: User) -> list[Invoice]:
        if user.is_owner:
            return sorted(self.all(), key=lambda i: -i.id)
        if not user.has_permission("can_view_sales") and not user.has_permission("can_create_invoices"):
            return []
        return sorted((i for i in self.all() if i.assigned_to == user.id or i.created_by == user.id), key=lambda i: -i.id)

    def require_visible(self, inv_id: int, user: User) -> Invoice:
        inv = self.require(inv_id)
        if not user.is_owner and inv.assigned_to != user.id and inv.created_by != user.id:
            raise ForbiddenError("You do not have access to this invoice.")
        return inv

    def update_status(self, inv_id: int, status: str, actor: User) -> Invoice:
        inv = self.require_visible(inv_id, actor)
        if not actor.is_owner and not actor.has_permission("can_create_invoices"):
            raise ForbiddenError("You do not have permission to update invoice status.")
        inv.mark_status(status)
        return inv

    def assign(self, inv_id: int, assignee_id: Optional[int], actor: User) -> Invoice:
        actor.require_owner()
        inv = self.require(inv_id)
        inv.assigned_to = int(assignee_id) if assignee_id else None
        return inv

    def summary(self, user: Optional[User] = None) -> dict[str, float | int]:
        items = self.visible_to(user) if user else self.all()
        return {
            "count": len(items),
            "paid": round(sum(i.total for i in items if i.status == "paid"), 2),
            "pending": round(sum(i.total for i in items if i.status in ("sent", "draft")), 2),
            "overdue": round(sum(i.total for i in items if i.status == "overdue"), 2),
        }

class Workspace:
    def __init__(self) -> None:
        self.pipeline = Pipeline()
        self.notes = Notes()
        self.followups = FollowUps()
        self.contacts = Contacts()
        self.invoices = Invoices()

    def seed_demo_records(
        self, owner_id: Optional[int] = None, employee_ids: Optional[list[int] | int] = None
    ) -> None:
        if len(self.pipeline):
            return
        from datetime import timedelta

        if isinstance(employee_ids, int):
            team = [employee_ids]
        elif employee_ids:
            team = [eid for eid in employee_ids if eid]
        else:
            team = []

        def pick_assignee(idx: int) -> Optional[int]:
            if not team:
                return owner_id
            if idx % 29 == 0:
                return None
            if idx % 17 == 0:
                return owner_id
            return team[idx % len(team)]

        today = date.today()

        def month_back_date(months_ago: int, day: int = 12) -> str:
            idx = today.year * 12 + (today.month - 1) - months_ago
            y, m = idx // 12, (idx % 12) + 1
            return date(y, m, min(day, 26)).isoformat()

        lead_catalog = [
            ("Ethan Gallagher", "Apex Meridian Holdings", 420000, "Won", "Referral", 5),
            ("Sophia Lindqvist", "Nordic Cloud Systems", 315000, "Won", "Website", 5),
            ("Arjun Mehta", "Indus FinTech Group", 265000, "Proposal", "Event", 5),
            ("Camila Morales", "Solstice Energy Corp", 190000, "Qualified", "Outbound", 5),
            ("Daniel Okafor", "Atlas Logistics Global", 240000, "Won", "Partner", 5),
            ("Hannah Takahashi", "Kuroda Robotics", 175000, "Proposal", "Website", 5),
            ("Liam Fitzgerald", "Celtic BioLabs", 145000, "New", "Social", 5),
            ("Nadia Al-Mansoor", "Crescent Aviation", 385000, "Won", "Referral", 5),
            ("Victor Petrov", "Baltic Freight Lines", 160000, "Qualified", "Outbound", 5),
            ("Maya Deshmukh", "Vertex Healthcare", 225000, "Proposal", "Event", 4),
            ("Noah Bennett", "Summit Retail Network", 155000, "Won", "Website", 4),
            ("Amina Hassan", "Horizon Telecom", 295000, "Proposal", "Partner", 4),
            ("Lucas Moreau", "Lumiere Luxury Group", 132000, "Qualified", "Social", 4),
            ("Grace Kim", "HanRiver Semiconductors", 340000, "Won", "Referral", 4),
            ("Sebastian Weber", "Rhine Industrial AG", 210000, "Proposal", "Outbound", 4),
            ("Zara Sheikh", "IndusPay Digital", 128000, "New", "Website", 4),
            ("Mateo Silva", "Andes Mining Tech", 275000, "Qualified", "Event", 4),
            ("Chloe Anderson", "BluePeak Analytics", 185000, "Won", "Referral", 4),
            ("Tariq Mahmood", "GulfPort Maritime", 360000, "Proposal", "Partner", 4),
            ("Olivia Brooks", "Evergreen Food Co", 118000, "Qualified", "Social", 4),
            ("Kenji Watanabe", "Pacific Rail Systems", 290000, "Won", "Event", 3),
            ("Isabella Rossi", "Vela Fashion Group", 142000, "New", "Website", 3),
            ("Hassan Raza", "Crestline Banking", 330000, "Proposal", "Referral", 3),
            ("Emily Carter", "BrightGrid Solar", 205000, "Qualified", "Outbound", 3),
            ("David Novak", "Danube Steel Works", 172000, "Won", "Partner", 3),
            ("Aisha Rahman", "Emerald Pharma", 250000, "Proposal", "Event", 3),
            ("Jack Thompson", "Ironclad Security", 164000, "Qualified", "Website", 3),
            ("Priya Nair", "Deccan AI Labs", 215000, "Won", "Social", 3),
            ("Gabriel Santos", "Verde AgroTech", 138000, "New", "Outbound", 3),
            ("Elena Popov", "Aurora Media Hub", 149000, "Proposal", "Website", 3),
            ("Faisal Qadir", "Falcon Express Cargo", 278000, "Won", "Referral", 3),
            ("Natalie Price", "ClearView Optics", 124000, "Qualified", "Event", 2),
            ("Ryan Murphy", "Harbor Capital", 310000, "Proposal", "Partner", 2),
            ("Sana Farooq", "Pearl Textiles Ltd", 135000, "New", "Social", 2),
            ("Carlos Mendez", "Sierra Construction", 222000, "Won", "Outbound", 2),
            ("Rachel Green", "Oakridge Insurance", 198000, "Proposal", "Website", 2),
            ("Imran Siddiqui", "MetroPower Utilities", 285000, "Qualified", "Referral", 2),
            ("Sofia Conti", "Milano Design House", 116000, "New", "Social", 2),
            ("Andrew Wright", "Sterling Aerospace", 395000, "Proposal", "Event", 2),
            ("Meera Kapoor", "Lotus Hospitality", 152000, "Won", "Partner", 2),
            ("Samuel Boateng", "Savannah Microfinance", 168000, "Qualified", "Outbound", 2),
            ("Julia Fernandez", "Solmar Logistics", 184000, "Proposal", "Website", 2),
            ("Kamran Ali", "SilkRoad E-Commerce", 230000, "Won", "Referral", 2),
            ("Laura Jensen", "Fjord Marine Energy", 268000, "Qualified", "Event", 2),
            ("Ben Harrison", "Keystone Manufacturing", 192000, "New", "Outbound", 1),
            ("Mahnoor Aziz", "Sapphire Diagnostics", 174000, "Proposal", "Website", 1),
            ("Diego Herrera", "Pampa Telecom", 158000, "Qualified", "Social", 1),
            ("Claire Dubois", "Atelier Digital SA", 146000, "Won", "Referral", 1),
            ("Rohan Verma", "Skyline Cloud Ops", 242000, "Proposal", "Partner", 1),
            ("Amna Tariq", "Indus Renewable Power", 308000, "Qualified", "Event", 1),
            ("Matthew Scott", "Beacon Freight Co", 129000, "New", "Website", 1),
            ("Yuki Sato", "Nippon Auto Components", 262000, "Won", "Outbound", 1),
            ("Layla Haddad", "Cedar Realty Group", 188000, "Proposal", "Referral", 1),
            ("Owen Davies", "Cambria Software", 141000, "Qualified", "Social", 1),
            ("Sadia Malik", "Orbit Telecom Services", 214000, "New", "Event", 1),
            ("Peter Kowalski", "Vistula Packaging", 119000, "Qualified", "Outbound", 1),
            ("Grace Osei", "Kora Payments", 204000, "Proposal", "Partner", 0),
            ("Jordan Black", "Titan Tech Partners", 186000, "New", "Website", 0),
            ("Lucas Carter", "Massive Dynamic", 172000, "Qualified", "Referral", 0),
            ("Noah Khan", "Nakatomi Global", 254000, "Proposal", "Event", 0),
            ("Chloe Park", "Soylent Enterprise", 236000, "Won", "Social", 0),
            ("Wyatt Greer", "Gekko & Co Capital", 298000, "Won", "Website", 0),
            ("Ananya Rao", "Quantum Retail", 162000, "New", "Outbound", 0),
            ("Omar Al-Fayed", "RedSea Shipping", 324000, "Proposal", "Partner", 0),
            ("Tessa Morgan", "Cascade BioTech", 178000, "Qualified", "Website", 0),
            ("Zainab Qureshi", "Pinnacle Insurance", 195000, "Proposal", "Referral", 0),
            ("Henry Wallace", "Northwind Energy", 248000, "New", "Event", 0),
            ("Farah Niazi", "Silverline Health", 169000, "Qualified", "Social", 0),
        ]

        for i, (name, company, value, stage, source, months_ago) in enumerate(lead_catalog):
            day = min(26, 3 + ((i * 3) % 23))
            created = (
                (today - timedelta(days=max(1, i % 14))).isoformat()
                if months_ago == 0
                else month_back_date(months_ago, day)
            )
            self.pipeline.add_lead(
                name,
                company,
                value,
                stage,
                source,
                created=created,
                assigned_to=pick_assignee(i),
                notes=f"Enterprise {stage.lower()} opportunity via {source}",
            )

        contact_seeds = [
            ("Ethan Gallagher", "ethan@apexmeridian.com", "+1 415 555 0101", "Apex Meridian Holdings"),
            ("Sophia Lindqvist", "sophia@nordiccloud.io", "+46 8 555 0102", "Nordic Cloud Systems"),
            ("Arjun Mehta", "arjun@indusfintech.com", "+91 22 555 0103", "Indus FinTech Group"),
            ("Daniel Okafor", "daniel@atlaslogistics.co", "+44 20 555 0104", "Atlas Logistics Global"),
            ("Nadia Al-Mansoor", "nadia@crescentair.ae", "+971 4 555 0105", "Crescent Aviation"),
            ("Grace Kim", "grace@hanriversemi.kr", "+82 2 555 0106", "HanRiver Semiconductors"),
            ("Chloe Anderson", "chloe@bluepeak.io", "+1 212 555 0107", "BluePeak Analytics"),
            ("Tariq Mahmood", "tariq@gulfport.com", "+971 4 555 0108", "GulfPort Maritime"),
            ("Kenji Watanabe", "kenji@pacificrail.jp", "+81 3 555 0109", "Pacific Rail Systems"),
            ("Hassan Raza", "hassan@crestlinebank.com", "+92 21 555 0110", "Crestline Banking"),
            ("David Novak", "david@danubesteel.eu", "+43 1 555 0111", "Danube Steel Works"),
            ("Aisha Rahman", "aisha@emeraldpharma.com", "+44 20 555 0112", "Emerald Pharma"),
            ("Priya Nair", "priya@deccanai.com", "+91 80 555 0113", "Deccan AI Labs"),
            ("Faisal Qadir", "faisal@falconexpress.pk", "+92 42 555 0114", "Falcon Express Cargo"),
            ("Ryan Murphy", "ryan@harborcap.com", "+1 617 555 0115", "Harbor Capital"),
            ("Carlos Mendez", "carlos@sierraconstruct.mx", "+52 55 555 0116", "Sierra Construction"),
            ("Andrew Wright", "andrew@sterlingaero.com", "+1 206 555 0117", "Sterling Aerospace"),
            ("Meera Kapoor", "meera@lotushospitality.in", "+91 11 555 0118", "Lotus Hospitality"),
            ("Kamran Ali", "kamran@silkroadshop.com", "+92 21 555 0119", "SilkRoad E-Commerce"),
            ("Claire Dubois", "claire@atelierdigital.fr", "+33 1 555 0120", "Atelier Digital SA"),
            ("Yuki Sato", "yuki@nipponauto.jp", "+81 52 555 0121", "Nippon Auto Components"),
            ("Noah Khan", "noah@nakatomi.com", "+1 310 555 0122", "Nakatomi Global"),
            ("Chloe Park", "chloe@soylent.com", "+1 415 555 0123", "Soylent Enterprise"),
            ("Wyatt Greer", "wyatt@gekko.co", "+1 212 555 0124", "Gekko & Co Capital"),
        ]
        for i, (name, email, phone, company) in enumerate(contact_seeds):
            self.contacts.add_contact(name, email, phone, company, pick_assignee(i))

        invoice_seeds = [
            ("Apex Meridian Holdings", "Annual Enterprise CRM License (250 seats)", 420000, "paid", -25),
            ("Nordic Cloud Systems", "Global Cloud Onboarding & Migration", 315000, "paid", -22),
            ("Atlas Logistics Global", "Multi-Region Rollout Phase 1", 240000, "paid", -18),
            ("Crescent Aviation", "Enterprise SLA & Analytics Suite", 385000, "paid", -14),
            ("HanRiver Semiconductors", "Executive BI Integration", 340000, "paid", -10),
            ("BluePeak Analytics", "Annual Seat Renewal", 185000, "paid", -8),
            ("Pacific Rail Systems", "Operations Portal Deployment", 290000, "paid", -5),
            ("Danube Steel Works", "CRM Core Annual Subscription", 172000, "paid", -4),
            ("Deccan AI Labs", "API Access & Webhook Package", 215000, "paid", -2),
            ("Gekko & Co Capital", "Enterprise Security Module", 298000, "paid", 0),
            ("Indus FinTech Group", "Proposal Implementation Deposit", 132000, "sent", 12),
            ("GulfPort Maritime", "Q1 Customs Module Milestone", 180000, "sent", 15),
            ("Crestline Banking", "SSO & Audit Compliance Add-on", 165000, "sent", 18),
            ("Sterling Aerospace", "Discovery & Architecture Sprint", 98000, "sent", 21),
            ("Harbor Capital", "Phase 2 Analytics Expansion", 140000, "draft", 28),
            ("RedSea Shipping", "Fleet Tracking API License", 162000, "draft", 30),
            ("Vertex Healthcare", "HIPAA Readiness Workshop", 45000, "overdue", -11),
            ("Horizon Telecom", "Legacy Data Migration Deposit", 68000, "overdue", -9),
            ("Nakatomi Global", "SSO Discovery Workshop", 38000, "overdue", -6),
            ("Emerald Pharma", "Dedicated Support Retainer", 52000, "overdue", -3),
        ]
        for i, (customer_name, description, amount, status, offset_days) in enumerate(invoice_seeds):
            due_str = (today + timedelta(days=offset_days)).isoformat()
            self.invoices.add_invoice(customer_name, description, amount, due_str, status, pick_assignee(i), 0, owner_id)

        followup_seeds = [
            ("Finalize SLA terms with Indus FinTech", -3, "Arjun Mehta", False),
            ("Confirm billing contact for Vertex Healthcare", -2, "Maya Deshmukh", False),
            ("Chase overdue deposit from Horizon Telecom", -1, "Amina Hassan", False),
            ("Send security questionnaire to Crestline Banking", 1, "Hassan Raza", False),
            ("Technical demo with RedSea Shipping CTO", 2, "Omar Al-Fayed", False),
            ("Review seat count with Nakatomi Global", 3, "Noah Khan", False),
            ("Pricing walkthrough for Sterling Aerospace", 4, "Andrew Wright", False),
            ("Renewal kickoff with Pinnacle Insurance", 5, "Zainab Qureshi", False),
            ("Quarterly business review with GulfPort", 7, "Tariq Mahmood", False),
            ("Follow up on Harbor Capital draft invoice", 8, "Ryan Murphy", False),
            ("Intro call with Northwind Energy VP Sales", 10, "Henry Wallace", False),
            ("Share case studies with Cascade BioTech", 11, "Tessa Morgan", False),
            ("Contract redline review — Kora Payments", 12, "Grace Osei", False),
            ("Complete onboarding checklist — Apex Meridian", -15, "Ethan Gallagher", True),
            ("Deliver executive training — Nordic Cloud", -12, "Sophia Lindqvist", True),
            ("Close annual renewal — BluePeak Analytics", -9, "Chloe Anderson", True),
            ("Sign MSA — Pacific Rail Systems", -7, "Kenji Watanabe", True),
            ("Archive Q3 pilot notes — Gekko & Co", -5, "Wyatt Greer", True),
        ]
        for i, (title, offset_days, lead, done) in enumerate(followup_seeds):
            due_str = (today + timedelta(days=offset_days)).isoformat()
            fu = self.followups.add_followup(title, due_str, lead, pick_assignee(i), owner_id)
            if done:
                fu.complete()

        note_seeds = [
            ("Q4 target exceeded $12M pipeline. Focus closing top 6 proposal-stage accounts.", "Ali Raza", owner_id, True),
            ("Sterling Aerospace requested custom SOC 2 report before final sign-off.", "Sara Ahmed", team[0] if team else owner_id, True),
            ("Crescent Aviation happy with rollout; exploring 120 additional regional seats.", "Ayesha Siddiqui", team[2] if len(team) > 2 else owner_id, False),
            ("Harbor Capital CFO prefers annual prepay discount of 5%.", "Bilal Khan", team[1] if len(team) > 1 else owner_id, False),
            ("RedSea Shipping needs multi-currency invoicing enabled for EMEA desks.", "Omar Farooq", team[5] if len(team) > 5 else owner_id, False),
            ("Crestline Banking security review scheduled for next Tuesday.", "Usman Malik", team[7] if len(team) > 7 else owner_id, False),
            ("Vertex Healthcare invoice escalation sent to finance lead.", "Hira Javed", team[8] if len(team) > 8 else owner_id, False),
            ("Deccan AI Labs wants webhook retry controls in Q1 roadmap.", "Zainab Noor", team[4] if len(team) > 4 else owner_id, False),
            ("Pacific Rail Systems referred two regional transit prospects.", "Hamza Tariq", team[3] if len(team) > 3 else owner_id, False),
            ("Northwind Energy requested executive briefing deck.", "Maham Iqbal", team[6] if len(team) > 6 else owner_id, False),
            ("Renewal cohort for next quarter is tracking at 94% retention.", "Fatima Shah", team[10] if len(team) > 10 else owner_id, False),
            ("Outbound campaign generated 18 qualified mid-market leads this month.", "Saad Qureshi", team[11] if len(team) > 11 else owner_id, False),
        ]
        for text, author, author_id, pinned in note_seeds:
            n = self.notes.add_note(text, author, author_id)
            if pinned:
                n.toggle_pin()
