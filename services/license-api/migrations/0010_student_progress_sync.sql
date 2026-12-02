-- Bind each remotely activated license to a browser-held P-256 proof-of-possession key.
-- Existing licenses remain valid for learning but cannot sync until reactivated with a device key.
ALTER TABLE licenses ADD COLUMN device_key_id TEXT;
ALTER TABLE licenses ADD COLUMN device_public_key_jwk TEXT;

CREATE TABLE IF NOT EXISTS student_progress_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  license_id TEXT NOT NULL,
  device_key_id TEXT NOT NULL,
  schema_version INTEGER NOT NULL CHECK (schema_version = 1),
  snapshot_date TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id),
  FOREIGN KEY (license_id) REFERENCES licenses(license_id)
);

CREATE INDEX IF NOT EXISTS idx_student_progress_latest
  ON student_progress_snapshots(student_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_student_progress_date
  ON student_progress_snapshots(student_id, snapshot_date DESC);

INSERT INTO schema_migrations(version, applied_at)
VALUES (10, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
