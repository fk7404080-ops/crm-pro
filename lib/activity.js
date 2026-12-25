import { LinkedList } from "./dataStructures.js";

function stampNow() {
  return new Date().toISOString().replace("T", " ").slice(0, 19);
}

export class ActivityLog extends LinkedList {
  constructor() {
    super();
    this.audit = [];
    this.logins = [];
    this._nextAuditId = 1;
  }

  record(message, meta = null) {
    const stamp = new Date().toTimeString().slice(0, 8);
    this.prepend(`${stamp} - ${message}`);
    if (meta) {
      this.recordAudit(meta);
    }
  }

  recordAudit({ actorId = null, actorName = "System", actorRole = "system", action, targetType = "", targetId = "", details = "", userId = null }) {
    if (!this._nextAuditId) {
      this._nextAuditId = this.audit.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0) + 1;
    }
    this.audit.unshift({
      id: this._nextAuditId++,
      time: stampNow(),
      actorId,
      actorName,
      actorRole,
      action,
      targetType,
      targetId: String(targetId || ""),
      details,
      userId,
    });
    if (this.audit.length > 500) this.audit.pop();
  }

  recordLogin({ userId = null, userName = "", email, ip = "", success = true, reason = "", userAgent = "" }) {
    this.logins.unshift({
      id: this.logins.length + 1,
      time: stampNow(),
      userId,
      userName,
      email,
      ip,
      success,
      reason,
      userAgent: String(userAgent || "").slice(0, 120),
    });
    if (this.logins.length > 300) this.logins.pop();
  }

  visibleAudit(user, limit = 100) {
    if (user.isOwner || user.isPlatformOwner) return this.audit.slice(0, limit);
    return this.audit.filter((a) => a.actorId === user.id || a.userId === user.id).slice(0, limit);
  }

  visibleLogins(user, limit = 50) {
    if (user.isOwner || user.isPlatformOwner) return this.logins.slice(0, limit);
    return this.logins.filter((l) => l.userId === user.id || l.email === user.email).slice(0, limit);
  }
}
