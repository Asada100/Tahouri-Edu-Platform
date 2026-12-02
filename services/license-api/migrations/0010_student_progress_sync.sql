-- Student device proof-of-possession and parent-readable progress snapshots.
CREATE TABLE IF NOT EXISTS student_device_keys (
 device_id TEXT PRIMARY KEY,
 license_id TEXT NOT NULL UNIQUE REFERENCES licenses(license_id),
 student_id TEXT NOT NULL REFERENCES student_accounts(student_id),
 installation_binding TEXT NOT NULL,
 public_key_jwk TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
 created_at TEXT NOT NULL,
 last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_student_device_keys_student_status ON student_device_keys(student_id,status);
CREATE TABLE IF NOT EXISTS student_sync_challenges (
 nonce_hash TEXT PRIMARY KEY,
 device_id TEXT NOT NULL REFERENCES student_device_keys(device_id),
 expires_at TEXT NOT NULL,
 used_at TEXT,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_student_sync_challenges_device_expiry ON student_sync_challenges(device_id,expires_at);
CREATE TABLE IF NOT EXISTS student_progress_snapshots (
 student_id TEXT PRIMARY KEY REFERENCES student_accounts(student_id),
 schema_version INTEGER NOT NULL,
 snapshot_json TEXT NOT NULL,
 snapshot_hash TEXT NOT NULL,
 last_synced_at TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS student_progress_sync_events (
 event_id TEXT PRIMARY KEY,
 student_id TEXT NOT NULL REFERENCES student_accounts(student_id),
 device_id TEXT NOT NULL REFERENCES student_device_keys(device_id),
 snapshot_hash TEXT NOT NULL,
 created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_progress_sync_events_student_created ON student_progress_sync_events(student_id,created_at);
INSERT INTO schema_migrations(version,applied_at) VALUES(10,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(version) DO NOTHING;
