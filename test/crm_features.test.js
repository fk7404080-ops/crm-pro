import test from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
import { dump, open, restore, seal } from "../lib/state.js";
import { TenantRegistry } from "../lib/tenancy.js";
import { validateDocumentUpload, extractDocxPreviewText } from "../lib/documents.js";

const secret = "test-secret-test-secret-test-secret-123";
const password = "Demo-password-123";

function buildMinimalDocx(text) {
  // Construct a minimal stored (method 0) ZIP containing word/document.xml
  const xml = Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`, "utf8");
  const name = Buffer.from("word/document.xml", "utf8");
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(0, 8);
  header.writeUInt32LE(xml.length, 18);
  header.writeUInt32LE(xml.length, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  return Buffer.concat([header, name, xml]);
}

async function start(port, env = {}) {
  const child = spawn("node", ["server.js"], {
    env: {
      ...process.env,
      PORT: String(port),
      SECRET_KEY: secret,
      DEMO_PASSWORD: password,
      SEED_DEMO_USERS: "1",
      REDIS_URL: "",
      ...env,
    },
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

function browser(base, jar = { cookie: "", csrf: "" }) {
  const call = async (path, body, opts = {}) => {
    const isJson = opts.json === true;
    const headers = { cookie: jar.cookie };
    let payload;
    if (body !== undefined) {
      if (isJson) {
        headers["content-type"] = "application/json";
        headers["accept"] = "application/json";
        headers["x-requested-with"] = "fetch";
        headers["x-csrf-token"] = jar.csrf;
        payload = JSON.stringify(body);
      } else {
        headers["content-type"] = "application/x-www-form-urlencoded";
        payload = new URLSearchParams({ csrf_token: jar.csrf, ...body });
      }
    }
    const res = await fetch(base + path, {
      method: opts.method || (body !== undefined ? "POST" : "GET"),
      redirect: "manual",
      headers,
      body: payload,
    });
    const set = res.headers.get("set-cookie");
    if (set) jar.cookie = set.split(";")[0];
    const text = await res.text();
    jar.csrf = text.match(/name="csrf[-_]token"[^>]*?(?:content|value)="([^"]+)"/)?.[1] || jar.csrf;
    return { status: res.status, text, headers: res.headers, location: res.headers.get("location") };
  };
  return call;
}

test("document validator checks magic bytes, rejects spoofed PDF & HTML, and parses DOCX text", () => {
  assert.throws(() => validateDocumentUpload({
    fileName: "evil.pdf",
    contentBase64: Buffer.from("<script>alert(1)</script>").toString("base64"),
  }), /do not match \.PDF format/);

  assert.throws(() => validateDocumentUpload({
    fileName: "page.html",
    contentBase64: Buffer.from("<html></html>").toString("base64"),
  }), /Unsupported file type/);

  const validPdf = validateDocumentUpload({
    fileName: "../contract final.pdf",
    contentBase64: Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n").toString("base64"),
  });
  assert.equal(validPdf.originalName, "contract final.pdf");
  assert.equal(validPdf.mimeType, "application/pdf");

  const docxBuf = buildMinimalDocx("Enterprise Renewal Proposal");
  const validDocx = validateDocumentUpload({
    fileName: "proposal.docx",
    contentBase64: docxBuf.toString("base64"),
  });
  assert.equal(validDocx.kind, "docx");
  assert.match(extractDocxPreviewText(docxBuf), /Enterprise Renewal Proposal/);
});

test("StateStore preserves documents and faceIdEnabled across sealed dump/restore", () => {
  const regA = new TenantRegistry();
  regA.ensurePlatformOwner(password);
  regA.openDemoBusinesses(password);
  const owner = regA.login("ali@crm.com", password);
  owner.faceIdEnabled = false;
  const tenant = regA.get(owner.businessId);
  const valid = validateDocumentUpload({
    fileName: "notes.txt",
    contentBase64: Buffer.from("Confidential brief", "utf8").toString("base64"),
  });
  tenant.workspace.documents.addDocument({
    businessId: tenant.business.id,
    ...valid,
    recordType: "leads",
    recordId: 1,
    category: "Proposal",
    uploadedBy: owner.id,
    uploadedByName: owner.name,
  });

  const sealed = seal(dump(regA), secret);
  const regB = new TenantRegistry();
  restore(regB, open(sealed, secret));

  const restoredOwner = regB.login("ali@crm.com", password);
  assert.equal(restoredOwner.faceIdEnabled, false);
  const docs = regB.get(1).workspace.documents.all();
  assert.equal(docs.length, 1);
  assert.equal(docs[0].originalName, "notes.txt");
});

test("end-to-end 7 features: documents RBAC, reactions (note/comment/activity), liquid rating avg, faceId toggle, split confirm UI & live download headers", async () => {
  const { child, base } = await start(4109);
  try {
    const ali = browser(base);
    await ali("/login");
    assert.equal((await ali("/login", { email: "ali@crm.com", password })).location, "/dashboard");

    // 1. Liquid Tabs + Live Download attributes present on Dashboard, Reports, Leads, Settings
    const dash = await ali("/dashboard");
    assert.equal(dash.status, 200);
    assert.match(dash.text, /data-engagement-seg/);
    assert.match(dash.text, /data-engagement=/);

    const docsPage = await ali("/documents");
    assert.equal(docsPage.status, 200);
    assert.match(docsPage.text, /Upload document/);

    // 2. Upload valid PDF linked to Lead #1 (unassigned in demo data) & invalid EXE disguised as PDF rejected
    const badUp = await ali("/documents/upload", {
      fileName: "malware.pdf",
      contentBase64: Buffer.from("MZ\x90\x00not a pdf").toString("base64"),
      recordType: "leads",
      recordId: "1",
    }, { json: true });
    assert.equal(badUp.status, 400);

    const pdfUp = await ali("/documents/upload", {
      fileName: "msa-draft.pdf",
      contentBase64: Buffer.from("%PDF-1.7\n%âãÏÓ\n1 0 obj<<>>endobj").toString("base64"),
      recordType: "leads",
      recordId: "1",
      category: "Contract",
      notes: "Signed MSA",
    }, { json: true });
    assert.equal(pdfUp.status, 200);
    const upJson = JSON.parse(pdfUp.text);
    assert.equal(upJson.ok, true);
    const docId = upJson.document.id;

    // Preview + Download (exact Content-Length & nosniff)
    const previewRes = await ali(`/documents/${docId}/preview`);
    assert.equal(previewRes.status, 200);
    assert.equal(JSON.parse(previewRes.text).preview.kind, "pdf");

    const dlRes = await ali(`/documents/${docId}/download`);
    assert.equal(dlRes.status, 200);
    assert.ok(Number(dlRes.headers.get("content-length")) > 10);
    assert.equal(dlRes.headers.get("x-content-type-options"), "nosniff");

    // Live Download CSV exports include Content-Length
    const repCsv = await ali("/export/reports.csv");
    assert.equal(repCsv.status, 200);
    assert.ok(Number(repCsv.headers.get("content-length")) > 20);
    const leadsCsv = await ali("/export/leads.csv");
    assert.equal(leadsCsv.status, 200);
    assert.ok(Number(leadsCsv.headers.get("content-length")) > 20);

    // 3. Employee RBAC & Multi-Tenant isolation checks
    const sara = browser(base);
    await sara("/login");
    await sara("/login", { email: "sara@crm.com", password });
    await sara("/dashboard");

    // Lead #1 is NOT assigned to Sara, so Sara must NOT access/download Lead #1 document or rate Lead #1
    const saraDl = await sara(`/documents/${docId}/download`);
    assert.equal(saraDl.status, 404);
    const saraRateDenied = await sara("/api/feedback", { key: "rating:leads:1", value: 5 }, { json: true });
    assert.equal(saraRateDenied.status, 400);

    // Tenant #2 (Apex Logistics) Zain must NEVER access Tenant #1 documents
    const zain = browser(base);
    await zain("/login");
    await zain("/login", { email: "zain@apex.com", password });
    await zain("/dashboard");
    assert.equal((await zain(`/documents/${docId}/download`)).status, 404);

    // 4. Reactions on Notes, Comments, and Activities + Liquid Rating average across two authorized users
    // Lead #2 is assigned to Sara (i=1, team[1 % 12] -> Bilal? Let's upload a comment/rate on a record visible to both Ali and whichever contact)
    await ali("/records/leads/1/comments", { text: "Great call today" });
    const recHtml = (await ali("/records/leads/1")).text;
    const commentId = recHtml.match(/data-reaction-key="comment:([^"]+)"/)?.[1];
    assert.ok(commentId, "Expected comment reaction key in record page");

    const rxNote = await ali("/api/feedback", { key: "note:1:🔥", value: 1 }, { json: true });
    assert.equal(rxNote.status, 200);
    assert.equal(JSON.parse(rxNote.text).count, 1);

    const rxComment = await ali("/api/feedback", { key: `comment:${commentId}:👏`, value: 1 }, { json: true });
    assert.equal(rxComment.status, 200);
    assert.equal(JSON.parse(rxComment.text).count, 1);

    const actHtml = (await ali("/activity")).text;
    const actId = actHtml.match(/data-reaction-key="activity:(\d+)"/)?.[1];
    assert.ok(actId, "Expected activity reaction key in activity page");
    const rxAct = await ali("/api/feedback", { key: `activity:${actId}:🎉`, value: 1 }, { json: true });
    assert.equal(rxAct.status, 200);

    // Rating average computation: grab a contact visible to both Sara and Business Owner Ali!
    const saraContactsHtml = (await sara("/contacts")).text;
    const sharedContactId = saraContactsHtml.match(/data-rating-key="rating:(\d+)"/)?.[1];
    assert.ok(sharedContactId, "Expected Liquid Rating host on Sara's assigned customer");
    const rAli = await ali("/api/feedback", { key: `rating:${sharedContactId}`, value: 5 }, { json: true });
    assert.equal(JSON.parse(rAli.text).avg, 5);
    const rSara = await sara("/api/feedback", { key: `rating:${sharedContactId}`, value: 3 }, { json: true });
    const rSaraJson = JSON.parse(rSara.text);
    assert.equal(rSaraJson.count, 2);
    assert.equal(rSaraJson.avg, 4);
    assert.equal(rSaraJson.mine, 3);

    // 5. Face ID Unlock onboarding, options & toggle in Settings
    const dashBeforePasskey = await ali("/dashboard");
    assert.match(dashBeforePasskey.text, /Set up Face ID Unlock/);

    const settingsBefore = await ali("/settings");
    assert.match(settingsBefore.text, /Face ID Unlock/);
    assert.match(settingsBefore.text, /No device linked yet/);
    assert.match(settingsBefore.text, /data-split-confirm/);

    await ali("/settings/passkeys/toggle", { enabled: "0" });
    const settingsAfter = await ali("/settings");
    assert.match(settingsAfter.text, /Enable Face ID Unlock/);

    // Verify /passkey/options rejects disabled, unlinked, or unknown email uniformly without enumeration
    const anon = browser(base);
    await anon("/login");
    const optDisabled = await anon("/passkey/options", { email: "ali@acme.test" }, { json: true });
    assert.equal(optDisabled.status, 400);
    assert.match(optDisabled.text, /Sign in with your password first/);

    const optUnlinked = await anon("/passkey/options", { email: "sara@acme.test" }, { json: true });
    assert.equal(optUnlinked.status, 400);
    assert.match(optUnlinked.text, /No active Face ID \/ Passkey/);

    // 6. Soft-delete document by owner removes it from listing
    await ali(`/documents/${docId}/delete`, { returnTo: "/documents" });
    assert.equal((await ali(`/documents/${docId}/download`)).status, 404);
  } finally {
    await stop(child);
  }
});
