import crypto from "node:crypto";

const samples = [];
const log = (entry) => console.log(JSON.stringify({ time: new Date().toISOString(), ...entry }));

export function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  const path = req.path.replace(/\/[A-Za-z0-9_-]{16,}/g, "/:token");
  req.id = crypto.randomUUID();
  res.setHeader("X-Request-Id", req.id);
  res.on("finish", () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    samples.push(ms);
    log({ level: res.statusCode >= 500 ? "error" : "info", id: req.id, method: req.method, path, status: res.statusCode, ms: Math.round(ms) });
  });
  next();
}

export function startLatencyReport(intervalMs = 60_000) {
  setInterval(() => {
    if (!samples.length) return;
    const sorted = samples.splice(0).sort((a, b) => a - b);
    log({ level: "info", metric: "latency", count: sorted.length, p95ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]) });
  }, intervalMs).unref();
}
