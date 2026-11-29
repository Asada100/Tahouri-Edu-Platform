-- Guardian identity foundation. This migration does not alter existing student IDs,
-- licenses, device slots, activation codes, or learning-data snapshots.
-- OTP values are never stored; only keyed hashes belong in code_hash.
CREATE TABLE guardian_accounts (
  guardian_account_id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'locked', 'archived')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE guardian_contacts (
  contact_id TEXT PRIMARY KEY,
  guardian_account_id TEXT NOT NULL,
  contact_type TEXT NOT NULL CHECK (contact_type IN ('email', 'mobile')),
  normalized_value TEXT NOT NULL,
  display_value TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'verified', 'revoked')),
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (guardian_account_id) REFERENCES guardian_accounts(guardian_account_id)
    ON DELETE RESTRICT,
  UNIQUE (guardian_account_id, contact_type, normalized_value),
  CHECK ((status = 'verified' AND verified_at IS NOT NULL) OR status <> 'verified')
);

CREATE INDEX idx_guardian_contacts_lookup
  ON guardian_contacts(contact_type, normalized_value, status);
CREATE INDEX idx_guardian_contacts_account
  ON guardian_contacts(guardian_account_id, status);

CREATE TABLE guardian_student_links (
  guardian_account_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  relationship TEXT NOT NULL DEFAULT 'guardian',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'revoked')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (guardian_account_id, student_id),
  FOREIGN KEY (guardian_account_id) REFERENCES guardian_accounts(guardian_account_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (student_id) REFERENCES student_accounts(student_id)
    ON DELETE RESTRICT
);

CREATE INDEX idx_guardian_student_links_student
  ON guardian_student_links(student_id, status);

CREATE TABLE otp_challenges (
  challenge_id TEXT PRIMARY KEY,
  guardian_account_id TEXT,
  contact_id TEXT NOT NULL,
  purpose TEXT NOT NULL
    CHECK (purpose IN ('registration', 'sign_in', 'contact_verification', 'device_transfer')),
  code_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (failed_attempts BETWEEN 0 AND 5),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts = 5),
  request_ip_hash TEXT,
  delivery_provider TEXT,
  delivery_reference TEXT,
  FOREIGN KEY (guardian_account_id) REFERENCES guardian_accounts(guardian_account_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (contact_id) REFERENCES guardian_contacts(contact_id)
    ON DELETE RESTRICT
);

CREATE INDEX idx_otp_challenges_contact_purpose
  ON otp_challenges(contact_id, purpose, created_at);
CREATE INDEX idx_otp_challenges_expiry
  ON otp_challenges(expires_at, consumed_at);

INSERT INTO schema_migrations(version, applied_at)
VALUES (15, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
