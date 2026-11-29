-- Guardian authentication sessions and globally unique verified contacts.
-- Existing pending contacts remain untouched; only verified contact identities are unique.
CREATE UNIQUE INDEX idx_guardian_contacts_verified_unique
  ON guardian_contacts(contact_type, normalized_value)
  WHERE status = 'verified';

CREATE TABLE guardian_sessions (
  session_hash TEXT PRIMARY KEY,
  guardian_account_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT,
  revoked_at TEXT,
  FOREIGN KEY (guardian_account_id) REFERENCES guardian_accounts(guardian_account_id)
    ON DELETE RESTRICT,
  FOREIGN KEY (contact_id) REFERENCES guardian_contacts(contact_id)
    ON DELETE RESTRICT
);

CREATE INDEX idx_guardian_sessions_account
  ON guardian_sessions(guardian_account_id, expires_at, revoked_at);

CREATE INDEX idx_guardian_sessions_expiry
  ON guardian_sessions(expires_at, revoked_at);

INSERT INTO schema_migrations(version, applied_at)
VALUES (7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
