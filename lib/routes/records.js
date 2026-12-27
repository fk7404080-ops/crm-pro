// Bookmarks, comments and call logging on leads and customers.
import crypto from "node:crypto";
import express from "express";
import { DOCUMENT_CATEGORIES, formatBytes, MAX_DOCUMENT_BYTES } from "../documents.js";
import { InputCleaner } from "../security.js";
import { businessUserRequired, flash, renderPage } from "../viewHelpers.js";

const router = express.Router();
const REPOS = { leads: "pipeline", contacts: "contacts" };

export function savedIds(req, type) {
  const prefix = `${req.user.id}:${type}:`;
  return new Set([...req.tenant.bookmarks].filter((k) => k.startsWith(prefix)).map((k) => Number(k.slice(prefix.length))));
}

/** Loads the record through the same visibility rule the list pages use. */
function load(req, res, next) {
  const repo = Object.hasOwn(REPOS, req.params.type) && req.tenant.workspace[REPOS[req.params.type]];
  try {
    req.record = repo.requireVisible(Number(req.params.id), req.user);
    return next();
  } catch {
    return res.status(404).send("Record not found.");
  }
}
const guard = ["/records/:type/:id", businessUserRequired, load];
const here = (req) => `/records/${req.params.type}/${req.record.id}`;
const sameRecord = (req) => (c) => c.type === req.params.type && c.recordId === req.record.id;

function audit(req, action, details) {
  req.tenant.crm.log.record(details, {
    actorId: req.user.id, actorName: req.user.name, actorRole: req.user.role,
    action, targetType: req.params.type === "leads" ? "lead" : "contact", targetId: req.record.id, details,
  });
}

router.get(...guard, (req, res) => {
  const docs = req.tenant.workspace.documents
    .visibleTo(req.tenant, req.user, { type: req.params.type, recordId: req.record.id })
    .map((d) => ({
      ...d,
      sizeFormatted: formatBytes(d.size),
      canDelete: req.user.isOwner || d.uploadedBy === req.user.id,
    }));
  const canUploadDoc =
    req.user.isOwner ||
    req.user.hasPermission(req.params.type === "leads" ? "canEditLeads" : "canEditCustomers");
  return renderPage(req, res, "record", {
    type: req.params.type,
    record: req.record,
    isSaved: savedIds(req, req.params.type).has(req.record.id),
    comments: req.tenant.comments.filter(sameRecord(req)),
    documents: docs,
    documentCategories: DOCUMENT_CATEGORIES,
    maxBytesLabel: formatBytes(MAX_DOCUMENT_BYTES),
    canUploadDoc,
  });
});

router.post("/records/:type/:id/bookmark", businessUserRequired, load, (req, res) => {
  const key = `${req.user.id}:${req.params.type}:${req.record.id}`;
  const saved = !req.tenant.bookmarks.delete(key);
  if (saved) req.tenant.bookmarks.add(key);
  if (req.headers["x-requested-with"] === "fetch") return res.json({ saved });
  return res.redirect(here(req));
});

router.post("/records/:type/:id/comments", businessUserRequired, load, (req, res) => {
  try {
    if (req.tenant.comments.length >= 5000) throw new Error("This workspace has reached its comment limit.");
    req.tenant.comments.push({
      id: crypto.randomUUID(), type: req.params.type, recordId: req.record.id,
      authorId: req.user.id, author: req.user.name, at: new Date().toISOString(),
      text: InputCleaner.text(req.body.text, 1000, "Comment"),
    });
    audit(req, "comment.created", `Commented on ${req.record.name}`);
  } catch (err) {
    flash(req, err.message, "error");
  }
  return res.redirect(here(req));
});

router.post("/records/:type/:id/comments/:cid/delete", businessUserRequired, load, (req, res) => {
  const i = req.tenant.comments.findIndex((c) => sameRecord(req)(c) && c.id === req.params.cid);
  const comment = req.tenant.comments[i];
  if (comment && (req.user.isOwner || comment.authorId === req.user.id)) {
    req.tenant.comments.splice(i, 1);
    audit(req, "comment.deleted", `Deleted a comment on ${req.record.name}`);
  } else {
    flash(req, "You cannot delete that comment.", "error");
  }
  return res.redirect(here(req));
});

router.post("/records/:type/:id/call", businessUserRequired, load, (req, res) => {
  const seconds = Math.min(86_400, Math.max(0, Math.round(Number(req.body.seconds) || 0)));
  const length = `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  req.tenant.comments.push({
    id: crypto.randomUUID(), type: req.params.type, recordId: req.record.id,
    authorId: req.user.id, author: req.user.name, at: new Date().toISOString(), text: `📞 Call logged (${length})`,
  });
  audit(req, "call.logged", `Call with ${req.record.name} (${length})`);
  return res.json({ ok: true });
});

export default router;
