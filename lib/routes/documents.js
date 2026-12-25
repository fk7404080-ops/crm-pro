import express from "express";
import {
  buildDocumentPreview,
  DOCUMENT_CATEGORIES,
  formatBytes,
  MAX_DOCUMENT_BYTES,
  MAX_TENANT_DOCUMENTS,
  validateDocumentUpload,
} from "../documents.js";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors.js";
import { paginate } from "../pagination.js";
import { InputCleaner } from "../security.js";
import { businessUserRequired, flash, renderPage } from "../viewHelpers.js";

const router = express.Router();

function safeReturnPath(raw, fallback = "/documents") {
  const s = String(raw || "").trim();
  if (s === "/documents" || /^\/records\/(leads|contacts)\/\d+$/.test(s)) return s;
  return fallback;
}

function headerSafeName(name) {
  return String(name || "document")
    .replace(/[\r\n"\\]/g, "_")
    .slice(0, 120);
}

router.get("/documents", businessUserRequired, (req, res) => {
  const type = ["leads", "contacts", "general"].includes(req.query.type) ? String(req.query.type) : "";
  const q = String(req.query.q || "").trim();
  const visible = req.tenant.workspace.documents.visibleTo(req.tenant, req.user, { type, q });
  const { items, pager } = paginate(visible, req.query, 12);

  const leadMap = new Map(req.tenant.workspace.pipeline.visibleTo(req.user).map((l) => [l.id, l]));
  const contactMap = new Map(req.tenant.workspace.contacts.visibleTo(req.user).map((c) => [c.id, c]));

  const rows = items.map((doc) => {
    let linkedLabel = "General Workspace";
    let linkedUrl = "";
    if (doc.recordType === "leads" && doc.recordId) {
      const lead = leadMap.get(doc.recordId);
      linkedLabel = lead ? `Lead: ${lead.name}` : `Lead #${doc.recordId}`;
      if (lead) linkedUrl = `/records/leads/${lead.id}`;
    } else if (doc.recordType === "contacts" && doc.recordId) {
      const contact = contactMap.get(doc.recordId);
      linkedLabel = contact ? `Customer: ${contact.name}` : `Customer #${doc.recordId}`;
      if (contact) linkedUrl = `/records/contacts/${contact.id}`;
    }
    return {
      ...doc,
      sizeFormatted: formatBytes(doc.size),
      linkedLabel,
      linkedUrl,
      canDelete: req.user.isOwner || doc.uploadedBy === req.user.id,
    };
  });

  const canUploadLead = req.user.isOwner || req.user.hasPermission("canEditLeads");
  const canUploadContact = req.user.isOwner || req.user.hasPermission("canEditCustomers");

  return renderPage(req, res, "documents", {
    documents: rows,
    pager,
    activeType: type || "all",
    q,
    categories: DOCUMENT_CATEGORIES,
    maxBytesLabel: formatBytes(MAX_DOCUMENT_BYTES),
    leads: canUploadLead ? [...leadMap.values()].slice(0, 100) : [],
    contacts: canUploadContact ? [...contactMap.values()].slice(0, 100) : [],
    canUploadLead,
    canUploadContact,
  });
});

router.post("/documents/upload", businessUserRequired, (req, res) => {
  const wantsJson =
    String(req.headers.accept || "").includes("application/json") ||
    req.headers["x-requested-with"] === "fetch";
  const back = safeReturnPath(req.body?.returnTo, "/documents");

  try {
    if (req.tenant.workspace.documents.all().length >= MAX_TENANT_DOCUMENTS) {
      throw new ValidationError("Workspace document limit reached. Delete old files to upload more.");
    }

    const recordType = ["leads", "contacts", "general"].includes(req.body?.recordType)
      ? String(req.body.recordType)
      : "general";
    let recordId = null;

    if (recordType === "leads") {
      if (!req.user.isOwner && !req.user.hasPermission("canEditLeads")) {
        throw new ForbiddenError("You do not have permission to attach documents to leads.");
      }
      recordId = Number(req.body?.recordId);
      if (!Number.isInteger(recordId) || recordId <= 0) {
        throw new ValidationError("Please select a valid lead.");
      }
      req.tenant.workspace.pipeline.requireVisible(recordId, req.user);
    } else if (recordType === "contacts") {
      if (!req.user.isOwner && !req.user.hasPermission("canEditCustomers")) {
        throw new ForbiddenError("You do not have permission to attach documents to customers.");
      }
      recordId = Number(req.body?.recordId);
      if (!Number.isInteger(recordId) || recordId <= 0) {
        throw new ValidationError("Please select a valid customer.");
      }
      req.tenant.workspace.contacts.requireVisible(recordId, req.user);
    }

    const validated = validateDocumentUpload({
      fileName: req.body?.fileName,
      contentBase64: req.body?.contentBase64,
      declaredMime: req.body?.mimeType,
    });

    const category = DOCUMENT_CATEGORIES.includes(req.body?.category)
      ? String(req.body.category)
      : "General";
    const notes = InputCleaner.text(req.body?.notes || "", 300, "Description", false);

    const doc = req.tenant.workspace.documents.addDocument({
      businessId: req.tenant.business.id,
      ...validated,
      recordType,
      recordId,
      category,
      notes,
      uploadedBy: req.user.id,
      uploadedByName: req.user.name,
    });

    req.tenant.crm.log.record(`Document uploaded: ${doc.originalName}`, {
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: req.user.role,
      action: "document.uploaded",
      targetType: recordType === "leads" ? "lead" : recordType === "contacts" ? "contact" : "document",
      targetId: recordId || doc.id,
      details: `Uploaded ${doc.originalName} (${formatBytes(doc.size)})`,
    });

    if (wantsJson) {
      return res.json({
        ok: true,
        document: {
          id: doc.id,
          name: doc.originalName,
          ext: doc.ext,
          size: doc.size,
          sizeFormatted: formatBytes(doc.size),
          category: doc.category,
          recordType: doc.recordType,
          recordId: doc.recordId,
        },
      });
    }
    flash(req, `Uploaded ${doc.originalName}.`, "ok");
    return res.redirect(back);
  } catch (err) {
    if (wantsJson) {
      const code = err instanceof ForbiddenError ? 403 : err instanceof NotFoundError ? 404 : 400;
      return res.status(code).json({ ok: false, error: err.message });
    }
    flash(req, err.message, "error");
    return res.redirect(back);
  }
});

router.get("/documents/:did/preview", businessUserRequired, (req, res) => {
  try {
    const doc = req.tenant.workspace.documents.requireVisible(req.tenant, Number(req.params.did), req.user);
    return res.json({ ok: true, preview: buildDocumentPreview(doc) });
  } catch (err) {
    const code = err instanceof ForbiddenError ? 403 : 404;
    return res.status(code).json({ ok: false, error: err.message });
  }
});

router.get("/documents/:did/raw", businessUserRequired, (req, res) => {
  try {
    const doc = req.tenant.workspace.documents.requireVisible(req.tenant, Number(req.params.did), req.user);
    const buf = Buffer.from(doc.contentBase64 || "", "base64");
    const safeName = headerSafeName(doc.originalName);
    const inlineMime = doc.ext === ".csv" ? "text/plain; charset=utf-8" : doc.mimeType;
    res.setHeader("Content-Type", inlineMime);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Content-Disposition", `inline; filename="${safeName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; object-src 'self'; frame-ancestors 'self'");
    return res.send(buf);
  } catch {
    return res.status(404).send("Document not found.");
  }
});

router.get("/documents/:did/download", businessUserRequired, (req, res) => {
  try {
    const doc = req.tenant.workspace.documents.requireVisible(req.tenant, Number(req.params.did), req.user);
    const buf = Buffer.from(doc.contentBase64 || "", "base64");
    const safeName = headerSafeName(doc.originalName);
    res.setHeader("Content-Type", doc.mimeType);
    res.setHeader("Content-Length", String(buf.length));
    res.setHeader("Content-Disposition", `attachment; filename="${safeName}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    return res.send(buf);
  } catch {
    return res.status(404).send("Document not found.");
  }
});

router.post("/documents/:did/delete", businessUserRequired, (req, res) => {
  const back = safeReturnPath(req.body?.returnTo, "/documents");
  try {
    const doc = req.tenant.workspace.documents.requireVisible(req.tenant, Number(req.params.did), req.user);
    if (!req.user.isOwner && doc.uploadedBy !== req.user.id) {
      throw new ForbiddenError("Only the business owner or uploader can delete this document.");
    }
    req.tenant.workspace.documents.softDelete(doc.id);
    req.tenant.crm.log.record(`Document deleted: ${doc.originalName}`, {
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: req.user.role,
      action: "document.deleted",
      targetType: "document",
      targetId: doc.id,
      details: `Removed ${doc.originalName}`,
    });
    flash(req, `Removed ${doc.originalName}.`, "ok");
  } catch (err) {
    flash(req, err.message || "Could not remove document.", "error");
  }
  return res.redirect(back);
});

export default router;
