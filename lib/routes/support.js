import express from "express";
import { BUSINESS_STATUSES, SUBSCRIPTION_PLANS } from "../models.js";
import { InputCleaner } from "../security.js";
import {
  businessUserRequired,
  flash,
  formatMoney,
  operatorRequired,
  ownerRequired,
  renderPage,
  runAction,
} from "../viewHelpers.js";

const router = express.Router();

router.get("/support", businessUserRequired, (req, res) => {
  const tickets = req.tenant.tickets.visibleTo(req.user).sort((a, b) => b.id - a.id);
  return renderPage(req, res, "support", { tickets });
});

router.post("/support/new", businessUserRequired, (req, res) => {
  return runAction(
    req,
    res,
    () =>
      req.tenant.tickets.file(
        req.user,
        InputCleaner.text(req.body.subject, 120, "Subject"),
        InputCleaner.text(req.body.body, 2000, "Message"),
      ),
    "Message sent.",
    "/support",
  );
});

router.post("/support/:tid/reply", ownerRequired, (req, res) => {
  return runAction(
    req,
    res,
    () =>
      req.tenant.tickets.replyToReport(
        req.user,
        Number(req.params.tid),
        InputCleaner.text(req.body.reply, 2000, "Reply"),
      ),
    "Reply sent.",
    "/support",
  );
});

router.get("/platform", operatorRequired, (req, res) => {
  const { registry } = req.app.locals;
  const overview = registry.platformOverview();
  const inbox = [];
  for (const tenant of registry.all()) {
    for (const ticket of tenant.tickets.platformMessages()) {
      inbox.push({ businessId: tenant.business.id, businessName: tenant.business.name, ticket });
    }
  }
  inbox.sort((a, b) => {
    if ((a.ticket.status !== "open") !== (b.ticket.status !== "open")) {
      return a.ticket.status === "open" ? -1 : 1;
    }
    return b.ticket.id - a.ticket.id;
  });

  const totals = {
    businesses: overview.length,
    active: overview.filter((b) => b.status === "active").length,
    suspended: overview.filter((b) => b.status === "suspended").length,
    totalEmployees: overview.reduce((s, b) => s + b.employees, 0),
    mrr: overview.reduce((s, b) => s + b.dealValue, 0),
    openMessages: inbox.filter((i) => i.ticket.status === "open").length,
  };

  return renderPage(req, res, "platform", {
    overview,
    inbox,
    totals,
    plans: SUBSCRIPTION_PLANS,
    statuses: BUSINESS_STATUSES,
    tech: registry.technicalSettings,
    platformLogs: registry.platformLogs.slice(0, 30),
    loginHistory: registry.loginHistory.slice(0, 30),
    systemErrors: registry.systemErrors.slice(0, 20),
    backups: registry.backups,
    activeSessionCount: registry.activeSessions.size,
    formatMoney,
  });
});

router.post("/platform/:bid/subscription", operatorRequired, (req, res) => {
  const { registry } = req.app.locals;
  return runAction(
    req,
    res,
    () =>
      registry.setSubscription(Number(req.params.bid), {
        plan: String(req.body.plan || ""),
        status: String(req.body.status || ""),
        dealValue: InputCleaner.integer(req.body.value ?? "0", 0, 1_000_000_000, "Worth"),
      }),
    "Subscription updated.",
    "/platform",
  );
});

router.post("/platform/:bid/status", operatorRequired, (req, res) => {
  const { registry } = req.app.locals;
  return runAction(
    req,
    res,
    () => {
      const nextStatus = String(req.body.status || "active");
      registry.setSubscription(Number(req.params.bid), { status: nextStatus });
    },
    "Business account status updated.",
    "/platform",
  );
});

router.post("/platform/:bid/messages/:tid/reply", operatorRequired, (req, res) => {
  const { registry } = req.app.locals;
  return runAction(
    req,
    res,
    () => {
      const tenant = registry.get(Number(req.params.bid));
      if (!tenant) throw new Error("Business not found.");
      return tenant.tickets.replyAsPlatform(
        Number(req.params.tid),
        InputCleaner.text(req.body.reply, 2000, "Reply"),
      );
    },
    "Reply sent.",
    "/platform",
  );
});

router.post("/platform/settings", operatorRequired, (req, res) => {
  const { registry } = req.app.locals;
  registry.technicalSettings.allowNewSignups = req.body.allowNewSignups === "on";
  registry.technicalSettings.maintenanceBanner = InputCleaner.text(
    req.body.maintenanceBanner || "",
    200,
    "Maintenance banner",
    false,
  );
  registry.logPlatform("platform.settings_updated", "Updated technical settings", req.user.name);
  flash(req, "Technical settings saved.", "ok");
  return res.redirect("/platform");
});

router.post("/platform/backup/create", operatorRequired, (req, res) => {
  const { registry } = req.app.locals;
  const snap = registry.createBackup(req.user.name);
  flash(req, `Backup ${snap.id} created (${snap.businessCount} businesses).`, "ok");
  return res.redirect("/platform");
});

router.get("/platform/backup/:id/download", operatorRequired, (req, res) => {
  const snap = req.app.locals.registry.backups.find((b) => b.id === req.params.id);
  if (!snap) {
    flash(req, "Backup not found.", "error");
    return res.redirect("/platform");
  }
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${snap.id}.json"`);
  return res.send(snap.payload);
});

export default router;
