-- Prevent concurrent guardian registrations from creating duplicate active contacts.
-- A normalized contact may have only one pending OR verified guardian identity.
CREATE UNIQUE INDEX idx_guardian_contacts_active_unique
  ON guardian_contacts(contact_type, normalized_value)
  WHERE status IN ('pending', 'verified');

INSERT INTO schema_migrations(version, applied_at)
VALUES (9, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(version) DO NOTHING;
