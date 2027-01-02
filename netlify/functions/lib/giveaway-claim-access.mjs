import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { EntryError } from './giveaway-error.mjs';
import { sendGiveawayClaimCode } from './giveaway-email.mjs';
import { countOperation } from './giveaway-operations.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const invalidCode = 'That code is expired or no longer usable. Request a new code.';

export function makeClaimAccess({ db, secret, sendEmail, clock = Date.now, report = () => {} }) {
  const hmac = (...parts) => createHmac('sha256', Buffer.from(secret, 'hex')).update(JSON.stringify(parts)).digest('hex');
  const codeHash = (context, id, code) => hmac('claim-code', context.id, context.emailBinding, id, code);
  const challengeRef = (id) => db.collection('giveaway_challenges').doc(`claim_${id}`);
  const sessionRef = (id, token) => db.collection('giveaway_rate_limits').doc(`claim_session_${hmac('claim-session', id, token)}`);
  const accessExpiry = ({ claim, now }) => claim.status === 'claimed'
    ? now + 10 * MINUTE : Math.min(now + 10 * MINUTE, claim.expiresAt.toMillis());

  function context(id, claim, entry, now) {
    // Neither recipient nor email proof can be supplied/changed by the browser.
    const email = typeof entry?.email === 'string' ? entry.email.trim().toLowerCase() : '';
    if (!entry?.verifiedAt || !email || typeof claim.email !== 'string' || claim.email.trim().toLowerCase() !== email) {
      throw new EntryError(409, 'This winner email needs review. Contact GlitchRealm.');
    }
    return { id, claim, email, emailBinding: hmac('claim-email', id, email), now };
  }

  async function issue(tx, ctx, ip) {
    const { id, claim, email, emailBinding, now } = ctx;
    const challenge = challengeRef(id);
    const limits = [
      db.collection('giveaway_rate_limits').doc(hmac('claim-send-ip', ip)),
      db.collection('giveaway_rate_limits').doc(hmac('claim-send-email', email)),
      db.collection('giveaway_rate_limits').doc(hmac('claim-send-global')),
    ];
    const [previous, ...buckets] = await tx.getAll(challenge, ...limits);
    const prior = previous.data();
    const remaining = (prior?.sentAt?.toMillis() || 0) + MINUTE - now;
    if (remaining > 0) throw new EntryError(429, 'Wait before requesting another code.', Math.ceil(remaining / 1000));
    const maxima = [20, 4, 240];
    const updates = buckets.map((snapshot, index) => {
      const value = snapshot.data();
      const current = value?.resetAt?.toMillis() > now;
      const count = current ? value.count : 0;
      const resetAt = current ? value.resetAt.toMillis() : now + HOUR;
      if (count >= maxima[index]) throw new EntryError(429, 'Too many code requests. Try again later.', Math.ceil((resetAt - now) / 1000));
      return { count: count + 1, resetAt: new Date(resetAt) };
    });
    const challengeId = randomUUID();
    let code;
    do { code = String(randomInt(1_000_000)).padStart(6, '0'); }
    while (prior?.codeHash && codeHash(ctx, prior.challengeId, code) === prior.codeHash);
    const expiresAt = new Date(accessExpiry(ctx));
    tx.set(challenge, { kind: 'claim_access', claimId: id, challengeId, emailBinding,
      codeHash: codeHash(ctx, challengeId, code), attempts: 0, sentAt: new Date(now), expiresAt });
    limits.forEach((ref, index) => tx.set(ref, updates[index]));
    const recordId = `claim-code_${challengeId}`;
    tx.create(db.collection('giveaway_email_records').doc(recordId), {
      slug: claim.slug, to: email, kind: 'claim_verification', status: 'sending', attempts: 1,
      createdAt: new Date(now), updatedAt: new Date(now),
    });
    countOperation(tx, db, claim.slug, ['claimVerificationRequests'], now);
    return { response: { challengeId, retryAfter: 60 },
      codeEmail: { to: email, code, challengeId, recordId } };
  }

  async function verify(tx, ctx, payload) {
    const { code, challengeId } = payload;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) || typeof challengeId !== 'string' || !UUID.test(challengeId)) {
      throw new EntryError(400, 'Enter the six-digit code from your email.');
    }
    const ref = challengeRef(ctx.id);
    const pending = (await tx.get(ref)).data();
    if (!pending || pending.challengeId !== challengeId || pending.claimId !== ctx.id ||
        pending.emailBinding !== ctx.emailBinding || pending.expiresAt.toMillis() <= ctx.now ||
        !/^[a-f0-9]{64}$/.test(pending.codeHash || '') || pending.attempts >= 5) {
      return { error: invalidCode };
    }
    if (!timingSafeEqual(Buffer.from(pending.codeHash, 'hex'), Buffer.from(codeHash(ctx, challengeId, code), 'hex'))) {
      const attempts = pending.attempts + 1;
      tx.update(ref, { attempts });
      return { error: attempts >= 5 ? 'Too many incorrect attempts. Request a new code.' : 'That code doesn’t match. Check it and try again.' };
    }
    const verificationToken = randomBytes(32).toString('base64url');
    const expiresAt = new Date(accessExpiry(ctx));
    // Consuming the code and issuing this claim/email-bound proof are atomic.
    tx.set(ref, { kind: 'claim_access', claimId: ctx.id, challengeId,
      sentAt: pending.sentAt, expiresAt: pending.expiresAt, consumedAt: new Date(ctx.now) });
    tx.create(sessionRef(ctx.id, verificationToken), { kind: 'claim_access', claimId: ctx.id,
      emailBinding: ctx.emailBinding, count: 1, resetAt: expiresAt });
    countOperation(tx, db, ctx.claim.slug, ['claimSuccessfulVerifications'], ctx.now);
    return { response: { verified: true, verificationToken, verificationExpiresAt: expiresAt.toISOString() } };
  }

  async function authorized(tx, ctx, token) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
    const proof = (await tx.get(sessionRef(ctx.id, token))).data();
    return proof?.kind === 'claim_access' && proof.claimId === ctx.id &&
      proof.emailBinding === ctx.emailBinding && proof.resetAt.toMillis() > ctx.now;
  }

  async function deliver(email) {
    const record = db.collection('giveaway_email_records').doc(email.recordId);
    try {
      const result = await sendGiveawayClaimCode(email, sendEmail);
      await record.update({ status: 'accepted', providerId: result?.id || null,
        acceptedAt: new Date(clock()), updatedAt: new Date(clock()) });
      return {};
    } catch {
      report('claim-verification-email');
      await record.update({ status: 'uncertain', updatedAt: new Date(clock()) }).catch(() => report('email-record'));
      return { deliveryUncertain: true };
    }
  }

  return { context, issue, verify, authorized, deliver };
}
