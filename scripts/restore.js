// node scripts/restore.js            lists backups
// node scripts/restore.js <number>   restores that backup (needs SECRET_KEY and DATABASE_URL or REDIS_URL)
import { redis } from "../lib/redis.js";
import { StateStore } from "../lib/state.js";
import { PgStateStore } from "../lib/pgState.js";
import { TenantRegistry } from "../lib/tenancy.js";

const url = (process.env.DATABASE_URL || "").trim();
const client = url ? null : redis();
const secret = process.env.SECRET_KEY;
if (!(url || client) || !secret) throw new Error("Set SECRET_KEY and DATABASE_URL or REDIS_URL first.");
const registry = new TenantRegistry();
const store = url ? new PgStateStore(url, registry, secret) : new StateStore(client, registry, secret);
const pick = process.argv[2];
if (pick === undefined) {
  (await store.listBackups()).forEach((b, i) => console.log(i, b.at));
} else {
  console.log("Restored backup from", await store.restoreBackup(Number(pick)));
}
client?.disconnect();
await store.pool?.end();
