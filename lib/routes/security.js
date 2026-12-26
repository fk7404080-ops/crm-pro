import express from "express";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { checkOtp, issueOtp } from "../otp.js";
import { TokenBucket } from "../security.js";
import { currentUser, flash, loginRequired, renderAuth, renderPage } from "../viewHelpers.js";
import { completeLogin } from "./auth.js";
import { siteUrl } from "./site.js";

const router = express.Router();
const passkeyLimit = new TokenBucket(10, 10 / 300);
const passwordLimit = new TokenBucket(10, 10 / 300);
const CHALLENGE_MS = 5 * 60 * 1000;
// Per process: stops two overlapping requests from both using one challenge.
const spent = new Map();
export function takeChallenge(session, name) {
  const entry = session[name];
  delete session[name];
  const now = Date.now();
  for (const [challenge, expires] of spent) if (expires < now) spent.delete(challenge);
  if (!entry || entry.expires < now || spent.has(entry.challenge)) return null;
  spent.set(entry.challenge, entry.expires);
  return entry;
}
export const newChallenge = (challenge, extra = {}) => ({ challenge, expires: Date.now() + CHALLENGE_MS, ...extra });
const allUsers = (registry) => [registry.platformOwner, ...registry.all().flatMap((t) => (t.business.isSuspended ? [] : t.crm.users.all()))];
const usable = (u) => u && u.active && !u.isDeleted;
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

// SITE_URL (or Render's own URL) pins the site. Otherwise use what the trusted proxy reports.
const relyingParty = (req) => {
  const host = String(req.headers["x-forwarded-host"] || req.get("host") || "").split(",")[0].trim();
  const url = new URL(siteUrl() || `${req.protocol}://${host}`);
  return { rpID: url.hostname, origin: url.origin };
};
const secureSite = (req, res, next) => {
  const { origin } = relyingParty(req);
  const url = new URL(origin);
  if (url.protocol === "https:" || LOCAL_HOSTS.includes(url.hostname)) return next();
  return res.status(400).json({ error: "Passkeys need a secure (HTTPS) connection." });
};
// Adding or removing a passkey needs the account password again.
function passwordProblem(req) {
  if (!passwordLimit.allow(`${req.user.businessId}:${req.user.id}`)) return "Too many attempts. Please wait a few minutes.";
  return req.user.checkPassword(String(req.body?.password || "")) ? "" : "Current password is wrong.";
}
const pendingUser = (req) => {
  const p = req.session.pending;
  const user = p && req.app.locals.registry.getUser(p.bid, p.uid);
  return user && user.active && !user.isDeleted ? user : null;
};
const otpPage = (req, res) => renderAuth(req, res, "otp", "Check your email", "Enter the 6-digit code we sent you");

router.get("/login/otp", (req, res) => (pendingUser(req) ? otpPage(req, res) : res.redirect("/login")));

router.post("/login/otp", (req, res) => {
  const user = pendingUser(req);
  if (!user) return res.redirect("/login");
  if (!checkOtp(req.session.pending, req.body.code)) {
    flash(req, "That code is wrong or expired.", "error");
    return otpPage(req, res);
  }
  const tenant = req.app.locals.registry.get(user.businessId);
  if (tenant?.business.isSuspended) return res.redirect("/login");
  return completeLogin(req, res, user, { verified: true });
});

router.post("/login/otp/resend", async (req, res) => {
  const user = pendingUser(req);
  if (!user) return res.redirect("/login");
  try {
    req.session.pending = await issueOtp(req, user);
    flash(req, "A new code is on its way.", "ok");
  } catch (err) {
    flash(req, err.message, "error");
  }
  return res.redirect("/login/otp");
});

router.post("/settings/otp/start", loginRequired, async (req, res) => {
  try {
    if (!req.user.checkPassword(String(req.body.password || ""))) throw new Error("Current password is wrong.");
    req.session.otpSetup = await issueOtp(req, req.user);
    return renderAuth(req, res, "otp_setup", "Confirm your email", "Enter the code to turn on sign-in codes");
  } catch (err) {
    flash(req, err.message, "error");
    return res.redirect("/settings");
  }
});

router.post("/settings/otp/confirm", loginRequired, (req, res) => {
  const setup = req.session.otpSetup;
  if (setup?.uid === req.user.id && setup.bid === req.user.businessId && checkOtp(setup, req.body.code)) {
    req.user.otpEnabled = true;
    delete req.session.otpSetup;
    flash(req, "Email sign-in codes are on.", "ok");
  } else {
    flash(req, "That code is wrong or expired. Start again.", "error");
  }
  return res.redirect("/settings");
});

router.post("/settings/otp/disable", loginRequired, (req, res) => {
  if (req.user.checkPassword(String(req.body.password || ""))) {
    req.user.otpEnabled = false;
    flash(req, "Email sign-in codes are off.", "ok");
  } else {
    flash(req, "Current password is wrong.", "error");
  }
  return res.redirect("/settings");
});

router.get("/setup-passkey", loginRequired, (req, res) => renderPage(req, res, "passkey_setup"));

router.post("/settings/theme", loginRequired, (req, res) => {
  const theme = String(req.body?.theme || "");
  if (theme !== "light" && theme !== "dark") return res.status(400).json({ error: "Unknown theme." });
  req.user.theme = theme;
  return res.json({ ok: true });
});

router.post("/settings/passkeys/options", loginRequired, secureSite, async (req, res) => {
  const problem = passwordProblem(req);
  if (problem) return res.status(403).json({ error: problem });
  const options = await generateRegistrationOptions({
    rpName: "CRM Pro",
    rpID: relyingParty(req).rpID,
    userName: req.user.email,
    userDisplayName: req.user.name,
    excludeCredentials: (req.user.passkeys || []).map((k) => ({ id: k.id, transports: k.transports })),
    // "platform" = this device's own Face ID / Touch ID / Windows Hello, not a USB key.
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
  });
  req.session.passkeyRegister = newChallenge(options.challenge, { uid: req.user.id, bid: req.user.businessId });
  return res.json(options);
});

router.post("/settings/passkeys/verify", loginRequired, secureSite, async (req, res) => {
  const pending = takeChallenge(req.session, "passkeyRegister");
  if (!pending || pending.uid !== req.user.id || pending.bid !== req.user.businessId) {
    return res.status(400).json({ error: "This request expired. Please start again." });
  }
  try {
    const { rpID, origin } = relyingParty(req);
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: req.body, expectedChallenge: pending.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    });
    if (!verified) throw new Error("not verified");
    const { id, publicKey, counter, transports } = registrationInfo.credential;
    const { registry } = req.app.locals;
    const everyone = [registry.platformOwner, ...registry.all().flatMap((t) => t.crm.users.all({ includeDeleted: true }))];
    if (everyone.some((u) => (u.passkeys || []).some((k) => k.id === id))) throw new Error("already registered");
    const rawLabel = String(req.headers["x-passkey-label"] || "This device").trim().slice(0, 40) || "This device";
    req.user.passkeys = [...(req.user.passkeys || []), {
      id, publicKey: Buffer.from(publicKey).toString("base64"), counter, transports, label: rawLabel, createdAt: new Date().toISOString(),
    }];
    req.user.faceIdEnabled = true;
    return res.json({ ok: true });
  } catch {
    return res.status(400).json({ error: "The passkey could not be verified." });
  }
});

router.post("/settings/passkeys/toggle", loginRequired, (req, res) => {
  const enable = String(req.body?.enabled || "") === "1" || String(req.body?.enabled || "") === "true";
  req.user.faceIdEnabled = enable;
  if (!req.user.isPlatformOwner) {
    const tenant = req.app.locals.registry.get(req.user.businessId);
    tenant?.crm.log.record(`${req.user.name} ${enable ? "enabled" : "disabled"} Face ID Unlock`, {
      actorId: req.user.id,
      actorName: req.user.name,
      actorRole: req.user.role,
      action: enable ? "security.face_id_enabled" : "security.face_id_disabled",
      targetType: "user",
      targetId: req.user.id,
      details: `${enable ? "Enabled" : "Disabled"} WebAuthn / Face ID Unlock`,
      userId: req.user.id,
    });
  }
  flash(req, enable ? "Face ID Unlock is enabled." : "Face ID Unlock is disabled. You can still sign in with your password.", "ok");
  return res.redirect("/settings");
});

router.post("/settings/passkeys/delete", loginRequired, (req, res) => {
  const problem = passwordProblem(req);
  if (problem) {
    flash(req, problem, "error");
  } else {
    req.user.passkeys = (req.user.passkeys || []).filter((k) => k.id !== req.body.id);
    flash(req, "Passkey removed.", "ok");
  }
  return res.redirect("/settings#face-id");
});

router.post("/passkey/options", secureSite, async (req, res) => {
  if (!passkeyLimit.allow(`options:${req.ip}`)) return res.status(429).json({ error: "Too many attempts. Please wait a few minutes." });
  if (currentUser(req)) return res.status(400).json({ error: "You are already signed in." });
  const email = String(req.body?.email || "").trim().toLowerCase();
  let allowCredentials;
  if (email) {
    const { registry } = req.app.locals;
    const matched = allUsers(registry).find((u) => usable(u) && u.email === email);
    if (!matched || matched.faceIdEnabled === false || !(matched.passkeys || []).length) {
      return res.status(400).json({
        error: "No active Face ID / Passkey is ready for this email yet. Sign in with your password first, then set up Face ID in Settings.",
      });
    }
    allowCredentials = matched.passkeys.map((k) => ({ id: k.id, transports: k.transports }));
  }
  const options = await generateAuthenticationOptions({
    rpID: relyingParty(req).rpID,
    userVerification: "required",
    allowCredentials,
  });
  req.session.passkeyLogin = newChallenge(options.challenge, { email });
  return res.json(options);
});

router.post("/passkey/login", secureSite, async (req, res) => {
  const pending = takeChallenge(req.session, "passkeyLogin");
  const fail = () => res.status(401).json({ error: "Passkey sign-in failed." });
  if (!pending || !passkeyLimit.allow(req.ip)) return fail();
  const { registry } = req.app.locals;
  const user = allUsers(registry).find((u) => usable(u) && (u.passkeys || []).some((k) => k.id === req.body?.id));
  // The passkey must belong to the email the person typed.
  if (!user || (pending.email && pending.email !== user.email)) return fail();
  if (user.faceIdEnabled === false) {
    return res.status(403).json({
      error: "Face ID Unlock is disabled for this account. Please sign in with your password.",
    });
  }
  const key = user.passkeys.find((k) => k.id === req.body.id);
  try {
    const { rpID, origin } = relyingParty(req);
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: req.body, expectedChallenge: pending.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
      credential: { id: key.id, publicKey: Buffer.from(key.publicKey, "base64"), counter: key.counter, transports: key.transports },
    });
    if (!verified) return fail();
    key.counter = authenticationInfo.newCounter;
  } catch {
    return fail();
  }
  user.lastLoginAt = new Date().toISOString();
  return completeLogin(req, res, user, { json: true, verified: true });
});

export default router;
