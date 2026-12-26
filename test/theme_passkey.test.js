import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { newChallenge, takeChallenge } from "../lib/routes/security.js";

test("passkey challenges are single-use and expire", () => {
  const entry = newChallenge("abc");
  assert.equal(takeChallenge({ login: { ...entry } }, "login").challenge, "abc");
  assert.equal(takeChallenge({ login: { ...entry } }, "login"), null); // a second copy of the session
  assert.equal(takeChallenge({ login: { challenge: "old", expires: Date.now() - 1 } }, "login"), null);
});

test("public pages never read the app's theme; the app theme comes from the account", () => {
  for (const view of ["landing", "auth_layout", "public"]) {
    assert.doesNotMatch(readFileSync(`views/${view}.ejs`, "utf8"), /"crmpro-theme"/);
  }
  const layout = readFileSync("views/layout.ejs", "utf8");
  assert.match(layout, /user\.theme === "dark"/);
  assert.doesNotMatch(layout, /localStorage/);
});
