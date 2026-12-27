// Keeps the in-memory registry in Redis so restarts, redeploys and other instances see the same data.
// shortcut: the whole workspace is one encrypted blob rewritten per change and writes are serialised
// by one lock; move to a real database when the blob passes a few MB or writes become frequent.
import crypto from "node:crypto";
import zlib from "node:zlib";
import { ActivityLog } from "./activity.js";
import {
  Business, Complaint, Contact, DocumentRecord, FollowUp, Invitation, Invoice, Lead, Note,
  PasswordResetToken, Survey, Ticket, User,
} from "./models.js";
import { CRMService } from "./services.js";
import { EmailDirectory, Tenant } from "./tenancy.js";

const KEY = "crm:state";
const VERSION = "crm:state:version";
const LOCK = "crm:state:lock";
const BACKUPS = "crm:backups";
const KEEP_BACKUPS = 28;
const LOCK_TTL_MS = 120_000;

const revive = (Cls, data) => Object.assign(Object.create(Cls.prototype), data);
const dumpRepo = (repo) => ({ next: repo.peekNextId(), items: repo.all({ includeDeleted: true }) });
function loadRepo(repo, data, Cls) {
  for (const item of data.items) repo.add(revive(Cls, item));
  repo.restoreNextId(data.next);
}

export function dump(registry) {
  return {
    nextId: registry._nextId,
    platformOwner: registry.platformOwner,
    platformLogs: registry.platformLogs,
    systemErrors: registry.systemErrors,
    loginHistory: registry.loginHistory,
    activeSessions: [...registry.activeSessions],
    resetTokens: [...registry.resetTokens],
    backups: registry.backups,
    technicalSettings: registry.technicalSettings,
    tenants: registry.all().map((t) => ({
      business: t.business,
      users: dumpRepo(t.crm.users),
      complaints: dumpRepo(t.crm.complaints),
      surveys: { next: t.crm.surveys.peekNextId(), items: t.crm.surveys.all({ includeDeleted: true }).map((s) => ({ ...s, voters: [...s.voters] })) },
      invitations: [...t.crm.invitations],
      log: { lines: t.crm.log.first(200), audit: t.crm.log.audit, logins: t.crm.log.logins },
      leads: dumpRepo(t.workspace.pipeline),
      notes: dumpRepo(t.workspace.notes),
      followups: dumpRepo(t.workspace.followups),
      contacts: dumpRepo(t.workspace.contacts),
      invoices: dumpRepo(t.workspace.invoices),
      documents: dumpRepo(t.workspace.documents),
      tickets: dumpRepo(t.tickets),
      comments: t.comments,
      bookmarks: [...t.bookmarks],
      feedback: [...t.feedback].map(([k, users]) => [k, [...users]]),
    })),
  };
}

export function restore(registry, data) {
  const directory = new EmailDirectory();
  const owner = revive(User, data.platformOwner);
  directory.claim(owner.email, 0);
  const tenants = new Map();
  for (const d of data.tenants) {
    const business = revive(Business, d.business);
    const tenant = new Tenant(business, new CRMService(business.id, directory));
    loadRepo(tenant.crm.users, d.users, User);
    for (const u of d.users.items) directory.claim(u.email, business.id);
    loadRepo(tenant.crm.complaints, d.complaints, Complaint);
    loadRepo(tenant.crm.surveys, { ...d.surveys, items: d.surveys.items.map((s) => ({ ...s, voters: new Set(s.voters) })) }, Survey);
    tenant.crm.invitations = new Map(d.invitations.map(([k, v]) => [k, revive(Invitation, v)]));
    const log = new ActivityLog();
    for (const line of [...d.log.lines].reverse()) log.prepend(line);
    log.audit = d.log.audit;
    log.logins = d.log.logins;
    tenant.crm.log = log;
    loadRepo(tenant.workspace.pipeline, d.leads, Lead);
    loadRepo(tenant.workspace.notes, d.notes, Note);
    loadRepo(tenant.workspace.followups, d.followups, FollowUp);
    loadRepo(tenant.workspace.contacts, d.contacts, Contact);
    loadRepo(tenant.workspace.invoices, d.invoices, Invoice);
    if (d.documents) loadRepo(tenant.workspace.documents, d.documents, DocumentRecord);
    loadRepo(tenant.tickets, d.tickets, Ticket);
    tenant.comments = d.comments || [];
    tenant.bookmarks = new Set(d.bookmarks || []);
    tenant.feedback = new Map((d.feedback || []).map(([k, users]) => [k, new Map(users)]));
    tenants.set(business.id, tenant);
  }
  Object.assign(registry, {
    _nextId: data.nextId,
    _tenants: tenants,
    directory,
    platformOwner: owner,
    platformLogs: data.platformLogs,
    systemErrors: data.systemErrors,
    loginHistory: data.loginHistory,
    activeSessions: new Map(data.activeSessions),
    resetTokens: new Map(data.resetTokens.map(([k, v]) => [k, revive(PasswordResetToken, v)])),
    backups: data.backups,
    technicalSettings: data.technicalSettings,
  });
}

const keyFrom = (secret) => Buffer.from(crypto.hkdfSync("sha256", secret, "crm-pro", "state", 32));

export function seal(value, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFrom(secret), iv);
  const body = Buffer.concat([cipher.update(zlib.gzipSync(JSON.stringify(value))), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function open(sealed, secret) {
  const raw = Buffer.from(sealed, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFrom(secret), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(zlib.gunzipSync(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()])));
}

export class StateStore {
  constructor(client, registry, secret) {
    Object.assign(this, { client, registry, secret, version: null });
  }

  async refresh() {
    const version = await this.client.get(VERSION);
    if (version === null || version === this.version) return false;
    const sealed = await this.client.get(KEY);
    // A wrong SECRET_KEY throws here, so existing data is never overwritten by an empty workspace.
    restore(this.registry, open(sealed, this.secret));
    this.version = version;
    return true;
  }

  async save() {
    const sealed = seal(dump(this.registry), this.secret);
    const [, [, version]] = await this.client.multi().set(KEY, sealed).incr(VERSION).exec();
    this.version = String(version);
  }

  async lock() {
    const token = crypto.randomUUID();
    for (let i = 0; i < 200; i += 1) {
      // Longer than server.requestTimeout (60s), so a slow write cannot lose the lock mid-save.
      if (await this.client.set(LOCK, token, "PX", LOCK_TTL_MS, "NX")) {
        return () => this.client.eval(
          "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) end return 0", 1, LOCK, token);
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("Workspace is busy.");
  }

  /** Loads saved data, or saves the freshly seeded workspace on the very first boot. */
  async boot() {
    const release = await this.lock();
    try {
      if (!(await this.refresh())) await this.save();
    } finally {
      await release();
    }
  }

  async backup() {
    const sealed = await this.client.get(KEY);
    if (!sealed) return;
    await this.client.multi().lpush(BACKUPS, JSON.stringify({ at: new Date().toISOString(), sealed })).ltrim(BACKUPS, 0, KEEP_BACKUPS - 1).exec();
  }

  async listBackups() {
    return (await this.client.lrange(BACKUPS, 0, -1)).map((row) => JSON.parse(row));
  }

  async restoreBackup(index) {
    const row = (await this.listBackups())[index];
    if (!row) throw new Error("No backup at that position.");
    const release = await this.lock();
    try {
      restore(this.registry, open(row.sealed, this.secret));
      await this.save();
    } finally {
      await release();
    }
    return row.at;
  }

  middleware() {
    // These POSTs only read workspace data and can stream for a long time.
    const readOnly = /^\/(api\/assistant\/|contact$)/;
    return async (req, res, next) => {
      try {
        const writes = (req.method === "POST" && !readOnly.test(req.path)) || req.path === "/auth/google/callback";
        if (!writes) {
          await this.refresh();
          return next();
        }
        const release = await this.lock();
        await this.refresh();
        let done = false;
        const finish = async () => {
          if (done) return;
          done = true;
          try {
            if (res.statusCode >= 500) {
              // The request failed, so it may have changed data before failing. Reload the saved copy instead.
              this.version = null;
              await this.refresh();
            } else {
              await this.save();
            }
          } finally {
            await release();
          }
        };
        // Save before the response ends, so the redirect that follows reads the new data.
        const end = res.end;
        res.end = (...args) => {
          res.end = end;
          finish()
            .catch((err) => {
              console.error("State save failed:", err.message);
              if (!res.headersSent) res.statusCode = 503;
            })
            .finally(() => end.apply(res, args));
          return res;
        };
        res.on("close", () => finish().catch((err) => console.error("State save failed:", err.message)));
        return next();
      } catch (err) {
        console.error("State unavailable:", err.message);
        return res.status(503).send("The workspace is temporarily unavailable. Please try again.");
      }
    };
  }
}
