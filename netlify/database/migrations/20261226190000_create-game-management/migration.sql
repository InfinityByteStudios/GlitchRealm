-- Backs the "Manage This Game" developer flow: email-based ownership
-- verification, temporary editing sessions, and admin-reviewed update
-- requests. The games themselves stay in Firestore (game_submissions);
-- these tables only hold this feature's own state.

-- One row per 6-digit code sent to a developer trying to verify ownership
-- of a specific game. code_hash is an HMAC (keyed by GAME_MANAGE_CODE_SECRET)
-- of code_salt + the code, never the plaintext code.
CREATE TABLE game_verification_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id TEXT NOT NULL,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  code_salt TEXT NOT NULL,
  matched BOOLEAN NOT NULL DEFAULT FALSE,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);
CREATE INDEX game_verification_requests_lookup_idx ON game_verification_requests (game_id, email, created_at DESC);
CREATE INDEX game_verification_requests_expires_idx ON game_verification_requests (expires_at);

-- Coarse counters for resend cooldowns / hourly caps, keyed by an arbitrary
-- caller-chosen string (e.g. "email:<gameId>:<email>" or "ip:<ip>").
CREATE TABLE game_verification_rate_limits (
  rl_key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL,
  count INT NOT NULL DEFAULT 0,
  last_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Temporary access granted after a developer verifies ownership of a game.
-- token_hash is an HMAC of the opaque bearer token handed to the browser;
-- the raw token is never stored.
CREATE TABLE developer_sessions (
  token_hash TEXT PRIMARY KEY,
  game_id TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ
);
CREATE INDEX developer_sessions_game_idx ON developer_sessions (game_id);
CREATE INDEX developer_sessions_expires_idx ON developer_sessions (expires_at);

-- Proposed edits to a game, pending admin review. The live Firestore doc is
-- only touched when a request is approved.
CREATE TABLE game_update_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id TEXT NOT NULL,
  developer_email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected | revisions_requested
  original JSONB NOT NULL,
  proposed JSONB NOT NULL,
  admin_note TEXT,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX game_update_requests_game_idx ON game_update_requests (game_id, created_at DESC);
CREATE INDEX game_update_requests_status_idx ON game_update_requests (status, created_at DESC);

-- Append-only audit trail of everything that happens around ownership
-- verification and update requests (developer actions, admin decisions,
-- and system events).
CREATE TABLE game_update_events (
  id BIGSERIAL PRIMARY KEY,
  request_id UUID REFERENCES game_update_requests(id),
  game_id TEXT NOT NULL,
  actor_type TEXT NOT NULL, -- developer | admin | system
  actor_label TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX game_update_events_request_idx ON game_update_events (request_id);
CREATE INDEX game_update_events_game_idx ON game_update_events (game_id, created_at DESC);

-- Manual-review ownership claims for games that predate the developer email
-- field (nothing to match the claimed email against automatically).
CREATE TABLE game_ownership_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id TEXT NOT NULL,
  claimed_email TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX game_ownership_claims_game_idx ON game_ownership_claims (game_id, status);
