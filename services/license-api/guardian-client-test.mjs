import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const calls = [];
const token = "a".repeat(64);
const responses = [
  { ok: true, status: 202, body: { ok: true, challengeId: "otp_test", expiresInSeconds: 120 } },
  { ok: true, status: 200, body: { ok: true, authenticated: true, sessionToken: token } },
  { ok: true, status: 200, body: { ok: true, authenticated: true, guardian: { fullName: "والد آزمایشی" } } },
  { ok: true, status: 200, body: { ok: true, students: [{ studentId: "stu_1", fullName: "دانش‌آموز آزمایشی", gradeId: "grade6" }] } },
  { ok: true, status: 202, body: { ok: true, requestReceived: true } },
  { ok: true, status: 200, body: { ok: true, accepted: true } },
  { ok: true, status: 200, body: { ok: true } }
];

const sandbox = {
  window: {
    TahouriServiceConfig: {
      enabled: true,
      apiBaseUrl: "https://tahouri-license-api.asadtahouri1986.workers.dev/api"
    }
  },
  AbortController,
  setTimeout,
  clearTimeout,
  fetch: async (url, options) => {
    calls.push({ url, options });
    const item = responses.shift();
    if (!item) throw new Error("Unexpected API request: " + url);
    return { ok: item.ok, status: item.status, json: async () => item.body };
  },
  console: { log() {} }
};
vm.runInNewContext(
  fs.readFileSync("../../engine/core/guardianClient.js", "utf8"),
  sandbox,
  { filename: "guardianClient.js" }
);

const client = sandbox.window.TahouriGuardianClient;
assert.ok(client, "Guardian client must register on window");
await assert.rejects(
  async () => client.requestOtp("والد آزمایشی", "09120000000"),
  /نشانی سرویس والد برای این محیط تنظیم نشده است/,
  "Guardian client must not fall back to the production license API endpoint"
);
assert.equal(calls.length, 0, "No request may be sent without an explicit guardian endpoint");
sandbox.window.TahouriServiceConfig.guardianApiBaseUrl = "https://tahouri-guardian-preview-20261130.asadtahouri1986.workers.dev/api";
const otp = await client.requestOtp("والد آزمایشی", "09120000000");
assert.match(calls[0].url, /^https:\/\/tahouri-guardian-preview-20261130\.asadtahouri1986\.workers\.dev\/api\//);
assert.equal(otp.challengeId, "otp_test");
assert.deepEqual(JSON.parse(calls[0].options.body), {
  fullName: "والد آزمایشی",
  mobile: "09120000000"
});
assert.equal(calls[0].options.credentials, "omit");

await client.verifyOtp("otp_test", "123456");
assert.equal(client.isAuthenticatedInMemory(), true);
assert.equal(calls[1].options.headers.Authorization, undefined);

const session = await client.getSession();
assert.equal(session.guardian.fullName, "والد آزمایشی");
assert.equal(calls[2].options.headers.Authorization, "Bearer " + token);

const students = await client.getStudents();
assert.equal(students[0].studentId, "stu_1");
const link = await client.requestLink("student_02");
assert.equal(link.requestReceived, true);
assert.equal(calls[4].url.endsWith("/guardians/link-requests"), true);
assert.deepEqual(JSON.parse(calls[4].options.body), { studentId: "student_02" });
await client.acceptInvitation("b".repeat(64));
assert.equal(JSON.parse(calls[5].options.body).invitationToken, "b".repeat(64));
await client.logout();
assert.equal(client.isAuthenticatedInMemory(), false);
assert.equal(calls[6].options.headers.Authorization, "Bearer " + token);

for (const call of calls) {
  assert.equal(call.options.credentials, "omit", "Guardian API must not rely on cross-site cookies");
  assert.equal(call.options.cache, "no-store");
}
assert.equal(
  /localStorage|sessionStorage/.test(fs.readFileSync("../../engine/core/guardianClient.js", "utf8")),
  false,
  "Session token must never be persisted in browser storage"
);
console.log("Guardian client API contract and memory-only session tests passed.");
