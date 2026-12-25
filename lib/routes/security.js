import express from "express";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { checkOtp, issueOtp } from "../otp.js";
import { TokenBucket } from "../security.js";
import { currentUser, flash, loginRequired, renderAuth } from "../viewHelpers.js";
import { completeLogin } from "./auth.js";
import { siteUrl } from "./site.js";

const router = express.Router();
const passkeyLimit = new TokenBucket(10, 10 / 300);

const relyingParty = (req) => {
  const url = new URL(siteUrl() || `${req.protocol}://${req.get("host")}`);
  return { rpID: url.hostname, origin: url.origin };
};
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

router.post("/settings/passkeys/options", loginRequired, async (req, res) => {
  if (!req.user.checkPassword(String(req.body.password || ""))) return res.status(403).json({ error: "Current password is wrong." });
  const options = await generateRegistrationOptions({
    rpName: "CRM Pro",
    rpID: relyingParty(req).rpID,
    userName: req.user.email,
    userDisplayName: req.user.name,
    excludeCredentials: (req.user.passkeys || []).map((k) => ({ id: k.id, transports: k.transports })),
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", userVerification: "required" },
  });
  req.session.passkeyRegister = options.challenge;
  return res.json(options);
});

router.post("/settings/passkeys/verify", loginRequired, async (req, res) => {
  const expectedChallenge = req.session.passkeyRegister;
  delete req.session.passkeyRegister;
  try {
    const { rpID, origin } = relyingParty(req);
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: req.body, expectedChallenge: String(expectedChallenge || ""), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    });
    if (!verified) throw new Error("not verified");
    const { id, publicKey, counter, transports } = registrationInfo.credential;
    req.user.passkeys = [...(req.user.passkeys || []), {
      id, publicKey: Buffer.from(publicKey).toString("base64"), counter, transports, createdAt: new Date().toISOString(),
    }];
    return res.json({ ok: true });
  } catch {
    return res.status(400).json({ error: "Face ID could not be verified." });
  }
});

router.post("/settings/passkeys/delete", loginRequired, (req, res) => {
  req.user.passkeys = (req.user.passkeys || []).filter((k) => k.id !== req.body.id);
  flash(req, "Face ID removed.", "ok");
  return res.redirect("/settings");
});

router.post("/passkey/options", async (req, res) => {
  if (currentUser(req)) return res.status(400).json({ error: "You are already signed in." });
  const options = await generateAuthenticationOptions({ rpID: relyingParty(req).rpID, userVerification: "required" });
  req.session.passkeyLogin = options.challenge;
  return res.json(options);
});

router.post("/passkey/login", async (req, res) => {
  const expectedChallenge = req.session.passkeyLogin;
  delete req.session.passkeyLogin;
  const fail = () => res.status(401).json({ error: "Face ID sign-in failed." });
  if (!expectedChallenge || !passkeyLimit.allow(req.ip)) return fail();
  const { registry } = req.app.locals;
  const users = [registry.platformOwner, ...registry.all().flatMap((t) => (t.business.isSuspended ? [] : t.crm.users.all()))];
  const user = users.find((u) => u.active && (u.passkeys || []).some((k) => k.id === req.body?.id));
  if (!user) return fail();
  const key = user.passkeys.find((k) => k.id === req.body.id);
  try {
    const { rpID, origin } = relyingParty(req);
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: req.body, expectedChallenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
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
