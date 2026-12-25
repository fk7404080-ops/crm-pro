import path from "node:path";
import zlib from "node:zlib";
import { ForbiddenError, ValidationError } from "./errors.js";

export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024; // 2 MB per file for encrypted StateStore replication
export const MAX_TENANT_DOCUMENTS = 200;

export const DOCUMENT_CATEGORIES = ["General", "Proposal", "Contract", "Invoice", "ID / KYC", "Report"];

export const ALLOWED_EXTENSIONS = Object.freeze({
  ".pdf": { mime: "application/pdf", kind: "pdf", label: "PDF Document" },
  ".docx": {
    mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    kind: "docx",
    label: "Word Document",
  },
  ".png": { mime: "image/png", kind: "image", label: "PNG Image" },
  ".jpg": { mime: "image/jpeg", kind: "image", label: "JPEG Image" },
  ".jpeg": { mime: "image/jpeg", kind: "image", label: "JPEG Image" },
  ".webp": { mime: "image/webp", kind: "image", label: "WebP Image" },
  ".gif": { mime: "image/gif", kind: "image", label: "GIF Image" },
  ".txt": { mime: "text/plain; charset=utf-8", kind: "text", label: "Text File" },
  ".csv": { mime: "text/csv; charset=utf-8", kind: "text", label: "CSV File" },
});

export function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || "").replaceAll("\\", "/")).trim();
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "_")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new ValidationError("Please choose a valid filename.");
  }
  return cleaned.slice(0, 120);
}

function hasMagicBytes(buf, ext) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return false;
  switch (ext) {
    case ".pdf":
      return buf.subarray(0, 5).toString("ascii") === "%PDF-";
    case ".png":
      return (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
      );
    case ".jpg":
    case ".jpeg":
      return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case ".gif": {
      const hdr = buf.subarray(0, 6).toString("ascii");
      return hdr === "GIF87a" || hdr === "GIF89a";
    }
    case ".webp":
      return (
        buf.length >= 12 &&
        buf.subarray(0, 4).toString("ascii") === "RIFF" &&
        buf.subarray(8, 12).toString("ascii") === "WEBP"
      );
    case ".docx": {
      // ZIP local file header: PK\x03\x04 and must contain Office Open XML markers
      if (buf.length < 30 || buf[0] !== 0x50 || buf[1] !== 0x4b || buf[2] !== 0x03 || buf[3] !== 0x04) {
        return false;
      }
      return buf.includes(Buffer.from("word/")) || buf.includes(Buffer.from("[Content_Types].xml"));
    }
    case ".txt":
    case ".csv": {
      // Reject binary / NUL bytes and obvious executable signatures
      if (buf.includes(0x00)) return false;
      if (buf.subarray(0, 2).toString("ascii") === "MZ" || buf.subarray(0, 4).toString("ascii") === "\x7fELF") {
        return false;
      }
      const sample = buf.toString("utf8");
      if (sample.includes("\uFFFD")) return false;
      return true;
    }
    default:
      return false;
  }
}

export function validateDocumentUpload({ fileName, contentBase64, declaredMime = "" }) {
  const safeName = sanitizeFileName(fileName);
  const ext = path.extname(safeName).toLowerCase();
  const spec = Object.hasOwn(ALLOWED_EXTENSIONS, ext) ? ALLOWED_EXTENSIONS[ext] : null;
  if (!spec) {
    throw new ValidationError(
      "Unsupported file type. Allowed formats: PDF, DOCX, PNG, JPG, WEBP, GIF, TXT, CSV.",
    );
  }

  const rawB64 = String(contentBase64 || "").replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
  if (!rawB64) {
    throw new ValidationError("The selected file is empty.");
  }
  if (rawB64.length > Math.ceil((MAX_DOCUMENT_BYTES * 4) / 3) + 64) {
    throw new ValidationError("File exceeds the 2 MB upload limit.");
  }
  const buf = Buffer.from(rawB64, "base64");
  if (!buf.length) {
    throw new ValidationError("Could not read uploaded file bytes.");
  }
  if (buf.length > MAX_DOCUMENT_BYTES) {
    throw new ValidationError("File exceeds the 2 MB upload limit.");
  }

  // Reject dangerous active HTML/SVG MIME declarations even when extension looks benign
  const cleanDeclared = String(declaredMime || "").toLowerCase();
  if (cleanDeclared.includes("html") || cleanDeclared.includes("svg") || cleanDeclared.includes("javascript")) {
    throw new ValidationError("Active script and HTML files are blocked for security.");
  }

  if (!hasMagicBytes(buf, ext)) {
    throw new ValidationError(
      `File contents do not match ${ext.toUpperCase()} format. Please upload an authentic ${ext.toUpperCase()} file.`,
    );
  }

  return {
    originalName: safeName,
    ext,
    mimeType: spec.mime,
    kind: spec.kind,
    size: buf.length,
    contentBase64: buf.toString("base64"),
  };
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Extracts plain text from word/document.xml inside a validated DOCX (ZIP) buffer
 * without requiring third-party archive dependencies.
 */
export function extractDocxPreviewText(buf, maxChars = 12_000) {
  try {
    let offset = 0;
    while (offset + 30 <= buf.length) {
      if (buf.readUInt32LE(offset) !== 0x04034b50) break;
      const flags = buf.readUInt16LE(offset + 6);
      const method = buf.readUInt16LE(offset + 8);
      const compressedSize = buf.readUInt32LE(offset + 18);
      const nameLen = buf.readUInt16LE(offset + 26);
      const extraLen = buf.readUInt16LE(offset + 28);
      const nameStart = offset + 30;
      const dataStart = nameStart + nameLen + extraLen;
      if (dataStart > buf.length) break;
      const entryName = buf.subarray(nameStart, nameStart + nameLen).toString("utf8");

      // If data descriptor bit is set (flags & 8) and compressedSize is 0, find next PK header safely
      let entrySize = compressedSize;
      if ((flags & 0x08) && compressedSize === 0) {
        const nextPk = buf.indexOf(Buffer.from([0x50, 0x4b]), dataStart);
        if (nextPk === -1) break;
        entrySize = nextPk - dataStart;
        if (entrySize >= 16 && buf.readUInt32LE(dataStart + entrySize - 16) === 0x08074b50) {
          entrySize -= 16;
        } else if (entrySize >= 12) {
          entrySize -= 12;
        }
      }

      if (dataStart + entrySize > buf.length) break;
      const slice = buf.subarray(dataStart, dataStart + entrySize);

      if (entryName === "word/document.xml") {
        let xmlBuf = slice;
        if (method === 8) {
          xmlBuf = zlib.inflateRawSync(slice);
        } else if (method !== 0) {
          return "Preview unavailable for this DOCX compression method. Use Download to open locally.";
        }
        const rawXml = xmlBuf.toString("utf8");
        const text = rawXml
          .replace(/<\/w:p>/g, "\n")
          .replace(/<w:tab\/>/g, "\t")
          .replace(/<[^>]+>/g, "")
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        return text ? text.slice(0, maxChars) : "(Document has no readable body text)";
      }

      offset = dataStart + entrySize;
      if (flags & 0x08) {
        if (offset + 16 <= buf.length && buf.readUInt32LE(offset) === 0x08074b50) {
          offset += 16;
        }
      }
    }
  } catch {
    return "DOCX preview could not be extracted safely. Click Download to view the file.";
  }
  return "DOCX content verified. Click Download to open the document.";
}

export function canAccessDocument(tenant, doc, user) {
  if (!user || !tenant || doc.isDeleted) return false;
  if (doc.businessId !== tenant.business.id) return false;
  if (user.isOwner) return true;
  if (doc.recordType === "leads" && doc.recordId) {
    const lead = tenant.workspace.pipeline.get(doc.recordId);
    return Boolean(lead && lead.assignedTo === user.id);
  }
  if (doc.recordType === "contacts" && doc.recordId) {
    const contact = tenant.workspace.contacts.get(doc.recordId);
    return Boolean(contact && contact.assignedTo === user.id);
  }
  return doc.uploadedBy === user.id;
}

export function requireDocumentAccess(tenant, doc, user) {
  if (!canAccessDocument(tenant, doc, user)) {
    throw new ForbiddenError("You do not have permission to access this document.");
  }
  return doc;
}

export function buildDocumentPreview(doc) {
  const spec = ALLOWED_EXTENSIONS[doc.ext] || { kind: "binary", label: "Document" };
  const buf = Buffer.from(doc.contentBase64 || "", "base64");
  const base = {
    id: doc.id,
    name: doc.originalName,
    ext: doc.ext,
    kind: spec.kind,
    label: spec.label,
    mimeType: doc.mimeType,
    size: doc.size,
    sizeFormatted: formatBytes(doc.size),
    category: doc.category,
    notes: doc.notes,
    uploadedByName: doc.uploadedByName,
    createdAt: doc.createdAt,
    rawUrl: `/documents/${doc.id}/raw`,
    downloadUrl: `/documents/${doc.id}/download`,
  };
  if (spec.kind === "text") {
    return {
      ...base,
      textPreview: buf.toString("utf8").slice(0, 32_000),
    };
  }
  if (spec.kind === "docx") {
    return {
      ...base,
      textPreview: extractDocxPreviewText(buf),
    };
  }
  return base;
}
