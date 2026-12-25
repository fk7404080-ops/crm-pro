import express from "express";
import { businessUserRequired } from "../viewHelpers.js";

const KEY = /^(note:\d+:(👍|❤️|🎉)|rating:\d+)$/u;
const router = express.Router();

router.get("/api/feedback", businessUserRequired, (req, res) => {
  const out = {};
  for (const [key, users] of req.tenant.feedback) {
    out[key] = { count: users.size, mine: users.get(req.user.id) || 0 };
  }
  res.json(out);
});

router.post("/api/feedback", businessUserRequired, (req, res) => {
  const key = String(req.body?.key || "");
  const value = Number(req.body?.value);
  if (!KEY.test(key) || !Number.isInteger(value) || value < 0 || value > 5 || req.tenant.feedback.size > 10_000) {
    return res.status(400).json({ ok: false });
  }
  const users = req.tenant.feedback.get(key) || new Map();
  if (value) users.set(req.user.id, value);
  else users.delete(req.user.id);
  req.tenant.feedback.set(key, users);
  res.json({ ok: true });
});

export default router;
