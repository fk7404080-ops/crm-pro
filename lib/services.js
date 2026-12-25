import crypto from "node:crypto";
import { ActivityLog } from "./activity.js";
import { FifoQueue, PriorityQueue, UndoStack } from "./dataStructures.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors.js";
import {
  Complaint,
  DEFAULT_EMPLOYEE_PERMISSIONS,
  Invitation,
  Role,
  Survey,
} from "./models.js";
import { Repository, UserRepository } from "./repositories.js";
import { PasswordHasher, PasswordPolicy } from "./security.js";

class ComplaintRepository extends Repository {
  constructor() {
    super("Complaint");
    this.fifo = new FifoQueue({ stillValid: (c) => c.isOpen });
    this.mostSevere = new PriorityQueue({
      priority: (c) => c.severity,
      stillValid: (c) => c.isOpen,
    });
  }

  _onAdd(complaint) {
    if (complaint.isOpen) {
      this.fifo.enqueue(complaint);
      this.mostSevere.push(complaint);
    }
  }
}

class SurveyRepository extends Repository {
  constructor() {
    super("Survey");
  }
}

export class CRMService {
  constructor(businessId = 0, directory = null) {
    this.businessId = businessId;
    this.directory = directory;
    this.users = new UserRepository();
    this.complaints = new ComplaintRepository();
    this.surveys = new SurveyRepository();
    this.invitations = new Map();
    this.log = new ActivityLog();
    this._undo = new UndoStack();
  }

  register(name, email, password, role = Role.EMPLOYEE, permissions = null, meta = {}) {
    if (!String(name || "").trim()) throw new ValidationError("Name is required.");
    PasswordPolicy.check(password);
    return this._createUser(name, email, PasswordHasher.hash(password), role, permissions, meta);
  }

  addEmployee(actor, name, email, password, permissions = null, meta = {}) {
    actor.requireOwner();
    const user = this.register(name, email, password, Role.EMPLOYEE, permissions, meta);
    this.log.recordAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "employee.added",
      targetType: "user",
      targetId: user.id,
      details: `Added employee ${user.name} (${user.email})`,
      userId: user.id,
    });
    return user;
  }

  createInvitation(actor, name, email, permissions = null) {
    actor.requireOwner();
    const cleanEmail = String(email).trim().toLowerCase();
    if (this.directory && this.directory.has(cleanEmail)) {
      throw new ConflictError("This email is already registered.");
    }
    const token = crypto.randomBytes(24).toString("base64url");
    const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
    const inv = new Invitation(token, this.businessId, name.trim(), cleanEmail, permissions, actor.name, expiresAt);
    this.invitations.set(token, inv);
    this.log.record(`Invitation created for ${cleanEmail}`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "employee.invited",
      targetType: "invitation",
      targetId: cleanEmail,
      details: `Invited ${name.trim()} (${cleanEmail})`,
    });
    return inv;
  }

  acceptInvitation(token, password) {
    const inv = this.invitations.get(token);
    if (!inv || inv.isAccepted || inv.isExpired) {
      throw new ValidationError("This invitation link is invalid or expired.");
    }
    PasswordPolicy.check(password);
    const user = this._createUser(
      inv.name,
      inv.email,
      PasswordHasher.hash(password),
      Role.EMPLOYEE,
      inv.permissions,
    );
    inv.acceptedAt = new Date().toISOString();
    this.log.recordAudit({
      actorId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: "employee.invitation_accepted",
      targetType: "user",
      targetId: user.id,
      details: `${user.name} accepted invitation`,
      userId: user.id,
    });
    return user;
  }

  updateEmployeePermissions(actor, userId, nextPerms) {
    actor.requireOwner();
    const target = this.users.require(userId);
    if (target.isOwner) throw new ForbiddenError("Cannot modify owner permissions.");
    target.permissions = {
      ...DEFAULT_EMPLOYEE_PERMISSIONS,
      canEditLeads: Boolean(nextPerms.canEditLeads),
      canEditCustomers: Boolean(nextPerms.canEditCustomers),
      canViewSales: Boolean(nextPerms.canViewSales),
      canCreateInvoices: Boolean(nextPerms.canCreateInvoices),
      canViewReports: Boolean(nextPerms.canViewReports),
    };
    this.log.record(`Permissions updated for ${target.name}`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "employee.permissions_updated",
      targetType: "user",
      targetId: target.id,
      details: `Updated permissions for ${target.name}`,
      userId: target.id,
    });
    return target;
  }

  _createUser(name, email, passwordHash, role, permissions = null, meta = {}) {
    const cleanEmail = String(email).trim().toLowerCase();
    if (this.directory) this.directory.claim(cleanEmail, this.businessId);
    try {
      const user = this.users.create(name, cleanEmail, passwordHash, this.businessId, role, permissions, meta);
      this.log.record(`User added: ${user.name}`);
      return user;
    } catch (err) {
      if (this.directory) this.directory.release(cleanEmail);
      throw err;
    }
  }

  login(email, password, meta = {}) {
    const user = this.users.byEmail(email);
    if (!user || !user.active || !user.checkPassword(password)) {
      this.log.recordLogin({
        userId: user ? user.id : null,
        userName: user ? user.name : "",
        email: String(email).trim().toLowerCase(),
        ip: meta.ip || "",
        success: false,
        reason: user && !user.active ? "Account disabled" : "Invalid credentials",
        userAgent: meta.userAgent || "",
      });
      throw new ForbiddenError("Wrong email or password.");
    }
    user.lastLoginAt = new Date().toISOString();
    this.log.record(`${user.name} logged in`);
    this.log.recordLogin({
      userId: user.id,
      userName: user.name,
      email: user.email,
      ip: meta.ip || "",
      success: true,
      reason: "Signed in",
      userAgent: meta.userAgent || "",
    });
    return user;
  }

  signInWithIdentity(profile, role = Role.OWNER) {
    let user = this.users.byEmail(profile.email);
    if (!user) {
      const displayName = profile.name || profile.email.split("@")[0];
      const randomSecret = crypto.randomBytes(32).toString("base64url");
      user = this._createUser(displayName, profile.email, PasswordHasher.hash(randomSecret), role);
      this.log.record(`User added via Google: ${user.name}`);
    }
    user.lastLoginAt = new Date().toISOString();
    this.log.record(`${user.name} logged in with Google`);
    return user;
  }

  changeOwnPassword(user, current, nextPw, confirm) {
    if (nextPw !== confirm) throw new ValidationError("The new passwords do not match.");
    PasswordPolicy.check(nextPw);
    user.changePassword(current, PasswordHasher.hash(nextPw));
    this.log.record(`${user.name} changed password`, {
      actorId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: "account.password_changed",
      targetType: "user",
      targetId: user.id,
      details: "Changed own password",
      userId: user.id,
    });
  }

  deleteUser(actor, userId) {
    actor.requireOwner();
    if (Number(userId) === actor.id) throw new ForbiddenError("You cannot delete yourself.");
    const target = this.users.require(userId);
    if (target.isOwner) throw new ForbiddenError("The business owner cannot be removed.");
    this.users.softDelete(target.id);
    this._undo.push({
      ownerOnly: true,
      restore: () => {
        this.users.restoreItem(target.id);
        this.log.record(`Undo: ${target.name} restored`);
        return `${target.name} has been restored.`;
      },
    });
    this.log.record(`User deleted: ${target.name}`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "employee.soft_deleted",
      targetType: "user",
      targetId: target.id,
      details: `Soft-deleted employee ${target.name}`,
      userId: target.id,
    });
    return target;
  }

  restoreUser(actor, userId) {
    actor.requireOwner();
    const restored = this.users.restoreItem(userId);
    this.log.record(`User restored: ${restored.name}`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "employee.restored",
      targetType: "user",
      targetId: restored.id,
      details: `Restored employee ${restored.name}`,
      userId: restored.id,
    });
    return restored;
  }

  undoLast(actor) {
    const action = this._undo.pop();
    if (!action) throw new ValidationError("Nothing to undo.");
    if (action.ownerOnly && !actor.isOwner) {
      this._undo.push(action);
      throw new ForbiddenError("Only the business owner can bring back a removed team member.");
    }
    return action.restore();
  }

  fileComplaint(user, text, severity) {
    const clean = String(text || "").trim();
    if (!clean) throw new ValidationError("Complaint text cannot be empty.");
    if (severity < 1 || severity > 5) throw new ValidationError("Severity must be between 1 and 5.");
    const complaint = this.complaints.add(
      new Complaint(this.complaints.nextId(), user.id, user.name, clean, severity),
    );
    this.log.record(`Complaint #${complaint.id} filed (severity ${severity})`, {
      actorId: user.id,
      actorName: user.name,
      actorRole: user.role,
      action: "complaint.created",
      targetType: "complaint",
      targetId: complaint.id,
      details: `Filed severity-${severity} complaint`,
      userId: user.id,
    });
    return complaint;
  }

  resolveOldest(actor) {
    actor.requireOwner();
    const c = this.complaints.fifo.dequeue();
    if (!c) throw new ValidationError("No open complaints.");
    c.resolve();
    this.log.record(`Complaint #${c.id} resolved (oldest first)`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "complaint.resolved_fifo",
      targetType: "complaint",
      targetId: c.id,
      details: "Resolved via FIFO queue",
    });
    return c;
  }

  resolveMostSevere(actor) {
    actor.requireOwner();
    const c = this.complaints.mostSevere.pop();
    if (!c) throw new ValidationError("No open complaints.");
    c.resolve();
    this.log.record(`Complaint #${c.id} resolved (most severe)`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "complaint.resolved_severe",
      targetType: "complaint",
      targetId: c.id,
      details: "Resolved via priority queue",
    });
    return c;
  }

  createSurvey(title, options, actor) {
    actor.requireOwner();
    const cleanTitle = String(title || "").trim();
    const cleanOpts = options.map((o) => String(o).trim()).filter(Boolean);
    if (!cleanTitle || cleanOpts.length < 2) {
      throw new ValidationError("Give a title and at least 2 options.");
    }
    const survey = this.surveys.add(new Survey(this.surveys.nextId(), cleanTitle, cleanOpts));
    this.log.record(`Survey created: ${survey.title}`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "survey.created",
      targetType: "survey",
      targetId: survey.id,
      details: `Created survey '${survey.title}'`,
    });
    return survey;
  }

  deleteSurvey(surveyId, actor) {
    actor.requireOwner();
    const survey = this.surveys.softDelete(surveyId);
    this._undo.push({
      ownerOnly: true,
      restore: () => {
        this.surveys.restoreItem(survey.id);
        this.log.record(`Undo: survey '${survey.title}' restored`);
        return "Survey has been restored.";
      },
    });
    this.log.record(`Survey deleted: ${survey.title}`, {
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "survey.deleted",
      targetType: "survey",
      targetId: survey.id,
      details: `Soft-deleted survey '${survey.title}'`,
    });
  }

  vote(user, surveyId, optionIndex) {
    const survey = this.surveys.require(surveyId);
    survey.castVote(user.id, optionIndex);
    this.log.record(`${user.name} voted in '${survey.title}'`);
  }

  shareText(surveyId) {
    const survey = this.surveys.get(surveyId);
    if (!survey) throw new NotFoundError("Survey not found.");
    return survey.shareText();
  }

  employeeNamesMap() {
    const map = new Map();
    for (const u of this.users.all({ includeDeleted: true })) {
      map.set(u.id, u.name);
    }
    return map;
  }
}
