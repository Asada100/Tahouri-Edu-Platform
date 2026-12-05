import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys = ON");
db.exec(`
  CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
  CREATE TABLE student_accounts (
    student_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    grade_id TEXT NOT NULL,
    status TEXT NOT NULL
  );
  CREATE TABLE licenses (
    license_id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL
  );
  INSERT INTO student_accounts VALUES ('student-existing', 'Student Existing', 'grade6', 'active');
  INSERT INTO licenses VALUES ('license-existing', 'student-existing');
`);

const migration = readFileSync(new URL("./migrations/0006_guardian_accounts_and_otp.sql", import.meta.url), "utf8");
db.exec(migration);
const sessionsMigration = readFileSync(new URL("./migrations/0007_guardian_sessions.sql", import.meta.url), "utf8");
db.exec(sessionsMigration);
const invitationMigration = readFileSync(new URL("./migrations/0008_guardian_student_invitations.sql", import.meta.url), "utf8");
db.exec(invitationMigration);
const pendingContactMigration = readFileSync(new URL("./migrations/0009_guardian_pending_contact_unique.sql", import.meta.url), "utf8");
db.exec(pendingContactMigration);

const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name);
for (const name of ["guardian_accounts", "guardian_contacts", "guardian_student_links", "otp_challenges", "guardian_sessions", "guardian_student_invitations"]) {
  assert.ok(tables.includes(name), `Missing table: ${name}`);
}
assert.equal(db.prepare("SELECT version FROM schema_migrations WHERE version=6").get()?.version, 6);
assert.equal(db.prepare("SELECT version FROM schema_migrations WHERE version=7").get()?.version, 7);
assert.equal(db.prepare("SELECT version FROM schema_migrations WHERE version=8").get()?.version, 8);
assert.equal(db.prepare("SELECT version FROM schema_migrations WHERE version=9").get()?.version, 9);
assert.equal(db.prepare("SELECT full_name FROM student_accounts WHERE student_id='student-existing'").get()?.full_name, "Student Existing");
assert.equal(db.prepare("SELECT student_id FROM licenses WHERE license_id='license-existing'").get()?.student_id, "student-existing");

const invitationTokenHash = "sha256-test-token-hash";
db.prepare("INSERT INTO guardian_student_invitations (invitation_id, student_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, 'admin', ?, ?)")
  .run("invitation-one-time", "student-existing", invitationTokenHash, "2026-11-29T00:00:00.000Z", "2026-11-30T00:00:00.000Z");
assert.equal(db.prepare("SELECT token_hash FROM guardian_student_invitations WHERE invitation_id='invitation-one-time'").get()?.token_hash, invitationTokenHash);
assert.throws(() => db.prepare("INSERT INTO guardian_student_invitations (invitation_id, student_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, 'admin', ?, ?)")
  .run("invitation-duplicate-token", "student-existing", invitationTokenHash, "2026-11-29T00:00:00.000Z", "2026-11-30T00:00:00.000Z"), /UNIQUE constraint failed/);


const now = "2026-11-29T00:00:00.000Z";
db.prepare("INSERT INTO guardian_accounts VALUES (?, ?, 'active', ?, ?)").run("guardian-a", "Guardian A", now, now);
db.prepare("INSERT INTO guardian_accounts VALUES (?, ?, 'active', ?, ?)").run("guardian-b", "Guardian B", now, now);
db.prepare("INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'pending', ?, ?)").run("contact-a", "guardian-a", "+989121111111", "09121111111", now, now);
db.prepare("INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'pending', ?, ?)").run("contact-b", "guardian-b", "+989122222222", "09122222222", now, now);
assert.throws(() => db.prepare("INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'pending', ?, ?)").run("contact-duplicate-pending", "guardian-b", "+989121111111", "09121111111", now, now), /UNIQUE constraint failed/);
db.prepare("INSERT INTO guardian_student_links VALUES (?, ?, 'parent', 'active', ?, ?)").run("guardian-a", "student-existing", now, now);
db.prepare("INSERT INTO guardian_student_links VALUES (?, ?, 'parent', 'active', ?, ?)").run("guardian-b", "student-existing", now, now);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM guardian_student_links WHERE student_id='student-existing' AND status='active'").get().n, 2);
db.prepare("UPDATE guardian_contacts SET status = 'verified', verified_at = ? WHERE contact_id = ?").run(now, "contact-a");
assert.throws(() => db.prepare("INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'pending', ?, ?)").run("contact-pending-over-verified", "guardian-b", "+989121111111", "09121111111", now, now), /UNIQUE constraint failed/,
    "A pending contact must not duplicate an already verified contact.");
db.prepare("UPDATE guardian_contacts SET status = 'revoked' WHERE contact_id = ?").run("contact-b");
db.prepare("UPDATE guardian_contacts SET normalized_value = '+989121111111' WHERE contact_id = ?").run("contact-b");
assert.throws(() => db.prepare("UPDATE guardian_contacts SET status = 'verified', verified_at = ? WHERE contact_id = ?").run(now, "contact-b"), /UNIQUE constraint failed/);
db.prepare("INSERT INTO guardian_sessions (session_hash, guardian_account_id, contact_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)").run("session-hash-only", "guardian-a", "contact-a", now, "2026-11-29T08:00:00.000Z");
assert.equal(db.prepare("SELECT guardian_account_id FROM guardian_sessions WHERE session_hash = ?").get("session-hash-only").guardian_account_id, "guardian-a");
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM guardian_sessions WHERE session_hash = ?").get("raw-session-token-must-not-be-stored").n, 0);


assert.throws(() => db.prepare("INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, created_at, updated_at) VALUES (?, ?, 'mobile', ?, ?, 'verified', ?, ?)").run("bad-verified", "guardian-a", "+989122222222", "09122222222", now, now), /CHECK constraint failed/);
assert.throws(() => db.prepare("INSERT INTO otp_challenges (challenge_id, contact_id, purpose, code_hash, created_at, expires_at, failed_attempts) VALUES (?, ?, 'registration', ?, ?, ?, 6)").run("otp-bad", "contact-a", "hash", now, "2026-11-29T00:02:00.000Z"), /CHECK constraint failed/);
assert.throws(() => db.prepare("INSERT INTO guardian_student_links VALUES (?, ?, 'parent', 'active', ?, ?)").run("guardian-a", "student-missing", now, now), /FOREIGN KEY constraint failed/);

db.prepare("INSERT INTO otp_challenges (challenge_id, guardian_account_id, contact_id, purpose, code_hash, created_at, expires_at) VALUES (?, ?, ?, 'registration', ?, ?, ?)").run("otp-valid", "guardian-a", "contact-a", "keyed-hash-only", now, "2026-11-29T00:02:00.000Z");
assert.equal(db.prepare("SELECT code_hash FROM otp_challenges WHERE challenge_id='otp-valid'").get().code_hash, "keyed-hash-only");


const linkMigration = readFileSync(new URL("./migrations/0012_guardian_in_app_link_requests.sql", import.meta.url), "utf8");
db.exec(linkMigration);
for (const name of ["guardian_link_requests", "guardian_link_proof_challenges"]) {
  assert.ok(tables.includes(name) || db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name),
    `Missing in-app link table: ${name}`);
}
assert.equal(db.prepare("SELECT version FROM schema_migrations WHERE version=12").get()?.version, 12);
db.prepare("INSERT INTO guardian_link_requests(request_id,guardian_account_id,student_id,status,created_at,expires_at) VALUES(?,? ,?,'pending',?,?)")
  .run("link-request-one", "guardian-a", "student-existing", now, "2026-11-30T00:00:00.000Z");
assert.throws(() => db.prepare("INSERT INTO guardian_link_requests(request_id,guardian_account_id,student_id,status,created_at,expires_at) VALUES(?,? ,?,'pending',?,?)")
  .run("link-request-two", "guardian-a", "student-existing", now, "2026-11-30T00:00:00.000Z"), /UNIQUE constraint failed/,
  "Only one pending link request per guardian/student pair is allowed.");
assert.throws(() => db.prepare("UPDATE guardian_link_requests SET status='approved' WHERE request_id='link-request-one'").run(),
  /CHECK constraint failed/, "Resolved requests must carry a resolution timestamp.");
db.prepare("UPDATE guardian_link_requests SET status='approved',resolved_at=?,resolved_device_key_id=? WHERE request_id=?")
  .run(now, "device-proof-01", "link-request-one");
db.prepare("INSERT INTO guardian_link_proof_challenges(nonce_hash,license_id,student_id,device_key_id,expires_at,created_at) VALUES(?,?,?,?,?,?)")
  .run("nonce-hash-01", "license-existing", "student-existing", "device-proof-01", "2026-11-30T00:00:00.000Z", now);
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM guardian_link_proof_challenges WHERE nonce_hash=?").get("nonce-hash-01").n, 1);

db.close();
console.log("Guardian schema migration tests: PASS");
