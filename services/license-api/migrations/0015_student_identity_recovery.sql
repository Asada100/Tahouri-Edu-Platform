-- Stable student identity and profile-scoped learning recovery.
-- Google subjects are verified server-side before rows are created.
CREATE TABLE IF NOT EXISTS student_auth_identities (
  identity_id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('google')),
  provider_subject TEXT NOT NULL,
  verified_email TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id),
  UNIQUE (provider, provider_subject),
  UNIQUE (student_id, provider)
);
CREATE INDEX IF NOT EXISTS idx_student_auth_identity_student
  ON student_auth_identities(student_id);

CREATE TABLE IF NOT EXISTS student_auth_sessions (
  session_hash TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at TEXT,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id)
);
CREATE INDEX IF NOT EXISTS idx_student_auth_sessions_student
  ON student_auth_sessions(student_id, expires_at);

CREATE TABLE IF NOT EXISTS student_identity_learning_snapshots (
  student_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  checksum_sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id)
);

INSERT INTO schema_migrations(version, applied_at)
VALUES (15, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
