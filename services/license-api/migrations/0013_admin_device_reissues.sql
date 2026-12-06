-- Administrator-authorized, one-time device replacement handoff.
-- The short handoff code is stored only as a keyed hash; device proof is recorded separately.
CREATE TABLE admin_device_reissues (
  request_id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL,
  old_license_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','proved','completed','cancelled','expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  device_key_id TEXT,
  device_public_key_jwk TEXT,
  installation_binding TEXT,
  proof_nonce_hash TEXT,
  proof_verified_at TEXT,
  replacement_license_id TEXT,
  completed_at TEXT,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id) ON DELETE RESTRICT,
  FOREIGN KEY (old_license_id) REFERENCES licenses(license_id) ON DELETE RESTRICT,
  FOREIGN KEY (replacement_license_id) REFERENCES licenses(license_id) ON DELETE RESTRICT,
  CHECK (
    (status = 'pending' AND proof_verified_at IS NULL AND completed_at IS NULL) OR
    (status = 'proved' AND proof_verified_at IS NOT NULL AND completed_at IS NULL) OR
    (status = 'completed' AND proof_verified_at IS NOT NULL AND completed_at IS NOT NULL) OR
    (status IN ('cancelled','expired') AND completed_at IS NULL)
  )
);
CREATE INDEX idx_admin_device_reissues_student_status
  ON admin_device_reissues(student_id,status,expires_at);
CREATE INDEX idx_admin_device_reissues_old_license
  ON admin_device_reissues(old_license_id,status);
INSERT INTO schema_migrations(version,applied_at)
VALUES(13,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(version) DO NOTHING;

-- Only one live handoff may exist for a license at a time.
CREATE UNIQUE INDEX idx_admin_device_reissues_one_live_per_license
  ON admin_device_reissues(old_license_id)
  WHERE status IN ('pending','proved');
