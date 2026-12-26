import { Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { breaker } from "./breaker.js";
import { sendMail } from "./mailer.js";
import { redisUrl } from "./redis.js";

let queue = null;
let settings = null;
let stateStore = null;

export const mailEnabled = (s) => Boolean(s.smtpEnabled || (process.env.RESEND_API_KEY || "").trim());

export async function deliverMail({ to, subject, text }) {
  if (settings.smtpEnabled) return breaker("smtp").run(() => sendMail(settings, { to, subject, text }));
  return breaker("resend").run(async () => {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.CONTACT_FROM || "onboarding@resend.dev", to, subject, text }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`Email provider returned ${res.status}`);
  });
}

const handlers = { email: deliverMail, backup: () => stateStore?.backup() };

export async function startJobs(appSettings, store) {
  settings = appSettings;
  stateStore = store;
  if (!redisUrl()) {
    if (!store) return async () => {};
    const timer = setInterval(() => store.backup().catch((err) => console.error("Backup failed:", err.message)), 6 * 60 * 60 * 1000);
    timer.unref();
    return async () => clearInterval(timer);
  }
  const connection = () => new IORedis(redisUrl(), { maxRetriesPerRequest: null });
  queue = new Queue("crm", {
    connection: connection(),
    defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 5000 }, removeOnComplete: true, removeOnFail: { age: 3600 } },
  });
  const worker = new Worker("crm", (job) => handlers[job.name](job.data), { connection: connection() });
  worker.on("failed", (job, err) => console.error(`Job ${job?.name} failed:`, err.message));
  if (store) await queue.upsertJobScheduler("state-backup", { every: 6 * 60 * 60 * 1000 }, { name: "backup" });
  return async () => {
    await worker.close();
    await queue.close();
  };
}

/** Queued with retries when Redis is configured, sent in-process otherwise. */
export function queueMail(message) {
  if (queue) return queue.add("email", message);
  return deliverMail(message);
}
