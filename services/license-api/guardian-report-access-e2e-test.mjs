import assert from "node:assert/strict";

const API = "https://tahouri-guardian-e2e-isolated-20261205.asadtahouri1986.workers.dev";
const ORIGIN = "https://tahouri-guardian-portal-e2e-20261205.asadtahouri1986.workers.dev";
const MOBILE = "09120000001";
const LINKED_STUDENT = "e2e-guardian-student-20261205-c";
const UNLINKED_STUDENT = "e2e-guardian-student-20261205-b";

async function request(path, { method = "GET", body, token, expectedStatus } = {}) {
  const headers = { Origin: ORIGIN };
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

const otp = await request("/api/guardians/otp/request", {
  method: "POST", body: { fullName: "Synthetic E2E Guardian", mobile: MOBILE }
});
assert.match(otp.testCode || "", /^[0-9]{6}$/);
const verified = await request("/api/guardians/otp/verify", {
  method: "POST", body: { challengeId: otp.challengeId, code: otp.testCode }
});
assert.ok(verified.authenticated && verified.sessionToken);
const token = verified.sessionToken;

const report = await request("/api/guardians/students/" + LINKED_STUDENT + "/report", { token });
assert.equal(report.ok, true);
assert.equal(report.studentId, LINKED_STUDENT);
assert.ok(Array.isArray(report.reports));
console.log("PASS: linked guardian can access the student's report endpoint.");

const denied = await request("/api/guardians/students/" + UNLINKED_STUDENT + "/report", {
  token, expectedStatus: 404
});
assert.equal(denied.ok, false);
console.log("PASS: guardian cannot access an unlinked/archived student's report.");

const list = await request("/api/guardians/students", { token });
assert.ok(list.students.some(student => student.studentId === LINKED_STUDENT));
assert.ok(!list.students.some(student => student.studentId === UNLINKED_STUDENT));
console.log("PASS: guardian student list exposes only the approved active link.");
