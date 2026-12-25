import pg from "pg";
import { open, seal, restore, dump, StateStore } from "./state.js";

const LOCK_ID = 727272;
const KEEP = 14;

/** Same encrypted workspace snapshot as StateStore, kept in Postgres so it survives restarts. */
export class PgStateStore extends StateStore {
  constructor(url, registry, secret) {
    super(null, registry, secret);
    this.pool = new pg.Pool({ connectionString: url, max: 5 });
    this.pool.on("error", (err) => console.error("Postgres error:", err.message));
    this.queue = Promise.resolve();
  }

  async boot() {
    await this.pool.query("CREATE TABLE IF NOT EXISTS crm_state (id int PRIMARY KEY, version bigint NOT NULL, sealed text NOT NULL)");
    await this.pool.query("CREATE TABLE IF NOT EXISTS crm_backups (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), sealed text NOT NULL)");
    await super.boot();
  }

  async refresh() {
    const { rows } = await this.pool.query("SELECT version, sealed FROM crm_state WHERE id = 1 AND version::text IS DISTINCT FROM $1", [this.version]);
    if (!rows.length) return false;
    restore(this.registry, open(rows[0].sealed, this.secret));
    this.version = String(rows[0].version);
    return true;
  }

  async save() {
    const { rows } = await this.pool.query(
      "INSERT INTO crm_state VALUES (1, 1, $1) ON CONFLICT (id) DO UPDATE SET version = crm_state.version + 1, sealed = $1 RETURNING version",
      [seal(dump(this.registry), this.secret)]);
    this.version = String(rows[0].version);
  }

  /** One writer at a time: queued in this process, advisory lock across processes. */
  async lock() {
    let done;
    const previous = this.queue;
    this.queue = new Promise((r) => { done = r; });
    await previous;
    let client;
    try {
      client = await this.pool.connect();
      await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    } catch (err) {
      client?.release(true);
      done();
      throw err;
    }
    return async () => {
      try {
        await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
        client.release();
      } catch {
        client.release(true);
      } finally {
        done();
      }
    };
  }

  async backup() {
    await this.pool.query("INSERT INTO crm_backups (sealed) SELECT sealed FROM crm_state WHERE id = 1");
    await this.pool.query("DELETE FROM crm_backups WHERE id NOT IN (SELECT id FROM crm_backups ORDER BY id DESC LIMIT $1)", [KEEP]);
  }

  async listBackups() {
    const { rows } = await this.pool.query("SELECT at, sealed FROM crm_backups ORDER BY id DESC");
    return rows.map((r) => ({ at: r.at.toISOString(), sealed: r.sealed }));
  }
}
