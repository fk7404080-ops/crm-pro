import crypto from "node:crypto";
import ejs from "ejs";
import path from "node:path";
import { mergeSort } from "./dataStructures.js";
import { CRMError, ForbiddenError } from "./errors.js";
import { csvSafe } from "./security.js";

const VIEWS_DIR = path.resolve(process.cwd(), "views");

export function flash(req, message, category = "ok") {
  if (!req.session.flashes) req.session.flashes = [];
  req.session.flashes.push([category, String(message)]);
}

export function consumeFlashes(req) {
  const msgs = req.session.flashes || [];
  req.session.flashes = [];
  return msgs;
}

export function currentUser(req) {
  const { registry } = req.app.locals;
  if (!req.session || req.session.uid === undefined || req.session.bid === undefined) return null;
  if (req.session.sid && !registry.activeSessions.has(req.session.sid)) {
    delete req.session.uid;
    delete req.session.bid;
    delete req.session.sid;
    return null;
  }
  const user = registry.getUser(req.session.bid, req.session.uid);
  if (!user || !user.active || user.isDeleted) {
    delete req.session.uid;
    delete req.session.bid;
    delete req.session.sid;
    return null;
  }
  if (!user.isPlatformOwner) {
    const tenant = registry.get(user.businessId);
    if (!tenant || tenant.business.isSuspended) {
      delete req.session.uid;
      delete req.session.bid;
      delete req.session.sid;
      return null;
    }
  }
  if (req.session.sid) registry.touchSession(req.session.sid);
  return user;
}

export function currentTenant(req) {
  const user = currentUser(req);
  if (!user || user.isPlatformOwner) return null;
  return req.app.locals.registry.get(user.businessId);
}

export function applySessionCookiePolicy(req) {
  const fwdProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const isHttps = req.secure || fwdProto === "https";
  if (isHttps && req.session && req.session.cookie) {
    req.session.cookie.secure = true;
    req.session.cookie.sameSite = "none";
    req.session.cookie.partitioned = true;
  }
}

export function startSession(req, user) {
  const { registry } = req.app.locals;
  const oldSid = req.session.sid;
  if (oldSid) registry.revokeSession(oldSid);
  const sid = crypto.randomBytes(24).toString("base64url");
  applySessionCookiePolicy(req);
  req.session.uid = user.id;
  req.session.bid = user.businessId;
  req.session.sid = sid;
  req.session.welcome = user.name;
  req.session.csrf = req.session.csrf || crypto.randomBytes(24).toString("base64url");
  registry.registerSession(sid, user, req.ip || "unknown", req.headers["user-agent"] || "");
}

export function loginRequired(req, res, next) {
  const user = currentUser(req);
  if (!user) {
    if (req.path.startsWith("/api/")) {
      return res.status(401).json({ error: "Your session expired. Please sign in again." });
    }
    return res.redirect("/login");
  }
  req.user = user;
  next();
}

export function businessUserRequired(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.redirect("/login");
  if (user.isPlatformOwner) {
    return res.redirect("/platform");
  }
  req.user = user;
  req.tenant = req.app.locals.registry.get(user.businessId);
  if (!req.tenant) return res.redirect("/login");
  next();
}

export function ownerRequired(req, res, next) {
  const user = currentUser(req);
  if (!user) return res.redirect("/login");
  if (user.isPlatformOwner) return res.redirect("/platform");
  if (!user.isOwner) {
    flash(req, "Only the business owner can access this page.", "error");
    return res.redirect("/dashboard");
  }
  req.user = user;
  req.tenant = req.app.locals.registry.get(user.businessId);
  next();
}

export function operatorRequired(req, res, next) {
  const user = currentUser(req);
  if (!user || !user.isPlatformOwner) {
    return renderError(req, res, 404, "/", "Back to home", "Page not found", "That page does not exist.");
  }
  req.user = user;
  next();
}

export async function renderPage(req, res, page, context = {}) {
  const user = currentUser(req);
  const tenant = user && !user.isPlatformOwner ? req.app.locals.registry.get(user.businessId) : null;
  const welcome = req.session.welcome || null;
  if (welcome) delete req.session.welcome;

  const baseData = {
    ...res.locals,
    user,
    tenant,
    businessName: tenant ? tenant.business.name : "CRM Pro Platform",
    cur: tenant?.business.currency === "PKR" ? "Rs " : "$",
    activePath: req.path,
    queryText: String(req.query.q || ""),
    isOperator: Boolean(user && user.isPlatformOwner),
    maintenanceBanner: req.app.locals.registry.technicalSettings.maintenanceBanner,
    ...context,
  };

  // Signed-in pages carry the account's theme and private data: never let the browser
  // keep them, so Back after logout cannot show a stale (e.g. dark) app page.
  res.set("Cache-Control", "no-store");
  const inner = await ejs.renderFile(path.join(VIEWS_DIR, "pages", `${page}.ejs`), baseData);
  const notifs = user && user.isPlatformOwner
    ? req.app.locals.registry.platformLogs.slice(0, 6).map((l) => `${l.time.slice(11)} - ${l.details || l.action}`)
    : tenant
      ? tenant.crm.log.first(6)
      : [];

  return res.render("layout", {
    ...baseData,
    inner,
    messages: consumeFlashes(req),
    notifs,
    welcome,
  });
}

export async function renderAuth(req, res, page, heading, sub, extra = {}) {
  const data = { ...res.locals, showOwl: page === "login", ...extra };
  const inner = await ejs.renderFile(path.join(VIEWS_DIR, "pages", `${page}.ejs`), data);
  return res.render("auth_layout", {
    ...data,
    inner,
    heading,
    sub,
    messages: consumeFlashes(req),
  });
}

export async function renderError(req, res, status, href, label, heading, sub) {
  const inner = await ejs.renderFile(path.join(VIEWS_DIR, "pages", "error.ejs"), { href, label });
  return res.status(status).render("auth_layout", {
    ...res.locals,
    showOwl: false,
    inner,
    heading,
    sub,
    messages: consumeFlashes(req),
  });
}

export function runAction(req, res, action, successMsg, backPath) {
  try {
    const result = action();
    flash(req, typeof result === "string" ? result : successMsg, "ok");
    if (req.tenant) req.tenant.searchCache.clear();
  } catch (err) {
    if (err instanceof CRMError || err instanceof ForbiddenError || err instanceof Error) {
      flash(req, err.message, "error");
    } else {
      flash(req, "Action could not be completed.", "error");
    }
  }
  return res.redirect(backPath);
}

export function csvResponse(res, filename, header, rows) {
  const escape = (val) => {
    const safe = String(csvSafe(val) ?? "");
    if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
    return safe;
  };
  const body = [header, ...rows].map((r) => r.map(escape).join(",")).join("\r\n");
  const bytes = Buffer.byteLength(body, "utf8");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Length", String(bytes));
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  return res.send(body);
}

export function sortedLeads(items, sort) {
  if (sort === "value") return mergeSort(items, { key: (l) => l.value, reverse: true });
  if (sort === "name") return mergeSort(items, { key: (l) => l.name.toLowerCase(), reverse: false });
  return mergeSort(items, { key: (l) => l.id, reverse: true });
}

export function formatMoney(n) {
  return Number(n || 0).toLocaleString("en-US");
}

export function scopedSearch(tenant, user, q) {
  const ql = q.toLowerCase();
  const leads = tenant.workspace.pipeline
    .visibleTo(user)
    .filter((l) => `${l.name} ${l.company} ${l.stage}`.toLowerCase().includes(ql));
  const contacts = tenant.workspace.contacts.listing(q, user);
  const notes = tenant.workspace.notes.listing(q, user);
  const invoices = tenant.workspace.invoices
    .visibleTo(user)
    .filter((i) => `${i.number} ${i.customerName} ${i.description} ${i.status}`.toLowerCase().includes(ql));
  const followups = tenant.workspace.followups
    .visibleTo(user)
    .filter((f) => `${f.title} ${f.lead}`.toLowerCase().includes(ql));
  const employees = user.isOwner
    ? tenant.crm.users.sortedByName().filter((u) => `${u.name} ${u.email} ${u.role}`.toLowerCase().includes(ql))
    : [];
  return { leads, contacts, notes, invoices, followups, employees };
}

export function employeeListForSelect(tenant) {
  return tenant.crm.users.sortedByName().map((u) => ({ id: u.id, name: u.name, role: u.role }));
}

export function assigneeName(namesMap, id) {
  if (!id) return "Unassigned";
  return namesMap.get(id) || "Removed user";
}

export function todayIso() {
  return new Date().toISOString().slice(0, 10);
}
