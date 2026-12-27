-- The email address of the admin account a passkey belongs to.
-- A passkey session carries no email of its own, so this is what the Change Records
-- allowlist is checked against when the token has none.
ALTER TABLE admin_passkeys ADD COLUMN IF NOT EXISTS email TEXT;
