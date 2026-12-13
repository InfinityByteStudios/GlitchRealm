-- Passkeys (WebAuthn credentials) registered by admin accounts.
-- credential_id and public_key are base64url strings.
CREATE TABLE admin_passkeys (
  credential_id TEXT PRIMARY KEY,
  uid TEXT NOT NULL,
  public_key TEXT NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0,
  transports TEXT NOT NULL DEFAULT '',
  device_type TEXT NOT NULL DEFAULT 'singleDevice',
  backed_up BOOLEAN NOT NULL DEFAULT FALSE,
  name TEXT NOT NULL DEFAULT 'Passkey',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);

CREATE INDEX admin_passkeys_uid_idx ON admin_passkeys (uid);

-- Short-lived, single-use WebAuthn challenges.
CREATE TABLE admin_passkey_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  kind TEXT NOT NULL,
  uid TEXT,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX admin_passkey_challenges_expires_idx ON admin_passkey_challenges (expires_at);
