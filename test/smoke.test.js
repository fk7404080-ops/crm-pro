import test from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { PasswordHasher } from "../lib/security.js";

test("argon2id hash verifies", () => {
  const h = PasswordHasher.hash("Secret12345");
  assert.match(h, /^\$argon2id\$/);
  assert.ok(PasswordHasher.verify(h, "Secret12345"));
  assert.ok(!PasswordHasher.verify(h, "wrong"));
});

test("server boots, serves and compresses login page", async () => {
  const srv = spawn("node", ["server.js"], { env: { ...process.env, PORT: "3999" }, stdio: "ignore" });
  try {
    let res;
    for (let i = 0; i < 50 && !res; i++) {
      await new Promise((r) => setTimeout(r, 200));
      res = await fetch("http://127.0.0.1:3999/login").catch(() => null);
    }
    assert.equal(res?.status, 200);
    assert.ok(res.headers.get("content-encoding"));
    assert.ok(res.headers.get("x-request-id"));
  } finally {
    srv.kill();
  }
});
