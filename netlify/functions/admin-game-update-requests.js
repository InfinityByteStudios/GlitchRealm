// GET  /.netlify/functions/admin-game-update-requests?status=pending
// POST /.netlify/functions/admin-game-update-requests   { id, decision, note }
//
// Admin-only. Lists proposed game edits for review, or applies a decision.
// Mirrors the admin console's existing auth model: a Firebase ID token with
// the `admin` or `developer` custom claim, verified server-side with the
// Admin SDK (never trusting a client-sent UID).

import { FieldValue } from 'firebase-admin/firestore';
import * as gameManageFirebase from './lib/game-manage-firebase.js';
import * as repo from './lib/game-manage-db.js';
import * as email from './lib/game-manage-email.js';
import * as gameManageFields from './lib/game-manage-fields.js';
import { modernHandler } from './lib/lambda-compat.mjs';

const { requireAdmin, loadGame, getDb } = gameManageFirebase;
const { EDITABLE_FIELDS } = gameManageFields;

const DECISIONS = ['approved', 'rejected', 'revisions_requested'];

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
    developerEmail: row.developer_email,
    status: row.status,
    original: row.original,
    proposed: row.proposed,
    adminNote: row.admin_note,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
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
      const rows = await repo.listUpdateRequestsForAdmin(status);
      return json(200, { ok: true, requests: rows.map(toApi) }, origin);
    } catch (err) {
      console.error('[admin-game-update-requests] list failed:', err?.message);
      return json(500, { error: 'Failed to load update requests' }, origin);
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
    const note = String(payload.note || '').trim().slice(0, 2000);
    if (!id || !DECISIONS.includes(decision)) {
      return json(400, { error: `decision must be one of: ${DECISIONS.join(', ')}` }, origin);
    }

    try {
      const existing = await repo.getUpdateRequest(id);
      if (!existing) return json(404, { error: 'Request not found' }, origin);
      if (existing.status !== 'pending' && existing.status !== 'revisions_requested') {
        return json(409, { error: `Request was already ${existing.status}` }, origin);
      }

      const updated = await repo.decideUpdateRequest(id, {
        status: decision,
        adminNote: note,
        decidedBy: admin.email || admin.uid,
      });

      await repo.logEvent({
        requestId: id, gameId: existing.game_id, actorType: 'admin', actorLabel: admin.email || admin.uid,
        eventType: `update_request_${decision}`, detail: { note },
      });

      let gameTitle = existing.proposed?.title || existing.original?.title || 'your game';

      if (decision === 'approved') {
        // Only ever write fields from the whitelist, even though sanitizeUpdate
        // already enforced it at submission time — a second, independent check
        // right before the live doc is touched.
        const patch = {};
        for (const field of EDITABLE_FIELDS) {
          if (Object.prototype.hasOwnProperty.call(existing.proposed, field)) patch[field] = existing.proposed[field];
        }
        patch.updatedAt = FieldValue.serverTimestamp();
        await getDb().collection('game_submissions').doc(existing.game_id).update(patch);
        const game = await loadGame(existing.game_id, { includeUnpublished: true });
        gameTitle = game?.title || gameTitle;
      }

      try {
        await email.sendDecisionEmail({ to: existing.developer_email, gameTitle, decision, note });
      } catch (sendErr) {
        console.error('[admin-game-update-requests] decision email failed:', sendErr?.message);
      }

      return json(200, { ok: true, request: toApi(updated) }, origin);
    } catch (err) {
      console.error('[admin-game-update-requests] decide failed:', err?.message);
      return json(500, { error: 'Failed to apply decision' }, origin);
    }
  }

  return json(405, { error: 'Method not allowed' }, origin);
};

export default modernHandler(handler);
