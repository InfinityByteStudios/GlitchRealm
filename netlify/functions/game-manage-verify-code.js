// POST /.netlify/functions/game-manage-verify-code
// Body: { gameId, email, code }
//
// Checks the most recent verification code for (gameId, email). On success,
// issues a short-lived developer session token. Responses for "wrong code"
// and "no such request" are identical generic errors.

import * as crypto from './lib/game-manage-crypto.js';
import * as repo from './lib/game-manage-db.js';
import { modernHandler } from './lib/lambda-compat.mjs';

const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const GENERIC_FAIL = { error: 'Invalid or expired code.' };

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function json(statusCode, body, origin) {
  return { statusCode, headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

const handler = async (event) => {
  const origin = event.headers?.origin || event.headers?.Origin || '';
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: corsHeaders(origin), body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' }, origin);

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON body' }, origin);
  }

  const gameId = String(payload.gameId || '').trim();
  const candidateEmail = String(payload.email || '').trim().toLowerCase();
  const code = String(payload.code || '').trim();
  if (!gameId || !candidateEmail || !/^\d{6}$/.test(code)) {
    return json(400, GENERIC_FAIL, origin);
  }

  try {
    const request = await repo.latestVerificationRequest(gameId, candidateEmail);
    if (!request || request.consumed_at || !request.matched) return json(400, GENERIC_FAIL, origin);
    if (new Date(request.expires_at).getTime() < Date.now()) return json(400, GENERIC_FAIL, origin);
    if (request.attempts >= request.max_attempts) return json(400, GENERIC_FAIL, origin);

    const updated = await repo.incrementVerificationAttempt(request.id);
    const expectedHash = crypto.hashCode(code, request.code_salt);
    const isCorrect = crypto.timingSafeEqual(expectedHash, request.code_hash);

    if (!isCorrect) {
      await repo.logEvent({ gameId, actorType: 'developer', actorLabel: candidateEmail, eventType: 'verification_code_rejected', detail: { attempts: updated.attempts } });
      return json(400, GENERIC_FAIL, origin);
    }

    await repo.consumeVerificationRequest(request.id);

    const token = crypto.randomSessionToken();
    const tokenHash = crypto.hashSessionToken(token);
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    await repo.createSession({ tokenHash, gameId, email: candidateEmail, expiresAt });
    await repo.logEvent({ gameId, actorType: 'developer', actorLabel: candidateEmail, eventType: 'ownership_verified', detail: {} });

    return json(200, { ok: true, sessionToken: token, gameId, expiresAt }, origin);
  } catch (err) {
    console.error('[game-manage-verify-code] failed:', err?.message);
    return json(500, { error: 'Something went wrong. Please try again.' }, origin);
  }
};

export default modernHandler(handler);
