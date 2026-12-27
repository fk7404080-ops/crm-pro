import crypto from "node:crypto";
import express from "express";
import compression from "compression";
import { requestLogger, startLatencyReport } from "./lib/observability.js";
import session from "express-session";
import { redis, redisUrl } from "./lib/redis.js";
import { RedisSessionStore } from "./lib/sessionStore.js";
import { StateStore } from "./lib/state.js";
import { PgStateStore } from "./lib/pgState.js";
import { startJobs } from "./lib/jobs.js";
import { startTracing, traceRequests } from "./lib/tracing.js";
import securityRouter from "./lib/routes/security.js";
import recordsRouter from "./lib/routes/records.js";
import { PasswordHasher } from "./lib/security.js";
import path from "node:path";
import { Settings } from "./lib/config.js";
import { applyHeaders, buildPolicy, checkCsrf, ensureCsrfToken } from "./lib/httpSecurity.js";
import { GoogleIdentityProvider } from "./lib/identity.js";
import accountsRouter from "./lib/routes/accounts.js";
import authRouter from "./lib/routes/auth.js";
import documentsRouter from "./lib/routes/documents.js";
import feedbackRouter from "./lib/routes/feedback.js";
import siteRouter, { siteUrl, testimonials } from "./lib/routes/site.js";
import supportRouter from "./lib/routes/support.js";
import workspaceRouter from "./lib/routes/workspace.js";
import { seedSampleData } from "./lib/sampleData.js";
import { LoginThrottle, TokenBucket } from "./lib/security.js";
import { TenantRegistry } from "./lib/tenancy.js";
import { renderError } from "./lib/viewHelpers.js";

const persistent = redisUrl() || (process.env.DATABASE_URL || "").trim();
if (persistent && (process.env.SECRET_KEY || "").length < 32) {
  throw new Error("SECRET_KEY (32+ characters) is required with DATABASE_URL or REDIS_URL: saved data is encrypted with it.");
}
const settings = Settings.fromEnv();
const tracing = await startTracing();
const registry = new TenantRegistry(settings.platformOperatorEmail);

let adminPassword = settings.adminPassword;
if (!adminPassword) {
  console.warn("ADMIN_PASSWORD unset; generating an ephemeral runtime password for Platform Admin.");
  adminPassword = `${crypto.randomBytes(18).toString("base64url")}A1`;
}
registry.ensurePlatformOwner(adminPassword);

if (settings.seedDemoUsers) {
  let demoPassword = (process.env.DEMO_PASSWORD || "").trim();
  if (!demoPassword) {
    console.warn("DEMO_PASSWORD unset with SEED_DEMO_USERS enabled; generating an ephemeral demo password.");
    demoPassword = `${crypto.randomBytes(18).toString("base64url")}A1`;
  }
  registry.openDemoBusinesses(demoPassword);
}
registry.createBackup("System Boot");

const redisClient = redis();
// Postgres holds the data when configured; otherwise Redis does. Redis still holds sessions and jobs.
let stateStore = null;
if (settings.databaseUrl) stateStore = new PgStateStore(settings.databaseUrl, registry, settings.secretKey);
else if (redisClient) stateStore = new StateStore(redisClient, registry, settings.secretKey);
if (stateStore) {
  await stateStore.boot();
  const owner = registry.platformOwner;
  // The environment stays in charge of the operator's email and password, as before.
  let changed = false;
  if (owner.email !== registry.operatorEmail && !registry.directory.has(registry.operatorEmail)) {
    registry.directory.release(owner.email);
    registry.directory.claim(registry.operatorEmail, 0);
    owner.email = registry.operatorEmail;
    changed = true;
  }
  if (settings.adminPassword && !owner.checkPassword(settings.adminPassword)) {
    owner.setPasswordHash(PasswordHasher.hash(settings.adminPassword));
    changed = true;
  }
  if (changed) await stateStore.save();
}
if (process.env.SEED_SAMPLE_DATA === "1") {
  const release = stateStore ? await stateStore.lock() : null;
  try {
    if (stateStore) await stateStore.refresh();
    const added = seedSampleData(registry, (process.env.DEMO_PASSWORD || "").trim());
    if (added && stateStore) await stateStore.save();
    console.log(added ? "Sample data added." : "Sample data already present.");
  } finally {
    await release?.();
  }
}
const stopJobs = await startJobs(settings, stateStore);

const identity = new GoogleIdentityProvider(settings.googleClientId, settings.googleClientSecret);
const throttle = new LoginThrottle();
const limiters = {
  signup: new TokenBucket(5, 5 / 300),
  forgotPassword: new TokenBucket(5, 5 / 300),
  resetAction: new TokenBucket(10, 10 / 300),
  assistant: new TokenBucket(20, 20 / 60),
};
const globalLimiter = new TokenBucket(120, 5);
const csp = buildPolicy(settings.chatbotEnabled);

const app = express();
app.disable("x-powered-by");
app.set("view engine", "ejs");
app.set("views", path.resolve(process.cwd(), "views"));
app.set("trust proxy", 1);

app.locals.settings = settings;
app.locals.registry = registry;
app.locals.identity = identity;
app.locals.throttle = throttle;
app.locals.limiters = limiters;
app.locals.stateStore = stateStore;

app.use(requestLogger);
app.use(traceRequests);
// API routes and live downloads skip compression so SSE streams and Content-Length headers stay exact.
app.use(
  compression({
    filter: (req, res) =>
      !req.path.startsWith("/api/") &&
      !req.path.startsWith("/export/") &&
      !req.path.endsWith("/download") &&
      !req.path.endsWith(".mp4") &&
      compression.filter(req, res),
  }),
);
app.get("/healthz", async (_req, res) => {
  try {
    await redisClient?.ping();
    await stateStore?.pool?.query("SELECT 1");
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});
app.use(express.urlencoded({ extended: false, limit: "128kb" }));
app.use((req, res, next) =>
  req.path === "/documents/upload"
    ? express.json({ limit: "4mb" })(req, res, next)
    : express.json({ limit: "128kb" })(req, res, next),
);
for (const [url, file] of [["/vendor/webauthn.js", "@simplewebauthn/browser/dist/bundle/index.umd.min.js"]]) {
  app.get(url, (_req, res) => res.sendFile(path.resolve(process.cwd(), "node_modules", file), { maxAge: "1d" }));
}
app.use(
  "/static",
  express.static(path.resolve(process.cwd(), "public"), {
    maxAge: "1h",
    setHeaders(res, filePath) {
      if (/\.(?:js|css)$/i.test(filePath)) {
        // Scripts and styles change with deploys: always revalidate.
        res.setHeader("Cache-Control", "public, max-age=0, must-revalidate");
      } else if (/\.(?:webp|png|jpe?g|mp4|woff2?)$/i.test(filePath)) {
        // Images, video and fonts rarely change: cache them for a week.
        res.setHeader("Cache-Control", "public, max-age=604800");
      }
    },
  }),
);
app.use((req, res, next) => {
  if (globalLimiter.allow(req.ip)) return next();
  res.setHeader("Retry-After", "5");
  return res.status(429).json({ error: "Too many requests. Please wait a few seconds." });
});

app.use(
  session({
    secret: settings.secretKey,
    resave: false,
    saveUninitialized: false,
    proxy: true,
    store: redisClient ? new RedisSessionStore(redisClient) : undefined,
    name: "crmpro.sid",
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: "auto",
      maxAge: 8 * 60 * 60 * 1000,
    },
  }),
);

app.use((req, _res, next) => {
  const fwdProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const isHttps = req.secure || fwdProto === "https";
  if (isHttps && req.session && req.session.cookie) {
    req.session.cookie.secure = true;
    req.session.cookie.sameSite = "none";
    req.session.cookie.partitioned = true;
  }
  next();
});

app.use(applyHeaders(csp));

app.use((req, res, next) => {
  res.locals.csrfToken = ensureCsrfToken(req);
  res.locals.supportEmail = settings.supportEmail;
  res.locals.chatbot = settings.chatbotEnabled
    ? { host: settings.chatbotHost, botId: settings.chatbotBotId }
    : null;
  next();
});

app.use((_req, res, next) => {
  res.locals.siteUrl = siteUrl();
  res.locals.gaId = (process.env.GA_MEASUREMENT_ID || "").trim();
  res.locals.testimonials = testimonials;
  next();
});
app.use(checkCsrf);
if (stateStore) app.use(stateStore.middleware());
app.use(siteRouter);

app.use(authRouter);
app.use(securityRouter);
app.use(documentsRouter);
app.use(recordsRouter);
app.use(accountsRouter);
app.use(workspaceRouter);
app.use(supportRouter);
app.use(feedbackRouter);

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "API endpoint not found. Please reload or redeploy the app." });
  }
  return renderError(req, res, 404, "/", "Back to home", "Page not found", "That page does not exist.");
});

app.use((err, req, res, _next) => {
  registry.logError(err?.message || "Unknown server error", req.originalUrl);
  console.error("Unhandled error:", err);
  if (req.path.startsWith("/api/")) {
    return res.status(500).json({ error: "An unexpected server error occurred. Please try again." });
  }
  return renderError(
    req,
    res,
    500,
    "/",
    "Back to home",
    "Something went wrong",
    "The error was logged. Please try again.",
  );
});

const port = settings.port || 3000;
const server = app.listen(port, "0.0.0.0", () => {
  console.log(`CRM Pro running on http://0.0.0.0:${port}`);
});
server.requestTimeout = 60_000;
server.headersTimeout = 15_000;
startLatencyReport();
process.on("SIGTERM", () =>
  server.close(async () => {
    await stopJobs();
    await tracing?.shutdown();
    process.exit(0);
  }),
);
