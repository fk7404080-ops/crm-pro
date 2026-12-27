import crypto from "node:crypto";

const THEME_SCRIPT_HASH = "'sha256-7s4vD7YpQRGlswY6edTGIuF8xI8kwhSqBod6N3KKFgQ='";

const BASE_POLICY = {
  "default-src": "'self'",
  "script-src": `'self' ${THEME_SCRIPT_HASH}`,
  "style-src": "'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src": "'self' data: https://fonts.gstatic.com",
  "img-src": "'self' data:",
  "object-src": "'none'",
  "form-action": "'self'",
  "base-uri": "'self'",
};

const CHATBOT_HOSTS =
  "https://*.botpress.host https://*.botpress.cloud https://*.botpress.com https://*.bpcontent.cloud";
const CHATBOT_EXTRA = {
  "script-src": CHATBOT_HOSTS,
  "style-src": CHATBOT_HOSTS,
  "img-src": CHATBOT_HOSTS,
  "font-src": CHATBOT_HOSTS,
  "media-src": CHATBOT_HOSTS,
  "frame-src": CHATBOT_HOSTS,
  "connect-src": `${CHATBOT_HOSTS} wss://*.botpress.host wss://*.botpress.cloud`,
};

export function buildPolicy(chatbotEnabled) {
  const policy = { ...BASE_POLICY };
  policy["script-src"] += " https://challenges.cloudflare.com https://www.googletagmanager.com";
  policy["frame-src"] = "'self' https://challenges.cloudflare.com";
  policy["connect-src"] = "'self' https://*.google-analytics.com https://*.analytics.google.com";
  policy["frame-ancestors"] = "'none'";
  policy["img-src"] += " https://*.google-analytics.com";
  if (chatbotEnabled) {
    for (const [directive, hosts] of Object.entries(CHATBOT_EXTRA)) {
      policy[directive] = `${policy[directive] || "'self'"} ${hosts}`.trim();
    }
  }
  return Object.entries(policy)
    .map(([name, value]) => `${name} ${value}`)
    .join("; ");
}

export function ensureCsrfToken(req) {
  if (!req.session.csrf) {
    req.session.csrf = crypto.randomBytes(24).toString("base64url");
  }
  return req.session.csrf;
}

export function checkCsrf(req, res, next) {
  if (req.method !== "POST") return next();

  const wantsJson =
    req.path.startsWith("/api/") ||
    String(req.headers.accept || "").includes("application/json") ||
    req.headers["x-requested-with"] === "fetch";
  const origin = req.headers.origin;
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const expectedHost = (req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim();
      if (expectedHost && originHost !== expectedHost) {
        if (wantsJson) {
          return res.status(403).json({
            ok: false,
            error: "Security check failed (cross-origin request). Please reload the page and try again.",
          });
        }
        return res.status(403).render("auth_layout", {
          heading: "Request blocked",
          sub: "Cross-origin form submission is not allowed.",
          messages: [],
          showOwl: false,
          inner: '<div class="card" style="text-align:center"><a class="gbtn" href="/login">Back to sign in</a></div>',
        });
      }
    } catch {
      if (wantsJson) {
        return res.status(400).json({ ok: false, error: "Invalid request origin." });
      }
      return res.status(400).send("Invalid origin");
    }
  }
  const renderExpired = () => {
    req.session.csrf = crypto.randomBytes(24).toString("base64url");
    res.locals.csrfToken = req.session.csrf;
    if (wantsJson) {
      return res.status(403).json({
        ok: false,
        csrfToken: req.session.csrf,
        error: "Your session or security token expired. Please try again.",
      });
    }
    if (req.path === "/login") {
      return res.status(400).render("auth_layout", {
        heading: "Welcome",
        sub: "Sign in to your CRM Pro workspace",
        messages: [["error", "Your session expired. Please sign in again."]],
        showOwl: false,
        inner: `<div class="card" style="text-align:center"><a class="gbtn" href="/login">Reload sign in page</a></div>`,
      });
    }
    return res.status(400).render("auth_layout", {
      heading: "Your form expired",
      sub: "Please reload the page and try again.",
      messages: [],
      showOwl: false,
      inner: '<div class="card" style="text-align:center"><a class="gbtn" href="/login">Back to sign in</a></div>',
    });
  };
  const sent = String(req.body?.csrf_token || req.headers["x-csrf-token"] || "");
  const expected = String(req.session?.csrf || "");
  if (!expected || !sent) {
    return renderExpired();
  }
  const a = Buffer.from(sent);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return renderExpired();
  }
  next();
}

export function applyHeaders(csp) {
  return (req, res, next) => {
    res.setHeader("Content-Security-Policy", csp);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("X-Frame-Options", "DENY");

    const fwdProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (req.secure || fwdProto === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  };
}
