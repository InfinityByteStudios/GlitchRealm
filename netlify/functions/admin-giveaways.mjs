import { getAuth } from 'firebase-admin/auth';
import { FieldValue } from 'firebase-admin/firestore';
import firebase from './lib/game-manage-firebase.js';
import { getGiveawayDb } from './lib/giveaway-firestore.mjs';
import { DEFAULT_CLAIM_PAGE, inviteGiveawayWinner, validateClaimPage } from './lib/giveaway-claims.mjs';
import { renderGiveawayInvitation } from './lib/giveaway-email.mjs';
import { EntryError } from './lib/giveaway-entry.mjs';
import { readPayload } from './giveaway-entry.mjs';
import { validSlug } from '../../js/giveaway-model.mjs';

const ADMIN_ORIGINS = new Set(['https://glitchrealm.ca', 'https://admin.glitchrealm.ca']);
const serialize = (value) => {
  if (value?.toDate) return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(serialize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serialize(item)]));
  return value;
};

const ENTRY_ID = /^[a-f0-9]{64}$/;

function invitationCopy(value) {
  const copy = {};
  for (const [key, limit] of [['subject', 120], ['heading', 120], ['message', 2000]]) {
    const field = value?.[key];
    if (field === undefined || field === '') continue;
    const controls = key === 'message' ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
    if (typeof field !== 'string' || field.length > limit || controls.test(field)) {
      throw new EntryError(400, 'Email copy is invalid. Check the subject, heading and message limits.');
    }
    if (field.trim()) copy[key] = field.trim();
  }
  return copy;
}

export function createAdminGiveawaysHandler({ getDb, authorize, clock = Date.now, sendEmail, report = () => {},
  vaultKey = process.env.GLITCHREALM_GIVEAWAY_VAULT_KEY }) {
  return async (request) => {
    const origin = request.headers.get('origin');
    const allowed = ADMIN_ORIGINS.has(origin) || origin === new URL(request.url).origin;
    const headers = { 'Cache-Control': 'no-store', Vary: 'Origin',
      ...(allowed && origin ? { 'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' } : {}) };
    const json = (data, status = 200) => Response.json(serialize(data), { status, headers });
    if (request.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers });
    if (!['GET', 'POST'].includes(request.method)) return json({ error: 'Method not allowed.' }, 405);
    if (origin && !allowed) return json({ error: 'Admin Portal origin required.' }, 403);
    const actor = await authorize({ headers: Object.fromEntries(request.headers) });
    if (!actor) return json({ error: 'Admin sign-in required.' }, 403);
    try {
      const db = getDb();
      if (request.method === 'POST' && request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
        throw new EntryError(415, 'Send JSON details.');
      }
      const input = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await readPayload(request, 16_384);
      if (!validSlug(input.slug)) throw new EntryError(400, 'Enter a giveaway slug.');
      const parent = db.doc(`giveaway_private/${input.slug}`);
      const publication = await db.doc(`giveaways/${input.slug}`).get();
      if (!publication.exists) throw new EntryError(404, 'Giveaway not found.');
      if (request.method === 'GET') {
        if (input.after && !ENTRY_ID.test(input.after)) throw new EntryError(400, 'Invalid entry cursor.');
        if (input.entryId !== undefined && !ENTRY_ID.test(input.entryId)) throw new EntryError(400, 'Invalid winner.');
        let query = parent.collection('giveaway_entries').orderBy('__name__').limit(51);
        if (input.after) query = query.startAfter(input.after);
        const entries = parent.collection('giveaway_entries');
        const entryRows = input.entryId ? entries.doc(input.entryId).get().then(doc => doc.exists ? [doc] : []) : query.get().then(snapshot => snapshot.docs);
        const [settings, totals, rows, emails] = await Promise.all([
          parent.get(), parent.collection('operations').doc('totals').get(), entryRows,
          db.collection('giveaway_email_records').where('slug', '==', input.slug).orderBy('__name__').limit(100).get(),
        ]);
        return json({ giveaway: { title: publication.data().title, status: publication.data().status },
          claimPage: settings.data()?.claimPage || DEFAULT_CLAIM_PAGE, totals: totals.data() || {},
          entries: rows.slice(0, 50).map((doc) => ({ ...doc.data(), id: doc.id })),
          next: rows.length > 50 ? rows[49].id : null,
          emails: emails.docs.map((doc) => ({ id: doc.id, ...doc.data() })), emailLimit: 100 });
      }
      if (input.action === 'save-claim-page') {
        const claimPage = validateClaimPage(input.claimPage);
        await parent.set({ claimPage, claimPageUpdatedAt: new Date(clock()), claimPageUpdatedBy: actor.uid }, { merge: true });
        return json({ saved: true });
      }
      if (input.action === 'preview-invitation') {
        const deadline = Date.parse(input.expiresAt);
        const now = clock();
        if (!Number.isFinite(deadline) || deadline <= now || deadline > now + 30 * 86_400_000) {
          throw new EntryError(400, 'Choose a claim deadline within the next 30 days.');
        }
        const { title, prizeName } = publication.data();
        const preview = renderGiveawayInvitation({ title, prize: prizeName, expiresAt: { toMillis: () => deadline },
          invitation: invitationCopy(input.invitation) }, { preview: true });
        return json({ ...preview, reviewedGiveaway: { title, prize: prizeName } });
      }
      if (input.action === 'invite' || input.action === 'invite-with-template') {
        const customized = input.action === 'invite-with-template';
        const invitation = customized ? invitationCopy(input.invitation) : undefined;
        const reviewedGiveaway = customized ? input.reviewedGiveaway : undefined;
        if (customized && (typeof reviewedGiveaway?.title !== 'string' || typeof reviewedGiveaway?.prize !== 'string')) {
          throw new EntryError(400, 'Preview the winner email again before sending.');
        }
        return json(await inviteGiveawayWinner({ db, slug: input.slug, entryId: input.entryId,
          expiresAt: input.expiresAt, invitation, secret: input.secret, reviewedGiveaway, actor: actor.uid,
          clock, sendEmail, report, vaultKey }));
      }
      if (!['revoke', 'mark-delivered'].includes(input.action) || !/^[a-f0-9]{64}$/.test(input.entryId || '')) {
        throw new EntryError(400, 'Invalid admin action.');
      }
      await db.runTransaction(async (tx) => {
        const entryRef = parent.collection('giveaway_entries').doc(input.entryId);
        const [entrant, settings] = await tx.getAll(entryRef, parent);
        const entry = entrant.data();
        if (!entry?.claimId) throw new EntryError(404, 'Winner invitation not found.');
        const claimRef = db.collection('giveaway_claims').doc(entry.claimId);
        const claim = (await tx.get(claimRef)).data();
        const assignmentRef = parent.collection('winner_prizes').doc(input.entryId);
        const assignment = claim.reward ? (await tx.get(assignmentRef)).data() : null;
        if (input.action === 'revoke') {
          if (claim.status !== 'invited') throw new EntryError(409, 'Only unclaimed invitations can be revoked.');
          tx.update(claimRef, { status: 'revoked', revokedAt: new Date(clock()), revokedBy: actor.uid });
          tx.update(entryRef, { claimId: FieldValue.delete(), claimStatus: 'revoked', claimExpiresAt: FieldValue.delete() });
          tx.update(parent, { selectedWinnerCount: Math.max(0, (settings.data()?.selectedWinnerCount || 0) - 1) });
          if (assignment?.claimId === entry.claimId) tx.update(assignmentRef, {
            status: 'reserved_not_sent', claimId: FieldValue.delete(), invitedAt: FieldValue.delete(),
          });
          tx.delete(db.collection('giveaway_confirmation_outbox').doc(`invite_${entry.claimId}`));
          tx.set(db.collection('giveaway_email_records').doc(`invite_${entry.claimId}`), {
            invitationRevokedAt: new Date(clock()),
          }, { merge: true });
        } else {
          if (claim.status !== 'claimed' || claim.deliveryMode !== 'manual') throw new EntryError(409, 'Only claimed manual prizes can be marked delivered.');
          if (entry.deliveredAt) return;
          tx.update(entryRef, { deliveryStatus: 'manual_delivered', deliveredAt: new Date(clock()), deliveredBy: actor.uid });
          tx.update(claimRef, { deliveredAt: new Date(clock()), deliveredBy: actor.uid });
        }
      });
      return json({ saved: true });
    } catch (error) {
      if (error instanceof EntryError) return json({ error: error.message }, error.status);
      report('admin-giveaways');
      return json({ error: 'Unable to complete this giveaway action.' }, 503);
    }
  };
}

export default createAdminGiveawaysHandler({ getDb: getGiveawayDb, authorize: (event) => firebase.requireAdmin(event, getAuth),
  report: (stage) => console.error('[giveaways]', stage) });
