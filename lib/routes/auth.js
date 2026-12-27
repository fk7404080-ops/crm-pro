import crypto from "node:crypto";
import express from "express";
import { CRMError, IdentityError } from "../errors.js";
import { PkcePair } from "../identity.js";
import { mailEnabled, queueMail } from "../jobs.js";
import { passwordResetMessage } from "../mailer.js";
import { issueOtp } from "../otp.js";
import { BlockedIpError, InputCleaner, TooManyAttempts } from "../security.js";
import { currentUser, flash, renderAuth, renderError, startSession } from "../viewHelpers.js";
import { siteUrl } from "./site.js";

const router = express.Router();

// Links in emails must point at our own site. Forwarded headers come from the sender,
// so they are never used when SITE_URL (or Render's RENDER_EXTERNAL_URL) is set.
export function externalBaseUrl(req) {
  const configured = siteUrl();
  if (configured) return configured;
  return `${req.protocol || "http"}://${req.get("host") || "localhost:3000"}`;
}

function callbackUrl(req) {
  const { settings } = req.app.locals;
  if (settings.oauthRedirectUri) return settings.oauthRedirectUri;
  return `${externalBaseUrl(req)}/auth/google/callback`;
}

function wantsJson(req) {
  return (
    String(req.headers.accept || "").includes("application/json") ||
    req.headers["x-requested-with"] === "fetch"
  );
}

export function completeLogin(req, res, user, { json = false, flashMessage = null, verified = false } = {}) {
  if (user.otpEnabled && !verified) {
    return req.session.regenerate(async () => {
      req.session.csrf = crypto.randomBytes(24).toString("base64url");
      try {
        req.session.pending = await issueOtp(req, user);
      } catch (err) {
        if (json) return res.status(503).json({ ok: false, csrfToken: req.session.csrf, error: err.message });
        flash(req, err.message, "error");
        return res.redirect("/login");
      }
      return req.session.save(() => (json ? res.json({ ok: true, redirect: "/login/otp" }) : res.redirect("/login/otp")));
    });
  }
  let target = user.isPlatformOwner ? "/platform" : "/dashboard";
  if (user.offerPasskey) {
    user.offerPasskey = false;
    if (!(user.passkeys || []).length) target = "/setup-passkey";
  }
  const oldSid = req.session.sid;
  if (oldSid) req.app.locals.registry.revokeSession(oldSid);
  return req.session.regenerate((regenErr) => {
    if (regenErr) {
      startSession(req, user);
      if (json) delete req.session.welcome;
      if (flashMessage) flash(req, flashMessage, "ok");
      return req.session.save(() => {
        if (json) return res.json({ ok: true, redirect: target });
        return res.redirect(target);
      });
    }
    req.session.csrf = crypto.randomBytes(24).toString("base64url");
    startSession(req, user);
    if (json) delete req.session.welcome;
    if (flashMessage) flash(req, flashMessage, "ok");
    return req.session.save(() => {
      if (json) return res.json({ ok: true, redirect: target });
      return res.redirect(target);
    });
  });
}

router.get("/login", (req, res) => {
  const user = currentUser(req);
  if (user) return res.redirect(user.isPlatformOwner ? "/platform" : "/dashboard");
  return renderAuth(req, res, "login", "Welcome", "Sign in to your CRM Pro workspace");
});

router.post("/login", (req, res) => {
  const { registry, throttle } = req.app.locals;
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const ip = req.ip || "unknown";
  const isJson = wantsJson(req);
  try {
    throttle.check(ip, email);
    const user = registry.login(email, password, { ip, userAgent: req.headers["user-agent"] || "" });
    throttle.recordSuccess(email);
    return completeLogin(req, res, user, { json: isJson });
  } catch (err) {
    if (err instanceof TooManyAttempts) {
      if (isJson) {
        return res.status(429).json({
          ok: false,
          csrfToken: res.locals.csrfToken,
          error: "Too many sign-in attempts. Please wait a few minutes and try again.",
        });
      }
      return renderError(req, res, 429, "/login", "Back to sign in", "Too many requests", "Please wait a few minutes and try again.");
    }
    if (err instanceof BlockedIpError) {
      if (isJson) {
        return res.status(403).json({
          ok: false,
          csrfToken: res.locals.csrfToken,
          error: "Access denied. This address is blocked.",
        });
      }
      return renderError(req, res, 403, "/", "Back to home", "Access denied", "This address is blocked.");
    }
    throttle.recordFailure(ip, email);
    if (err instanceof CRMError) {
      if (isJson) {
        return res.status(err.status || 401).json({
          ok: false,
          csrfToken: res.locals.csrfToken,
          error: err.message,
        });
      }
      flash(req, err.message, "error");
      return renderAuth(req, res, "login", "Welcome", "Sign in to your CRM Pro workspace");
    }
    registry.logError(err.message, "/login");
    if (isJson) {
      return res.status(500).json({
        ok: false,
        csrfToken: res.locals.csrfToken,
        error: "Could not sign in right now. Please try again.",
      });
    }
    flash(req, "Could not sign in right now.", "error");
    return renderAuth(req, res, "login", "Welcome", "Sign in to your CRM Pro workspace");
  }
});

router.get("/signup", (req, res) => {
  const user = currentUser(req);
  if (user) return res.redirect(user.isPlatformOwner ? "/platform" : "/dashboard");
  return renderAuth(req, res, "signup", "Create your business", "Start your own private CRM workspace");
});

router.post("/signup", (req, res) => {
  const { registry, limiters } = req.app.locals;
  const ip = req.ip || "unknown";
  if (limiters?.signup && !limiters.signup.allow(`ip:${ip}`)) {
    return renderError(
      req,
      res,
      429,
      "/signup",
      "Back to sign up",
      "Too many requests",
      "Please wait a few minutes before creating another workspace.",
    );
  }
  try {
    const email = InputCleaner.email(req.body.email);
    const name = InputCleaner.text(req.body.name, 80, "Name");
    const business = InputCleaner.text(req.body.business, 80, "Business name", false);
    registry.openBusiness(business, name, email, String(req.body.password || ""));
    const created = registry.get(registry.directory.businessOf(email))?.crm.users.byEmail(email);
    if (created) created.offerPasskey = true;
    delete req.session.uid;
    delete req.session.bid;
    delete req.session.sid;
    delete req.session.welcome;
    delete req.session.pending;
    flash(req, "Your business workspace is ready. Please sign in.", "ok");
    return req.session.save(() => res.redirect("/login"));
  } catch (err) {
    flash(req, err.message, "error");
    return renderAuth(req, res, "signup", "Create your business", "Start your own private CRM workspace");
  }
});

router.get("/forgot-password", (req, res) => {
  return renderAuth(req, res, "forgot_password", "Reset your password", "Enter your account email to receive a verification link");
});

router.post("/forgot-password", async (req, res) => {
  const { registry, settings, limiters } = req.app.locals;
  const ip = req.ip || "unknown";
  if (limiters?.forgotPassword && !limiters.forgotPassword.allow(`ip:${ip}`)) {
    return renderError(
      req,
      res,
      429,
      "/forgot-password",
      "Back to reset",
      "Too many requests",
      "Please wait a few minutes before requesting another password reset.",
    );
  }
  try {
    const email = InputCleaner.email(req.body.email);
    const record = registry.requestPasswordReset(email);
    if (record && mailEnabled(settings)) {
      const resetUrl = `${externalBaseUrl(req)}/reset-password/${record.token}`;
      try {
        await queueMail(passwordResetMessage(record.email, resetUrl));
      } catch (mailErr) {
        registry.logError(mailErr?.message || "Password reset email failed", "/forgot-password");
      }
    }
    flash(req, "If that email is registered, password reset instructions have been sent.", "ok");
    return renderAuth(req, res, "forgot_password", "Check your inbox", "Use the verification link sent to your email to set a new password");
  } catch (err) {
    flash(req, err.message, "error");
    return renderAuth(req, res, "forgot_password", "Reset your password", "Enter your account email to receive a verification link");
  }
});

router.get("/reset-password/:token", (req, res) => {
  const { registry } = req.app.locals;
  const record = registry.resetTokens.get(req.params.token);
  if (!record || !record.isValid) {
    return renderError(req, res, 400, "/forgot-password", "Request a new link", "Link expired", "This password reset link is invalid or has expired.");
  }
  return renderAuth(req, res, "reset_password", "Set a new password", `Resetting access for ${record.email}`, {
    token: req.params.token,
  });
});

router.post("/reset-password/:token", (req, res) => {
  const { registry, limiters } = req.app.locals;
  const ip = req.ip || "unknown";
  if (limiters?.resetAction && !limiters.resetAction.allow(`ip:${ip}`)) {
    return renderError(
      req,
      res,
      429,
      "/forgot-password",
      "Request a new link",
      "Too many requests",
      "Please wait a few minutes and try again.",
    );
  }
  try {
    registry.completePasswordReset(
      req.params.token,
      String(req.body.new || ""),
      String(req.body.confirm || ""),
    );
    flash(req, "Your password has been reset. Please sign in.", "ok");
    return res.redirect("/login");
  } catch (err) {
    flash(req, err.message, "error");
    return renderAuth(req, res, "reset_password", "Set a new password", "Enter and confirm your new password", {
      token: req.params.token,
    });
  }
});

router.get("/invite/:token", (req, res) => {
  const found = req.app.locals.registry.findInvitation(req.params.token);
  if (!found || found.invitation.isAccepted || found.invitation.isExpired) {
    return renderError(req, res, 400, "/login", "Back to sign in", "Invitation expired", "Ask your business owner to send a new invitation.");
  }
  return renderAuth(req, res, "accept_invite", "Join your team", `You were invited to ${found.tenant.business.name}`, {
    token: req.params.token,
    invite: found.invitation,
    businessName: found.tenant.business.name,
  });
});

router.post("/invite/:token", (req, res) => {
  const { registry, limiters } = req.app.locals;
  const ip = req.ip || "unknown";
  if (limiters?.resetAction && !limiters.resetAction.allow(`ip:${ip}`)) {
    return renderError(
      req,
      res,
      429,
      "/login",
      "Back to sign in",
      "Too many requests",
      "Please wait a few minutes and try again.",
    );
  }
  const found = registry.findInvitation(req.params.token);
  if (!found) {
    return renderError(req, res, 400, "/login", "Back to sign in", "Invitation invalid", "This invitation could not be found.");
  }
  try {
    const user = found.tenant.crm.acceptInvitation(req.params.token, String(req.body.password || ""));
    user.offerPasskey = true;
    return completeLogin(req, res, user, { flashMessage: `Welcome to ${found.tenant.business.name}!` });
  } catch (err) {
    flash(req, err.message, "error");
    return renderAuth(req, res, "accept_invite", "Join your team", `You were invited to ${found.tenant.business.name}`, {
      token: req.params.token,
      invite: found.invitation,
      businessName: found.tenant.business.name,
    });
  }
});

router.get("/auth/google", (req, res) => {
  const { identity } = req.app.locals;
  if (!identity.isConfigured) {
    flash(req, "Google sign-in is not configured on this server yet. Use email and password instead.", "error");
    return res.redirect("/login");
  }
  const state = crypto.randomBytes(24).toString("base64url");
  const pkce = PkcePair.create();
  req.session.oauthState = state;
  req.session.oauthVerifier = pkce.verifier;
  return res.redirect(identity.authorizationUrl(callbackUrl(req), state, pkce.challenge));
});

router.get("/auth/google/callback", async (req, res) => {
  const { identity, registry } = req.app.locals;
  const expected = String(req.session.oauthState || "");
  const verifier = String(req.session.oauthVerifier || "");
  delete req.session.oauthState;
  delete req.session.oauthVerifier;
  const sent = String(req.query.state || "");
  const a = Buffer.from(sent);
  const b = Buffer.from(expected);
  if (!expected || !verifier || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    flash(req, "Sign-in session expired. Please try again.", "error");
    return res.redirect("/login");
  }
  const code = String(req.query.code || "");
  if (req.query.error || !code) {
    flash(req, "Google sign-in was cancelled.", "error");
    return res.redirect("/login");
  }
  try {
    const profile = await identity.profileFromCode(code, callbackUrl(req), verifier);
    const user = registry.signInWithIdentity(profile);
    return completeLogin(req, res, user);
  } catch (err) {
    if (err instanceof IdentityError || err instanceof CRMError) {
      flash(req, err.message, "error");
      return res.redirect("/login");
    }
    registry.logError(err.message, "/auth/google/callback");
    flash(req, "Google sign-in failed.", "error");
    return res.redirect("/login");
  }
});

router.post("/logout", (req, res) => {
  const { registry } = req.app.locals;
  if (req.session.sid) registry.revokeSession(req.session.sid);
  const fwdProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const isHttps = req.secure || fwdProto === "https";
  req.session.destroy(() => {
    res.clearCookie("crmpro.sid", {
      httpOnly: true,
      sameSite: isHttps ? "none" : "lax",
      secure: isHttps,
      partitioned: isHttps,
      path: "/",
    });
    res.redirect("/login");
  });
});

export default router;
