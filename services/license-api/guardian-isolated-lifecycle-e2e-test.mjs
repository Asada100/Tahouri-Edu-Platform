import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = "https://tahouri-guardian-e2e-isolated-20261205.asadtahouri1986.workers.dev";
const STUDENT_ORIGIN = "https://tahouri-student-e2e-isolated-20261205.asadtahouri1986.workers.dev";
const GUARDIAN_ORIGIN = "https://tahouri-guardian-portal-e2e-20261205.asadtahouri1986.workers.dev";
const runId = process.env.GITHUB_RUN_ID || String(Date.now());
const runAttempt = process.env.GITHUB_RUN_ATTEMPT || "1";
const STUDENT_ID = `e2e-guardian-${runId}-${runAttempt}`;
const ACADEMIC_YEAR = process.env.TAHOURI_E2E_ACADEMIC_YEAR || "1405";
let ACTIVATION_CODE;
const MOBILE = "09120000001"; // Synthetic number; OTP test mode does not send SMS.

async function call(path, { method = "GET", body, origin, token, expectedStatus } = {}) {
  const headers = { Origin: origin };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(API + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store"
  });
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); } catch { throw new Error(path + " returned non-JSON " + response.status + ": " + text.slice(0, 300)); }
  if (expectedStatus !== undefined) assert.equal(response.status, expectedStatus, path + " returned an unexpected status: " + JSON.stringify(data));
  else assert.equal(response.ok, true, path + " failed (" + response.status + "): " + JSON.stringify(data));
  return data;
}

async function provisionFreshStudent() {
  const password = process.env.TAHOURI_E2E_ADMIN_PASSWORD;
  assert.ok(password && password.length >= 16,
    "Set the TAHOURI_E2E_ADMIN_PASSWORD GitHub Actions secret (minimum 16 characters).");
  const origin = new URL(API).origin;
  const loginResponse = await fetch(API + "/api/admin/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ password }),
    cache: "no-store"
  });
  const loginText = await loginResponse.text();
  let loginData;
  try { loginData = JSON.parse(loginText); } catch {
    throw new Error("Admin login returned non-JSON HTTP " + loginResponse.status);
  }
  assert.equal(loginResponse.status, 200,
    "Isolated admin login failed: HTTP " + loginResponse.status + " " + JSON.stringify(loginData));
  const cookies = loginResponse.headers.getSetCookie?.() || [];
  const sessionCookie = cookies.map(value => value.split(";")[0])
    .find(value => value.startsWith("tahouri_admin_session="));
  assert.ok(sessionCookie, "Admin login did not return the expected session cookie.");

  async function adminPost(path, body) {
    const response = await fetch(API + path, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: sessionCookie
      },
      body: JSON.stringify(body),
      cache: "no-store"
    });
    const raw = await response.text();
    let data;
    try { data = JSON.parse(raw); } catch {
      throw new Error(path + " returned non-JSON HTTP " + response.status);
    }
    assert.equal(response.ok, true,
      path + " failed (" + response.status + "): " + JSON.stringify(data));
    return data;
  }

  const student = await adminPost("/api/admin/students", {
    studentId: STUDENT_ID,
    fullName: "Synthetic Guardian E2E Student",
    gradeId: "grade6"
  });
  assert.equal(student.student?.studentId, STUDENT_ID);
  const issued = await adminPost("/api/admin/codes", {
    studentId: STUDENT_ID,
    gradeId: "grade6",
    academicYear: ACADEMIC_YEAR,
    renewalMode: "promotion",
    count: 1
  });
  assert.equal(Array.isArray(issued.codes) && issued.codes.length, 1,
    "Admin API must issue exactly one fresh activation code.");
  ACTIVATION_CODE = issued.codes[0];
  console.log("PASS: isolated admin provisioned a unique synthetic student and one-time activation code.");
}

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

async function signedStudentCall(path, purpose, requestId = "", decision = "", expectedStatus) {
  const challenge = await call("/api/students/guardian-link-requests/challenge", {
    method: "POST", origin: STUDENT_ORIGIN,
    body: { licenseId, deviceId }
  });
  const timestamp = Date.now();
  const payload = { purpose, requestId, decision };
  const message = challenge.nonce + "." + String(timestamp) + "." + canonical(payload);
  const signature = crypto.sign("sha256", Buffer.from(message), {
    key: device.privateKey, dsaEncoding: "ieee-p1363"
  }).toString("base64");
  const body = { licenseId, deviceId, nonce: challenge.nonce, timestamp, signature };
  if (path.endsWith("/resolve")) Object.assign(body, { requestId, decision });
  return call(path, { method: "POST", origin: STUDENT_ORIGIN, body, expectedStatus });
}

await provisionFreshStudent();

const device = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const deviceId = "e2e-device-guardian-20261205";
const installationId = "e2e-install-guardian-20261205";
const publicKeyJwk = device.publicKey.export({ format: "jwk" });

const activation = await call("/api/licenses/activate", {
  method: "POST", origin: STUDENT_ORIGIN,
  body: {
    code: ACTIVATION_CODE, gradeId: "grade6", studentId: STUDENT_ID,
    installationId, deviceKeyId: deviceId, devicePublicKeyJwk: publicKeyJwk
  }
});
assert.ok(activation.entitlement?.claims?.licenseId, "Activation must return a signed entitlement.");
const licenseId = activation.entitlement.claims.licenseId;
console.log("PASS: synthetic student license activated through the public activation endpoint.");

const otp = await call("/api/guardians/otp/request", {
  method: "POST", origin: GUARDIAN_ORIGIN,
  body: { fullName: "Synthetic E2E Guardian", mobile: MOBILE }
});
assert.match(otp.testCode || "", /^[0-9]{6}$/, "Test-only OTP must be returned only in isolated test mode.");
const verified = await call("/api/guardians/otp/verify", {
  method: "POST", origin: GUARDIAN_ORIGIN,
  body: { challengeId: otp.challengeId, code: otp.testCode }
});
assert.ok(verified.authenticated && verified.sessionToken);
const guardianToken = verified.sessionToken;
console.log("PASS: guardian registration, test OTP verification, and authenticated session.");

const requested = await call("/api/guardians/link-requests", {
  method: "POST", origin: GUARDIAN_ORIGIN, token: guardianToken,
  body: { studentId: STUDENT_ID }
});
assert.equal(requested.requestReceived, true);
console.log("PASS: guardian request created.");

// A second, independent device identity must not be able to obtain a challenge
// for the first student's license or inspect/approve that student's request.
const secondDevice = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const secondDeviceId = "e2e-device-guardian-secondary-20261205";
assert.notEqual(secondDeviceId, deviceId);
assert.notDeepEqual(
  secondDevice.publicKey.export({ format: "jwk" }),
  publicKeyJwk,
  "The second device must use an independent public key."
);
await call("/api/students/guardian-link-requests/challenge", {
  method: "POST", origin: STUDENT_ORIGIN,
  body: { licenseId, deviceId: secondDeviceId }, expectedStatus: 403
});
console.log("PASS: independent second device identity is denied a challenge for the first device's license.");

const pending = await signedStudentCall("/api/students/guardian-link-requests/pending", "pending");
assert.equal(pending.requests.length, 1);
const requestId = pending.requests[0].requestId;
console.log("PASS: signed student device sees the pending guardian request.");

const resolved = await signedStudentCall("/api/students/guardian-link-requests/resolve", "resolve", requestId, "approve");
assert.equal(resolved.linked, true);
assert.equal(resolved.decision, "approve");
console.log("PASS: signed student approval created the guardian-student link.");

const students = await call("/api/guardians/students", {
  origin: GUARDIAN_ORIGIN, token: guardianToken
});
assert.ok(students.students.some(student => student.studentId === STUDENT_ID));
console.log("PASS: guardian student list contains the approved student.");

const replay = await signedStudentCall("/api/students/guardian-link-requests/resolve", "resolve", requestId, "approve", 409);
assert.equal(replay.ok, false);
console.log("PASS: replayed approval is rejected.");
