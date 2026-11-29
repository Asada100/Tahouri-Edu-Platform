-- Prevent concurrent guardian registrations from creating multiple pending accounts
-- for the same normalized contact. Verified contacts are also covered by the
-- existing verified-only unique index from migration 0007.
CREATE UNIQUE INDEX idx_guardian_contacts_pending_unique
  ON guardian_contacts(contact_type, normalized_value)
  WHERE status = 'pending';

INSERT INTO schema_migrations(version, applied_at)
VALUES (9, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
