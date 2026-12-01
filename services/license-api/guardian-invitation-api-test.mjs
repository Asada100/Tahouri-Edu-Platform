import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import crypto from "node:crypto";

const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys = ON");
for (const file of [
  "migrations/0001_initial_schema.sql",
  "migrations/0002_admin_login_attempts.sql",
  "migrations/0003_activation_integrity_indexes.sql",
  "migrations/0004_student_accounts.sql",
  "migrations/0005_student_activation_status.sql",
  "migrations/0006_guardian_accounts_and_otp.sql",
  "migrations/0007_guardian_sessions.sql",
  "migrations/0008_guardian_student_invitations.sql",
  "migrations/0009_guardian_pending_contact_unique.sql"
]) {
  db.exec(readFileSync(new URL("./" + file, import.meta.url), "utf8"));
}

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

async function request(worker, env, path, method, body, cookie = "") {
  const headers = {
    "content-type": "application/json",
    origin: "https://admin.example.test",
    "cf-connecting-ip": "203.0.113.120"
  };
  if (cookie) headers.cookie = cookie;
  return worker.fetch(new Request("https://api.example.test" + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body)
  }), env);
}
async function sha256(value) {
  const digest = await crypto.webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("hex");
}

async function main() {
  const source = readFileSync(new URL("./worker.js", import.meta.url), "utf8");
  const worker = (await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"))).default;
  const env = {
    DB: D1,
    ADMIN_PASSWORD: "guardian-invitation-test-password",
    ADMIN_ORIGIN: "https://admin.example.test",
    APP_ORIGIN: "https://admin.example.test",
    GUARDIAN_OTP_TEST_MODE: "true",
    GUARDIAN_OTP_HMAC_SECRET: "guardian-invitation-test-hmac-secret-at-least-32-bytes"
  };
  const now = new Date().toISOString();
  db.prepare("INSERT INTO student_accounts (student_id, full_name, grade_id, status, activation_status, created_at, updated_at) VALUES (?, ?, ?, 'active', 'inactive', ?, ?)")
    .run("student-invitation-test", "دانش‌آموز آزمون دعوت", "grade6", now, now);

  const unauthorized = await request(worker, env, "/api/admin/guardians/invitations", "POST", {
    studentId: "student-invitation-test"
  });
  assert.equal(unauthorized.status, 401, "Invitation issuance must require an authenticated admin session.");

  const login = await request(worker, env, "/api/admin/login", "POST", { password: env.ADMIN_PASSWORD });
  assert.equal(login.status, 200, "Admin login must succeed in the isolated test environment.");
  const setCookie = login.headers.get("set-cookie") || "";
  const sessionId = setCookie.match(/tahouri_admin_session=([^;]+)/)?.[1];
  assert.ok(sessionId, "Admin login must issue an HttpOnly session cookie.");
  const cookie = "tahouri_admin_session=" + sessionId;

  const emptyList = await request(worker, env, "/api/admin/guardians/invitations", "GET", undefined, cookie);
  assert.equal(emptyList.status, 200);
  assert.deepEqual((await emptyList.json()).invitations, []);

  const created = await request(worker, env, "/api/admin/guardians/invitations", "POST", {
    studentId: "student-invitation-test"
  }, cookie);
  assert.equal(created.status, 201, "Admin invitation issuance must return HTTP 201.");
  const createdBody = await created.json();
  const invitation = createdBody.invitation;
  assert.equal(createdBody.ok, true);
  assert.equal(invitation.studentId, "student-invitation-test");
  assert.equal(invitation.studentName, "دانش‌آموز آزمون دعوت");
  assert.match(invitation.invitationId, /^gsi_/);
  assert.match(invitation.token, /^[a-f0-9]{64}$/, "The issued invitation token must be 32 random bytes encoded as lowercase hex.");
  assert.ok(Date.parse(invitation.expiresAt) > Date.now());
  assert.ok(Math.abs(Date.parse(invitation.expiresAt) - Date.now() - 24 * 60 * 60 * 1000) < 5000,
    "New invitations must expire approximately 24 hours after issuance.");

  const stored = db.prepare("SELECT token_hash, created_by, expires_at FROM guardian_student_invitations WHERE invitation_id = ?")
    .get(invitation.invitationId);
  assert.equal(stored.token_hash, await sha256(invitation.token), "Only the SHA-256 token hash must be stored.");
  assert.equal(stored.created_by, "admin");
  assert.notEqual(stored.token_hash, invitation.token, "The raw invitation token must never be stored.");

  const listed = await request(worker, env, "/api/admin/guardians/invitations", "GET", undefined, cookie);
  assert.equal(listed.status, 200);
  const listedBody = await listed.json();
  assert.equal(listedBody.invitations.length, 1);
  assert.equal(listedBody.invitations[0].invitationId, invitation.invitationId);
  assert.equal(Object.hasOwn(listedBody.invitations[0], "token"), false,
    "The raw token must not be returned by the invitation-list endpoint.");

  const revoked = await request(worker, env, "/api/admin/guardians/invitations/revoke", "POST", {
    invitationId: invitation.invitationId
  }, cookie);
  assert.equal(revoked.status, 200);
  assert.equal((await revoked.json()).revoked, true);
  const revokedRow = db.prepare("SELECT revoked_at FROM guardian_student_invitations WHERE invitation_id = ?")
    .get(invitation.invitationId);
  assert.ok(revokedRow.revoked_at, "The invitation must be marked revoked in D1.");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type = 'guardian.invitation.revoked'").get().n, 1);

  const revokeAgain = await request(worker, env, "/api/admin/guardians/invitations/revoke", "POST", {
    invitationId: invitation.invitationId
  }, cookie);
  assert.equal(revokeAgain.status, 404, "An already revoked invitation must not be revocable again.");

  const missingStudent = await request(worker, env, "/api/admin/guardians/invitations", "POST", {
    studentId: "student-does-not-exist"
  }, cookie);
  assert.equal(missingStudent.status, 404, "An invitation cannot be issued for a missing student.");

  db.prepare("INSERT INTO guardian_accounts (guardian_account_id, full_name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)")
    .run("guardian-invitation-test", "والد آزمون دعوت", now, now);

  for (const [id, state] of [["expired", "expired"], ["consumed", "consumed"]]) {
    const response = await request(worker, env, "/api/admin/guardians/invitations", "POST", {
      studentId: "student-invitation-test"
    }, cookie);
    assert.equal(response.status, 201);
    const body = await response.json();
    if (state === "expired") {
      db.prepare("UPDATE guardian_student_invitations SET expires_at = ? WHERE invitation_id = ?")
        .run(new Date(Date.now() - 1000).toISOString(), body.invitation.invitationId);
    } else {
      db.prepare("UPDATE guardian_student_invitations SET consumed_at = ?, consumed_by_guardian_account_id = ? WHERE invitation_id = ?")
        .run(new Date().toISOString(), "guardian-invitation-test", body.invitation.invitationId);
    }
    const attempt = await request(worker, env, "/api/admin/guardians/invitations/revoke", "POST", {
      invitationId: body.invitation.invitationId
    }, cookie);
    assert.equal(attempt.status, 404, "Expired or consumed invitations must not be revocable.");
  }

  const wrongOrigin = await worker.fetch(new Request("https://api.example.test/api/admin/guardians/invitations", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://attacker.example.test", cookie },
    body: JSON.stringify({ studentId: "student-invitation-test" })
  }), env);
  assert.equal(wrongOrigin.status, 403, "Invitation mutations must reject untrusted origins.");

  db.close();
  console.log("Guardian invitation issuance and revocation API tests: PASS");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
