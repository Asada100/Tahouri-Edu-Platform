"use strict";

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";

const root = dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync(":memory:");
const migrationsDir = join(root, "migrations");
for (const file of readdirSync(migrationsDir).filter(name => /^\d+_.*\.sql$/.test(name)).sort()) {
  db.exec(readFileSync(join(migrationsDir, file), "utf8"));
}

let databaseError = null;
const envDb = {
  prepare(sql) {
    let values = [];
    const statement = {
      sql,
      get values() { return values; },
      bind(...args) { values = args; return statement; },
      async first() {
        try { return db.prepare(sql).get(...values) || null; }
        catch (error) { databaseError = error.message; throw error; }
      },
      async run() {
        try { return { meta: { changes: db.prepare(sql).run(...values).changes } }; }
        catch (error) { databaseError = error.message; throw error; }
      }
    };
    return statement;
  },
  async batch(statements) {
    return statements.map(statement => {
      const result = db.prepare(statement.sql).run(...statement.values);
      return { meta: { changes: result.changes } };
    });
  }
};

const keys = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = keys.privateKey.export({ type: "pkcs8", format: "pem" });
const publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" });
const workerSource = readFileSync(join(root, "worker.js"), "utf8");
const workerUrl = "data:text/javascript;base64," + Buffer.from(workerSource).toString("base64");
const worker = (await import(workerUrl)).default;
const env = {
  DB: envDb,
  LICENSE_PRIVATE_KEY_PEM: privateKeyPem,
  LICENSE_PUBLIC_KEY_PEM: publicKeyPem,
  ADMIN_PASSWORD: "http-e2e-test-only-password",
  ADMIN_ORIGIN: "https://asada100.github.io",
  APP_ORIGIN: "https://asada100.github.io",
  APP_ORIGIN_EXTRA: "https://preview.example.test",
  GOOGLE_CLIENT_ID: "test-google-client.apps.googleusercontent.com"
};

const server = createServer(async (incoming, outgoing) => {
  try {
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (Array.isArray(value)) headers.set(name, value.join(", "));
      else if (value !== undefined) headers.set(name, value);
    }
    const request = new Request("https://worker-http-e2e.local" + incoming.url, {
      method: incoming.method,
      headers,
      body: ["GET", "HEAD"].includes(incoming.method) ? undefined : body
    });
    const response = await worker.fetch(request, env, {});
    outgoing.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    outgoing.writeHead(500, { "content-type": "application/json" });
    outgoing.end(JSON.stringify({ ok: false, error: "test_adapter_error", message: error.message }));
  }
});

let address;
try {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  address = server.address();
  const base = "http://127.0.0.1:" + address.port;

  const healthResponse = await fetch(base + "/api/health");
  const health = await healthResponse.json();
  assert.equal(healthResponse.status, 200, "HTTP health route must return 200: " + JSON.stringify({ health, databaseError }));
  assert.equal(health.ok, true);
  assert.equal(health.database, "connected");
  assert.equal(health.schemaVersion, 17);
  assert.equal(health.capabilities.learningDataSync, true);
  assert.equal(health.capabilities.signedEntitlementExtension, true);
  assert.equal(health.capabilities.studentIdentity, true);

  const nativeFetch = globalThis.fetch;
  const googleClaims = {
    iss: "https://accounts.google.com", aud: env.GOOGLE_CLIENT_ID,
    sub: "google-subject-student-001", email: "student@example.com",
    email_verified: "true", name: "آزمون دانش‌آموز",
    exp: String(Math.floor(Date.now() / 1000) + 3600)
  };
  globalThis.fetch = async (input, init) => {
    const target = String(input);
    if (target.startsWith("https://oauth2.googleapis.com/tokeninfo?id_token=")) {
      const token = decodeURIComponent(target.split("id_token=")[1] || "");
      if (token === "invalid-audience") return new Response(JSON.stringify({ ...googleClaims, aud: "wrong-client" }), { status: 200 });
      if (token === "unverified-email") return new Response(JSON.stringify({ ...googleClaims, email_verified: "false" }), { status: 200 });
      if (token === "expired-token") return new Response(JSON.stringify({ ...googleClaims, exp: "1" }), { status: 200 });
      return new Response(JSON.stringify(googleClaims), { status: 200 });
    }
    return nativeFetch(input, init);
  };
  const originHeaders = { Origin: "https://asada100.github.io", "Content-Type": "application/json" };
  try {
    const previewOptions = await fetch(base + "/api/identity/learning-data", { method:"OPTIONS",
      headers:{ Origin:"https://preview.example.test", "Access-Control-Request-Method":"PUT" } });
    assert.equal(previewOptions.status, 204, "Configured preview origin must pass CORS.");
    const configResponse = await fetch(base + "/api/identity/config", { headers: { Origin: originHeaders.Origin } });
    assert.equal((await configResponse.json()).googleClientId, env.GOOGLE_CLIENT_ID);
    for (const badToken of ["invalid-audience", "unverified-email", "expired-token"]) {
      const rejected = await fetch(base + "/api/identity/google", { method:"POST", headers:originHeaders,
        body:JSON.stringify({ credential:badToken, gradeId:"grade6" }) });
      assert.equal(rejected.status, 401, "Invalid Google token must be rejected: " + badToken);
    }
    const incomplete = await fetch(base + "/api/identity/google", { method:"POST", headers:originHeaders,
      body:JSON.stringify({ credential:"valid-token" }) });
    assert.equal(incomplete.status, 422);
    assert.equal((await incomplete.json()).code, "profile_details_required");
    const firstResponse = await fetch(base + "/api/identity/google", { method:"POST", headers:originHeaders,
      body:JSON.stringify({ credential:"valid-token", fullName:"آزمون دانش‌آموز", gradeId:"grade6" }) });
    assert.equal(firstResponse.status, 200);
    const first = await firstResponse.json();
    assert.ok(first.sessionToken);
    const secondResponse = await fetch(base + "/api/identity/google", { method:"POST", headers:originHeaders,
      body:JSON.stringify({ credential:"valid-token" }) });
    assert.equal(secondResponse.status, 200);
    const second = await secondResponse.json();
    assert.equal(second.profile.studentId, first.profile.studentId);
    assert.notEqual(second.sessionToken, first.sessionToken);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM student_auth_identities").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM student_accounts").get().count, 1);
    const authHeaders = { Origin:originHeaders.Origin, Authorization:"Bearer " + second.sessionToken };
    const me = await fetch(base + "/api/identity/me", { headers:authHeaders });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).profile.studentId, first.profile.studentId);
    const options = await fetch(base + "/api/identity/learning-data", { method:"OPTIONS",
      headers:{ Origin:originHeaders.Origin, "Access-Control-Request-Method":"PUT" } });
    assert.match(options.headers.get("access-control-allow-methods") || "", /PUT/);
    const datasets = { progress:{}, statistics:{}, contentLocks:{}, parityProgression:{},
      dailyStreak:{}, notifications:{}, spellingPerformance:{}, questionPerformance:{} };
    const pushed = await fetch(base + "/api/identity/learning-data", { method:"PUT",
      headers:{ ...authHeaders, "Content-Type":"application/json" },
      body:JSON.stringify({ expectedRevision:0, datasets }) });
    assert.equal(pushed.status, 200, "Learning data must be saved: " + await pushed.clone().text());
    assert.equal((await pushed.json()).revision, 1);
    const pulled = await fetch(base + "/api/identity/learning-data", { headers:authHeaders });
    assert.equal(pulled.status, 200);
    const restored = await pulled.json();
    assert.equal(restored.revision, 1);
    assert.deepEqual(restored.datasets, datasets);
    const logout = await fetch(base + "/api/identity/logout", { method:"POST",
      headers:{ ...authHeaders, "Content-Type":"application/json" }, body:"{}" });
    assert.equal(logout.status, 200);
    assert.equal((await fetch(base + "/api/identity/me", { headers:authHeaders })).status, 401);
  } finally { globalThis.fetch = nativeFetch; }

  const keyResponse = await fetch(base + "/api/public-key");
  assert.equal(keyResponse.status, 200, "HTTP public-key route must return 200.");
  const keyBody = await keyResponse.json();
  assert.equal(String(keyBody.publicKeyPem || "").trim(), publicKeyPem.trim(), "HTTP route must return the configured public key.");

  const adminResponse = await fetch(base + "/admin");
  assert.equal(adminResponse.status, 200, "HTTP admin page route must return 200.");
  assert.match(await adminResponse.text(), /پنل مدیریت طهوری/);

  console.log("Local HTTP Worker E2E (Google identity, session revocation, learning recovery, health, public key, admin page; in-memory SQLite): PASS");
} finally {
  await new Promise(resolve => server.close(resolve));
  db.close();
}
