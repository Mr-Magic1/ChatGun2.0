import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import test from "node:test";

process.env.NODE_ENV = "test";
const serverDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
process.chdir(serverDir);

const auth = await import("../services/authService.js");
const vault = await import("../services/vault.js");
const schedSvc = await import("../services/scheduleService.js");
const { app } = await import("../server.js");

test("Auth scrypt hashing and HS256 JWT verification", async () => {
  const hash = await auth.hashPassword("S3cur3-P@ssphrase!");
  assert.ok(hash.startsWith("scrypt:"));
  assert.equal(await auth.verifyPassword("S3cur3-P@ssphrase!", hash), true);
  assert.equal(await auth.verifyPassword("wrong", hash), false);

  const token = auth.signAccessToken({ userId: "u-test", email: "t@example.com", role: "user" });
  const payload = auth.verifyAccessToken(token);
  assert.equal(payload.sub, "u-test");
  assert.equal(auth.verifyAccessToken(`${token}tampered`), null);
});

test("Vault AES-256-GCM encryption, decryption, and tamper rejection", () => {
  const enc = vault.encryptSecret("mongodb+srv://user:pw@cluster.example.net/db");
  assert.equal(vault.decryptSecret(enc), "mongodb+srv://user:pw@cluster.example.net/db");
  assert.ok(vault.maskSecretValue("mongodb+srv://user:pw@cluster.example.net/db", "mongodb").includes("****@"));
  assert.throws(() => vault.decryptSecret({ ...enc, ciphertext: enc.ciphertext.slice(0, -4) + "AAAA" }));
});

test("Gateway security headers, Memories, Playbooks, and Schedules APIs", async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let memId = null;
  let pbId = null;
  let schedId = null;

  try {
    // Security headers present
    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);
    assert.equal(rootRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(rootRes.headers.get("x-frame-options"), "DENY");
    assert.ok(rootRes.headers.get("content-security-policy")?.includes("default-src 'self'"));

    // Memory CRUD (refuse invalid date, allow valid create + delete)
    const badMem = await fetch(`${base}/api/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Prefer INR currency", expires_at: "not-a-date" }),
    });
    assert.equal(badMem.status, 400);

    const memRes = await fetch(`${base}/api/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Node test memory preference INR", type: "preference", sensitivity: "local_only" }),
    });
    assert.equal(memRes.status, 201);
    memId = (await memRes.json()).memory.memory_id;

    // Playbook CRUD + rendered run
    const pbRes = await fetch(`${base}/api/playbooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Test Playbook",
        prompt_template: "Inspect {{collection_name}} records.",
      }),
    });
    assert.equal(pbRes.status, 201);
    pbId = (await pbRes.json()).playbook.playbook_id;
    const runRes = await fetch(`${base}/api/playbooks/${pbId}/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ variables: { collection_name: "orders" } }),
    });
    assert.equal(runRes.status, 201);
    assert.equal((await runRes.json()).rendered_prompt, "Inspect orders records.");

    // Scheduler validation & atomic lock
    assert.equal(schedSvc.validateCronExpression("0 9 * * 1"), true);
    const sRes = await fetch(`${base}/api/schedules`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Test Schedule",
        kind: "prompt",
        prompt_template: "Daily health brief",
        preset: "daily",
      }),
    });
    assert.equal(sRes.status, 201);
    schedId = (await sRes.json()).schedule.schedule_id;
    assert.ok(await schedSvc.acquireScheduleLock(schedId));
    assert.equal(await schedSvc.acquireScheduleLock(schedId), null);
    assert.equal((await fetch(`${base}/api/schedules/${schedId}/run`, { method: "POST" })).status, 409);
  } finally {
    if (memId) await fetch(`${base}/api/memories/${memId}`, { method: "DELETE" });
    if (pbId) await fetch(`${base}/api/playbooks/${pbId}`, { method: "DELETE" });
    if (schedId) await fetch(`${base}/api/schedules/${schedId}`, { method: "DELETE" });
    server.close();
  }
});

test.after(() => {
  setTimeout(() => process.exit(0), 50);
});
