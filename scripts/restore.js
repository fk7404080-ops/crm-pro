// node scripts/restore.js            lists backups
// node scripts/restore.js <number>   restores that backup (needs REDIS_URL and SECRET_KEY)
import { redis } from "../lib/redis.js";
import { StateStore } from "../lib/state.js";
import { PgStateStore } from "../lib/pgState.js";
import { TenantRegistry } from "../lib/tenancy.js";

const client = redis();
if (!client || !process.env.SECRET_KEY) throw new Error("Set REDIS_URL and SECRET_KEY first.");
const store = process.env.DATABASE_URL
  ? new PgStateStore(process.env.DATABASE_URL, new TenantRegistry(), process.env.SECRET_KEY)
  : new StateStore(client, new TenantRegistry(), process.env.SECRET_KEY);
const pick = process.argv[2];
if (pick === undefined) {
  (await store.listBackups()).forEach((b, i) => console.log(i, b.at));
} else {
  console.log("Restored backup from", await store.restoreBackup(Number(pick)));
}
client.disconnect();
