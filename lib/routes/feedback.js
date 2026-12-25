import express from "express";
import { businessUserRequired } from "../viewHelpers.js";

export const REACTION_EMOJIS = ["👍", "❤️", "🎉", "🔥", "👏"];

const NOTE_KEY = /^note:(\d+):(👍|❤️|🎉|🔥|👏)$/u;
const COMMENT_KEY = /^comment:([a-zA-Z0-9-]{8,64}):(👍|❤️|🎉|🔥|👏)$/u;
const ACTIVITY_KEY = /^activity:(\d+):(👍|❤️|🎉|🔥|👏)$/u;
const LEGACY_RATING_KEY = /^rating:(\d+)$/;
const TYPED_RATING_KEY = /^rating:(contacts|leads):(\d+)$/;

function verifyTargetAccess(tenant, user, key) {
  let m = NOTE_KEY.exec(key);
  if (m) {
    try {
      tenant.workspace.notes.requireVisible(Number(m[1]), user);
      return { kind: "reaction", valid: true };
    } catch {
      return { kind: "reaction", valid: false };
    }
  }

  m = COMMENT_KEY.exec(key);
  if (m) {
    const comment = tenant.comments.find((c) => c.id === m[1]);
    if (!comment) return { kind: "reaction", valid: false };
    try {
      const repo = comment.type === "leads" ? tenant.workspace.pipeline : tenant.workspace.contacts;
      repo.requireVisible(Number(comment.recordId), user);
      return { kind: "reaction", valid: true };
    } catch {
      return { kind: "reaction", valid: false };
    }
  }

  m = ACTIVITY_KEY.exec(key);
  if (m) {
    const id = Number(m[1]);
    const entry = tenant.crm.log.visibleAudit(user, 500).find((a) => Number(a.id) === id);
    return { kind: "reaction", valid: Boolean(entry) };
  }

  m = LEGACY_RATING_KEY.exec(key);
  if (m) {
    try {
      tenant.workspace.contacts.requireVisible(Number(m[1]), user);
      return { kind: "rating", valid: true };
    } catch {
      return { kind: "rating", valid: false };
    }
  }

  m = TYPED_RATING_KEY.exec(key);
  if (m) {
    try {
      const repo = m[1] === "leads" ? tenant.workspace.pipeline : tenant.workspace.contacts;
      repo.requireVisible(Number(m[2]), user);
      return { kind: "rating", valid: true };
    } catch {
      return { kind: "rating", valid: false };
    }
  }

  return { kind: "unknown", valid: false };
}

function summarize(users, userId, kind) {
  const count = users.size;
  const mine = users.get(userId) || 0;
  if (kind === "rating") {
    let sum = 0;
    for (const val of users.values()) sum += Number(val) || 0;
    const avg = count ? Number((sum / count).toFixed(2)) : 0;
    return { count, mine, avg };
  }
  return { count, mine };
}

const router = express.Router();

router.get("/api/feedback", businessUserRequired, (req, res) => {
  const out = {};
  for (const [key, users] of req.tenant.feedback) {
    const access = verifyTargetAccess(req.tenant, req.user, key);
    if (!access.valid) continue;
    out[key] = summarize(users, req.user.id, access.kind);
  }
  res.json(out);
});

router.post("/api/feedback", businessUserRequired, (req, res) => {
  const key = String(req.body?.key || "");
  const value = Number(req.body?.value);
  const access = verifyTargetAccess(req.tenant, req.user, key);
  if (
    !access.valid ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > (access.kind === "rating" ? 5 : 1) ||
    req.tenant.feedback.size > 20_000
  ) {
    return res.status(400).json({ ok: false, error: "Invalid reaction or rating target." });
  }
  const users = req.tenant.feedback.get(key) || new Map();
  if (value) users.set(req.user.id, value);
  else users.delete(req.user.id);
  if (users.size === 0) req.tenant.feedback.delete(key);
  else req.tenant.feedback.set(key, users);

  return res.json({
    ok: true,
    key,
    ...summarize(users, req.user.id, access.kind),
  });
});

export default router;
