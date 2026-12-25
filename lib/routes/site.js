import express from "express";
import fs from "node:fs";
import { breakerFetch } from "../breaker.js";
import { TokenBucket } from "../security.js";

const router = express.Router();
const limit = new TokenBucket(5, 5 / 600);
const env = (k) => (process.env[k] || "").trim();
export const testimonials = JSON.parse(fs.readFileSync("data/testimonials.json", "utf8"));
export const siteUrl = () => (env("SITE_URL") || env("RENDER_EXTERNAL_URL")).replace(/\/$/, "");
const canSend = () => Boolean(env("RESEND_API_KEY") && env("SUPPORT_EMAIL"));
const page = (res, name, extra = {}) =>
  res.render("public", { page: name, canSend: canSend(), siteKey: env("TURNSTILE_SITE_KEY"), error: "", ...extra });

router.get("/robots.txt", (_req, res) =>
  res.type("text/plain").send(`User-agent: *\nAllow: /\nDisallow: /api/\n${siteUrl() ? `Sitemap: ${siteUrl()}/sitemap.xml\n` : ""}`));

router.get("/sitemap.xml", (req, res) => {
  const base = siteUrl() || `${req.protocol}://${req.get("host")}`;
  const urls = ["/", "/login", "/signup", "/contact", "/privacy"].map((p) => `<url><loc>${base}${p}</loc></url>`).join("");
  res.type("application/xml").send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`);
});

router.get("/privacy", (_req, res) => page(res, "privacy"));
router.get("/contact", (_req, res) => page(res, "contact"));
router.get("/thank-you", (_req, res) => page(res, "thanks"));

router.post("/contact", async (req, res) => {
  const fail = (status, error) => page(res.status(status), "contact", { error });
  const { name = "", email = "", message = "", website = "" } = req.body;
  if (website) return res.redirect("/thank-you"); // honeypot
  if (!limit.allow(req.ip)) return fail(429, "Too many messages. Please try again in a few minutes.");
  if (!name.trim() || !/^\S+@\S+\.\S+$/.test(email) || !message.trim() || message.length > 4000) {
    return fail(400, "Enter your name, a valid email and a message.");
  }
  if (!canSend()) return fail(503, "The contact form is not set up yet.");
  try {
    const secret = env("TURNSTILE_SECRET_KEY");
    if (secret) {
      const check = await breakerFetch("turnstile")("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        body: new URLSearchParams({ secret, response: req.body["cf-turnstile-response"] || "", remoteip: req.ip }),
        signal: AbortSignal.timeout(8000),
      }).then((r) => r.json());
      if (!check.success) return fail(400, "Spam check failed. Please try again.");
    }
    const sent = await breakerFetch("resend")("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${env("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: env("CONTACT_FROM") || "onboarding@resend.dev",
        to: env("SUPPORT_EMAIL"),
        reply_to: email,
        subject: "CRM Pro contact form",
        text: `${name}\n${email}\n\n${message}`,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!sent.ok) throw new Error("send failed");
  } catch {
    return fail(502, "Your message could not be sent. Please try again.");
  }
  return res.redirect(303, "/thank-you");
});

export default router;
