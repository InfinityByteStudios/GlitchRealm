// POST /.netlify/functions/game-manage-upload-image
// Body: { sessionToken, gameId, dataUrl }
//
// Lets a verified developer upload a new cover or screenshot while editing.
// Requires an active session for the game, same as every other write here.
// Returns a hosted URL only — it does not touch the proposed update itself;
// the editor adds the returned URL to its form and submits it normally.

import * as crypto from './lib/game-manage-crypto.js';
import * as repo from './lib/game-manage-db.js';
import * as gameManageUpload from './lib/game-manage-upload.js';
import { modernHandler } from './lib/lambda-compat.mjs';

const { uploadImageDataUrl } = gameManageUpload;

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
  if (Buffer.byteLength(event.body || '') > 7 * 1024 * 1024) return json(413, { error: 'Image is too large' }, origin);

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON body' }, origin);
  }

  const gameId = String(payload.gameId || '').trim();
  const sessionToken = String(payload.sessionToken || '').trim();
  if (!gameId || !sessionToken || !payload.dataUrl) {
    return json(400, { error: 'gameId, sessionToken and dataUrl are required' }, origin);
  }

  try {
    const session = await repo.getActiveSession(crypto.hashSessionToken(sessionToken));
    if (!session || session.game_id !== gameId) {
      return json(401, { error: 'Your session has expired. Please verify again.' }, origin);
    }
    if (await repo.rateLimitHit(`upload:${session.token_hash}`, 30, 3600)) {
      return json(429, { error: 'Too many uploads. Try again later.' }, origin);
    }

    const result = await uploadImageDataUrl(gameId, payload.dataUrl);
    await repo.touchSession(session.token_hash);
    return json(200, { ok: true, ...result }, origin);
  } catch (err) {
    const status = err.statusCode || 500;
    if (status >= 500) console.error('[game-manage-upload-image] failed:', err?.message);
    return json(status, { error: err.message || 'Upload failed' }, origin);
  }
};

export default modernHandler(handler);
