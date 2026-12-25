import express from "express";
import { LeadRiskScorer } from "../analytics.js";
import { INVOICE_STATUSES, STAGES } from "../models.js";
import { InputCleaner } from "../security.js";
import { paginate } from "../pagination.js";
import { savedIds } from "./records.js";
import {
  assigneeName,
  businessUserRequired,
  csvResponse,
  employeeListForSelect,
  flash,
  formatMoney,
  ownerRequired,
  renderPage,
  runAction,
  sortedLeads,
  todayIso,
} from "../viewHelpers.js";

const router = express.Router();
const riskScorer = new LeadRiskScorer();

function checkValidAssignee(tenant, rawId) {
  const trimmed = String(rawId ?? "").trim();
  if (!trimmed || trimmed === "0" || trimmed.toLowerCase() === "none") return null;
  if (!/^\d+$/.test(trimmed)) {
    throw new Error("Invalid assignee.");
  }
  const id = Number(trimmed);
  const target = tenant.crm.users.get(id);
  if (!target || target.isDeleted || !target.active || target.businessId !== tenant.business.id) {
    throw new Error("Selected employee does not exist in your business.");
  }
  return target.id;
}

router.get("/complaints", businessUserRequired, (req, res) => {
  const complaints = req.tenant.crm.complaints
    .all()
    .filter((c) => req.user.isOwner || c.userId === req.user.id);
  return renderPage(req, res, "complaints", { complaints });
});

router.post("/complaints/new", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () =>
      req.tenant.crm.fileComplaint(
        req.user,
        InputCleaner.text(req.body.text, 1000, "Complaint"),
        InputCleaner.integer(req.body.severity, 1, 5, "Severity"),
      ),
    "Complaint submitted.",
    "/complaints",
  );
});

router.post("/complaints/resolve/fifo", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => `Complaint #${req.tenant.crm.resolveOldest(req.user).id} resolved.`,
    "Resolved.",
    "/complaints",
  );
});

router.post("/complaints/resolve/severe", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => `Complaint #${req.tenant.crm.resolveMostSevere(req.user).id} resolved.`,
    "Resolved.",
    "/complaints",
  );
});

router.get("/export/complaints.csv", ownerRequired, (req, res) => {
  const rows = req.tenant.crm.complaints
    .all()
    .map((c) => [c.id, c.userName, c.text, c.severity, c.status]);
  return csvResponse(res, "complaints.csv", ["ID", "User", "Complaint", "Severity", "Status"], rows);
});

router.get("/surveys", businessUserRequired, (req, res) => {
  return renderPage(req, res, "surveys", { surveys: req.tenant.crm.surveys.all() });
});

router.post("/surveys/new", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () =>
      req.tenant.crm.createSurvey(
        InputCleaner.text(req.body.title, 120, "Title"),
        String(req.body.options || "").split(","),
        req.user,
      ),
    "Survey created.",
    "/surveys",
  );
});

router.post("/surveys/:sid/delete", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => req.tenant.crm.deleteSurvey(Number(req.params.sid), req.user),
    "Survey deleted. You can undo this from the dashboard.",
    "/surveys",
  );
});

router.post("/surveys/:sid/vote", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () =>
      req.tenant.crm.vote(
        req.user,
        Number(req.params.sid),
        InputCleaner.integer(req.body.option, 0, 999, "Option"),
      ),
    "Your vote has been recorded.",
    "/surveys",
  );
});

router.get("/surveys/:sid/share", businessUserRequired, (req, res) => {
  try {
    const text = req.tenant.crm.shareText(Number(req.params.sid));
    return renderPage(req, res, "share", { text, title: text.split("\n")[0] });
  } catch (err) {
    flash(req, err.message, "error");
    return res.redirect("/surveys");
  }
});

router.get("/leads", businessUserRequired, (req, res) => {
  const q = String(req.query.q || "").trim().toLowerCase();
  const sort = String(req.query.sort || "newest");
  const filterAssignee = req.user.isOwner ? String(req.query.assignee || "") : "";
  let items = req.tenant.workspace.pipeline
    .visibleTo(req.user)
    .filter((l) => !q || `${l.name} ${l.company} ${l.stage}`.toLowerCase().includes(q));
  if (filterAssignee === "unassigned") {
    items = items.filter((l) => !l.assignedTo);
  } else if (filterAssignee && /^\d+$/.test(filterAssignee)) {
    items = items.filter((l) => l.assignedTo === Number(filterAssignee));
  }
  const saved = savedIds(req, "leads");
  if (req.query.saved === "1") items = items.filter((l) => saved.has(l.id));
  const { items: pageItems, pager } = paginate(sortedLeads(items, sort), req.query);
  const namesMap = req.tenant.crm.employeeNamesMap();
  return renderPage(req, res, "leads", {
    leads: pageItems,
    pager,
    saved,
    savedOnly: req.query.saved === "1",
    q,
    sort,
    filterAssignee,
    employees: employeeListForSelect(req.tenant),
    assigneeName: (id) => assigneeName(namesMap, id),
    formatMoney,
  });
});

router.get("/export/leads.csv", businessUserRequired, (req, res) => {
  const namesMap = req.tenant.crm.employeeNamesMap();
  const rows = req.tenant.workspace.pipeline
    .visibleTo(req.user)
    .map((l) => [l.id, l.name, l.company, l.source, l.stage, l.value, assigneeName(namesMap, l.assignedTo), l.created]);
  return csvResponse(
    res,
    "leads.csv",
    ["ID", "Name", "Company", "Source", "Stage", "Value", "Assigned To", "Created"],
    rows,
  );
});

router.get("/pipeline", businessUserRequired, (req, res) => {
  const pipe = req.tenant.workspace.pipeline;
  const today = todayIso();
  const columns = pipe.columns(req.user);
  const risks = {};
  for (const s of STAGES) {
    for (const l of columns[s]) risks[l.id] = riskScorer.score(l, today);
  }
  const namesMap = req.tenant.crm.employeeNamesMap();
  return renderPage(req, res, "pipeline", {
    columns,
    totals: pipe.totals(req.user),
    stages: STAGES,
    grand: pipe.grandTotal(req.user),
    count: pipe.visibleTo(req.user).length,
    risks,
    employees: employeeListForSelect(req.tenant),
    assigneeName: (id) => assigneeName(namesMap, id),
    formatMoney,
  });
});

router.post("/pipeline/add", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      if (!req.user.isOwner && !req.user.hasPermission("canEditLeads")) {
        throw new Error("You do not have permission to add leads.");
      }

      const assigneeId = req.user.isOwner
        ? checkValidAssignee(req.tenant, req.body.assignedTo)
        : req.user.id;
      const lead = req.tenant.workspace.pipeline.addLead(
        InputCleaner.text(req.body.name, 80, "Name"),
        InputCleaner.text(req.body.company, 80, "Company"),
        InputCleaner.integer(req.body.value, 0, 100_000_000, "Value"),
        String(req.body.stage || "New"),
        InputCleaner.text(req.body.source || "Direct", 40, "Source", false) || "Direct",
        null,
        assigneeId,
      );
      req.tenant.crm.log.record(`Lead added: ${lead.name}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "lead.created",
        targetType: "lead",
        targetId: lead.id,
        details: `Created lead ${lead.name} (${lead.company})`,
      });
    },
    "Lead added.",
    "/pipeline",
  );
});

router.post("/pipeline/:lid/move", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const lead = req.tenant.workspace.pipeline.move(Number(req.params.lid), String(req.body.stage || ""), req.user);
      req.tenant.crm.log.record(`Lead moved: ${lead.name} → ${lead.stage}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "lead.moved",
        targetType: "lead",
        targetId: lead.id,
        details: `Moved ${lead.name} to ${lead.stage}`,
      });
    },
    "Lead moved.",
    "/pipeline",
  );
});

router.post("/pipeline/:lid/assign", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const assigneeId = checkValidAssignee(req.tenant, req.body.assignedTo);
      const lead = req.tenant.workspace.pipeline.assign(Number(req.params.lid), assigneeId, req.user);
      const names = req.tenant.crm.employeeNamesMap();
      req.tenant.crm.log.record(`Lead assigned: ${lead.name} → ${assigneeName(names, assigneeId)}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "lead.assigned",
        targetType: "lead",
        targetId: lead.id,
        details: `Assigned ${lead.name} to ${assigneeName(names, assigneeId)}`,
        userId: assigneeId,
      });
    },
    "Lead assignment updated.",
    req.headers.referer && req.headers.referer.includes("/leads") ? "/leads" : "/pipeline",
  );
});

router.post("/pipeline/:lid/delete", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const lead = req.tenant.workspace.pipeline.softDeleteLead(Number(req.params.lid), req.user);
      req.tenant.crm.log.record(`Lead deleted: ${lead.name}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "lead.soft_deleted",
        targetType: "lead",
        targetId: lead.id,
        details: `Moved lead ${lead.name} to trash`,
      });
    },
    "Lead moved to trash.",
    "/pipeline",
  );
});

router.get("/contacts", businessUserRequired, (req, res) => {
  const q = String(req.query.q || "");
  const namesMap = req.tenant.crm.employeeNamesMap();
  const saved = savedIds(req, "contacts");
  let list = req.tenant.workspace.contacts.listing(q, req.user);
  if (req.query.saved === "1") list = list.filter((c) => saved.has(c.id));
  const { items, pager } = paginate(list, req.query);
  return renderPage(req, res, "contacts", {
    contacts: items,
    pager,
    saved,
    savedOnly: req.query.saved === "1",
    q,
    employees: employeeListForSelect(req.tenant),
    assigneeName: (id) => assigneeName(namesMap, id),
  });
});

router.post("/contacts/add", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      if (!req.user.isOwner && !req.user.hasPermission("canEditCustomers")) {
        throw new Error("You do not have permission to add customers.");
      }
      const assigneeId = req.user.isOwner
        ? checkValidAssignee(req.tenant, req.body.assignedTo)
        : req.user.id;
      const c = req.tenant.workspace.contacts.addContact(
        InputCleaner.text(req.body.name, 80, "Name"),
        InputCleaner.email(req.body.email),
        InputCleaner.text(req.body.phone || "-", 30, "Phone"),
        InputCleaner.text(req.body.company || "-", 80, "Company"),
        assigneeId,
      );
      req.tenant.crm.log.record(`Customer added: ${c.name}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "customer.created",
        targetType: "contact",
        targetId: c.id,
        details: `Added customer ${c.name} (${c.company})`,
      });
    },
    "Customer saved.",
    "/contacts",
  );
});

router.post("/contacts/:cid/assign", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const assigneeId = checkValidAssignee(req.tenant, req.body.assignedTo);
      const c = req.tenant.workspace.contacts.assign(Number(req.params.cid), assigneeId, req.user);
      const names = req.tenant.crm.employeeNamesMap();
      req.tenant.crm.log.record(`Customer assigned: ${c.name} → ${assigneeName(names, assigneeId)}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "customer.assigned",
        targetType: "contact",
        targetId: c.id,
        details: `Assigned ${c.name} to ${assigneeName(names, assigneeId)}`,
        userId: assigneeId,
      });
    },
    "Customer assignment updated.",
    "/contacts",
  );
});

router.post("/contacts/:cid/delete", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      if (!req.user.isOwner) throw new Error("Only the business owner can delete customers.");
      const c = req.tenant.workspace.contacts.softDelete(Number(req.params.cid));
      req.tenant.crm.log.record(`Customer deleted: ${c.name}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "customer.soft_deleted",
        targetType: "contact",
        targetId: c.id,
        details: `Moved customer ${c.name} to trash`,
      });
    },
    "Customer moved to trash.",
    "/contacts",
  );
});

router.get("/invoices", businessUserRequired, (req, res) => {
  const canAccess = req.user.isOwner || req.user.hasPermission("canViewSales") || req.user.hasPermission("canCreateInvoices");
  const invoices = canAccess ? req.tenant.workspace.invoices.visibleTo(req.user) : [];
  const summary = req.tenant.workspace.invoices.summary(req.user);
  const namesMap = req.tenant.crm.employeeNamesMap();
  const { items, pager } = paginate(invoices, req.query);
  return renderPage(req, res, "invoices", {
    pager,
    invoices: items,
    summary,
    canAccess,
    canCreate: req.user.isOwner || req.user.hasPermission("canCreateInvoices"),
    statuses: INVOICE_STATUSES,
    employees: employeeListForSelect(req.tenant),
    assigneeName: (id) => assigneeName(namesMap, id),
    currency: req.tenant.business.currency,
    taxRate: req.tenant.business.taxRate,
    formatMoney,
  });
});

router.post("/invoices/add", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      if (!req.user.isOwner && !req.user.hasPermission("canCreateInvoices")) {
        throw new Error("You do not have permission to create invoices.");
      }
      const assigneeId = req.user.isOwner
        ? checkValidAssignee(req.tenant, req.body.assignedTo)
        : req.user.id;
      const inv = req.tenant.workspace.invoices.addInvoice({
        customerName: InputCleaner.text(req.body.customerName, 80, "Customer"),
        description: InputCleaner.text(req.body.description, 200, "Description"),
        amount: InputCleaner.integer(req.body.amount, 0, 100_000_000, "Amount"),
        dueDate: String(req.body.dueDate || ""),
        status: String(req.body.status || "sent"),
        assignedTo: assigneeId,
        taxRate: req.tenant.business.taxRate,
        createdBy: req.user.id,
      });
      req.tenant.crm.log.record(`Invoice created: ${inv.number}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "invoice.created",
        targetType: "invoice",
        targetId: inv.id,
        details: `Created ${inv.number} for ${inv.customerName} (${inv.total})`,
      });
    },
    "Invoice created.",
    "/invoices",
  );
});

router.post("/invoices/:iid/status", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const inv = req.tenant.workspace.invoices.updateStatus(
        Number(req.params.iid),
        String(req.body.status || ""),
        req.user,
      );
      req.tenant.crm.log.record(`Invoice ${inv.number} marked ${inv.status}`, {
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "invoice.status_updated",
        targetType: "invoice",
        targetId: inv.id,
        details: `Marked ${inv.number} as ${inv.status}`,
      });
    },
    "Invoice status updated.",
    "/invoices",
  );
});

router.post("/invoices/:iid/assign", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const assigneeId = checkValidAssignee(req.tenant, req.body.assignedTo);
      req.tenant.workspace.invoices.assign(Number(req.params.iid), assigneeId, req.user);
    },
    "Invoice assignment updated.",
    "/invoices",
  );
});

router.post("/invoices/:iid/delete", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      if (!req.user.isOwner) throw new Error("Only the business owner can delete invoices.");
      req.tenant.workspace.invoices.softDelete(Number(req.params.iid));
    },
    "Invoice moved to trash.",
    "/invoices",
  );
});

router.get("/export/invoices.csv", businessUserRequired, (req, res) => {
  if (!req.user.isOwner && !req.user.hasPermission("canViewSales") && !req.user.hasPermission("canCreateInvoices")) {
    flash(req, "You do not have permission to export invoices.", "error");
    return res.redirect("/invoices");
  }
  const names = req.tenant.crm.employeeNamesMap();
  const rows = req.tenant.workspace.invoices
    .visibleTo(req.user)
    .map((i) => [i.number, i.customerName, i.description, i.total, i.dueDate, i.status, assigneeName(names, i.assignedTo)]);
  return csvResponse(res, "invoices.csv", ["Number", "Customer", "Description", "Total", "Due", "Status", "Assigned To"], rows);
});

router.get("/notes", businessUserRequired, (req, res) => {
  const q = String(req.query.q || "");
  const { items, pager } = paginate(req.tenant.workspace.notes.listing(q, req.user), req.query);
  return renderPage(req, res, "notes", { notes: items, pager, q });
});

router.post("/notes/add", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => req.tenant.workspace.notes.addNote(InputCleaner.text(req.body.text, 500, "Note"), req.user.name, req.user.id),
    "Note saved.",
    "/notes",
  );
});

router.post("/notes/:nid/pin", businessUserRequired, (req, res) => {
  return runAction(req, res, () => req.tenant.workspace.notes.togglePin(Number(req.params.nid), req.user), "Updated.", "/notes");
});

router.post("/notes/:nid/delete", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      req.tenant.workspace.notes.requireVisible(Number(req.params.nid), req.user);
      req.tenant.workspace.notes.softDelete(Number(req.params.nid));
    },
    "Note deleted.",
    "/notes",
  );
});

router.get("/followups", businessUserRequired, (req, res) => {
  const items = req.tenant.workspace.followups.pending(req.user);
  const today = todayIso();
  const namesMap = req.tenant.crm.employeeNamesMap();
  return renderPage(req, res, "followups", {
    items,
    today,
    overdue: items.filter((f) => f.isOverdue(today)).length,
    employees: employeeListForSelect(req.tenant),
    assigneeName: (id) => assigneeName(namesMap, id),
  });
});

router.post("/followups/add", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const assigneeId = req.user.isOwner
        ? checkValidAssignee(req.tenant, req.body.assignedTo)
        : req.user.id;
      req.tenant.workspace.followups.addFollowUp(
        InputCleaner.text(req.body.title, 120, "Task"),
        String(req.body.due || ""),
        InputCleaner.text(req.body.lead || "-", 80, "Lead"),
        assigneeId,
        req.user.id,
      );
    },
    "Follow-up saved.",
    "/followups",
  );
});

router.post("/followups/:fid/done", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => req.tenant.workspace.followups.complete(Number(req.params.fid), req.user),
    "Marked done.",
    "/followups",
  );
});

export default router;
