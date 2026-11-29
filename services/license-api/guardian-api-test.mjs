import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { webcrypto } from "node:crypto";

globalThis.crypto ||= webcrypto;
const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys = ON");
for (const file of [
  "0001_initial_schema.sql",
  "0002_admin_login_attempts.sql",
  "0003_activation_integrity_indexes.sql",
  "0004_student_accounts.sql",
  "0005_student_activation_status.sql",
  "0006_guardian_accounts_and_otp.sql",
  "0007_guardian_sessions.sql"
]) db.exec(readFileSync(new URL("./migrations/" + file, import.meta.url), "utf8"));

class D1Statement {
  constructor(sql) { this.sql = sql; this.values = []; }
  bind(...values) { this.values = values; return this; }
  async first() { return db.prepare(this.sql).get(...this.values) || null; }
  async all() { return { results: db.prepare(this.sql).all(...this.values) }; }
  async run() {
    const result = db.prepare(this.sql).run(...this.values);
    return { meta: { changes: Number(result.changes || 0) } };
  }
}
const D1 = {
  prepare(sql) { return new D1Statement(sql); },
  async batch(statements) {
    db.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) {
        const result = db.prepare(statement.sql).run(...statement.values);
        results.push({ meta: { changes: Number(result.changes || 0) } });
      }
      db.exec("COMMIT");
      return results;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
};

const delivered = [];
const delivery = {
  async fetch(request) {
    const payload = await request.json();
    delivered.push(payload);
    return new Response(JSON.stringify({ ok: true }), { status: 202 });
  }
};
const source = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
const worker = (await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"))).default;
const env = {
  DB: D1,
  ADMIN_ORIGIN: "https://asada100.github.io",
  APP_ORIGIN: "https://asada100.github.io",
  GUARDIAN_OTP_HMAC_SECRET: "guardian-otp-test-secret-at-least-32-bytes-long",
  GUARDIAN_OTP_DELIVERY: delivery
};
async function call(path, method, body, cookie = "", ip = "203.0.113.51") {
  const headers = {
    origin: env.APP_ORIGIN,
    "content-type": "application/json",
    "cf-connecting-ip": ip
  };
  if (cookie) headers.cookie = cookie;
  return worker.fetch(new Request("https://api.example.test" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
}
function cookieFrom(response) {
  return String(response.headers.get("set-cookie") || "").split(";")[0];
}

async function main() {
  // Registration sends a six-digit OTP through the injected test delivery binding only.
  const registration = await call("/api/guardians/register", "POST", {
    fullName: "سرپرست آزمایشی", contactType: "mobile", contact: "09121112222"
  });
  assert.equal(registration.status, 202);
  const registrationBody = await registration.json();
  assert.equal(registrationBody.accepted, true);
  assert.equal(registrationBody.expiresInSeconds, 120);
  assert.match(registrationBody.challengeId, /^otp_[0-9a-f-]{36}$/i);
  assert.equal(delivered.length, 1);
  assert.match(delivered[0].code, /^\d{6}$/);
  assert.equal(delivered[0].destination, "+989121112222");

  const stored = db.prepare("SELECT code_hash, created_at, expires_at, failed_attempts, max_attempts FROM otp_challenges WHERE challenge_id = ?")
    .get(registrationBody.challengeId);
  assert.ok(stored);
  assert.notEqual(stored.code_hash, delivered[0].code, "Raw OTP must never be stored.");
  assert.equal(Date.parse(stored.expires_at) - Date.parse(stored.created_at), 120000);
  assert.equal(stored.failed_attempts, 0);
  assert.equal(stored.max_attempts, 5);

  const verified = await call("/api/guardians/otp/verify", "POST", {
    challengeId: registrationBody.challengeId, code: delivered[0].code
  });
  assert.equal(verified.status, 200);
  const guardianCookie = cookieFrom(verified);
  assert.match(guardianCookie, /^tahouri_guardian_session=/);
  const session = await call("/api/guardians/session", "GET", undefined, guardianCookie);
  assert.equal(session.status, 200);
  const sessionBody = await session.json();
  assert.equal(sessionBody.guardian.fullName, "سرپرست آزمایشی");
  assert.equal(sessionBody.guardian.contactType, "mobile");
  assert.deepEqual(sessionBody.students, []);

  const rawSession = guardianCookie.split("=")[1];
  const storedSession = db.prepare("SELECT session_hash FROM guardian_sessions WHERE guardian_account_id = ?")
    .get(sessionBody.guardian.guardianAccountId);
  assert.notEqual(storedSession.session_hash, rawSession, "Raw guardian session token must never be stored.");
  assert.equal(db.prepare("SELECT status FROM guardian_contacts WHERE contact_id = ?")
    .get(db.prepare("SELECT contact_id FROM guardian_sessions WHERE session_hash = ?").get(storedSession.session_hash).contact_id).status, "verified");

  const replay = await call("/api/guardians/otp/verify", "POST", {
    challengeId: registrationBody.challengeId, code: delivered[0].code
  });
  assert.equal(replay.status, 400, "A consumed OTP must not be reusable.");

  // Existing verified contacts use the same OTP request/verification path for sign-in.
  const signIn = await call("/api/guardians/otp/request", "POST", {
    contactType: "mobile", contact: "+989121112222"
  });
  assert.equal(signIn.status, 202);
  assert.equal(delivered.length, 2);
  const signInBody = await signIn.json();
  const signInVerify = await call("/api/guardians/otp/verify", "POST", {
    challengeId: signInBody.challengeId, code: delivered[1].code
  });
  assert.equal(signInVerify.status, 200);

  // Unknown contacts return the same public shape and status, without revealing account existence.
  const beforeUnknown = delivered.length;
  const unknown = await call("/api/guardians/otp/request", "POST", {
    contactType: "mobile", contact: "09129998877"
  }, "", "203.0.113.52");
  assert.equal(unknown.status, 202);
  const unknownBody = await unknown.json();
  assert.deepEqual(Object.keys(unknownBody).sort(), Object.keys(signInBody).sort());
  assert.equal(delivered.length, beforeUnknown);

  // Five incorrect attempts exhaust a challenge; even the correct code is then rejected.
  const limitedRegistration = await call("/api/guardians/register", "POST", {
    fullName: "سرپرست دوم", contactType: "mobile", contact: "09123334444"
  }, "", "203.0.113.53");
  const limitedBody = await limitedRegistration.json();
  const limitedCode = delivered[2].code;
  for (let i = 0; i < 5; i++) {
    const wrong = await call("/api/guardians/otp/verify", "POST", {
      challengeId: limitedBody.challengeId, code: "000000"
    }, "", "203.0.113.53");
    assert.equal(wrong.status, 400);
  }
  const exhausted = db.prepare("SELECT failed_attempts FROM otp_challenges WHERE challenge_id = ?")
    .get(limitedBody.challengeId);
  assert.equal(exhausted.failed_attempts, 5);
  const afterLimit = await call("/api/guardians/otp/verify", "POST", {
    challengeId: limitedBody.challengeId, code: limitedCode
  }, "", "203.0.113.53");
  assert.equal(afterLimit.status, 400);

  // Session logout revokes the hashed session.
  const logout = await call("/api/guardians/logout", "POST", {}, guardianCookie);
  assert.equal(logout.status, 200);
  const afterLogout = await call("/api/guardians/session", "GET", undefined, guardianCookie);
  assert.equal(afterLogout.status, 401);

  // No real SMS/email provider is called by the Worker; delivery is an explicit binding.
  const noDelivery = { ...env, GUARDIAN_OTP_DELIVERY: undefined };
  const noDeliveryResponse = await worker.fetch(new Request("https://api.example.test/api/guardians/register", {
    method: "POST",
    headers: { origin: env.APP_ORIGIN, "content-type": "application/json" },
    body: JSON.stringify({ fullName: "بدون درگاه", contactType: "mobile", contact: "09125556666" })
  }), noDelivery);
  assert.equal(noDeliveryResponse.status, 503);

  db.close();
  console.log("Guardian OTP API integration tests: PASS");
}
main().catch(error => {
  console.error("Guardian OTP API integration tests: FAIL", error);
  try { db.close(); } catch {}
  process.exitCode = 1;
});
