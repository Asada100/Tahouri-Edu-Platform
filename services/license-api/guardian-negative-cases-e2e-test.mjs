import assert from "node:assert/strict";
import crypto from "node:crypto";

const API = "https://tahouri-guardian-e2e-isolated-20261205.asadtahouri1986.workers.dev";
const STUDENT_ORIGIN = "https://tahouri-student-e2e-isolated-20261205.asadtahouri1986.workers.dev";
const GUARDIAN_ORIGIN = "https://tahouri-guardian-portal-e2e-20261205.asadtahouri1986.workers.dev";
const STUDENT_ID = "e2e-guardian-student-20261205-d";
const OTHER_STUDENT_ID = "e2e-guardian-student-20261205-e";
const ACTIVATION_CODE = "THR-GRADE6-1405-E2ED20261205C9F2A6B8";
const MOBILE = "09120000002";

async function call(path, { method = "GET", body, origin, token, expectedStatus } = {}) {
  const headers = { Origin: origin };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = "Bearer " + token;
  const response = await fetch(API + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store"
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : {};
  if (expectedStatus !== undefined) assert.equal(response.status, expectedStatus, path + ": " + text);
  else assert.equal(response.ok, true, path + ": " + text);
  return data;
}

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
}

const device = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const deviceId = "e2e-device-negative-20261205";
const activation = await call("/api/licenses/activate", {
  method: "POST", origin: STUDENT_ORIGIN,
  body: {
    code: ACTIVATION_CODE, gradeId: "grade6", studentId: STUDENT_ID,
    installationId: "e2e-install-negative-20261205", deviceKeyId: deviceId,
    devicePublicKeyJwk: device.publicKey.export({ format: "jwk" })
  }
});
const licenseId = activation.entitlement?.claims?.licenseId;
assert.ok(licenseId);
console.log("PASS: second synthetic student license activated.");

const otp = await call("/api/guardians/otp/request", {
  method: "POST", origin: GUARDIAN_ORIGIN,
  body: { fullName: "Synthetic Negative Test Guardian", mobile: MOBILE }
});
assert.match(otp.testCode || "", /^[0-9]{6}$/);
const verified = await call("/api/guardians/otp/verify", {
  method: "POST", origin: GUARDIAN_ORIGIN,
  body: { challengeId: otp.challengeId, code: otp.testCode }
});
assert.ok(verified.sessionToken);
const token = verified.sessionToken;
console.log("PASS: isolated guardian authenticated with test OTP.");

await call("/api/guardians/link-requests", {
  method: "POST", origin: GUARDIAN_ORIGIN, token,
  body: { studentId: OTHER_STUDENT_ID }
});
const requestForStudent = await call("/api/guardians/link-requests", {
  method: "POST", origin: GUARDIAN_ORIGIN, token,
  body: { studentId: STUDENT_ID }
});
assert.equal(requestForStudent.requestReceived, true);

async function signedPendingOrResolve(path, purpose, requestId = "", decision = "") {
  const challenge = await call("/api/students/guardian-link-requests/challenge", {
    method: "POST", origin: STUDENT_ORIGIN,
    body: { licenseId, deviceId }
  });
  const timestamp = Date.now();
  const message = challenge.nonce + "." + String(timestamp) + "." +
    canonical({ purpose, requestId, decision });
  const signature = crypto.sign("sha256", Buffer.from(message), {
    key: device.privateKey, dsaEncoding: "ieee-p1363"
  }).toString("base64");
  const body = { licenseId, deviceId, nonce: challenge.nonce, timestamp, signature };
  if (path.endsWith("/resolve")) Object.assign(body, { requestId, decision });
  return call(path, { method: "POST", origin: STUDENT_ORIGIN, body });
}

const pending = await signedPendingOrResolve("/api/students/guardian-link-requests/pending", "pending");
assert.equal(pending.requests.length, 1);
assert.equal(pending.requests[0].studentId, undefined);
const requestId = pending.requests[0].requestId;
console.log("PASS: student D sees its own request only, not the other student's request.");

const rejected = await signedPendingOrResolve("/api/students/guardian-link-requests/resolve", "resolve", requestId, "reject");
assert.equal(rejected.decision, "reject");
assert.equal(rejected.linked, false);
console.log("PASS: student rejection is persisted without creating a link.");

const students = await call("/api/guardians/students", { origin: GUARDIAN_ORIGIN, token });
assert.ok(!students.students.some(student => student.studentId === STUDENT_ID));
assert.ok(!students.students.some(student => student.studentId === OTHER_STUDENT_ID));
console.log("PASS: rejected and cross-student requests do not create guardian links.");
