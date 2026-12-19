import assert from "node:assert/strict";
import crypto from "node:crypto";

const BASE_URL = "https://tahouri-pr141-legacy-migration-e2e-20261122.asadtahouri1986.workers.dev";
const ORIGIN = "https://asada100.github.io";
const PREVIEW_ORIGIN = "https://implementation-one-phone-one.tahouri-pr141-isolated-preview.pages.dev";
const GOOGLE_CLIENT_ID = "93300166740-m19a3gvbbk3g30ersbj4polq9mlq6fi5.apps.googleusercontent.com";

// This one-time acceptance test intentionally consumes only the dedicated synthetic
// PR141 fixture. It does not touch production Worker or production D1.
const FIXTURE = {
  // Dedicated unused legacy-keyless phone slot in the isolated PR141 D1.
  // The complementary computer slot is already key-bound and must remain unchanged.
  licenseId: "synthetic-live-migration-license-20261219-02",
  studentId: "synthetic-live-migration-student-20261219-02",
  gradeId: "grade6",
  academicYear: "1405",
  deviceType: "phone",
  installationId: "synthetic-live-migration-phone-20261219-02"
};

const password = process.env.TAHOURI_TEST_ADMIN_PASSWORD;
if (!password) {
  console.log("SKIP: TAHOURI_TEST_ADMIN_PASSWORD is not configured; isolated HTTP acceptance was not run.");
  process.exit(0);
}
assert(password.length >= 16,
  "TAHOURI_TEST_ADMIN_PASSWORD must contain at least 16 characters.");

async function request(path, { method = "GET", body, cookie, origin = ORIGIN } = {}) {
  const headers = { Origin: origin };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(BASE_URL + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; }
  catch { data = { raw: text }; }
  return { response, data };
}

async function main() {
  const health = await request("/api/health");
  assert.equal(health.response.status, 200, "Worker health endpoint must return HTTP 200.");
  assert.equal(health.data.ok, true, "Worker health response must report ok:true.");

  assert.equal(health.data.schemaVersion, 17, "Isolated Worker must have the Google identity schema.");
  assert.equal(health.data.capabilities?.studentIdentity, true, "Isolated Worker must report student identity ready.");

  const identityConfig = await request("/api/identity/config", { origin: PREVIEW_ORIGIN });
  assert.equal(identityConfig.response.status, 200, "Google identity config must be available from the Pages preview origin.");
  assert.equal(identityConfig.data.googleClientId, GOOGLE_CLIENT_ID,
    "Isolated Worker must expose the exact public Google Client ID configured for this project.");
  const previewCors = await fetch(BASE_URL + "/api/identity/learning-data", {
    method: "OPTIONS",
    headers: { Origin: PREVIEW_ORIGIN, "Access-Control-Request-Method": "PUT" }
  });
  assert.equal(previewCors.status, 204, "Pages preview origin must pass Worker CORS preflight.");
  assert.equal(previewCors.headers.get("access-control-allow-origin"), PREVIEW_ORIGIN);
  console.log("PASS: live Google Client ID, identity readiness, and isolated Pages preview CORS.");


  const publicKeyResponse = await request("/api/public-key");
  assert.equal(publicKeyResponse.response.status, 200, "Public-key endpoint must return HTTP 200.");
  assert(publicKeyResponse.data.publicKeyPem, "Worker must expose its entitlement public key.");

  const login = await request("/api/admin/login", {
    method: "POST", body: { password }
  });
  assert.equal(login.response.status, 200, "Admin login must succeed.");
  const setCookie = login.response.headers.get("set-cookie") || "";
  const cookieMatch = setCookie.match(/tahouri_admin_session=[^;]+/);
  assert(cookieMatch, "Admin login did not return the session cookie.");
  const cookie = cookieMatch[0];

  const challenge = await request("/api/admin/legacy-device-migration/challenge", {
    method: "POST", cookie,
    body: {
      ...FIXTURE,
      identityVerified: true,
      verificationReason: "Synthetic PR141 acceptance fixture; no real student data.",
      adminPassword: password
    }
  });
  assert.notEqual(challenge.response.status, 409,
    "The dedicated synthetic fixture was already consumed; seed a fresh fixture before rerunning acceptance.");
  assert.equal(challenge.response.status, 201,
    "Admin challenge issuance must succeed: " + JSON.stringify(challenge.data));
  const challengeData = challenge.data;
  for (const key of ["challengeId", "nonce", "licenseId", "studentId", "gradeId",
    "academicYear", "deviceType", "installationId", "expiresAt"]) {
    assert(challengeData[key], "Challenge response is missing " + key + ".");
  }

  const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" });
  const publicKeyDer = pair.publicKey.export({ type: "spki", format: "der" });
  const keyFingerprint = crypto.createHash("sha256").update(publicKeyDer).digest("hex");
  const proof = {
    purpose: "tahouri-legacy-device-migration-v1",
    challengeId: challengeData.challengeId,
    nonce: challengeData.nonce,
    licenseId: challengeData.licenseId,
    studentId: challengeData.studentId,
    gradeId: challengeData.gradeId,
    academicYear: challengeData.academicYear,
    deviceType: challengeData.deviceType,
    installationId: challengeData.installationId,
    keyFingerprint,
    expiresAt: challengeData.expiresAt
  };
  const signature = crypto.sign("RSA-SHA256", Buffer.from(JSON.stringify(proof)), pair.privateKey)
    .toString("base64");
  const claimBody = {
    challengeId: challengeData.challengeId,
    nonce: challengeData.nonce,
    devicePublicKeyPem: publicKeyPem,
    deviceSignature: signature
  };

  const claims = await Promise.all([
    request("/api/licenses/legacy-migration/claim", { method: "POST", body: claimBody }),
    request("/api/licenses/legacy-migration/claim", { method: "POST", body: claimBody })
  ]);
  const statuses = claims.map(item => item.response.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409],
    "Concurrent claim/replay must yield exactly one success and one conflict: " + statuses.join(","));
  const success = claims.find(item => item.response.status === 200);
  assert.equal(success.data.ok, true);
  assert.equal(success.data.status, "migrated");
  const entitlement = success.data.entitlement;
  assert(entitlement?.claims, "Successful migration must return signed entitlement claims.");
  assert.equal(entitlement.claims.licenseId, FIXTURE.licenseId);
  assert.equal(entitlement.claims.studentId, FIXTURE.studentId);
  assert.equal(entitlement.claims.deviceType, "phone");
  assert.equal(entitlement.claims.installationBinding, FIXTURE.installationId);
  assert.equal(entitlement.claims.deviceKeyFingerprint, keyFingerprint);
  assert(entitlement.claims.offlineLeaseExpiresAt, "Signed entitlement must include an offline lease.");
  assert(entitlement.signature, "Signed entitlement must include a signature.");
  assert.equal(entitlement.claims.productId, "tahouri-edu");
  assert.equal(entitlement.claims.gradeScope, FIXTURE.gradeId);
  assert.equal(entitlement.claims.academicYear, FIXTURE.academicYear);
  assert.equal(Number(entitlement.claims.entitlementVersion), 1);
  assert.match(entitlement.claims.deviceSlotId || "", /^[a-f0-9]{64}$/);
  assert(Number(entitlement.claims.revocationEpoch) > 0,
    "Signed entitlement must carry a positive revocation epoch.");

  const workerPublicKey = crypto.createPublicKey(publicKeyResponse.data.publicKeyPem);
  const signatureValid = crypto.verify(
    "RSA-SHA256",
    Buffer.from(JSON.stringify(entitlement.claims)),
    workerPublicKey,
    Buffer.from(entitlement.signature, "base64")
  );
  assert.equal(signatureValid, true,
    "Worker entitlement signature must verify against the public key fetched from the same deployed Worker.");
  console.log("PASS: RSA-SHA256 entitlement signature verified against the deployed Worker public key.");

  const replay = await request("/api/licenses/legacy-migration/claim", {
    method: "POST", body: claimBody
  });
  assert.equal(replay.response.status, 409, "Consumed migration challenge must be rejected on replay.");

  console.log("PASS: dedicated Worker HTTP health and public-key endpoints");
  console.log("PASS: authenticated admin challenge issuance with explicit synthetic identity-verification attestation");
  console.log("PASS: RSA proof-of-possession and signed offline entitlement");
  console.log("PASS: exactly one concurrent claim succeeded; replay rejected");
  console.log("RESULT: live HTTP migration flow passed.");
  console.log("NEXT: independently inspect the isolated D1 rows to confirm phone key binding and unchanged computer slot.");
}

main().catch(error => {
  console.error("FAIL:", error?.stack || error);
  process.exitCode = 1;
});
