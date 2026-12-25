import express from "express";
import { breakerFetch } from "../breaker.js";
import { mailEnabled } from "../jobs.js";
import { paginate } from "../pagination.js";
import { cachedSearch } from "../searchCache.js";
import { PipelineAnalytics } from "../analytics.js";
import { AssistantError, askDeploy, getSuggestions, openDeployStream, streamDeployEvents } from "../assistant.js";
import { InputCleaner, PasswordHasher, PasswordPolicy } from "../security.js";
import {
  assigneeName,
  businessUserRequired,
  csvResponse,
  currentUser,
  flash,
  formatMoney,
  loginRequired,
  ownerRequired,
  renderPage,
  runAction,
  scopedSearch,
  todayIso,
} from "../viewHelpers.js";

const router = express.Router();

router.get("/", (req, res) => {
  const user = currentUser(req);
  if (!user) return res.render("landing", { ...res.locals });
  return res.redirect(user.isPlatformOwner ? "/platform" : "/dashboard");
});

router.get("/health", (req, res) => {
  res.json({ status: "ok", database: req.app.locals.stateStore ? "redis" : "memory", runtime: "node" });
});

router.get("/dashboard", businessUserRequired, (req, res) => {
  const { tenant, user } = req;
  const today = todayIso();
  const analytics = new PipelineAnalytics(tenant.workspace);
  const stats = analytics.summary(today, user);
  const complaints = tenant.crm.complaints.all().filter((c) => user.isOwner || c.userId === user.id);
  const pending = tenant.workspace.followups.pending(user);
  const namesMap = tenant.crm.employeeNamesMap();
  const teamPerf = user.isOwner
    ? analytics.employeePerformance(tenant.crm.users.sortedByName(), today)
    : [];

  return renderPage(req, res, "dashboard", {
    stats,
    months: stats.months,
    rangeLabel: `${today} · ${user.isOwner ? "Business View" : "My Workspace"}`,
    followups: pending.slice(0, 4),
    today,
    openComplaints: complaints.filter((c) => c.isOpen).length,
    totalComplaints: complaints.length,
    teamPerf,
    namesMap,
    assigneeName: (id) => assigneeName(namesMap, id),
    formatMoney,
  });
});

router.get("/users", ownerRequired, (req, res) => {
  const q = String(req.query.q || "").trim();
  const listing = q ? req.tenant.crm.users.searchPrefix(q) : req.tenant.crm.users.sortedByName();
  const invitations = [...req.tenant.crm.invitations.values()].filter((i) => !i.isAccepted && !i.isExpired);
  const { items, pager } = paginate(listing, req.query);
  return renderPage(req, res, "users", {
    pager,
    users: items,
    q,
    invitations,
    deletedUsers: req.tenant.crm.users.deleted(),
  });
});

router.post("/users/add", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const perms = {
        canEditLeads: req.body.canEditLeads === "on",
        canEditCustomers: req.body.canEditCustomers === "on",
        canViewSales: req.body.canViewSales === "on",
        canCreateInvoices: req.body.canCreateInvoices === "on",
        canViewReports: req.body.canViewReports === "on",
      };
      const empMeta = {
        employeeCode: InputCleaner.text(req.body.employeeCode || "", 24, "Employee ID", false),
        username: InputCleaner.text(req.body.username || "", 40, "Username", false),
        department: InputCleaner.text(req.body.department || "", 60, "Department", false),
        jobTitle: InputCleaner.text(req.body.jobTitle || "", 60, "Job title", false),
        phone: InputCleaner.text(req.body.phone || "", 30, "Phone", false),
      };
      return req.tenant.crm.addEmployee(
        req.user,
        InputCleaner.text(req.body.name, 80, "Name"),
        InputCleaner.email(req.body.email),
        String(req.body.password || ""),
        perms,
        empMeta,
      );
    },
    "Employee added.",
    "/users",
  );
});

router.post("/users/invite", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const perms = {
        canEditLeads: req.body.canEditLeads === "on",
        canEditCustomers: req.body.canEditCustomers === "on",
        canViewSales: req.body.canViewSales === "on",
        canCreateInvoices: req.body.canCreateInvoices === "on",
        canViewReports: req.body.canViewReports === "on",
      };
      const inv = req.tenant.crm.createInvitation(
        req.user,
        InputCleaner.text(req.body.name, 80, "Name"),
        InputCleaner.email(req.body.email),
        perms,
      );
      return `Invitation created for ${inv.email}. Share link: /invite/${inv.token}`;
    },
    "Invitation sent.",
    "/users",
  );
});

router.post("/users/:uid/permissions", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () =>
      req.tenant.crm.updateEmployeePermissions(req.user, Number(req.params.uid), {
        canEditLeads: req.body.canEditLeads === "on",
        canEditCustomers: req.body.canEditCustomers === "on",
        canViewSales: req.body.canViewSales === "on",
        canCreateInvoices: req.body.canCreateInvoices === "on",
        canViewReports: req.body.canViewReports === "on",
      }),
    "Employee permissions updated.",
    "/users",
  );
});

router.post("/users/:uid/delete", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const removed = req.tenant.crm.deleteUser(req.user, Number(req.params.uid));
      req.app.locals.registry.revokeUserSessions(req.tenant.business.id, removed.id);
    },
    "Employee moved to trash. You can restore or undo this.",
    "/users",
  );
});

router.post("/users/:uid/restore", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => req.tenant.crm.restoreUser(req.user, Number(req.params.uid)),
    "Employee restored.",
    "/users",
  );
});

router.get("/reports", businessUserRequired, (req, res) => {
  if (!req.user.isOwner && !req.user.hasPermission("canViewReports")) {
    flash(req, "Full business reports are restricted to the Business Owner.", "error");
    return res.redirect("/dashboard");
  }
  const today = todayIso();
  const analytics = new PipelineAnalytics(req.tenant.workspace);
  const stats = analytics.summary(today, req.user.isOwner ? null : req.user);
  const teamPerf = req.user.isOwner
    ? analytics.employeePerformance(req.tenant.crm.users.sortedByName(), today)
    : analytics.employeePerformance([req.user], today);
  return renderPage(req, res, "reports", { stats, teamPerf, formatMoney, today });
});

router.get("/export/reports.csv", businessUserRequired, (req, res) => {
  if (!req.user.isOwner && !req.user.hasPermission("canViewReports")) {
    flash(req, "Full business reports are restricted to authorized members.", "error");
    return res.redirect("/dashboard");
  }
  const today = todayIso();
  const analytics = new PipelineAnalytics(req.tenant.workspace);
  const teamPerf = req.user.isOwner
    ? analytics.employeePerformance(req.tenant.crm.users.sortedByName(), today)
    : analytics.employeePerformance([req.user], today);
  const rows = teamPerf.map((r) => [
    r.user.name,
    r.user.email,
    r.user.roleLabel,
    r.leadsCount,
    r.pipelineValue,
    r.wonCount,
    r.wonValue,
    `${r.conversionRate}%`,
    r.customersCount,
    r.openTasks,
    r.overdueTasks,
    r.invoicesCollected,
  ]);
  return csvResponse(
    res,
    `crm-report-${today}.csv`,
    [
      "Member",
      "Email",
      "Role",
      "Assigned Leads",
      "Pipeline Value",
      "Won Deals",
      "Won Value",
      "Conversion Rate",
      "Customers",
      "Open Tasks",
      "Overdue Tasks",
      "Invoices Collected",
    ],
    rows,
  );
});

router.post("/undo", businessUserRequired, (req, res) => {
  return runAction(req, res, () => req.tenant.crm.undoLast(req.user), "Restored.", "/dashboard");
});

router.get("/settings", loginRequired, (req, res) => {
  const { registry } = req.app.locals;
  const user = req.user;
  const tenant = user.isPlatformOwner ? null : registry.get(user.businessId);
  const sessions = registry.sessionsForUser(user);
  const trashed =
    tenant && user.isOwner
      ? {
          leads: tenant.workspace.pipeline.deleted(),
          contacts: tenant.workspace.contacts.deleted(),
          invoices: tenant.workspace.invoices.deleted(),
          users: tenant.crm.users.deleted(),
        }
      : null;
  return renderPage(req, res, "settings", {
    business: tenant ? tenant.business : null,
    sessions,
    currentSessionId: req.session.sid,
    mailReady: mailEnabled(req.app.locals.settings),
    trashed,
  });
});

router.post("/settings/password", loginRequired, (req, res) => {
  const { registry } = req.app.locals;
  try {
    const user = req.user;
    if (user.isPlatformOwner) {
      const curr = String(req.body.current || "");
      const next = String(req.body.new || "");
      const confirm = String(req.body.confirm || "");
      if (next !== confirm) throw new Error("The new passwords do not match.");
      if (!user.checkPassword(curr)) throw new Error("Current password is wrong.");
      PasswordPolicy.check(next);
      user.setPasswordHash(PasswordHasher.hash(next));
      registry.revokeUserSessions(0, 0, req.session.sid);
      flash(req, "Password updated.", "ok");
    } else {
      const tenant = registry.get(user.businessId);
      tenant.crm.changeOwnPassword(
        user,
        String(req.body.current || ""),
        String(req.body.new || ""),
        String(req.body.confirm || ""),
      );
      registry.revokeUserSessions(user.businessId, user.id, req.session.sid);
      flash(req, "Password updated. Other active sessions were signed out.", "ok");
    }
  } catch (err) {
    flash(req, err.message, "error");
  }
  return res.redirect("/settings");
});

router.post("/settings/business", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () => {
      const biz = req.tenant.business;
      biz.name = InputCleaner.text(req.body.name, 80, "Business name");
      biz.currency = InputCleaner.text(req.body.currency || "USD", 10, "Currency");
      biz.taxRate = InputCleaner.integer(req.body.taxRate ?? "0", 0, 50, "Tax rate");
      req.tenant.crm.log.recordAudit({
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: "business.settings_updated",
        targetType: "business",
        targetId: biz.id,
        details: `Updated business settings (${biz.name}, ${biz.currency}, tax ${biz.taxRate}%)`,
      });
    },
    "Business settings saved.",
    "/settings",
  );
});

router.post("/settings/sessions/:sid/revoke", loginRequired, (req, res) => {
  const { registry } = req.app.locals;
  const target = registry.activeSessions.get(req.params.sid);
  if (!target) {
    flash(req, "Session not found.", "error");
    return res.redirect("/settings");
  }
  const allowed =
    req.user.isPlatformOwner ||
    (req.user.isOwner && target.businessId === req.user.businessId) ||
    (target.businessId === req.user.businessId && target.userId === req.user.id);
  if (!allowed) {
    flash(req, "You cannot revoke this session.", "error");
    return res.redirect("/settings");
  }
  registry.revokeSession(req.params.sid);
  flash(req, "Session revoked.", "ok");
  return res.redirect("/settings");
});

router.post("/settings/restore/:type/:id", ownerRequired, (req, res) => {
  const type = req.params.type;
  const id = Number(req.params.id);
  return runAction(
    req,
    res,
    () => {
      if (type === "lead") req.tenant.workspace.pipeline.restoreItem(id);
      else if (type === "contact") req.tenant.workspace.contacts.restoreItem(id);
      else if (type === "invoice") req.tenant.workspace.invoices.restoreItem(id);
      else if (type === "user") req.tenant.crm.restoreUser(req.user, id);
      else throw new Error("Unknown record type.");
      req.tenant.crm.log.recordAudit({
        actorId: req.user.id,
        actorName: req.user.name,
        actorRole: req.user.role,
        action: `trash.restored_${type}`,
        targetType: type,
        targetId: id,
        details: `Restored ${type} #${id} from trash`,
      });
    },
    "Record restored from trash.",
    "/settings",
  );
});

router.get("/activity", businessUserRequired, (req, res) => {
  const log = req.tenant.crm.log;
  return renderPage(req, res, "activity", {
    lines: req.user.isOwner ? log.first(50) : [],
    auditEntries: log.visibleAudit(req.user, 100),
    loginEntries: log.visibleLogins(req.user, 50),
    total: log.audit.length,
  });
});

router.get("/export/users.csv", ownerRequired, (req, res) => {
  const rows = req.tenant.crm.users
    .sortedByName()
    .map((u) => [
      u.id,
      u.employeeCode || (u.isOwner ? "OWN-001" : ""),
      u.username || "",
      u.name,
      u.email,
      u.department || "",
      u.jobTitle || "",
      u.roleLabel,
      u.active ? "Active" : "Inactive",
    ]);
  return csvResponse(
    res,
    "team.csv",
    ["ID", "Employee Code", "Username", "Name", "Email", "Department", "Job Title", "Role", "Status"],
    rows,
  );
});

router.get("/search", loginRequired, async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (req.user.isPlatformOwner) {
    const ql = q.toLowerCase();
    const businesses = req.app.locals.registry
      .platformOverview()
      .filter((b) => !q || `${b.name} ${b.ownerEmail} ${b.plan}`.toLowerCase().includes(ql));
    return renderPage(req, res, "search", {
      q,
      isPlatformSearch: true,
      businesses,
      results: { leads: [], contacts: [], notes: [], invoices: [], followups: [], employees: [] },
      formatMoney,
    });
  }
  const tenant = req.app.locals.registry.get(req.user.businessId);
  if (!q) {
    return renderPage(req, res, "search", {
      q,
      isPlatformSearch: false,
      businesses: [],
      results: { leads: [], contacts: [], notes: [], invoices: [], followups: [], employees: [] },
      formatMoney,
    });
  }

  const results = await cachedSearch(req, tenant, q);
  return renderPage(req, res, "search", {
    q,
    isPlatformSearch: false,
    businesses: [],
    results,
    formatMoney,
  });
});

router.get("/assistant", loginRequired, (req, res) => {
  const suggestions = getSuggestions(req.user, false);
  return renderPage(req, res, "assistant", {
    suggestions,
  });
});

router.get("/api/assistant/suggestions", loginRequired, (req, res) => {
  const refresh = ["1", "true", "yes"].includes(String(req.query.refresh || ""));
  return res.json(getSuggestions(req.user, refresh));
});

router.post("/api/assistant/ask", loginRequired, async (req, res) => {
  const { settings, registry, limiters } = req.app.locals;
  if (limiters?.assistant && !limiters.assistant.allow(`user:${req.user.businessId}:${req.user.id}`)) {
    return res.status(429).json({ error: "Too many assistant requests. Please wait a moment and try again." });
  }
  const question = String(req.body?.question || "").trim();
  const rawHistory = req.body?.history;
  if (!question) {
    return res.status(400).json({ error: "Please enter a message." });
  }
  const tenant = req.user.isPlatformOwner ? null : registry.get(req.user.businessId);
  if (!req.user.isPlatformOwner && !tenant) {
    return res.status(403).json({ error: "Workspace unavailable." });
  }
  try {
    const answer = await askDeploy({
      apiKey: settings.deployApiKey,
      fetchImpl: breakerFetch("assistant"),
      baseUrl: settings.deployBaseUrl,
      model: settings.deployModel,
      registry,
      user: req.user,
      question,
      history: rawHistory,
      tenant,
      todayIso: todayIso(),
    });
    return res.json(answer);
  } catch (err) {
    if (err instanceof AssistantError) {
      return res.status(err.status).json({ error: err.message });
    }
    registry.logError(err?.message || "Assistant error", req.originalUrl);
    return res.status(502).json({ error: "Unable to complete AI request right now. Please try again." });
  }
});

router.post("/api/assistant/stream", loginRequired, async (req, res) => {
  const { settings, registry, limiters } = req.app.locals;
  if (limiters?.assistant && !limiters.assistant.allow(`user:${req.user.businessId}:${req.user.id}`)) {
    return res.status(429).json({ error: "Too many assistant requests. Please wait a moment and try again." });
  }
  const question = String(req.body?.question || "").trim();
  const rawHistory = req.body?.history;
  if (!question) {
    return res.status(400).json({ error: "Please enter a message." });
  }
  const tenant = req.user.isPlatformOwner ? null : registry.get(req.user.businessId);
  if (!req.user.isPlatformOwner && !tenant) {
    return res.status(403).json({ error: "Workspace unavailable." });
  }
  const controller = new AbortController();
  let clientClosed = false;
  res.on("close", () => {
    if (!res.writableEnded) {
      clientClosed = true;
      controller.abort();
    }
  });

  let streamHandle;
  try {
    streamHandle = await openDeployStream({
      apiKey: settings.deployApiKey,
      fetchImpl: breakerFetch("assistant"),
      baseUrl: settings.deployBaseUrl,
      model: settings.deployModel,
      registry,
      user: req.user,
      question,
      history: rawHistory,
      tenant,
      todayIso: todayIso(),
      signal: controller.signal,
    });
  } catch (err) {
    if (clientClosed) return undefined;
    if (err instanceof AssistantError) {
      return res.status(err.status).json({ error: err.message });
    }
    registry.logError(err?.message || "Assistant stream error", req.originalUrl);
    return res.status(502).json({ error: "Unable to start AI stream right now. Please try again." });
  }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();

  await streamDeployEvents(streamHandle.response, streamHandle.model, req.user.roleLabel, (event) => {
    if (clientClosed || res.writableEnded) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  });

  if (!res.writableEnded) res.end();
  return undefined;
});

export default router;
