import IORedis from "ioredis";

export const redisUrl = () => (process.env.REDIS_URL || "").trim();

let client = null;
/** Shared client, or null when REDIS_URL is unset (the app then keeps everything in process memory). */
export function redis() {
  if (!redisUrl()) return null;
  if (!client) {
    client = new IORedis(redisUrl(), { maxRetriesPerRequest: 2 });
    client.on("error", (err) => console.error("Redis error:", err.message));
  }
  return client;
}
