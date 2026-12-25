import crypto from "node:crypto";
import { mailEnabled, queueMail } from "./jobs.js";
import { TokenBucket } from "./security.js";

const issueLimit = new TokenBucket(5, 5 / 600);
const digest = (code, salt) => crypto.createHash("sha256").update(`${salt}:${code}`).digest("hex");

/** Emails a code and returns the record to keep in the (server-side) session. */
export async function issueOtp(req, user) {
  if (!mailEnabled(req.app.locals.settings)) throw new Error("Email delivery is not configured. Contact your administrator.");
  if (!issueLimit.allow(`${user.businessId}:${user.id}`)) throw new Error("Too many codes requested. Try again in a few minutes.");
  const code = String(crypto.randomInt(1_000_000)).padStart(6, "0");
  const salt = crypto.randomBytes(12).toString("hex");
  await queueMail({ to: user.email, subject: "CRM Pro sign-in code", text: `Your CRM Pro code is ${code}. It expires in 5 minutes.` });
  return { uid: user.id, bid: user.businessId, salt, hash: digest(code, salt), expires: Date.now() + 5 * 60_000, tries: 0 };
}

export function checkOtp(pending, code, now = Date.now()) {
  if (!pending || now > pending.expires || pending.tries >= 5) return false;
  pending.tries += 1;
  return crypto.timingSafeEqual(Buffer.from(pending.hash), Buffer.from(digest(String(code).trim(), pending.salt)));
}
