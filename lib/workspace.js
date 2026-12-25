import { AVLTree } from "./dataStructures.js";
import { canAccessDocument, requireDocumentAccess } from "./documents.js";
import { ForbiddenError, ValidationError } from "./errors.js";
import { Contact, DocumentRecord, FollowUp, INVOICE_STATUSES, Invoice, Lead, Note, STAGES } from "./models.js";
import { Repository } from "./repositories.js";

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function canSeeAssigned(record, user) {
  if (!user) return false;
  if (user.isOwner) return true;
  return record.assignedTo === user.id;
}

export class Pipeline extends Repository {
  constructor() {
    super("Lead");
  }

  _checkStage(stage) {
    if (!STAGES.includes(stage)) throw new ValidationError("Invalid stage.");
  }

  addLead(name, company, value, stage = "New", source = "Direct", created = null, assignedTo = null, notes = "") {
    this._checkStage(stage);
    const lead = new Lead(
      this.nextId(),
      name,
      company,
      Number(value) || 0,
      stage,
      created || todayIso(),
      source,
      assignedTo ? Number(assignedTo) : null,
      notes,
    );
    return this.add(lead);
  }

  visibleTo(user) {
    return this.all().filter((l) => canSeeAssigned(l, user));
  }

  requireVisible(leadId, user) {
    const lead = this.require(leadId);
    if (!canSeeAssigned(lead, user)) {
      throw new ForbiddenError("You do not have access to this lead.");
    }
    return lead;
  }

  move(leadId, stage, actor) {
    this._checkStage(stage);
    const lead = this.requireVisible(leadId, actor);
    if (!actor.isOwner && !actor.hasPermission("canEditLeads")) {
      throw new ForbiddenError("You do not have permission to update leads.");
    }
    lead.stage = stage;
    return lead;
  }

  assign(leadId, assigneeId, actor) {
    actor.requireOwner();
    const lead = this.require(leadId);
    lead.assignedTo = assigneeId ? Number(assigneeId) : null;
    return lead;
  }

  softDeleteLead(leadId, actor) {
    const lead = this.requireVisible(leadId, actor);
    if (!actor.isOwner) {
      throw new ForbiddenError("Only the business owner can delete leads.");
    }
    return this.softDelete(lead.id);
  }

  totals(user = null) {
    const list = user ? this.visibleTo(user) : this.all();
    const out = {};
    for (const s of STAGES) out[s] = [0, 0];
    for (const l of list) {
      out[l.stage][0] += 1;
      out[l.stage][1] += l.value;
    }
    return out;
  }

  grandTotal(user = null) {
    const list = user ? this.visibleTo(user) : this.all();
    return list.reduce((sum, l) => sum + l.value, 0);
  }

  columns(user = null) {
    const list = user ? this.visibleTo(user) : this.all();
    const board = {};
    for (const s of STAGES) board[s] = [];
    for (const l of list) board[l.stage].push(l);
    for (const s of STAGES) board[s].sort((a, b) => b.id - a.id);
    return board;
  }
}

export class Notes extends Repository {
  constructor() {
    super("Note");
  }

  addNote(text, author, authorId = null) {
    return this.add(new Note(this.nextId(), text, author, false, authorId));
  }

  togglePin(noteId, actor) {
    const note = this.requireVisible(noteId, actor);
    note.togglePin();
    return note;
  }

  requireVisible(noteId, user) {
    const note = this.require(noteId);
    if (!user.isOwner && note.authorId !== null && note.authorId !== user.id) {
      throw new ForbiddenError("You do not have access to this note.");
    }
    return note;
  }

  listing(query = "", user = null) {
    const q = String(query || "").trim().toLowerCase();
    return this.all()
      .filter((n) => !user || user.isOwner || n.authorId === null || n.authorId === user.id)
      .filter((n) => !q || n.text.toLowerCase().includes(q) || n.author.toLowerCase().includes(q))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.id - a.id;
      });
  }
}

export class FollowUps extends Repository {
  constructor() {
    super("Follow-up");
  }

  addFollowUp(title, due, lead = "", assignedTo = null, createdBy = null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(due || ""))) {
      throw new ValidationError("Enter a valid due date.");
    }
    return this.add(
      new FollowUp(
        this.nextId(),
        title,
        due,
        lead,
        false,
        assignedTo ? Number(assignedTo) : null,
        createdBy,
      ),
    );
  }

  visibleTo(user) {
    if (user.isOwner) return this.all();
    return this.all().filter((f) => f.assignedTo === user.id || (f.assignedTo === null && f.createdBy === user.id));
  }

  complete(followupId, actor) {
    const item = this.require(followupId);
    if (!actor.isOwner && item.assignedTo !== actor.id && item.createdBy !== actor.id) {
      throw new ForbiddenError("You do not have access to this follow-up.");
    }
    item.complete();
    return item;
  }

  pending(user = null) {
    const list = user ? this.visibleTo(user) : this.all();
    return list
      .filter((f) => !f.done)
      .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.id - b.id));
  }

  donePercentage(user = null) {
    const list = user ? this.visibleTo(user) : this.all();
    if (!list.length) return 0;
    const doneCount = list.filter((f) => f.done).length;
    return Math.round((doneCount * 100) / list.length);
  }
}

export class Contacts extends Repository {
  constructor() {
    super("Contact");
    this._byName = new AVLTree();
  }

  addContact(name, email, phone, company, assignedTo = null) {
    return this.add(
      new Contact(this.nextId(), name, email, phone, company, assignedTo ? Number(assignedTo) : null),
    );
  }

  visibleTo(user) {
    return this._byName.values().filter((c) => !c.isDeleted && canSeeAssigned(c, user));
  }

  requireVisible(contactId, user) {
    const c = this.require(contactId);
    if (!canSeeAssigned(c, user)) {
      throw new ForbiddenError("You do not have access to this customer.");
    }
    return c;
  }

  assign(contactId, assigneeId, actor) {
    actor.requireOwner();
    const c = this.require(contactId);
    c.assignedTo = assigneeId ? Number(assigneeId) : null;
    return c;
  }

  listing(query = "", user = null) {
    const q = String(query || "").trim().toLowerCase();
    const list = user ? this.visibleTo(user) : this._byName.values().filter((c) => !c.isDeleted);
    if (!q) return list;
    return list.filter((c) => `${c.name} ${c.email} ${c.company} ${c.phone}`.toLowerCase().includes(q));
  }

  _onAdd(c) {
    if (!c.isDeleted) this._byName.insert([c.name.toLowerCase(), c.id], c);
  }

  _onRemove(c) {
    this._byName.delete([c.name.toLowerCase(), c.id]);
  }

  _onSoftDelete(c) {
    this._byName.delete([c.name.toLowerCase(), c.id]);
  }

  _onRestore(c) {
    this._byName.insert([c.name.toLowerCase(), c.id], c);
  }
}

export class Invoices extends Repository {
  constructor() {
    super("Invoice");
  }

  nextNumber() {
    return `INV-${String(this.peekNextId()).padStart(4, "0")}`;
  }

  addInvoice({ customerName, description, amount, dueDate, status = "sent", assignedTo = null, taxRate = 0, createdBy = null }) {
    if (!INVOICE_STATUSES.includes(status)) throw new ValidationError("Invalid invoice status.");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate || ""))) {
      throw new ValidationError("Enter a valid due date.");
    }
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt < 0) throw new ValidationError("Amount must be a non-negative number.");
    const taxAmount = Math.round(amt * (Number(taxRate) || 0) * 100) / 10000;
    const inv = new Invoice(
      this.nextId(),
      `INV-${String(this.peekNextId() - 1).padStart(4, "0")}`,
      customerName,
      description,
      amt,
      dueDate,
      status,
      assignedTo ? Number(assignedTo) : null,
      null,
      null,
      taxAmount,
      createdBy,
    );
    return this.add(inv);
  }

  visibleTo(user) {
    if (user.isOwner) return this.all().sort((a, b) => b.id - a.id);
    if (!user.hasPermission("canViewSales") && !user.hasPermission("canCreateInvoices")) return [];
    return this.all()
      .filter((inv) => inv.assignedTo === user.id || inv.createdBy === user.id)
      .sort((a, b) => b.id - a.id);
  }

  requireVisible(invId, user) {
    const inv = this.require(invId);
    if (!user.isOwner && inv.assignedTo !== user.id && inv.createdBy !== user.id) {
      throw new ForbiddenError("You do not have access to this invoice.");
    }
    return inv;
  }

  updateStatus(invId, status, actor) {
    const inv = this.requireVisible(invId, actor);
    if (!actor.isOwner && !actor.hasPermission("canCreateInvoices")) {
      throw new ForbiddenError("You do not have permission to update invoice status.");
    }
    inv.markStatus(status);
    return inv;
  }

  assign(invId, assigneeId, actor) {
    actor.requireOwner();
    const inv = this.require(invId);
    inv.assignedTo = assigneeId ? Number(assigneeId) : null;
    return inv;
  }

  summary(user = null) {
    const list = user ? this.visibleTo(user) : this.all();
    return {
      count: list.length,
      paid: list.filter((i) => i.status === "paid").reduce((s, i) => s + i.total, 0),
      pending: list.filter((i) => i.status === "sent" || i.status === "draft").reduce((s, i) => s + i.total, 0),
      overdue: list.filter((i) => i.status === "overdue").reduce((s, i) => s + i.total, 0),
    };
  }
}

export class Documents extends Repository {
  constructor() {
    super("Document");
  }

  addDocument(payload) {
    return this.add(new DocumentRecord(this.nextId(), payload));
  }

  visibleTo(tenant, user, { type = "", recordId = null, q = "" } = {}) {
    const query = String(q || "").trim().toLowerCase();
    return this.all()
      .filter((d) => canAccessDocument(tenant, d, user))
      .filter((d) => !type || d.recordType === type)
      .filter((d) => recordId === null || d.recordId === Number(recordId))
      .filter(
        (d) =>
          !query ||
          `${d.originalName} ${d.category} ${d.notes} ${d.uploadedByName}`.toLowerCase().includes(query),
      )
      .sort((a, b) => b.id - a.id);
  }

  requireVisible(tenant, docId, user) {
    const doc = this.require(docId);
    return requireDocumentAccess(tenant, doc, user);
  }
}

export class Workspace {
  constructor() {
    this.pipeline = new Pipeline();
    this.notes = new Notes();
    this.followups = new FollowUps();
    this.contacts = new Contacts();
    this.invoices = new Invoices();
    this.documents = new Documents();
  }

  seedDemoRecords(ownerId = null, employeeIds = []) {
    if (this.pipeline.length > 0) return;
    const team = Array.isArray(employeeIds)
      ? employeeIds.filter(Boolean)
      : employeeIds
        ? [employeeIds]
        : [];
    const pickAssignee = (idx) => {
      if (!team.length) return ownerId;
      if (idx % 29 === 0) return null;
      if (idx % 17 === 0) return ownerId;
      return team[idx % team.length];
    };

    const now = new Date();
    const dateOffsetDays = (daysAgo) => {
      const d = new Date(now.getTime() - daysAgo * 86400000);
      return d.toISOString().slice(0, 10);
    };
    const monthBackDate = (monthsAgo, day = 12) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, day));
      return d.toISOString().slice(0, 10);
    };

    const leadCatalog = [
      ["Ethan Gallagher", "Apex Meridian Holdings", 420000, "Won", "Referral", 5],
      ["Sophia Lindqvist", "Nordic Cloud Systems", 315000, "Won", "Website", 5],
      ["Arjun Mehta", "Indus FinTech Group", 265000, "Proposal", "Event", 5],
      ["Camila Morales", "Solstice Energy Corp", 190000, "Qualified", "Outbound", 5],
      ["Daniel Okafor", "Atlas Logistics Global", 240000, "Won", "Partner", 5],
      ["Hannah Takahashi", "Kuroda Robotics", 175000, "Proposal", "Website", 5],
      ["Liam Fitzgerald", "Celtic BioLabs", 145000, "New", "Social", 5],
      ["Nadia Al-Mansoor", "Crescent Aviation", 385000, "Won", "Referral", 5],
      ["Victor Petrov", "Baltic Freight Lines", 160000, "Qualified", "Outbound", 5],
      ["Maya Deshmukh", "Vertex Healthcare", 225000, "Proposal", "Event", 4],
      ["Noah Bennett", "Summit Retail Network", 155000, "Won", "Website", 4],
      ["Amina Hassan", "Horizon Telecom", 295000, "Proposal", "Partner", 4],
      ["Lucas Moreau", "Lumiere Luxury Group", 132000, "Qualified", "Social", 4],
      ["Grace Kim", "HanRiver Semiconductors", 340000, "Won", "Referral", 4],
      ["Sebastian Weber", "Rhine Industrial AG", 210000, "Proposal", "Outbound", 4],
      ["Zara Sheikh", "IndusPay Digital", 128000, "New", "Website", 4],
      ["Mateo Silva", "Andes Mining Tech", 275000, "Qualified", "Event", 4],
      ["Chloe Anderson", "BluePeak Analytics", 185000, "Won", "Referral", 4],
      ["Tariq Mahmood", "GulfPort Maritime", 360000, "Proposal", "Partner", 4],
      ["Olivia Brooks", "Evergreen Food Co", 118000, "Qualified", "Social", 4],
      ["Kenji Watanabe", "Pacific Rail Systems", 290000, "Won", "Event", 3],
      ["Isabella Rossi", "Vela Fashion Group", 142000, "New", "Website", 3],
      ["Hassan Raza", "Crestline Banking", 330000, "Proposal", "Referral", 3],
      ["Emily Carter", "BrightGrid Solar", 205000, "Qualified", "Outbound", 3],
      ["David Novak", "Danube Steel Works", 172000, "Won", "Partner", 3],
      ["Aisha Rahman", "Emerald Pharma", 250000, "Proposal", "Event", 3],
      ["Jack Thompson", "Ironclad Security", 164000, "Qualified", "Website", 3],
      ["Priya Nair", "Deccan AI Labs", 215000, "Won", "Social", 3],
      ["Gabriel Santos", "Verde AgroTech", 138000, "New", "Outbound", 3],
      ["Elena Popov", "Aurora Media Hub", 149000, "Proposal", "Website", 3],
      ["Faisal Qadir", "Falcon Express Cargo", 278000, "Won", "Referral", 3],
      ["Natalie Price", "ClearView Optics", 124000, "Qualified", "Event", 2],
      ["Ryan Murphy", "Harbor Capital", 310000, "Proposal", "Partner", 2],
      ["Sana Farooq", "Pearl Textiles Ltd", 135000, "New", "Social", 2],
      ["Carlos Mendez", "Sierra Construction", 222000, "Won", "Outbound", 2],
      ["Rachel Green", "Oakridge Insurance", 198000, "Proposal", "Website", 2],
      ["Imran Siddiqui", "MetroPower Utilities", 285000, "Qualified", "Referral", 2],
      ["Sofia Conti", "Milano Design House", 116000, "New", "Social", 2],
      ["Andrew Wright", "Sterling Aerospace", 395000, "Proposal", "Event", 2],
      ["Meera Kapoor", "Lotus Hospitality", 152000, "Won", "Partner", 2],
      ["Samuel Boateng", "Savannah Microfinance", 168000, "Qualified", "Outbound", 2],
      ["Julia Fernandez", "Solmar Logistics", 184000, "Proposal", "Website", 2],
      ["Kamran Ali", "SilkRoad E-Commerce", 230000, "Won", "Referral", 2],
      ["Laura Jensen", "Fjord Marine Energy", 268000, "Qualified", "Event", 2],
      ["Ben Harrison", "Keystone Manufacturing", 192000, "New", "Outbound", 1],
      ["Mahnoor Aziz", "Sapphire Diagnostics", 174000, "Proposal", "Website", 1],
      ["Diego Herrera", "Pampa Telecom", 158000, "Qualified", "Social", 1],
      ["Claire Dubois", "Atelier Digital SA", 146000, "Won", "Referral", 1],
      ["Rohan Verma", "Skyline Cloud Ops", 242000, "Proposal", "Partner", 1],
      ["Amna Tariq", "Indus Renewable Power", 308000, "Qualified", "Event", 1],
      ["Matthew Scott", "Beacon Freight Co", 129000, "New", "Website", 1],
      ["Yuki Sato", "Nippon Auto Components", 262000, "Won", "Outbound", 1],
      ["Layla Haddad", "Cedar Realty Group", 188000, "Proposal", "Referral", 1],
      ["Owen Davies", "Cambria Software", 141000, "Qualified", "Social", 1],
      ["Sadia Malik", "Orbit Telecom Services", 214000, "New", "Event", 1],
      ["Peter Kowalski", "Vistula Packaging", 119000, "Qualified", "Outbound", 1],
      ["Grace Osei", "Kora Payments", 204000, "Proposal", "Partner", 0],
      ["Jordan Black", "Titan Tech Partners", 186000, "New", "Website", 0],
      ["Lucas Carter", "Massive Dynamic", 172000, "Qualified", "Referral", 0],
      ["Noah Khan", "Nakatomi Global", 254000, "Proposal", "Event", 0],
      ["Chloe Park", "Soylent Enterprise", 236000, "Won", "Social", 0],
      ["Wyatt Greer", "Gekko & Co Capital", 298000, "Won", "Website", 0],
      ["Ananya Rao", "Quantum Retail", 162000, "New", "Outbound", 0],
      ["Omar Al-Fayed", "RedSea Shipping", 324000, "Proposal", "Partner", 0],
      ["Tessa Morgan", "Cascade BioTech", 178000, "Qualified", "Website", 0],
      ["Zainab Qureshi", "Pinnacle Insurance", 195000, "Proposal", "Referral", 0],
      ["Henry Wallace", "Northwind Energy", 248000, "New", "Event", 0],
      ["Farah Niazi", "Silverline Health", 169000, "Qualified", "Social", 0],
    ];

    const leadObjs = [];
    leadCatalog.forEach(([name, company, value, stage, source, monthsAgo], i) => {
      const day = Math.min(26, 3 + ((i * 3) % 23));
      const created = monthsAgo === 0 ? dateOffsetDays(Math.max(1, i % 14)) : monthBackDate(monthsAgo, day);
      const assignee = pickAssignee(i);
      const note = `Enterprise ${stage.toLowerCase()} opportunity via ${source}`;
      leadObjs.push(this.pipeline.addLead(name, company, value, stage, source, created, assignee, note));
    });

    const contactSeeds = [
      ["Ethan Gallagher", "ethan@apexmeridian.com", "+1 415 555 0101", "Apex Meridian Holdings"],
      ["Sophia Lindqvist", "sophia@nordiccloud.io", "+46 8 555 0102", "Nordic Cloud Systems"],
      ["Arjun Mehta", "arjun@indusfintech.com", "+91 22 555 0103", "Indus FinTech Group"],
      ["Daniel Okafor", "daniel@atlaslogistics.co", "+44 20 555 0104", "Atlas Logistics Global"],
      ["Nadia Al-Mansoor", "nadia@crescentair.ae", "+971 4 555 0105", "Crescent Aviation"],
      ["Grace Kim", "grace@hanriversemi.kr", "+82 2 555 0106", "HanRiver Semiconductors"],
      ["Chloe Anderson", "chloe@bluepeak.io", "+1 212 555 0107", "BluePeak Analytics"],
      ["Tariq Mahmood", "tariq@gulfport.com", "+971 4 555 0108", "GulfPort Maritime"],
      ["Kenji Watanabe", "kenji@pacificrail.jp", "+81 3 555 0109", "Pacific Rail Systems"],
      ["Hassan Raza", "hassan@crestlinebank.com", "+92 21 555 0110", "Crestline Banking"],
      ["David Novak", "david@danubesteel.eu", "+43 1 555 0111", "Danube Steel Works"],
      ["Aisha Rahman", "aisha@emeraldpharma.com", "+44 20 555 0112", "Emerald Pharma"],
      ["Priya Nair", "priya@deccanai.com", "+91 80 555 0113", "Deccan AI Labs"],
      ["Faisal Qadir", "faisal@falconexpress.pk", "+92 42 555 0114", "Falcon Express Cargo"],
      ["Ryan Murphy", "ryan@harborcap.com", "+1 617 555 0115", "Harbor Capital"],
      ["Carlos Mendez", "carlos@sierraconstruct.mx", "+52 55 555 0116", "Sierra Construction"],
      ["Andrew Wright", "andrew@sterlingaero.com", "+1 206 555 0117", "Sterling Aerospace"],
      ["Meera Kapoor", "meera@lotushospitality.in", "+91 11 555 0118", "Lotus Hospitality"],
      ["Kamran Ali", "kamran@silkroadshop.com", "+92 21 555 0119", "SilkRoad E-Commerce"],
      ["Claire Dubois", "claire@atelierdigital.fr", "+33 1 555 0120", "Atelier Digital SA"],
      ["Yuki Sato", "yuki@nipponauto.jp", "+81 52 555 0121", "Nippon Auto Components"],
      ["Noah Khan", "noah@nakatomi.com", "+1 310 555 0122", "Nakatomi Global"],
      ["Chloe Park", "chloe@soylent.com", "+1 415 555 0123", "Soylent Enterprise"],
      ["Wyatt Greer", "wyatt@gekko.co", "+1 212 555 0124", "Gekko & Co Capital"],
    ];
    contactSeeds.forEach(([name, email, phone, company], i) => {
      this.contacts.addContact(name, email, phone, company, pickAssignee(i));
    });

    const invoiceSeeds = [
      ["Apex Meridian Holdings", "Annual Enterprise CRM License (250 seats)", 420000, "paid", -25],
      ["Nordic Cloud Systems", "Global Cloud Onboarding & Migration", 315000, "paid", -22],
      ["Atlas Logistics Global", "Multi-Region Rollout Phase 1", 240000, "paid", -18],
      ["Crescent Aviation", "Enterprise SLA & Analytics Suite", 385000, "paid", -14],
      ["HanRiver Semiconductors", "Executive BI Integration", 340000, "paid", -10],
      ["BluePeak Analytics", "Annual Seat Renewal", 185000, "paid", -8],
      ["Pacific Rail Systems", "Operations Portal Deployment", 290000, "paid", -5],
      ["Danube Steel Works", "CRM Core Annual Subscription", 172000, "paid", -4],
      ["Deccan AI Labs", "API Access & Webhook Package", 215000, "paid", -2],
      ["Gekko & Co Capital", "Enterprise Security Module", 298000, "paid", 0],
      ["Indus FinTech Group", "Proposal Implementation Deposit", 132000, "sent", 12],
      ["GulfPort Maritime", "Q1 Customs Module Milestone", 180000, "sent", 15],
      ["Crestline Banking", "SSO & Audit Compliance Add-on", 165000, "sent", 18],
      ["Sterling Aerospace", "Discovery & Architecture Sprint", 98000, "sent", 21],
      ["Harbor Capital", "Phase 2 Analytics Expansion", 140000, "draft", 28],
      ["RedSea Shipping", "Fleet Tracking API License", 162000, "draft", 30],
      ["Vertex Healthcare", "HIPAA Readiness Workshop", 45000, "overdue", -11],
      ["Horizon Telecom", "Legacy Data Migration Deposit", 68000, "overdue", -9],
      ["Nakatomi Global", "SSO Discovery Workshop", 38000, "overdue", -6],
      ["Emerald Pharma", "Dedicated Support Retainer", 52000, "overdue", -3],
    ];
    invoiceSeeds.forEach(([customerName, description, amount, status, dueDaysFromNow], i) => {
      const due = new Date(now.getTime() + dueDaysFromNow * 86400000).toISOString().slice(0, 10);
      this.invoices.addInvoice({
        customerName,
        description,
        amount,
        dueDate: due,
        status,
        assignedTo: pickAssignee(i),
        taxRate: 0,
        createdBy: ownerId,
      });
    });

    const followupSeeds = [
      ["Finalize SLA terms with Indus FinTech", -3, "Arjun Mehta", false],
      ["Confirm billing contact for Vertex Healthcare", -2, "Maya Deshmukh", false],
      ["Chase overdue deposit from Horizon Telecom", -1, "Amina Hassan", false],
      ["Send security questionnaire to Crestline Banking", 1, "Hassan Raza", false],
      ["Technical demo with RedSea Shipping CTO", 2, "Omar Al-Fayed", false],
      ["Review seat count with Nakatomi Global", 3, "Noah Khan", false],
      ["Pricing walkthrough for Sterling Aerospace", 4, "Andrew Wright", false],
      ["Renewal kickoff with Pinnacle Insurance", 5, "Zainab Qureshi", false],
      ["Quarterly business review with GulfPort", 7, "Tariq Mahmood", false],
      ["Follow up on Harbor Capital draft invoice", 8, "Ryan Murphy", false],
      ["Intro call with Northwind Energy VP Sales", 10, "Henry Wallace", false],
      ["Share case studies with Cascade BioTech", 11, "Tessa Morgan", false],
      ["Contract redline review — Kora Payments", 12, "Grace Osei", false],
      ["Complete onboarding checklist — Apex Meridian", -15, "Ethan Gallagher", true],
      ["Deliver executive training — Nordic Cloud", -12, "Sophia Lindqvist", true],
      ["Close annual renewal — BluePeak Analytics", -9, "Chloe Anderson", true],
      ["Sign MSA — Pacific Rail Systems", -7, "Kenji Watanabe", true],
      ["Archive Q3 pilot notes — Gekko & Co", -5, "Wyatt Greer", true],
    ];
    followupSeeds.forEach(([title, daysFromNow, lead, done], i) => {
      const due = new Date(now.getTime() + daysFromNow * 86400000).toISOString().slice(0, 10);
      const fu = this.followups.addFollowUp(title, due, lead, pickAssignee(i), ownerId);
      if (done) fu.complete();
    });

    const noteSeeds = [
      ["Q4 target exceeded $12M pipeline. Focus closing top 6 proposal-stage accounts.", "Ali Raza", ownerId, true],
      ["Sterling Aerospace requested custom SOC 2 report before final sign-off.", "Sara Ahmed", team[0] || ownerId, true],
      ["Crescent Aviation happy with rollout; exploring 120 additional regional seats.", "Ayesha Siddiqui", team[2] || ownerId, false],
      ["Harbor Capital CFO prefers annual prepay discount of 5%.", "Bilal Khan", team[1] || ownerId, false],
      ["RedSea Shipping needs multi-currency invoicing enabled for EMEA desks.", "Omar Farooq", team[5] || ownerId, false],
      ["Crestline Banking security review scheduled for next Tuesday.", "Usman Malik", team[7] || ownerId, false],
      ["Vertex Healthcare invoice escalation sent to finance lead.", "Hira Javed", team[8] || ownerId, false],
      ["Deccan AI Labs wants webhook retry controls in Q1 roadmap.", "Zainab Noor", team[4] || ownerId, false],
      ["Pacific Rail Systems referred two regional transit prospects.", "Hamza Tariq", team[3] || ownerId, false],
      ["Northwind Energy requested executive briefing deck.", "Maham Iqbal", team[6] || ownerId, false],
      ["Renewal cohort for next quarter is tracking at 94% retention.", "Fatima Shah", team[10] || ownerId, false],
      ["Outbound campaign generated 18 qualified mid-market leads this month.", "Saad Qureshi", team[11] || ownerId, false],
    ];
    noteSeeds.forEach(([text, author, authorId, pinned]) => {
      const n = this.notes.addNote(text, author, authorId);
      if (pinned) n.togglePin();
    });

    return leadObjs;
  }
}
