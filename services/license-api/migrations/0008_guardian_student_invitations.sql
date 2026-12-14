-- One-time, expiring guardian-to-student invitations created by an authenticated administrator.
-- Only a SHA-256 digest is persisted; the bearer token is shown once to the administrator.
CREATE TABLE guardian_student_invitations (
  invitation_id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  consumed_by_guardian_account_id TEXT,
  revoked_at TEXT,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id) ON DELETE RESTRICT,
  FOREIGN KEY (consumed_by_guardian_account_id) REFERENCES guardian_accounts(guardian_account_id)
    ON DELETE RESTRICT
);
CREATE INDEX idx_guardian_student_invitations_student
  ON guardian_student_invitations(student_id, expires_at, consumed_at);
INSERT INTO schema_migrations(version, applied_at)
VALUES (8, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
