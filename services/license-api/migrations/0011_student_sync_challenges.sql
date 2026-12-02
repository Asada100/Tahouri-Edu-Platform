-- One-time challenges for device-signed student progress sync.
-- Progress snapshots and device public-key columns already exist in Preview schema v10.
CREATE TABLE IF NOT EXISTS student_sync_challenges (
 nonce_hash TEXT PRIMARY KEY,
 license_id TEXT NOT NULL REFERENCES licenses(license_id),
 device_key_id TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 used_at TEXT,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_student_sync_challenges_license_expiry
 ON student_sync_challenges(license_id,device_key_id,expires_at);
INSERT INTO schema_migrations(version,applied_at)
VALUES(11,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(version) DO NOTHING;
