import test from "node:test";
import assert from "node:assert";
import { buildPolicy, applyHeaders } from "../lib/httpSecurity.js";
import { externalBaseUrl } from "../lib/routes/auth.js";

test("other sites cannot frame the app", () => {
  assert.match(buildPolicy(false), /frame-ancestors 'none'/);
  const headers = {};
  applyHeaders("csp")({ headers: {} }, { setHeader: (k, v) => (headers[k] = v) }, () => {});
  assert.equal(headers["X-Frame-Options"], "DENY");
});

test("email links use SITE_URL, never a header the sender controls", () => {
  const saved = { site: process.env.SITE_URL, render: process.env.RENDER_EXTERNAL_URL };
  try {
    delete process.env.RENDER_EXTERNAL_URL;
    process.env.SITE_URL = "https://crm.example.com/";
    const req = { protocol: "https", headers: { "x-forwarded-host": "evil.example" }, get: () => "evil.example" };
    assert.equal(externalBaseUrl(req), "https://crm.example.com");
  } finally {
    if (saved.site === undefined) delete process.env.SITE_URL; else process.env.SITE_URL = saved.site;
    if (saved.render !== undefined) process.env.RENDER_EXTERNAL_URL = saved.render;
  }
});
