"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const migrationDir = path.join(__dirname, "migrations");
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tahouri-schema-chain-"));
const db = new DatabaseSync(path.join(tempDir, "schema.sqlite"));

function tableNames() {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name);
}

function indexNames() {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map(row => row.name);
}

try {
  const files = fs.readdirSync(migrationDir)
    .filter(name => /^\\d{4}_[a-z0-9_]+\\.sql$/i.test(name))
    .sort();

  const versions = files.map(name => Number(name.slice(0, 4)));
  const expected = Array.from({ length: 21 }, (_, index) => index + 1);
  assert.deepEqual(
    versions,
    expected,
    "The clean schema must contain every ordered migration from 0001 through 0021, including PR141 Google identity migration 0017."
  );

  for (const file of files) {
    try {
      db.exec(fs.readFileSync(path.join(migrationDir, file), "utf8"));
    } catch (error) {
      throw new Error("Migration failed: " + file + " — " + error.message);
    }
  }

  const applied = db.prepare("SELECT version FROM schema_migrations ORDER BY version").all()
    .map(row => Number(row.version));
  assert.deepEqual(applied, expected, "Applied schema migration versions must be contiguous from 1 through 21.");

  const tables = new Set(tableNames());
  const requiredTables = [
    "student_auth_identities",
    "student_auth_sessions",
    "student_identity_learning_snapshots",
    "student_progress_snapshots",
    "student_sync_challenges",
    "guardian_accounts",
    "guardian_contacts",
    "guardian_student_links",
    "otp_challenges",
    "guardian_sessions",
    "guardian_link_requests",
    "guardian_link_proof_challenges"
  ];
  for (const name of requiredTables) {
    assert(tables.has(name), "Required table is missing after clean migrations: " + name);
  }

  const indexes = new Set(indexNames());
  for (const name of [
    "idx_guardian_contacts_verified_unique",
    "idx_guardian_contacts_active_unique",
    "idx_guardian_link_requests_one_pending",
    "idx_student_progress_latest",
    "idx_student_sync_challenges_license_expiry"
  ]) {
    assert(indexes.has(name), "Required index is missing after clean migrations: " + name);
  }

  const createdAt = "2026-12-19T00:00:00.000Z";
  db.prepare(
    "INSERT INTO guardian_accounts (guardian_account_id, full_name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)"
  ).run("schema-test-guardian-1", "Schema Test Guardian 1", createdAt, createdAt);
  db.prepare(
    "INSERT INTO guardian_accounts (guardian_account_id, full_name, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)"
  ).run("schema-test-guardian-2", "Schema Test Guardian 2", createdAt, createdAt);

  const insertContact = db.prepare(
    "INSERT INTO guardian_contacts (contact_id, guardian_account_id, contact_type, normalized_value, display_value, status, verified_at, created_at, updated_at) VALUES (?, ?, 'mobile', '+989120000001', '+989120000001', 'pending', NULL, ?, ?)"
  );
  insertContact.run("schema-test-contact-1", "schema-test-guardian-1", createdAt, createdAt);
  assert.throws(
    () => insertContact.run("schema-test-contact-2", "schema-test-guardian-2", createdAt, createdAt),
    /UNIQUE constraint failed/i,
    "Migration 0021 must prevent duplicate active pending contacts across guardian accounts."
  );

  const foreignKeyErrors = db.prepare("PRAGMA foreign_key_check").all();
  assert.deepEqual(foreignKeyErrors, [], "Clean migrated schema must pass foreign_key_check.");

  console.log("PASS: clean migration chain 0001–0021 applied in order, including 0017.");
  console.log("PASS: student identity, progress sync, and Guardian tables and indexes exist.");
  console.log("PASS: migration 0021 blocks duplicate active pending contacts.");
  console.log("PASS: SQLite foreign_key_check is clean.");
} finally {
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
