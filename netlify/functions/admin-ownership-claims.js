// GET  /.netlify/functions/admin-ownership-claims?status=pending
// POST /.netlify/functions/admin-ownership-claims   { id, decision }
//
// Admin-only manual review for games with no developerEmail on file: a
// decision of "approved" sets the game's developerEmail to the claimed
// address (the one existing field, never a second one), which lets the
// normal code-based verification flow work for that developer going forward.

import { FieldValue } from 'firebase-admin/firestore';
import * as gameManageFirebase from './lib/game-manage-firebase.js';
import * as repo from './lib/game-manage-db.js';
import { modernHandler } from './lib/lambda-compat.mjs';

const { requireAdmin, getDb } = gameManageFirebase;

const DECISIONS = ['approved', 'rejected'];

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
}

function json(statusCode, body, origin) {
  return { statusCode, headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function toApi(row) {
  return {
    id: row.id,
    gameId: row.game_id,
    claimedEmail: row.claimed_email,
    note: row.note,
    status: row.status,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
  };
}

const handler = async (event) => {
  const origin = event.headers?.origin || event.headers?.Origin || '';
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: corsHeaders(origin), body: '' };

  const admin = await requireAdmin(event);
  if (!admin) return json(403, { error: 'Admin sign-in required' }, origin);

  if (event.httpMethod === 'GET') {
    try {
      const status = event.queryStringParameters?.status || 'pending';
      const rows = await repo.listOwnershipClaims(status);
      return json(200, { ok: true, claims: rows.map(toApi) }, origin);
    } catch (err) {
      console.error('[admin-ownership-claims] list failed:', err?.message);
      return json(500, { error: 'Failed to load ownership claims' }, origin);
    }
  }

  if (event.httpMethod === 'POST') {
    let payload;
    try {
      payload = JSON.parse(event.body || '{}');
    } catch {
      return json(400, { error: 'Invalid JSON body' }, origin);
    }

    const id = String(payload.id || '').trim();
    const decision = String(payload.decision || '').trim();
    if (!id || !DECISIONS.includes(decision)) {
      return json(400, { error: `decision must be one of: ${DECISIONS.join(', ')}` }, origin);
    }

    try {
      const claim = await repo.getOwnershipClaim(id);
      if (!claim) return json(404, { error: 'Claim not found' }, origin);
      if (claim.status !== 'pending') return json(409, { error: `Claim was already ${claim.status}` }, origin);

      const updated = await repo.decideOwnershipClaim(id, { status: decision, decidedBy: admin.email || admin.uid });

      if (decision === 'approved') {
        await getDb().collection('game_submissions').doc(claim.game_id).update({
          developerEmail: claim.claimed_email,
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      await repo.logEvent({
        gameId: claim.game_id, actorType: 'admin', actorLabel: admin.email || admin.uid,
        eventType: `ownership_claim_${decision}`, detail: { claimedEmail: claim.claimed_email },
      });

      return json(200, { ok: true, claim: toApi(updated) }, origin);
    } catch (err) {
      console.error('[admin-ownership-claims] decide failed:', err?.message);
      return json(500, { error: 'Failed to apply decision' }, origin);
    }
  }

  return json(405, { error: 'Method not allowed' }, origin);
};

export default modernHandler(handler);
