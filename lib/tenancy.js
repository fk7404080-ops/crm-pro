import crypto from "node:crypto";
import { HashTable, LRUCache } from "./dataStructures.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors.js";
import {
  BUSINESS_STATUSES,
  Business,
  PasswordResetToken,
  Role,
  SUBSCRIPTION_PLANS,
  User,
} from "./models.js";
import { PasswordHasher, PasswordPolicy } from "./security.js";
import { CRMService } from "./services.js";
import { Tickets } from "./support.js";
import { Workspace } from "./workspace.js";

export class EmailDirectory {
  constructor() {
    this._businessOf = new HashTable();
  }

  claim(email, businessId) {
    const clean = String(email).trim().toLowerCase();
    if (this._businessOf.has(clean)) {
      throw new ConflictError("This email is already registered.");
    }
    this._businessOf.put(clean, businessId);
  }

  release(email) {
    this._businessOf.remove(String(email).trim().toLowerCase());
  }

  businessOf(email) {
    return this._businessOf.get(String(email).trim().toLowerCase(), null);
  }

  has(email) {
    return this._businessOf.has(String(email).trim().toLowerCase());
  }
}

export class Tenant {
  constructor(business, crm) {
    this.business = business;
    this.crm = crm;
    this.workspace = new Workspace();
    this.tickets = new Tickets();
    this.searchCache = new LRUCache(64);
    this.comments = [];
    this.bookmarks = new Set();
    this.feedback = new Map(); // key -> Map(userId -> value)
  }
}

export class TenantRegistry {
  constructor(operatorEmail = "") {
    this._tenants = new Map();
    this._nextId = 1;
    this.directory = new EmailDirectory();
    this.operatorEmail = (operatorEmail || "admin@crm.com").trim().toLowerCase();
    this.platformOwner = null;
    this.platformLogs = [];
    this.systemErrors = [];
    this.loginHistory = [];
    this.activeSessions = new Map();
    this.resetTokens = new Map();
    this.backups = [];
    this.technicalSettings = {
      allowNewSignups: true,
      maintenanceBanner: "",
      sessionTimeoutHours: 8,
    };
  }

  ensurePlatformOwner(defaultPassword) {
    if (this.platformOwner) return this.platformOwner;
    const owner = new User(
      0,
      "Platform Admin",
      this.operatorEmail,
      PasswordHasher.hash(defaultPassword),
      0,
      Role.PLATFORM_OWNER,
    );
    this.platformOwner = owner;
    if (!this.directory.has(owner.email)) {
      this.directory.claim(owner.email, 0);
    }
    return owner;
  }

  isOperator(user) {
    return Boolean(user && user.isPlatformOwner);
  }

  logPlatform(action, details = "", actor = "Platform") {
    this.platformLogs.unshift({
      time: new Date().toISOString().replace("T", " ").slice(0, 19),
      actor,
      action,
      details,
    });
    if (this.platformLogs.length > 300) this.platformLogs.pop();
  }

  logError(message, route = "") {
    this.systemErrors.unshift({
      time: new Date().toISOString().replace("T", " ").slice(0, 19),
      route,
      message: String(message).slice(0, 300),
    });
    if (this.systemErrors.length > 200) this.systemErrors.pop();
  }

  registerSession(sessionId, user, ip, userAgent) {
    this.activeSessions.set(sessionId, {
      sessionId,
      userId: user.id,
      userName: user.name,
      email: user.email,
      role: user.role,
      businessId: user.businessId,
      ip: String(ip || "unknown"),
      userAgent: String(userAgent || "").slice(0, 120),
      createdAt: new Date().toISOString().replace("T", " ").slice(0, 19),
      lastSeenAt: new Date().toISOString().replace("T", " ").slice(0, 19),
    });
  }

  touchSession(sessionId) {
    const s = this.activeSessions.get(sessionId);
    if (s) s.lastSeenAt = new Date().toISOString().replace("T", " ").slice(0, 19);
  }

  revokeSession(sessionId) {
    this.activeSessions.delete(sessionId);
  }

  revokeUserSessions(businessId, userId, exceptSessionId = null) {
    for (const [sid, meta] of this.activeSessions.entries()) {
      if (meta.businessId === businessId && meta.userId === userId && sid !== exceptSessionId) {
        this.activeSessions.delete(sid);
      }
    }
  }

  sessionsForUser(user) {
    const out = [];
    for (const s of this.activeSessions.values()) {
      if (user.isPlatformOwner) {
        out.push(s);
      } else if (user.isOwner && s.businessId === user.businessId) {
        out.push(s);
      } else if (s.businessId === user.businessId && s.userId === user.id) {
        out.push(s);
      }
    }
    return out;
  }

  get(businessId) {
    if (!businessId) return null;
    return this._tenants.get(Number(businessId)) || null;
  }

  all() {
    return [...this._tenants.values()];
  }

  getUser(businessId, userId) {
    if (Number(businessId) === 0 && Number(userId) === 0) {
      return this.platformOwner;
    }
    const tenant = this.get(businessId);
    if (!tenant) return null;
    return tenant.crm.users.get(userId);
  }

  platformOverview() {
    return this.all()
      .map((t) => {
        const users = t.crm.users.all();
        const owner = users.find((u) => u.isOwner);
        return {
          businessId: t.business.id,
          name: t.business.name,
          ownerEmail: owner ? owner.email : "",
          employees: users.filter((u) => u.isEmployee).length,
          leadsCount: t.workspace.pipeline.length,
          complaintsCount: t.crm.complaints.length,
          openTickets: t.tickets.openCount(),
          dealValue: t.business.dealValue,
          plan: t.business.plan,
          status: t.business.status,
          createdAt: t.business.createdAt.slice(0, 10),
        };
      })
      .sort((a, b) => a.businessId - b.businessId);
  }

  setSubscription(businessId, { plan, status, dealValue }) {
    const tenant = this.get(businessId);
    if (!tenant) throw new NotFoundError("Business not found.");
    if (plan !== undefined) {
      if (!SUBSCRIPTION_PLANS.includes(plan)) throw new ValidationError("Invalid plan.");
      tenant.business.plan = plan;
    }
    if (status !== undefined) {
      if (!BUSINESS_STATUSES.includes(status)) throw new ValidationError("Invalid status.");
      tenant.business.status = status;
      if (status === "suspended") {

        for (const [sid, meta] of this.activeSessions.entries()) {
          if (meta.businessId === tenant.business.id) this.activeSessions.delete(sid);
        }
      }
    }
    if (dealValue !== undefined) {
      tenant.business.dealValue = Math.max(0, Number.parseInt(dealValue, 10) || 0);
    }
    this.logPlatform(
      "business.updated",
      `Updated ${tenant.business.name}: plan=${tenant.business.plan}, status=${tenant.business.status}, worth=${tenant.business.dealValue}`,
    );
    return tenant.business;
  }

  openBusiness(businessName, ownerName, email, password, opts = {}) {
    if (!this.technicalSettings.allowNewSignups && !opts.bypassSignupToggle) {
      throw new ForbiddenError("New business registrations are currently paused.");
    }
    const cleanName =
      String(businessName || "").trim() || `${String(ownerName || "").trim() || "My"}'s business`;
    if (cleanName.length > 80) throw new ValidationError("Business name is too long.");
    const business = new Business(this._nextId, cleanName, opts.dealValue || 0, {
      plan: opts.plan || "Starter",
      status: opts.status || "active",
    });
    const tenant = new Tenant(business, new CRMService(business.id, this.directory));
    const owner = tenant.crm.register(ownerName, email, password, Role.OWNER);
    owner.emailUnverified = true;
    this._tenants.set(business.id, tenant);
    this._nextId = business.id + 1;
    this.logPlatform("business.registered", `Registered business '${business.name}' (${owner.email})`);
    return owner;
  }

  login(email, password, meta = {}) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const bid = this.directory.businessOf(cleanEmail);

    if (bid === 0 && this.platformOwner && this.platformOwner.email === cleanEmail) {
      if (!this.platformOwner.checkPassword(password)) {
        this.loginHistory.unshift({
          time: new Date().toISOString().replace("T", " ").slice(0, 19),
          email: cleanEmail,
          business: "Platform",
          ip: meta.ip || "",
          success: false,
          reason: "Invalid credentials",
        });
        throw new ForbiddenError("Wrong email or password.");
      }
      this.platformOwner.lastLoginAt = new Date().toISOString();
      this.loginHistory.unshift({
        time: new Date().toISOString().replace("T", " ").slice(0, 19),
        email: cleanEmail,
        business: "Platform",
        ip: meta.ip || "",
        success: true,
        reason: "Platform Owner sign-in",
      });
      this.logPlatform("platform.login", `Platform Owner signed in from ${meta.ip || "unknown"}`, this.platformOwner.name);
      return this.platformOwner;
    }

    const tenant = this.get(bid);
    if (!tenant) {
      this.loginHistory.unshift({
        time: new Date().toISOString().replace("T", " ").slice(0, 19),
        email: cleanEmail,
        business: "-",
        ip: meta.ip || "",
        success: false,
        reason: "Unknown email",
      });
      throw new ForbiddenError("Wrong email or password.");
    }
    if (tenant.business.isSuspended) {
      this.loginHistory.unshift({
        time: new Date().toISOString().replace("T", " ").slice(0, 19),
        email: cleanEmail,
        business: tenant.business.name,
        ip: meta.ip || "",
        success: false,
        reason: "Business suspended",
      });
      throw new ForbiddenError("This business account is suspended. Contact platform support.");
    }
    const user = tenant.crm.login(cleanEmail, password, meta);
    this.loginHistory.unshift({
      time: new Date().toISOString().replace("T", " ").slice(0, 19),
      email: user.email,
      business: tenant.business.name,
      ip: meta.ip || "",
      success: true,
      reason: `${user.roleLabel} sign-in`,
    });
    if (this.loginHistory.length > 300) this.loginHistory.pop();
    return user;
  }

  signInWithIdentity(profile) {
    const cleanEmail = String(profile.email || "").trim().toLowerCase();
    const bid = this.directory.businessOf(cleanEmail);
    if (bid === 0 && this.platformOwner && this.platformOwner.email === cleanEmail) {
      return this.platformOwner;
    }
    const existing = this.get(bid);
    if (existing) {
      if (existing.business.isSuspended) {
        throw new ForbiddenError("This business account is suspended. Contact platform support.");
      }
      const user = existing.crm.signInWithIdentity(profile);
      if (user.emailUnverified) {
        user.setPasswordHash(PasswordHasher.hash(crypto.randomBytes(32).toString("base64url")));
        user.passkeys = [];
        user.otpEnabled = false;
        user.emailUnverified = false;
        this.revokeUserSessions(user.businessId, user.id);
      }
      return user;
    }
    if (!this.technicalSettings.allowNewSignups) {
      throw new ForbiddenError("New business registrations are currently paused.");
    }
    const name = profile.name || cleanEmail.split("@")[0];
    const business = new Business(this._nextId, `${name}'s business`, 0, { plan: "Starter", status: "active" });
    const tenant = new Tenant(business, new CRMService(business.id, this.directory));
    const owner = tenant.crm.signInWithIdentity(profile, Role.OWNER);
    this._tenants.set(business.id, tenant);
    this._nextId = business.id + 1;
    this.logPlatform("business.registered", `Google signup: '${business.name}' (${owner.email})`);
    return owner;
  }

  requestPasswordReset(email) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const bid = this.directory.businessOf(cleanEmail);
    if (bid === null) return null;
    const user =
      bid === 0 && this.platformOwner && this.platformOwner.email === cleanEmail
        ? this.platformOwner
        : this.get(bid)?.crm.users.byEmail(cleanEmail);
    if (!user) return null;

    const token = crypto.randomBytes(24).toString("base64url");
    const expiresAt = Date.now() + 30 * 60 * 1000;
    const record = new PasswordResetToken(token, user.id, user.businessId, user.email, expiresAt);
    this.resetTokens.set(token, record);
    this.logPlatform("auth.reset_requested", `Password reset requested for business #${user.businessId}`);
    return record;
  }

  completePasswordReset(token, newPassword, confirm) {
    const record = this.resetTokens.get(token);
    if (!record || !record.isValid) {
      throw new ValidationError("This password reset link is invalid or expired.");
    }
    if (newPassword !== confirm) {
      throw new ValidationError("The new passwords do not match.");
    }
    PasswordPolicy.check(newPassword);
    const user = this.getUser(record.businessId, record.userId);
    if (!user) throw new NotFoundError("Account not found.");
    user.setPasswordHash(PasswordHasher.hash(newPassword));
    record.usedAt = new Date().toISOString();
    user.passkeys = []; // a reset is the recovery path after a compromise
    this.revokeUserSessions(user.businessId, user.id);
    if (user.businessId !== 0) {
      const tenant = this.get(user.businessId);
      tenant?.crm.log.record(`${user.name} reset password via email link`, {
        actorId: user.id,
        actorName: user.name,
        actorRole: user.role,
        action: "account.password_reset",
        targetType: "user",
        targetId: user.id,
        details: "Completed verified password reset",
        userId: user.id,
      });
    }
    return user;
  }

  findInvitation(token) {
    for (const tenant of this.all()) {
      const inv = tenant.crm.invitations.get(token);
      if (inv) return { tenant, invitation: inv };
    }
    return null;
  }

  createBackup(actorName = "Platform Owner") {
    const data = {
      createdAt: new Date().toISOString(),
      createdBy: actorName,
      version: "3.0.0",
      businesses: this.all().map((t) => ({
        id: t.business.id,
        name: t.business.name,
        plan: t.business.plan,
        status: t.business.status,
        dealValue: t.business.dealValue,
        usersCount: t.crm.users.all().length,
        leadsCount: t.workspace.pipeline.all().length,
        contactsCount: t.workspace.contacts.all().length,
        invoicesCount: t.workspace.invoices.all().length,
        complaintsCount: t.crm.complaints.all().length,
      })),
    };
    const snapshot = {
      id: `BKP-${String(this.backups.length + 1).padStart(4, "0")}`,
      createdAt: data.createdAt.replace("T", " ").slice(0, 19),
      businessCount: data.businesses.length,
      userCount: data.businesses.reduce((s, b) => s + b.usersCount, 0),
      payload: JSON.stringify(data, null, 2),
    };
    this.backups.unshift(snapshot);
    if (this.backups.length > 20) this.backups.pop();
    this.logPlatform("backup.created", `Created backup ${snapshot.id} (${snapshot.businessCount} businesses)`, actorName);
    return snapshot;
  }

  openDemoBusinesses(password) {

    const owner = this.openBusiness("Nexus Enterprise Group", "Ali Raza", "ali@crm.com", password, {
      plan: "Enterprise",
      status: "active",
      dealValue: 48000,
      bypassSignupToggle: true,
    });
    owner.employeeCode = "OWN-001";
    owner.username = "ali.raza";
    owner.department = "Executive";
    owner.jobTitle = "Managing Director";
    owner.phone = "+1 415 555 0001";

    const tenant1 = this._tenants.get(owner.businessId);
    const employeeSpecs = [
      ["Sara Ahmed", "sara@crm.com", "EMP-1001", "sara.ahmed", "Enterprise Sales", "Senior Account Executive", "+1 415 555 1001", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: true, canViewReports: false }],
      ["Bilal Khan", "bilal@crm.com", "EMP-1002", "bilal.khan", "Key Accounts", "Account Executive", "+1 415 555 1002", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: false, canViewReports: false }],
      ["Ayesha Siddiqui", "ayesha@crm.com", "EMP-1003", "ayesha.siddiqui", "Enterprise Sales", "Regional Sales Manager", "+1 415 555 1003", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: true, canViewReports: true }],
      ["Hamza Tariq", "hamza@crm.com", "EMP-1004", "hamza.tariq", "Mid-Market Sales", "Sales Specialist", "+1 415 555 1004", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: false, canViewReports: false }],
      ["Zainab Noor", "zainab@crm.com", "EMP-1005", "zainab.noor", "Customer Success", "CS Team Lead", "+1 415 555 1005", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: true, canViewReports: false }],
      ["Omar Farooq", "omar@crm.com", "EMP-1006", "omar.farooq", "Strategic Partnerships", "Partner Manager", "+1 415 555 1006", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: false, canViewReports: false }],
      ["Maham Iqbal", "maham@crm.com", "EMP-1007", "maham.iqbal", "Inside Sales", "Business Development Rep", "+1 415 555 1007", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: false, canViewReports: false }],
      ["Usman Malik", "usman@crm.com", "EMP-1008", "usman.malik", "Enterprise Sales", "Solutions Consultant", "+1 415 555 1008", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: false, canViewReports: true }],
      ["Hira Javed", "hira@crm.com", "EMP-1009", "hira.javed", "Finance & Billing", "Billing Specialist", "+1 415 555 1009", { canEditLeads: false, canEditCustomers: true, canViewSales: true, canCreateInvoices: true, canViewReports: true }],
      ["Daniyal Raza", "daniyal@crm.com", "EMP-1010", "daniyal.raza", "Mid-Market Sales", "Account Executive", "+1 415 555 1010", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: false, canViewReports: false }],
      ["Fatima Shah", "fatima@crm.com", "EMP-1011", "fatima.shah", "Customer Success", "Renewal Manager", "+1 415 555 1011", { canEditLeads: true, canEditCustomers: true, canViewSales: true, canCreateInvoices: true, canViewReports: false }],
      ["Saad Qureshi", "saad@crm.com", "EMP-1012", "saad.qureshi", "Inside Sales", "Lead Qualifier", "+1 415 555 1012", { canEditLeads: true, canEditCustomers: false, canViewSales: false, canCreateInvoices: false, canViewReports: false }],
    ];

    const employees = employeeSpecs.map(([name, email, employeeCode, username, department, jobTitle, phone, perms]) =>
      tenant1.crm.addEmployee(owner, name, email, password, perms, {
        employeeCode,
        username,
        department,
        jobTitle,
        phone,
      }),
    );
    const employeeIds = employees.map((e) => e.id);

    tenant1.workspace.seedDemoRecords(owner.id, employeeIds);

    tenant1.crm.fileComplaint(employees[0], "Export CSV button wraps on narrow tablet viewports", 2);
    tenant1.crm.fileComplaint(employees[1], "Customer phone search needs country code normalization", 3);
    tenant1.crm.fileComplaint(employees[3], "Bulk stage update confirmation modal missing keyboard Esc", 1);
    tenant1.crm.fileComplaint(employees[4], "Delayed webhook notification on overdue invoice", 4);
    tenant1.crm.fileComplaint(employees[8], "Tax rounding preview differs by $0.01 on split billing", 5);
    tenant1.crm.fileComplaint(employees[10], "Follow-up reminder email arrived 10 minutes late", 2);

    tenant1.crm.createSurvey("Q1 Platform Feature Priority", ["Mobile push alerts", "Automated invoice reminders", "Calendar sync", "Custom dashboards"], owner);
    tenant1.crm.createSurvey("Team Workflow Check-In", ["Very smooth", "Needs minor tweaks", "Too many manual steps"], owner);

    tenant1.tickets.file(employees[0], "Read-only access to quarterly reports", "Can I receive read-only visibility into the Q4 sales summary?");
    tenant1.tickets.file(employees[2], "Regional territory filter request", "Helpful to filter leads by EMEA vs APAC regions.");
    tenant1.tickets.file(employees[8], "Recurring invoice template", "Can we save default payment terms for Enterprise renewals?");
    tenant1.tickets.file(employees[5], "Partner portal SSO setup", "Checking timeline for SAML 2.0 partner logins.");
    tenant1.tickets.file(owner, "Custom domain mapping", "How do we connect crm.nexusenterprise.example?");

    const owner2 = this.openBusiness("Apex Logistics", "Zain", "zain@apex.com", password, {
      plan: "Enterprise",
      status: "active",
      dealValue: 12000,
      bypassSignupToggle: true,
    });
    owner2.employeeCode = "OWN-001";
    owner2.username = "zain.apex";
    owner2.department = "Executive";
    owner2.jobTitle = "Operations Director";
    const tenant2 = this._tenants.get(owner2.businessId);
    tenant2.workspace.pipeline.addLead("Omar Tariq", "NorthStar Freight", 280000, "Proposal", "Website", null, owner2.id);
    tenant2.workspace.contacts.addContact("Omar Tariq", "omar@northstar.co", "+1 555 0240", "NorthStar Freight", owner2.id);
    tenant2.workspace.invoices.addInvoice({
      customerName: "NorthStar Freight",
      description: "Q4 Fleet Tracking Plan",
      amount: 64000,
      dueDate: "2026-12-29",
      status: "sent",
      assignedTo: owner2.id,
      createdBy: owner2.id,
    });
  }
}
