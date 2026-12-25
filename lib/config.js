import crypto from "node:crypto";

export const MIN_SECRET_LENGTH = 32;
export const DEFAULT_CHATBOT_HOST = "https://vdk-viber-runtime-prod.bot.botpress.host";
const CHATBOT_HOST_SUFFIXES = [".botpress.host", ".botpress.cloud"];
export const DEFAULT_DEPLOY_BASE_URL = "https://api.deploy.com/api/v1";
export const DEFAULT_DEPLOY_MODEL = "deepseek-ai/deepseek-v4.1-flash-1017";
const BOT_ID_RE = /^[0-9a-fA-F-]{36}$/;

function parseChatbotHost(value) {
  const raw = (value || DEFAULT_CHATBOT_HOST).trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(raw);
    const ok =
      parsed.protocol === "https:" &&
      parsed.hostname &&
      CHATBOT_HOST_SUFFIXES.some((s) => parsed.hostname.endsWith(s)) &&
      (parsed.pathname === "" || parsed.pathname === "/");
    if (!ok) {
      console.warn("BOTPRESS_HOST ignored: it must be an https address on a Botpress domain");
      return DEFAULT_CHATBOT_HOST;
    }
    return `https://${parsed.hostname}`;
  } catch {
    console.warn("BOTPRESS_HOST ignored: invalid URL");
    return DEFAULT_CHATBOT_HOST;
  }
}

function parseChatbotBotId(value) {
  const clean = (value || "").trim();
  if (clean && !BOT_ID_RE.test(clean)) {
    console.warn("BOTPRESS_BOT_ID ignored: it should look like 565e47ce-49fa-4369-8d9d-6d85fd95a592");
    return "";
  }
  return clean;
}

function parseDeployBaseUrl(value) {
  const raw = (value || DEFAULT_DEPLOY_BASE_URL).trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(raw);
    const host = (parsed.hostname || "").toLowerCase();
    const hostOk = host === "deploy.com" || host.endsWith(".deploy.com");
    const noExtras = !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
    if (parsed.protocol !== "https:" || !hostOk || !noExtras) {
      console.warn("DEPLOY_BASE_URL ignored: must be an https URL on deploy.com");
      return DEFAULT_DEPLOY_BASE_URL;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "") || "/api/v1";
    return `https://${host}${cleanPath}`;
  } catch {
    console.warn("DEPLOY_BASE_URL ignored: invalid URL");
    return DEFAULT_DEPLOY_BASE_URL;
  }
}

export class Settings {
  constructor(opts) {
    Object.assign(this, opts);
  }

  get chatbotEnabled() {
    return Boolean(this.chatbotBotId);
  }

  get deployEnabled() {
    return Boolean(this.deployApiKey);
  }

  get smtpEnabled() {
    return Boolean(this.smtpHost && this.smtpFrom);
  }

  static fromEnv(env = process.env) {
    let secret = env.SECRET_KEY || "";
    if (secret.length < MIN_SECRET_LENGTH) {
      console.warn("SECRET_KEY unset or shorter than 32 chars; generating an ephemeral runtime secret.");
      secret = crypto.randomBytes(32).toString("hex");
    }

    const rawSeed = (env.SEED_DEMO_USERS ?? "").trim().toLowerCase();
    const seedDemoUsers = rawSeed === "0" || rawSeed === "false" ? false : true;
    const rawOp = (env.PLATFORM_OPERATOR_EMAIL ?? "").trim().toLowerCase();
    const platformOperatorEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rawOp) ? rawOp : "admin@crm.com";
    const rawSmtpPort = Number.parseInt(env.SMTP_PORT || "587", 10);
    const smtpPort = Number.isInteger(rawSmtpPort) && rawSmtpPort >= 1 && rawSmtpPort <= 65535 ? rawSmtpPort : 587;
    const smtpUser = (env.SMTP_USER || "").trim();
    const smtpFrom = (env.SMTP_FROM || "").trim() || smtpUser;
    return new Settings({
      secretKey: secret,
      databaseUrl: (env.DATABASE_URL || "").trim(),
      trustProxy: env.TRUST_PROXY !== "0",
      https: env.HTTPS === "1",
      seedDemoUsers,
      adminPassword: (env.ADMIN_PASSWORD || "").trim(),
      oauthRedirectUri: env.OAUTH_REDIRECT_URI || null,
      googleClientId: env.GOOGLE_CLIENT_ID || "",
      googleClientSecret: env.GOOGLE_CLIENT_SECRET || "",
      platformOperatorEmail,
      supportEmail: (env.SUPPORT_EMAIL || "").trim(),
      smtpHost: (env.SMTP_HOST || "").trim(),
      smtpPort,
      smtpUser,
      smtpPassword: env.SMTP_PASSWORD || "",
      smtpFrom,
      chatbotBotId: parseChatbotBotId(env.BOTPRESS_BOT_ID || ""),
      chatbotHost: parseChatbotHost(env.BOTPRESS_HOST || ""),
      deployApiKey: (env.DEPLOY_API_KEY || "").trim(),
      deployBaseUrl: parseDeployBaseUrl(env.DEPLOY_BASE_URL || ""),
      deployModel: (env.DEPLOY_MODEL || "").trim() || DEFAULT_DEPLOY_MODEL,
      port: Number.parseInt(env.PORT || "3000", 10) || 3000,
    });
  }
}
