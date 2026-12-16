-- In-app guardian linking. Student approval is signed by the existing PR141 RSA device key.
-- key_fingerprint identifies one exact active phone/computer slot.
CREATE TABLE guardian_link_requests (
  request_id TEXT PRIMARY KEY,
  guardian_account_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','approved','rejected','expired')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_key_fingerprint TEXT,
  FOREIGN KEY (guardian_account_id) REFERENCES guardian_accounts(guardian_account_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id)
    ON DELETE RESTRICT,
  CHECK ((status = 'pending' AND resolved_at IS NULL) OR
         (status <> 'pending' AND resolved_at IS NOT NULL))
);

CREATE UNIQUE INDEX idx_guardian_link_requests_one_pending
  ON guardian_link_requests(guardian_account_id, student_id) WHERE status = 'pending';
CREATE INDEX idx_guardian_link_requests_student_pending
  ON guardian_link_requests(student_id, status, expires_at, created_at);

-- Nonces are stored as SHA-256 hashes and bound to the exact RSA device slot.
CREATE TABLE guardian_link_proof_challenges (
  challenge_id TEXT NOT NULL UNIQUE,
  nonce_hash TEXT PRIMARY KEY,
  license_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  device_type TEXT NOT NULL CHECK (device_type IN ('phone','computer')),
  installation_id TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (license_id) REFERENCES licenses(license_id) ON DELETE RESTRICT,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id) ON DELETE RESTRICT
);

CREATE INDEX idx_guardian_link_proof_challenges_slot
  ON guardian_link_proof_challenges(license_id, device_type, installation_id, key_fingerprint, expires_at);
CREATE INDEX idx_guardian_link_proof_challenges_expiry
  ON guardian_link_proof_challenges(expires_at, used_at);

INSERT INTO schema_migrations(version, applied_at)
VALUES (20, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
