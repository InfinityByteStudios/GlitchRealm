import { createHash, createHmac, randomBytes } from 'node:crypto';
import { validSlug, giveawayStatus } from '../../../js/giveaway-model.mjs';
import { EntryError, deliverConfirmation } from './giveaway-entry.mjs';
import { countOperation, queueGiveawayMail } from './giveaway-operations.mjs';
import { openGiveawayPrize, readAssignedGiveawayPrize, requireVaultKey } from './giveaway-prizes.mjs';
import { makeClaimAccess } from './giveaway-claim-access.mjs';

const HOUR = 60 * 60_000;
const CLAIMABLE = new Set(['closed', 'drawing', 'completed', 'archived']);
const digest = (token) => createHash('sha256').update(token).digest('hex');
export const DEFAULT_CLAIM_PAGE = {
  heading: 'Claim your prize',
  introduction: 'You have been selected as a GlitchRealm giveaway winner.',
  instructions: 'Confirm below to claim your prize. Keep your invitation link private.',
  successMessage: 'Your prize claim is confirmed. Keep your winner email for your records.',
};

export function validateClaimPage(input) {
  const limits = { heading: 120, introduction: 2000, instructions: 4000, successMessage: 2000 };
  const output = {};
  for (const [field, limit] of Object.entries(limits)) {
    const value = input?.[field];
    if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u0008]/.test(value)) {
      throw new EntryError(400, `Invalid claim page ${field}.`);
    }
    output[field] = value.trim();
  }
  return output;
}

// Only the authenticated Admin Portal endpoint may call this helper.
export async function inviteGiveawayWinner({ db, slug, entryId, expiresAt, invitation, secret: prizeSecret,
  reviewedGiveaway, actor, clock = Date.now, sendEmail, report = () => {},
  vaultKey = process.env.GLITCHREALM_GIVEAWAY_VAULT_KEY }) {
  if (!validSlug(slug) || !/^[a-f0-9]{64}$/.test(entryId || '')) throw new EntryError(400, 'Invalid winner.');
  const now = clock();
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || expiry <= now || expiry > now + 30 * 24 * HOUR) {
    throw new EntryError(400, 'Choose a claim deadline within the next 30 days.');
  }
  if (prizeSecret !== undefined && (typeof prizeSecret !== 'string' || !prizeSecret.trim() || prizeSecret.length > 8000)) {
    throw new EntryError(400, 'Prize delivery text must contain 1–8,000 characters.');
  }
  const token = randomBytes(32).toString('base64url');
  const claimId = digest(token);
  const parent = db.doc(`giveaway_private/${slug}`);
  const entry = parent.collection('giveaway_entries').doc(entryId);
  const mailId = `invite_${claimId}`;
  await db.runTransaction(async (tx) => {
    const now = clock();
    if (expiry <= now) throw new EntryError(400, 'The claim deadline has passed. Choose a new deadline.');
    const drawRef = parent.collection('giveaway_draws').doc('primary');
    const [publication, privateDoc, entrant, draw] = await tx.getAll(db.doc(`giveaways/${slug}`), parent, entry, drawRef);
    const giveaway = publication.data();
    const settings = privateDoc.data();
    const participant = entrant.data();
    if (!CLAIMABLE.has(giveawayStatus(giveaway, now))) throw new EntryError(409, 'Close entries before inviting winners.');
    if (reviewedGiveaway && (giveaway.title !== reviewedGiveaway.title || giveaway.prizeName !== reviewedGiveaway.prize)) {
      throw new EntryError(409, 'The giveaway title or prize changed. Preview the winner email again before sending.');
    }
    if (!participant?.verifiedAt) throw new EntryError(404, 'Verified entry not found.');
    if (draw.exists && !draw.data()?.winners?.some(winner => winner.id === entryId)) {
      throw new EntryError(409, 'This entrant is not a saved winner for this giveaway.');
    }
    if (participant.claimId) throw new EntryError(409, 'This entry already has a winner invitation.');
    if ((settings?.selectedWinnerCount || 0) >= giveaway.winnerCount) throw new EntryError(409, 'All winner places are assigned.');
    const reward = await readAssignedGiveawayPrize(tx, db, { slug, entryId,
      authoringId: settings?.authoringId, draw: draw.data() });
    if (reward) {
      requireVaultKey(vaultKey);
      if (prizeSecret !== undefined) throw new EntryError(409, 'This winner already has an assigned vault prize. Leave private delivery text empty.');
    }
    tx.create(db.collection('giveaway_claims').doc(claimId), {
      slug, entryId, email: participant.email, title: giveaway.title, prize: giveaway.prizeName,
      status: 'invited', createdAt: new Date(now), expiresAt: new Date(expiry), selectedBy: actor,
      deliveryMode: reward || prizeSecret ? 'email' : 'manual',
      ...(reward ? { reward } : {}), ...(prizeSecret ? { secret: prizeSecret.trim() } : {}),
    });
    if (reward) tx.update(parent.collection('winner_prizes').doc(entryId), {
      status: 'invited', claimId, invitedAt: new Date(now),
    });
    tx.update(entry, { claimId, selectedAt: new Date(now), claimStatus: 'invited', claimExpiresAt: new Date(expiry) });
    tx.set(parent, { selectedWinnerCount: (settings?.selectedWinnerCount || 0) + 1 }, { merge: true });
    queueGiveawayMail(tx, db, mailId, { kind: 'invitation', to: participant.email,
      slug, title: giveaway.title, prize: giveaway.prizeName, token, expiresAt: new Date(expiry),
      ...(invitation ? { invitation } : {}) }, now);
  });
  await deliverConfirmation(db, db.collection('giveaway_confirmation_outbox').doc(mailId), { clock, sendEmail })
    .catch(() => report('invitation-email'));
  return { invited: true };
}

export function makeGiveawayClaims({ db, secret, clock = Date.now, sendEmail, report = () => {},
  vaultKey = process.env.GLITCHREALM_GIVEAWAY_VAULT_KEY }) {
  const access = makeClaimAccess({ db, secret, clock, sendEmail, report });
  return async (payload, ip) => {
    const now = clock();
    const bucketId = createHmac('sha256', Buffer.from(secret, 'hex')).update(`claim-ip:${ip}`).digest('hex');
    const bucket = db.collection('giveaway_rate_limits').doc(bucketId);
    // Commit limits independently, including for invalid tokens and failed claims.
    await db.runTransaction(async (tx) => {
      const previous = (await tx.get(bucket)).data();
      const current = previous?.resetAt.toMillis() > now;
      const count = current ? previous.count : 0;
      if (count >= 60) throw new EntryError(429, 'Too many claim requests. Try again later.', 3600);
      tx.set(bucket, { count: count + 1, resetAt: current ? previous.resetAt : new Date(now + HOUR) });
    });
    if (typeof payload.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(payload.token)) {
      throw new EntryError(400, 'This claim link is invalid or no longer available.');
    }
    const ref = db.collection('giveaway_claims').doc(digest(payload.token));
    let mailId;
    let resolvedSlug;
    try {
      const result = await db.runTransaction(async (tx) => {
        mailId = undefined;
        const now = clock();
        const claim = (await tx.get(ref)).data();
        if (!claim) throw new EntryError(404, 'This claim link is invalid or no longer available.');
        resolvedSlug = claim.slug;
        const parent = db.doc(`giveaway_private/${claim.slug}`);
        const entryRef = parent.collection('giveaway_entries').doc(claim.entryId);
        const [publication, settings, entry, draw] = await tx.getAll(db.doc(`giveaways/${claim.slug}`), parent,
          entryRef, parent.collection('giveaway_draws').doc('primary'));
        if (!CLAIMABLE.has(giveawayStatus(publication.data(), now)) || entry.data()?.claimId !== ref.id || !['invited', 'claimed'].includes(claim.status)) {
          throw new EntryError(409, 'This prize claim is no longer available. Contact GlitchRealm.');
        }
        if (claim.status !== 'claimed' && claim.expiresAt.toMillis() <= now) throw new EntryError(410, 'The prize claim deadline has passed.');
        const identity = access.context(ref.id, claim, entry.data(), now);
        if (payload.action === 'claim-request-code') return access.issue(tx, identity, ip);
        if (payload.action === 'claim-verify-code') return access.verify(tx, identity, payload);
        if (!(await access.authorized(tx, identity, payload.verificationToken))) {
          // Link-only inspection never exposes custom copy, winner data, prize
          // metadata/details, or triggers legacy prize fulfilment.
          if (payload.action === 'claim-info' && !payload.verificationToken) {
            return { response: { verificationRequired: true } };
          }
          throw new EntryError(403, 'Verify access with the code sent to your winner email before continuing.');
        }
        const reward = await readAssignedGiveawayPrize(tx, db, { slug: claim.slug, entryId: claim.entryId,
          authoringId: settings.data()?.authoringId, draw: draw.data(), expected: claim.reward, claimId: ref.id });
        if (reward && claim.secret) throw new EntryError(409, 'This prize assignment needs review. Contact GlitchRealm.');
        const deliveryMode = reward ? 'email' : claim.deliveryMode;
        const page = settings.data()?.claimPage || DEFAULT_CLAIM_PAGE;
        const info = { ...page, emailVerified: true, title: claim.title, prize: claim.prize,
          expiresAt: claim.expiresAt.toDate().toISOString(), claimed: claim.status === 'claimed',
          claimedAt: claim.claimedAt?.toDate().toISOString() || null, deliveryMode,
          ...(reward ? { reward: { type: reward.type, label: reward.label,
            ...(claim.status === 'claimed' ? { details: openGiveawayPrize(reward, vaultKey) } : {}) } } : {}) };
        // A legacy manual claim may already be confirmed while its Portal prize
        // was never connected. Attach/fulfil that assignment once, without
        // changing the original claim time or counting a second claim.
        const attachConfirmedPrize = claim.status === 'claimed' && reward && !claim.reward;
        if (payload.action === 'claim-info' && !attachConfirmedPrize) return { response: info };
        if (payload.action !== 'claim-info' && payload.accepted !== true) throw new EntryError(400, 'Confirm that you want to claim this prize.');
        if (claim.status === 'claimed' && !attachConfirmedPrize) {
          countOperation(tx, db, claim.slug, ['duplicateAttempts'], now);
          return { response: { ...info, alreadyClaimed: true } };
        }
        // Authenticate/decrypt before committing anything; never consume a claim on vault failure.
        const details = reward ? openGiveawayPrize(reward, vaultKey) : undefined;
        const claimedAt = claim.claimedAt?.toDate() || new Date(now);
        tx.update(ref, { status: 'claimed', claimedAt, deliveryMode, ...(reward ? { reward } : {}) });
        tx.update(entryRef, { claimStatus: 'claimed', claimedAt,
          deliveryStatus: deliveryMode === 'email' ? 'queued' : 'manual_pending',
          ...(reward ? { prizeId: reward.prizeId, prizeType: reward.type, prizeLabel: reward.label } : {}) });
        if (reward) {
          const claimed = { claimId: ref.id, claimedAt, deliveryStatus: 'queued' };
          tx.update(parent.collection('winner_prizes').doc(claim.entryId), { ...claimed, status: 'claimed' });
          tx.update(db.doc(`giveaway_admin/${reward.authoringId}/prizes/${reward.prizeId}`), claimed);
        }
        if (!attachConfirmedPrize) countOperation(tx, db, claim.slug, ['prizeClaims'], now);
        if (deliveryMode === 'email') {
          mailId = `prize_${ref.id}`;
          queueGiveawayMail(tx, db, mailId, { kind: 'prize', to: claim.email, slug: claim.slug,
            title: claim.title, prize: claim.prize, entryId: claim.entryId,
            ...(reward ? { reward } : { secret: claim.secret }) }, now);
        }
        return { response: { ...info, claimed: true, claimedAt: claimedAt.toISOString(), alreadyClaimed: Boolean(attachConfirmedPrize),
          ...(reward ? { reward: { type: reward.type, label: reward.label, details } } : {}) } };
      });
      if (result.error) throw new EntryError(400, result.error);
      if (result.codeEmail) return { ...result.response, ...await access.deliver(result.codeEmail) };
      if (mailId) await deliverConfirmation(db, db.collection('giveaway_confirmation_outbox').doc(mailId), { clock, sendEmail, vaultKey })
        .catch(() => report('prize-email'));
      return result.response;
    } catch (error) {
      error.giveawaySlug = resolvedSlug;
      throw error;
    }
  };
}
