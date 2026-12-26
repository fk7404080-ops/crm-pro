import { ForbiddenError, ValidationError } from "./errors.js";
import { PasswordHasher } from "./security.js";

export class Entity {
  constructor(id) {
    this.id = id;
    this.deletedAt = null;
  }

  get isDeleted() {
    return this.deletedAt !== null;
  }

  softDelete(isoNow = new Date().toISOString()) {
    this.deletedAt = isoNow;
  }

  restore() {
    this.deletedAt = null;
  }
}

export const Role = Object.freeze({
  PLATFORM_OWNER: "platform_owner",
  OWNER: "owner",
  EMPLOYEE: "employee",
});

export const DEFAULT_EMPLOYEE_PERMISSIONS = Object.freeze({
  canEditLeads: true,
  canEditCustomers: true,
  canViewSales: true,
  canCreateInvoices: false,
  canViewReports: false,
});

export const ALL_OWNER_PERMISSIONS = Object.freeze({
  canEditLeads: true,
  canEditCustomers: true,
  canViewSales: true,
  canCreateInvoices: true,
  canViewReports: true,
});

export const SUBSCRIPTION_PLANS = ["Starter", "Growth", "Enterprise"];
export const BUSINESS_STATUSES = ["active", "trial", "suspended"];
export const INVOICE_STATUSES = ["draft", "sent", "paid", "overdue"];

export class Business extends Entity {
  constructor(
    id,
    name,
    dealValue = 0,
    {
      plan = "Starter",
      status = "active",
      currency = "USD",
      taxRate = 0,
      createdAt = new Date().toISOString(),
    } = {},
  ) {
    super(id);
    this.name = name;
    this.dealValue = dealValue;
    this.plan = plan;
    this.status = status;
    this.currency = currency;
    this.taxRate = taxRate;
    this.createdAt = createdAt;
  }

  get isSuspended() {
    return this.status === "suspended";
  }
}

export class User extends Entity {
  constructor(
    id,
    name,
    email,
    passwordHash,
    businessId = 0,
    role = Role.EMPLOYEE,
    permissions = null,
    active = true,
    meta = {},
  ) {
    super(id);
    this.name = name;
    this.email = email;
    this.passwordHash = passwordHash;
    this.businessId = businessId;
    this.role = role;
    this.permissions =
      role === Role.OWNER || role === Role.PLATFORM_OWNER
        ? { ...ALL_OWNER_PERMISSIONS }
        : { ...DEFAULT_EMPLOYEE_PERMISSIONS, ...(permissions || {}) };
    this.active = active;
    this.employeeCode = String(meta?.employeeCode || "");
    this.username = String(meta?.username || "");
    this.department = String(meta?.department || "");
    this.jobTitle = String(meta?.jobTitle || "");
    this.phone = String(meta?.phone || "");
    this.createdAt = new Date().toISOString();
    this.lastLoginAt = null;
    this.theme = "light";
    this.faceIdEnabled = meta?.faceIdEnabled !== undefined ? Boolean(meta.faceIdEnabled) : true;
  }

  get isPlatformOwner() {
    return this.role === Role.PLATFORM_OWNER;
  }

  get isOwner() {
    return this.role === Role.OWNER;
  }

  get isEmployee() {
    return this.role === Role.EMPLOYEE;
  }

  get roleLabel() {
    if (this.isPlatformOwner) return "Platform Owner";
    if (this.isOwner) return "Business Owner";
    return "Employee";
  }

  hasPermission(key) {
    if (this.isOwner || this.isPlatformOwner) return true;
    return Boolean(this.permissions && this.permissions[key]);
  }

  requireOwner() {
    if (!this.isOwner) throw new ForbiddenError("Only the business owner can do this.");
  }

  checkPassword(password) {
    return PasswordHasher.verify(this.passwordHash, password);
  }

  changePassword(current, newHash) {
    if (!this.checkPassword(current)) throw new ForbiddenError("Current password is wrong.");
    this.passwordHash = newHash;
  }

  setPasswordHash(newHash) {
    this.passwordHash = newHash;
  }
}

export const ComplaintStatus = Object.freeze({
  OPEN: "open",
  RESOLVED: "resolved",
});

export class Complaint extends Entity {
  constructor(id, userId, userName, text, severity, status = ComplaintStatus.OPEN) {
    super(id);
    this.userId = userId;
    this.userName = userName;
    this.text = text;
    this.severity = severity;
    this.status = status;
    this.createdAt = new Date().toISOString();
  }

  get isOpen() {
    return this.status === ComplaintStatus.OPEN && !this.isDeleted;
  }

  resolve() {
    if (!this.isOpen) throw new ValidationError("This complaint is already resolved.");
    this.status = ComplaintStatus.RESOLVED;
  }
}

export class Survey extends Entity {
  constructor(id, title, options) {
    super(id);
    this.title = title;
    this.options = options;
    this.votes = Array(options.length).fill(0);
    this.voters = new Set();
  }

  castVote(userId, optionIndex) {
    if (optionIndex < 0 || optionIndex >= this.options.length) {
      throw new ValidationError("Invalid option.");
    }
    if (this.voters.has(userId)) {
      throw new ValidationError("You have already voted in this survey.");
    }
    this.votes[optionIndex] += 1;
    this.voters.add(userId);
  }

  shareText() {
    return `Survey: ${this.title}\nOptions: ${this.options.join(", ")}`;
  }
}

export const STAGES = ["New", "Qualified", "Proposal", "Won"];

export class Lead extends Entity {
  constructor(
    id,
    name,
    company,
    value,
    stage,
    created = "",
    source = "Direct",
    assignedTo = null,
    notes = "",
  ) {
    super(id);
    this.name = name;
    this.company = company;
    this.value = value;
    this.stage = stage;
    this.created = created;
    this.source = source;
    this.assignedTo = assignedTo;
    this.notes = notes;
  }

  ageInDays(todayIso) {
    if (!this.created) return 0;
    const t = Date.parse(todayIso + "T00:00:00Z");
    const c = Date.parse(this.created + "T00:00:00Z");
    return Math.floor((t - c) / 86400000);
  }
}

export class Note extends Entity {
  constructor(id, text, author, pinned = false, authorId = null) {
    super(id);
    this.text = text;
    this.author = author;
    this.authorId = authorId;
    this.pinned = pinned;
    this.createdAt = new Date().toISOString();
  }

  togglePin() {
    this.pinned = !this.pinned;
  }
}

export class FollowUp extends Entity {
  constructor(id, title, due, lead = "", done = false, assignedTo = null, createdBy = null) {
    super(id);
    this.title = title;
    this.due = due;
    this.lead = lead;
    this.done = done;
    this.assignedTo = assignedTo;
    this.createdBy = createdBy;
  }

  complete() {
    this.done = true;
  }

  isOverdue(todayIso) {
    return !this.done && !this.isDeleted && this.due < todayIso;
  }
}

export class Contact extends Entity {
  constructor(id, name, email, phone, company, assignedTo = null) {
    super(id);
    this.name = name;
    this.email = email;
    this.phone = phone;
    this.company = company;
    this.assignedTo = assignedTo;
  }
}

export class Invoice extends Entity {
  constructor(
    id,
    number,
    customerName,
    description,
    amount,
    dueDate,
    status = "draft",
    assignedTo = null,
    contactId = null,
    leadId = null,
    taxAmount = 0,
    createdBy = null,
  ) {
    super(id);
    this.number = number;
    this.customerName = customerName;
    this.description = description;
    this.amount = Number(amount) || 0;
    this.taxAmount = Number(taxAmount) || 0;
    this.dueDate = dueDate;
    this.status = status;
    this.assignedTo = assignedTo;
    this.contactId = contactId;
    this.leadId = leadId;
    this.createdBy = createdBy;
    this.createdAt = new Date().toISOString();
    this.paidAt = status === "paid" ? this.createdAt : null;
  }

  get total() {
    return this.amount + this.taxAmount;
  }

  markStatus(status) {
    if (!INVOICE_STATUSES.includes(status)) {
      throw new ValidationError("Invalid invoice status.");
    }
    this.status = status;
    if (status === "paid" && !this.paidAt) this.paidAt = new Date().toISOString();
    if (status !== "paid") this.paidAt = null;
  }
}

export class Invitation {
  constructor(token, businessId, name, email, permissions, invitedBy, expiresAt) {
    this.token = token;
    this.businessId = businessId;
    this.name = name;
    this.email = email.toLowerCase();
    this.permissions = { ...DEFAULT_EMPLOYEE_PERMISSIONS, ...(permissions || {}) };
    this.invitedBy = invitedBy;
    this.createdAt = new Date().toISOString();
    this.expiresAt = expiresAt;
    this.acceptedAt = null;
  }

  get isExpired() {
    return Date.now() > this.expiresAt;
  }

  get isAccepted() {
    return this.acceptedAt !== null;
  }
}

export class PasswordResetToken {
  constructor(token, userId, businessId, email, expiresAt) {
    this.token = token;
    this.userId = userId;
    this.businessId = businessId;
    this.email = email.toLowerCase();
    this.createdAt = new Date().toISOString();
    this.expiresAt = expiresAt;
    this.usedAt = null;
  }

  get isValid() {
    return !this.usedAt && Date.now() <= this.expiresAt;
  }
}

export const TicketTarget = Object.freeze({
  OWNER: "owner",
  PLATFORM: "platform",
});

export class Ticket extends Entity {
  constructor(
    id,
    businessId,
    authorId,
    authorName,
    target,
    subject,
    body,
    status = "open",
    reply = "",
    repliedBy = "",
  ) {
    super(id);
    this.businessId = businessId;
    this.authorId = authorId;
    this.authorName = authorName;
    this.target = target;
    this.subject = subject;
    this.body = body;
    this.status = status;
    this.reply = reply;
    this.repliedBy = repliedBy;
    this.createdAt = new Date().toISOString();
  }
}

export class DocumentRecord extends Entity {
  constructor(
    id,
    {
      businessId,
      originalName,
      ext,
      mimeType,
      size,
      recordType = "general",
      recordId = null,
      category = "General",
      notes = "",
      uploadedBy = null,
      uploadedByName = "",
      contentBase64 = "",
      createdAt = new Date().toISOString(),
    } = {},
  ) {
    super(id);
    this.businessId = businessId;
    this.originalName = originalName;
    this.ext = ext;
    this.mimeType = mimeType;
    this.size = Number(size) || 0;
    this.recordType = recordType;
    this.recordId = recordId ? Number(recordId) : null;
    this.category = category || "General";
    this.notes = notes || "";
    this.uploadedBy = uploadedBy;
    this.uploadedByName = uploadedByName || "";
    this.contentBase64 = contentBase64 || "";
    this.createdAt = createdAt;
  }
}
