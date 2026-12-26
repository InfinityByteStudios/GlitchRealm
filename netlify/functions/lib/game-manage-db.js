// Neon Postgres access for the "Manage This Game" feature: verification
// codes, rate limits, developer sessions, update requests and their audit
// trail, and ownership claims for games with no developer email on file.

const { neon } = require('@neondatabase/serverless');

let instance;
function db() {
  if (!instance) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error('DATABASE_URL is not configured');
    instance = { sql: neon(connectionString) };
  }
  return instance;
}

// ---- rate limiting -------------------------------------------------------

/** Returns true when the key has already hit `limit` hits within `windowSeconds`. */
async function rateLimitHit(key, limit, windowSeconds) {
  const rows = await db().sql`
    INSERT INTO game_verification_rate_limits (rl_key, window_start, count, last_at)
    VALUES (${key}, NOW(), 1, NOW())
    ON CONFLICT (rl_key) DO UPDATE SET
      count = CASE
        WHEN game_verification_rate_limits.window_start < NOW() - make_interval(secs => ${windowSeconds})
          THEN 1
        ELSE game_verification_rate_limits.count + 1
      END,
      window_start = CASE
        WHEN game_verification_rate_limits.window_start < NOW() - make_interval(secs => ${windowSeconds})
          THEN NOW()
        ELSE game_verification_rate_limits.window_start
      END,
      last_at = NOW()
    RETURNING count
  `;
  return (rows[0]?.count || 0) > limit;
}

// ---- verification requests ------------------------------------------------

async function latestVerificationRequest(gameId, email) {
  const rows = await db().sql`
    SELECT * FROM game_verification_requests
    WHERE game_id = ${gameId} AND email = ${email}
    ORDER BY created_at DESC LIMIT 1
  `;
  return rows[0] || null;
}

async function createVerificationRequest({ gameId, email, codeHash, codeSalt, matched, expiresAt, ip }) {
  const rows = await db().sql`
    INSERT INTO game_verification_requests (game_id, email, code_hash, code_salt, matched, expires_at, ip)
    VALUES (${gameId}, ${email}, ${codeHash}, ${codeSalt}, ${matched}, ${expiresAt}, ${ip || null})
    RETURNING *
  `;
  return rows[0];
}

async function getVerificationRequest(id) {
  const rows = await db().sql`SELECT * FROM game_verification_requests WHERE id = ${id}`;
  return rows[0] || null;
}

async function incrementVerificationAttempt(id) {
  const rows = await db().sql`
    UPDATE game_verification_requests SET attempts = attempts + 1
    WHERE id = ${id}
    RETURNING *
  `;
  return rows[0] || null;
}

async function consumeVerificationRequest(id) {
  await db().sql`UPDATE game_verification_requests SET consumed_at = NOW() WHERE id = ${id}`;
}

// ---- developer sessions -----------------------------------------------------

async function createSession({ tokenHash, gameId, email, expiresAt }) {
  await db().sql`
    INSERT INTO developer_sessions (token_hash, game_id, email, expires_at)
    VALUES (${tokenHash}, ${gameId}, ${email}, ${expiresAt})
  `;
}

async function getActiveSession(tokenHash) {
  const rows = await db().sql`
    SELECT * FROM developer_sessions
    WHERE token_hash = ${tokenHash} AND revoked_at IS NULL AND expires_at > NOW()
  `;
  return rows[0] || null;
}

async function touchSession(tokenHash) {
  await db().sql`UPDATE developer_sessions SET last_seen_at = NOW() WHERE token_hash = ${tokenHash}`;
}

// ---- update requests ---------------------------------------------------------

async function getPendingUpdateRequest(gameId, email) {
  const rows = await db().sql`
    SELECT * FROM game_update_requests
    WHERE game_id = ${gameId} AND developer_email = ${email}
      AND status IN ('pending', 'revisions_requested')
    ORDER BY created_at DESC LIMIT 1
  `;
  return rows[0] || null;
}

async function createUpdateRequest({ gameId, developerEmail, original, proposed }) {
  const rows = await db().sql`
    INSERT INTO game_update_requests (game_id, developer_email, original, proposed)
    VALUES (${gameId}, ${developerEmail}, ${JSON.stringify(original)}::jsonb, ${JSON.stringify(proposed)}::jsonb)
    RETURNING *
  `;
  return rows[0];
}

async function updatePendingRequest(id, { original, proposed }) {
  const rows = await db().sql`
    UPDATE game_update_requests
    SET proposed = ${JSON.stringify(proposed)}::jsonb, original = ${JSON.stringify(original)}::jsonb,
        status = 'pending', updated_at = NOW(), admin_note = NULL
    WHERE id = ${id}
    RETURNING *
  `;
  return rows[0];
}

async function getUpdateRequest(id) {
  const rows = await db().sql`SELECT * FROM game_update_requests WHERE id = ${id}`;
  return rows[0] || null;
}

async function listUpdateRequestsForGame(gameId, email) {
  return db().sql`
    SELECT * FROM game_update_requests
    WHERE game_id = ${gameId} AND developer_email = ${email}
    ORDER BY created_at DESC LIMIT 50
  `;
}

async function listUpdateRequestsForAdmin(status) {
  if (status && status !== 'all') {
    return db().sql`
      SELECT * FROM game_update_requests WHERE status = ${status}
      ORDER BY created_at DESC LIMIT 200
    `;
  }
  return db().sql`SELECT * FROM game_update_requests ORDER BY created_at DESC LIMIT 200`;
}

async function decideUpdateRequest(id, { status, adminNote, decidedBy }) {
  const rows = await db().sql`
    UPDATE game_update_requests
    SET status = ${status}, admin_note = ${adminNote || null}, decided_by = ${decidedBy},
        decided_at = NOW(), updated_at = NOW()
    WHERE id = ${id}
    RETURNING *
  `;
  return rows[0] || null;
}

// ---- audit trail -----------------------------------------------------------

async function logEvent({ requestId, gameId, actorType, actorLabel, eventType, detail }) {
  await db().sql`
    INSERT INTO game_update_events (request_id, game_id, actor_type, actor_label, event_type, detail)
    VALUES (${requestId || null}, ${gameId}, ${actorType}, ${actorLabel || ''}, ${eventType}, ${JSON.stringify(detail || {})}::jsonb)
  `;
}

async function listEventsForRequest(requestId) {
  return db().sql`
    SELECT * FROM game_update_events WHERE request_id = ${requestId} ORDER BY created_at ASC
  `;
}

// ---- ownership claims (legacy games with no developer email) ---------------

async function createOwnershipClaim({ gameId, claimedEmail, note }) {
  const rows = await db().sql`
    INSERT INTO game_ownership_claims (game_id, claimed_email, note)
    VALUES (${gameId}, ${claimedEmail}, ${note || ''})
    RETURNING *
  `;
  return rows[0];
}

async function listOwnershipClaims(status) {
  if (status && status !== 'all') {
    return db().sql`SELECT * FROM game_ownership_claims WHERE status = ${status} ORDER BY created_at DESC LIMIT 200`;
  }
  return db().sql`SELECT * FROM game_ownership_claims ORDER BY created_at DESC LIMIT 200`;
}

async function getOwnershipClaim(id) {
  const rows = await db().sql`SELECT * FROM game_ownership_claims WHERE id = ${id}`;
  return rows[0] || null;
}

async function decideOwnershipClaim(id, { status, decidedBy }) {
  const rows = await db().sql`
    UPDATE game_ownership_claims SET status = ${status}, decided_by = ${decidedBy}, decided_at = NOW()
    WHERE id = ${id}
    RETURNING *
  `;
  return rows[0] || null;
}

module.exports = {
  rateLimitHit,
  latestVerificationRequest,
  createVerificationRequest,
  getVerificationRequest,
  incrementVerificationAttempt,
  consumeVerificationRequest,
  createSession,
  getActiveSession,
  touchSession,
  getPendingUpdateRequest,
  createUpdateRequest,
  updatePendingRequest,
  getUpdateRequest,
  listUpdateRequestsForGame,
  listUpdateRequestsForAdmin,
  decideUpdateRequest,
  logEvent,
  listEventsForRequest,
  createOwnershipClaim,
  listOwnershipClaims,
  getOwnershipClaim,
  decideOwnershipClaim,
};
