import test from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import IORedis from "ioredis";
import { CircuitBreaker, CircuitOpenError } from "../lib/breaker.js";
import { checkOtp } from "../lib/otp.js";
import { paginate } from "../lib/pagination.js";
import { dump, open, restore, seal } from "../lib/state.js";
import { TenantRegistry } from "../lib/tenancy.js";
import crypto from "node:crypto";

const secret = "test-secret-test-secret-test-secret-123";
const password = "Demo-password-123";

test("pagination clamps the page and keeps filters", () => {
  const { items, pager } = paginate([...Array(45).keys()], { q: "a b", page: "99" });
  assert.deepEqual([items.length, pager.page, pager.pages, pager.next], [5, 3, 3, ""]);
  assert.equal(pager.prev, "?q=a+b&page=2");
});

test("circuit breaker opens, then lets one probe through", async () => {
  let now = 1;
  const b = new CircuitBreaker("x", { threshold: 2, resetMs: 10, now: () => now });
  const down = () => Promise.reject(new Error("down"));
  await assert.rejects(b.run(down), /down/);
  await assert.rejects(b.run(down), /down/);
  await assert.rejects(b.run(down), CircuitOpenError);
  now = 20;
  assert.equal(await b.run(async () => "up"), "up");
});

test("sign-in code: right code passes, five wrong tries lock it", () => {
  const hash = crypto.createHash("sha256").update("s:123456").digest("hex");
  const make = () => ({ salt: "s", hash, expires: Date.now() + 1000, tries: 0 });
  assert.ok(checkOtp(make(), "123456"));
  const pending = make();
  for (let i = 0; i < 5; i += 1) assert.ok(!checkOtp(pending, "000000"));
  assert.ok(!checkOtp(pending, "123456"));
});

test("saved workspace round-trips and stays encrypted", () => {
  const a = new TenantRegistry();
  a.ensurePlatformOwner(password);
  a.openDemoBusinesses(password);
  a.get(1).bookmarks.add("1:leads:1");
  const sealed = seal(dump(a), secret);
  assert.ok(!Buffer.from(sealed, "base64").includes("ali@crm.com"));
  assert.throws(() => open(sealed, `${secret}x`));
  const b = new TenantRegistry();
  restore(b, open(sealed, secret));
  assert.equal(b.login("ali@crm.com", password).name, "Ali Raza");
  assert.equal(b.get(1).workspace.pipeline.length, a.get(1).workspace.pipeline.length);
  assert.equal(b.get(1).workspace.contacts.listing("").length, a.get(1).workspace.contacts.listing("").length);
  assert.equal(b.get(1).crm.complaints.fifo.dequeue().id, 1);
  assert.ok(b.get(1).bookmarks.has("1:leads:1"));
});

async function start(port, env) {
  const child = spawn("node", ["server.js"], {
    env: { ...process.env, PORT: String(port), SECRET_KEY: secret, DEMO_PASSWORD: password, SEED_DEMO_USERS: "1", REDIS_URL: "", ...env },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 75; i += 1) {
    await new Promise((r) => setTimeout(r, 200));
    if (await fetch(`${base}/healthz`).catch(() => null)) return { child, base };
  }
  child.kill();
  throw new Error("server did not start");
}
const stop = (child) => new Promise((r) => (child.once("exit", r), child.kill()));

function browser(base, jar = { cookie: "" }) {
  const call = async (path, body) => {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      redirect: "manual",
      headers: { cookie: jar.cookie, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      body: body ? new URLSearchParams({ csrf_token: jar.csrf, ...body }) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) jar.cookie = set.split(";")[0];
    const text = await res.text();
    jar.csrf = text.match(/name="csrf[-_]token"[^>]*?(?:content|value)="([^"]+)"/)?.[1] || jar.csrf;
    return { status: res.status, text, location: res.headers.get("location") };
  };
  call.jar = jar;
  return call;
}

async function journey(base) {
  const go = browser(base);
  await go("/login");
  assert.equal((await go("/login", { email: "ali@crm.com", password })).location, "/dashboard");
  await go("/dashboard");
  for (const path of ["/leads", "/leads?page=2", "/contacts", "/invoices", "/notes", "/users", "/settings", "/search?q=apex", "/search?q=apex", "/records/leads/1", "/records/contacts/1", "/complaints", "/pipeline", "/activity"]) {
    assert.equal((await go(path)).status, 200, path);
  }
  assert.match((await go("/leads")).text, /Page 1 of/);
  await go("/records/leads/1/comments", { text: "Persist me please" });
  assert.match((await go("/records/leads/1")).text, /Persist me please/);
  await go("/records/leads/1/bookmark", {});
  assert.match((await go("/leads?saved=1")).text, /1 found/);
  assert.equal((await go("/records/invoices/1")).status, 404);
  return go;
}

test("pages and record features work without Redis", async () => {
  const { child, base } = await start(4101, {});
  try {
    await journey(base);
    const sara = browser(base);
    await sara("/login");
    await sara("/login", { email: "sara@crm.com", password });
    await sara("/dashboard");
    // Lead 1 is unassigned in the demo data, so an employee must not reach it.
    assert.equal((await sara("/records/leads/1")).status, 404);
  } finally {
    await stop(child);
  }
});

const url = process.env.TEST_REDIS_URL;
test("with Redis: sessions and data survive a restart, two instances agree", { skip: !url && "set TEST_REDIS_URL" }, async () => {
  const client = new IORedis(url);
  await client.flushdb();
  const env = { REDIS_URL: url };
  let one = await start(4102, env);
  let two;
  try {
    const go = await journey(one.base);
    await stop(one.child);
    one = await start(4102, env);
    assert.match((await go("/records/leads/1")).text, /Persist me please/);
    two = await start(4103, env);
    const other = browser(two.base, go.jar);
    assert.equal((await other("/records/leads/1")).status, 200);
    await other("/records/leads/1/comments", { text: "From the second instance" });
    assert.match((await go("/records/leads/1")).text, /From the second instance/);
  } finally {
    await stop(one.child);
    if (two) await stop(two.child);
    await client.flushdb();
    client.disconnect();
  }
});
