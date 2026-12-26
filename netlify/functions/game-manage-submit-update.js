// POST /.netlify/functions/game-manage-submit-update
// Body: { sessionToken, gameId, changes }
//
// Validates a developer session, sanitizes `changes` against the editable
// field whitelist, diffs against the live game doc, and files (or revises)
// a pending game_update_requests row. Nothing here touches Firestore —
// the published game is untouched until an admin approves the request.

import * as gameManageFirebase from './lib/game-manage-firebase.js';
import * as crypto from './lib/game-manage-crypto.js';
import * as repo from './lib/game-manage-db.js';
import * as gameManageFields from './lib/game-manage-fields.js';
import { modernHandler } from './lib/lambda-compat.mjs';

const { loadGame } = gameManageFirebase;
const { sanitizeUpdate, diffFields } = gameManageFields;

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
  if (Buffer.byteLength(event.body || '') > 6 * 1024 * 1024) return json(413, { error: 'Request is too large' }, origin);

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON body' }, origin);
  }

  const gameId = String(payload.gameId || '').trim();
  const sessionToken = String(payload.sessionToken || '').trim();
  if (!gameId || !sessionToken || !payload.changes || typeof payload.changes !== 'object') {
    return json(400, { error: 'gameId, sessionToken and changes are required' }, origin);
  }

  try {
    const session = await repo.getActiveSession(crypto.hashSessionToken(sessionToken));
    if (!session || session.game_id !== gameId) {
      return json(401, { error: 'Your session has expired. Please verify again.' }, origin);
    }

    if (await repo.rateLimitHit(`submit:${session.token_hash}`, 20, 3600)) {
      return json(429, { error: 'Too many updates submitted. Try again later.' }, origin);
    }

    const game = await loadGame(gameId, { includeUnpublished: true });
    if (!game) return json(404, { error: 'Game not found' }, origin);

    const { errors, clean } = sanitizeUpdate(payload.changes);
    if (errors.length) return json(400, { error: 'Validation failed', details: errors }, origin);

    const diff = diffFields(game, clean);
    if (Object.keys(diff).length === 0) {
      return json(400, { error: 'No changes to submit' }, origin);
    }

    const existing = await repo.getPendingUpdateRequest(gameId, session.email);
    let request;
    if (existing) {
      request = await repo.updatePendingRequest(existing.id, { original: game, proposed: clean });
      await repo.logEvent({
        requestId: request.id, gameId, actorType: 'developer', actorLabel: session.email,
        eventType: 'update_request_revised', detail: { diff },
      });
    } else {
      request = await repo.createUpdateRequest({ gameId, developerEmail: session.email, original: game, proposed: clean });
      await repo.logEvent({
        requestId: request.id, gameId, actorType: 'developer', actorLabel: session.email,
        eventType: 'update_request_submitted', detail: { diff },
      });
    }

    await repo.touchSession(session.token_hash);

    return json(200, { ok: true, requestId: request.id, status: request.status, changedFields: Object.keys(diff) }, origin);
  } catch (err) {
    console.error('[game-manage-submit-update] failed:', err?.message);
    return json(500, { error: 'Something went wrong. Please try again.' }, origin);
  }
};

export default modernHandler(handler);
