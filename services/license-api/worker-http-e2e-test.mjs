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
      async all() {
        try { return { results: db.prepare(sql).all(...values) }; }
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
  assert.ok(health.schemaVersion >= 17, "Schema must include student identity migration 0017 and later additive migrations.");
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
      if (token === "existing-token") return new Response(JSON.stringify({
        ...googleClaims, sub:"google-subject-existing-002", email:"existing@example.com", name:"دانش‌آموز قدیمی"
      }), { status: 200 });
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
    const authHeaders = { Origin:originHeaders.Origin, "Content-Type":"application/json", Authorization:"Bearer " + second.sessionToken };
    const me = await fetch(base + "/api/identity/me", { headers:authHeaders });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).profile.studentId, first.profile.studentId);
    const recoveryLicenseId = "lic_identity_device_recovery_001";
    const recoveryNow = new Date().toISOString();
    const recoveryUntil = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(`INSERT INTO licenses(license_id, code_hash, product_id, student_id, grade_id, academic_year,
      valid_from, valid_until, installation_binding, status, entitlement_json, created_at, revoked_at)
      VALUES (?, NULL, 'tahouri-edu', ?, 'grade6', '1405', ?, ?, 'bound', 'active', '{}', ?, NULL)`)
      .run(recoveryLicenseId, first.profile.studentId, new Date(Date.now() - 60_000).toISOString(), recoveryUntil, recoveryNow);
    const recoveryKeys = crypto.generateKeyPairSync("rsa", { modulusLength:2048 });
    const recoveryPublicPem = recoveryKeys.publicKey.export({ type:"spki", format:"pem" });
    const recoveryPublicDer = recoveryKeys.publicKey.export({ type:"spki", format:"der" });
    const recoveryFingerprint = crypto.createHash("sha256").update(recoveryPublicDer).digest("hex");
    const recoveryInstallationId = "install_identity_recovery_001";
    db.prepare(`INSERT INTO license_device_slots(license_id, device_type, installation_id, bound_at,
      revoked_at, public_key_pem, key_fingerprint) VALUES (?, 'computer', ?, ?, NULL, ?, ?)`)
      .run(recoveryLicenseId, recoveryInstallationId, recoveryNow, recoveryPublicPem, recoveryFingerprint);
    const recoveryProof = {
      purpose:"tahouri-identity-device-entitlement-recovery-v1",
      studentId:first.profile.studentId, gradeId:"grade6", deviceType:"computer",
      installationId:recoveryInstallationId, keyFingerprint:recoveryFingerprint
    };
    const recoverySignature = crypto.sign("RSA-SHA256", Buffer.from(JSON.stringify(recoveryProof)), recoveryKeys.privateKey).toString("base64");
    const recoveryResponse = await fetch(base + "/api/licenses/identity-device-recovery", {
      method:"POST", headers:authHeaders,
      body:JSON.stringify({ gradeId:"grade6", deviceType:"computer",
        installationId:recoveryInstallationId, keyFingerprint:recoveryFingerprint,
        deviceSignature:recoverySignature })
    });
    assert.equal(recoveryResponse.status, 200);
    const recovered = await recoveryResponse.json();
    assert.equal(recovered.valid, true);
    assert.equal(recovered.entitlement.claims.licenseId, recoveryLicenseId);
    assert.equal(recovered.entitlement.claims.studentId, first.profile.studentId);
    assert.equal(recovered.entitlement.claims.installationBinding, recoveryInstallationId);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM license_device_slots WHERE license_id=? AND revoked_at IS NULL").get(recoveryLicenseId).count, 1);
    const wrongSession = await fetch(base + "/api/licenses/identity-device-recovery", {
      method:"POST", headers:{ Origin:originHeaders.Origin, "Content-Type":"application/json" },
      body:JSON.stringify({ gradeId:"grade6", deviceType:"computer",
        installationId:recoveryInstallationId, keyFingerprint:recoveryFingerprint,
        deviceSignature:recoverySignature })
    });
    assert.equal(wrongSession.status, 401, "Identity-bound recovery must reject missing student sessions.");
    const tamperedSignatureBytes = Buffer.from(recoverySignature, "base64");
    tamperedSignatureBytes[0] ^= 1;
    const tamperedSignature = tamperedSignatureBytes.toString("base64");
    const tamperedProof = await fetch(base + "/api/licenses/identity-device-recovery", {
      method:"POST", headers:authHeaders,
      body:JSON.stringify({ gradeId:"grade6", deviceType:"computer",
        installationId:recoveryInstallationId, keyFingerprint:recoveryFingerprint,
        deviceSignature:tamperedSignature })
    });
    assert.equal(tamperedProof.status, 401, "Identity-bound recovery must reject invalid device signatures.");
    const existingStudentId = "stu_existing_001";
    const existingLicenseId = "lic_existing_001";
    const nowIso = new Date().toISOString();
    const validUntil = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare("INSERT INTO student_accounts(student_id, full_name, grade_id, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)")
      .run(existingStudentId, "دانش‌آموز قدیمی", "grade6", nowIso, nowIso);
    db.prepare(`INSERT INTO licenses(license_id, code_hash, product_id, student_id, grade_id, academic_year,
      valid_from, valid_until, installation_binding, status, entitlement_json, created_at, revoked_at)
      VALUES (?, NULL, 'tahouri-edu', ?, 'grade6', '1405', ?, ?, 'bound', 'active', '{}', ?, NULL)`)
      .run(existingLicenseId, existingStudentId, new Date(Date.now() - 60_000).toISOString(), validUntil, nowIso);
    const deviceKeys = crypto.generateKeyPairSync("rsa", { modulusLength:2048 });
    const devicePublicPem = deviceKeys.publicKey.export({ type:"spki", format:"pem" });
    const devicePublicDer = deviceKeys.publicKey.export({ type:"spki", format:"der" });
    const deviceFingerprint = crypto.createHash("sha256").update(devicePublicDer).digest("hex");
    const installationId = "install_existing_001";
    db.prepare(`INSERT INTO license_device_slots(license_id, device_type, installation_id, bound_at,
      revoked_at, public_key_pem, key_fingerprint) VALUES (?, 'phone', ?, ?, NULL, ?, ?)`)
      .run(existingLicenseId, installationId, nowIso, devicePublicPem, deviceFingerprint);
    const legacyDatasets = { progress:{chapter1:{"activity1":4}}, statistics:{completed:7}, contentLocks:{},
      parityProgression:{}, dailyStreak:{current:3}, notifications:{}, spellingPerformance:{}, questionPerformance:{} };
    db.prepare(`INSERT INTO student_learning_data_snapshots(student_id, license_id, payload_json, revision,
      checksum_sha256, updated_at, updated_by_device_type, updated_by_installation_id)
      VALUES (?, ?, ?, 4, 'legacy-checksum', ?, 'phone', ?)`)
      .run(existingStudentId, existingLicenseId, JSON.stringify(legacyDatasets), nowIso, installationId);
    const linkProof = {
      purpose:"tahouri-student-google-link-v1", licenseId:existingLicenseId, studentId:existingStudentId,
      deviceType:"phone", installationId, keyFingerprint:deviceFingerprint
    };
    const linkSignature = crypto.sign("RSA-SHA256", Buffer.from(JSON.stringify(linkProof)), deviceKeys.privateKey).toString("base64");
    const invalidLink = await fetch(base + "/api/identity/google/link", { method:"POST", headers:originHeaders,
      body:JSON.stringify({ ...linkProof, credential:"existing-token", deviceSignature:Buffer.alloc(256, 1).toString("base64") }) });
    assert.equal(invalidLink.status, 401, "Google linking must reject invalid device ownership proof.");
    const linkResponse = await fetch(base + "/api/identity/google/link", { method:"POST", headers:originHeaders,
      body:JSON.stringify({ ...linkProof, credential:"existing-token", deviceSignature:linkSignature }) });
    assert.equal(linkResponse.status, 200, "A verified Google account must link to the existing licensed profile: " + await linkResponse.clone().text());
    const linked = await linkResponse.json();
    assert.equal(linked.profile.studentId, existingStudentId, "Linking must preserve the existing student ID.");
    assert.equal(linked.linked, true);
    const linkedAuthHeaders = { Origin:originHeaders.Origin, Authorization:"Bearer " + linked.sessionToken };
    const legacyPull = await fetch(base + "/api/identity/learning-data", { headers:linkedAuthHeaders });
    assert.equal(legacyPull.status, 200);
    const legacySnapshot = await legacyPull.json();
    assert.equal(legacySnapshot.revision, 4, "Google identity must see the pre-existing licensed learning snapshot.");
    assert.deepEqual(legacySnapshot.datasets, legacyDatasets);
    const legacyPush = await fetch(base + "/api/identity/learning-data", { method:"PUT",
      headers:{ ...linkedAuthHeaders, "Content-Type":"application/json" },
      body:JSON.stringify({ expectedRevision:4, datasets:legacyDatasets }) });
    assert.equal(legacyPush.status, 200, "Identity sync must continue the legacy snapshot revision.");
    assert.equal((await legacyPush.json()).revision, 5);
    const returningLogin = await fetch(base + "/api/identity/google", { method:"POST", headers:originHeaders,
      body:JSON.stringify({ credential:"existing-token" }) });
    assert.equal(returningLogin.status, 200);
    assert.equal((await returningLogin.json()).profile.studentId, existingStudentId,
      "Returning Google login must restore the same pre-existing student profile.");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM student_auth_identities WHERE student_id = ?")
      .get(existingStudentId).count, 1, "Existing profile must have exactly one Google identity.");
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
