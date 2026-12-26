// POST /.netlify/functions/game-manage-session
// Body: { sessionToken, gameId }
//
// Validates a developer session and returns the current game data (prefill
// source for the editor) plus this developer's update-request history.
// Every other game-manage-* write endpoint re-validates the session the
// same way — a session is only ever good for the one game it was issued for.

import * as gameManageFirebase from './lib/game-manage-firebase.js';
import * as crypto from './lib/game-manage-crypto.js';
import * as repo from './lib/game-manage-db.js';
import * as gameManageFields from './lib/game-manage-fields.js';
import { modernHandler } from './lib/lambda-compat.mjs';

const { loadGame } = gameManageFirebase;
const { EDITABLE_FIELDS } = gameManageFields;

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

async function resolveSession(sessionToken, gameId) {
  if (!sessionToken || !gameId) return null;
  const session = await repo.getActiveSession(crypto.hashSessionToken(sessionToken));
  if (!session || session.game_id !== gameId) return null;
  return session;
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
  const sessionToken = String(payload.sessionToken || '').trim();

  try {
    const session = await resolveSession(sessionToken, gameId);
    if (!session) return json(401, { error: 'Your session has expired. Please verify again.' }, origin);

    const game = await loadGame(gameId, { includeUnpublished: true });
    if (!game) return json(404, { error: 'Game not found' }, origin);

    await repo.touchSession(session.token_hash);

    const pending = await repo.getPendingUpdateRequest(gameId, session.email);
    const history = await repo.listUpdateRequestsForGame(gameId, session.email);

    // If there's a request still awaiting review (or sent back for revisions),
    // prefill with what was last proposed rather than the live doc, so the
    // developer keeps editing from where they left off instead of losing it.
    const prefill = { ...game };
    if (pending) Object.assign(prefill, pending.proposed);

    const editable = {};
    for (const field of EDITABLE_FIELDS) editable[field] = prefill[field] ?? null;

    return json(200, {
      ok: true,
      game: { id: game.id, title: game.title, slug: game.slug || null, status: game.status },
      editable,
      pendingRequestId: pending ? pending.id : null,
      requests: history.map((r) => ({
        id: r.id,
        status: r.status,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        decidedAt: r.decided_at,
        adminNote: r.admin_note,
        proposed: r.proposed,
        original: r.original,
      })),
    }, origin);
  } catch (err) {
    console.error('[game-manage-session] failed:', err?.message);
    return json(500, { error: 'Something went wrong. Please try again.' }, origin);
  }
};

export default modernHandler(handler);
