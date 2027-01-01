import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { COUNTRIES, validSlug, giveawayStatus } from '../../../js/giveaway-model.mjs';
import { sendGiveawayCode, sendGiveawayConfirmation, sendGiveawayPrizeMail } from './giveaway-email.mjs';
import { countOperation, queueGiveawayMail } from './giveaway-operations.mjs';
import { EntryError } from './giveaway-error.mjs';
import { recordVaultDelivery } from './giveaway-prizes.mjs';
export { EntryError } from './giveaway-error.mjs';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COLLECTION = {
  public: 'giveaways',
  private: 'giveaway_private',
  challenges: 'giveaway_challenges',
  limits: 'giveaway_rate_limits',
  mail: 'giveaway_confirmation_outbox',
};

function requireOpen(doc, now, rulesVersion) {
  if (giveawayStatus(doc, now) !== 'active') {
    throw new EntryError(409, 'This giveaway is not accepting entries.');
  }
  if (!rulesVersion || doc.rulesVersion !== rulesVersion) {
    throw new EntryError(409, 'The giveaway rules changed. Review them and start your entry again.');
  }
}

function getIdentity(payload) {
  const { slug, rulesVersion } = payload ?? {};
  const email = typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  const local = email.split('@')[0];
  if (!validSlug(slug) || typeof rulesVersion !== 'string' || rulesVersion.length > 100) {
    throw new EntryError(400, 'Invalid giveaway details. Reload the page and try again.');
  }
  if (email.length > 254 || local.length > 64 || local.startsWith('.') || local.endsWith('.') ||
      local.includes('..') || !EMAIL.test(email)) {
    throw new EntryError(400, 'Enter a valid email address.');
  }
  return { slug, rulesVersion, email };
}

function getParticipant(payload) {
  const displayName = typeof payload.displayName === 'string' ? payload.displayName.trim() : '';
  const { country } = payload;
  if (!displayName || displayName.length > 70 || /[\p{Cc}\p{Cf}]/u.test(displayName)) {
    throw new EntryError(400, 'Enter a display name of 1–70 characters.');
  }
  if (!COUNTRIES.has(country)) throw new EntryError(400, 'Select your country of residence.');
  if (payload.eligible !== true || payload.acceptedRules !== true) {
    throw new EntryError(400, 'Confirm eligibility and accept the official rules.');
  }
  return { displayName, country };
}

function rateBucket(snapshot, maximum, now) {
  const previous = snapshot.data();
  const reset = previous?.resetAt?.toMillis() ?? 0;
  const current = reset > now;
  const resetAt = current ? reset : now + HOUR;
  const count = current ? previous.count : 0;
  if (count >= maximum) {
    throw new EntryError(429, 'Too many requests. Try again later.', Math.ceil((resetAt - now) / 1000));
  }
  return { count: count + 1, resetAt: new Date(resetAt) };
}

export async function deliverConfirmation(db, ref, { clock = Date.now, sendEmail,
  vaultKey = process.env.GLITCHREALM_GIVEAWAY_VAULT_KEY } = {}) {
  const lease = randomUUID();
  const job = await db.runTransaction(async (tx) => {
    const data = (await tx.get(ref)).data();
    const now = clock();
    if (!data || data.nextAt.toMillis() > now) return null;
    // Never retry beyond the provider's idempotency window.
    if (data.purgeAt.toMillis() <= now || (data.kind === 'invitation' && data.expiresAt.toMillis() <= now)) {
      tx.set(db.collection('giveaway_email_records').doc(ref.id), {
        status: 'expired', updatedAt: new Date(now),
      }, { merge: true });
      if (data.kind === 'prize' && data.entryId) tx.update(db.doc(`giveaway_private/${data.slug}/giveaway_entries/${data.entryId}`), {
        deliveryStatus: 'expired',
      });
      if (data.kind === 'prize') recordVaultDelivery(tx, db, data, 'expired', now);
      tx.delete(ref);
      return null;
    }
    tx.update(ref, { lease, nextAt: new Date(now + 2 * MINUTE) });
    return data;
  });
  if (!job) return;
  let sent = false;
  let providerId = null;
  try {
    const result = await (job.kind && job.kind !== 'confirmation'
      ? sendGiveawayPrizeMail(job, ref.id, sendEmail, vaultKey)
      : sendGiveawayConfirmation(job, ref.id, sendEmail));
    providerId = result?.id || null;
    sent = true;
  } finally {
    await db.runTransaction(async (tx) => {
      const current = (await tx.get(ref)).data();
      if (current?.lease !== lease) return;
      tx.set(db.collection('giveaway_email_records').doc(ref.id), {
        slug: job.slug, to: job.to, kind: job.kind || 'confirmation',
        status: sent ? 'accepted' : 'retrying', providerId,
        attempts: job.attempts + 1, updatedAt: new Date(clock()),
        ...(sent ? { acceptedAt: new Date(clock()) } : {}),
      }, { merge: true });
      if (sent) {
        if (job.kind === 'prize' && job.entryId) {
          tx.update(db.doc(`giveaway_private/${job.slug}/giveaway_entries/${job.entryId}`), {
            deliveryStatus: 'accepted', deliveryAcceptedAt: new Date(clock()),
          });
          recordVaultDelivery(tx, db, job, 'accepted', clock());
        }
        tx.delete(ref);
      } else {
        const attempts = job.attempts + 1;
        const delay = Math.min(60, 2 ** Math.min(attempts, 6)) * MINUTE;
        tx.update(ref, { attempts, nextAt: new Date(clock() + delay), lease: null });
      }
    });
  }
}

export function makeGiveawayEntry({ db, secret, clock = Date.now, sendEmail, report = () => {} }) {
  if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('GIVEAWAY_HMAC_KEY must contain 32 random bytes encoded as hex.');
  }
  const hmac = (...parts) => createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(JSON.stringify(parts)).digest('hex');
  const limitRef = (...parts) => db.collection(COLLECTION.limits).doc(hmac('limit', ...parts));
  const refs = ({ slug, email }) => {
    const id = hmac('entry', slug, email);
    const parent = db.collection(COLLECTION.private).doc(slug);
    return {
      giveaway: db.collection(COLLECTION.public).doc(slug),
      challenge: db.collection(COLLECTION.challenges).doc(id),
      entry: parent.collection('giveaway_entries').doc(id),
      mail: db.collection(COLLECTION.mail).doc(`${slug}_${id}`),
    };
  };
  const codeHash = (identity, id, code) => hmac('code', identity.slug, identity.email, id, code);

  async function requestCode(payload, ip) {
    const identity = getIdentity(payload);
    const participant = getParticipant(payload);
    const source = refs(identity);
    const challengeId = randomUUID();
    const issued = await db.runTransaction(async (tx) => {
      const limits = [limitRef('send-ip', ip), limitRef('send-email', identity.email), limitRef('send-global')];
      const [giveaway, previous, ...buckets] = await tx.getAll(source.giveaway, source.challenge, ...limits);
      const now = clock();
      const data = giveaway.data();
      requireOpen(data, now, identity.rulesVersion);
      const last = previous.data();
      const remaining = (last?.sentAt?.toMillis() ?? 0) + MINUTE - now;
      if (remaining > 0) {
        throw new EntryError(429, 'Wait before requesting another code.', Math.ceil(remaining / 1000));
      }
      const maxima = [20, 4, 240];
      const updates = buckets.map((bucket, index) => rateBucket(bucket, maxima[index], now));
      let code;
      do {
        code = String(randomInt(1_000_000)).padStart(6, '0');
      } while (last?.codeHash && codeHash(identity, last.id, code) === last.codeHash);
      tx.set(source.challenge, {
        id: challengeId, codeHash: codeHash(identity, challengeId, code), ...participant,
        rulesVersion: identity.rulesVersion, attempts: 0,
        sentAt: new Date(now), expiresAt: new Date(now + 10 * MINUTE),
      });
      limits.forEach((ref, index) => tx.set(ref, updates[index]));
      countOperation(tx, db, identity.slug, ['verificationRequests'], now);
      return { code, title: data.title };
    });

    const record = db.collection('giveaway_email_records').doc(`code_${challengeId}`);
    await record.set({ slug: identity.slug, to: identity.email, kind: 'verification',
      status: 'sending', attempts: 1, createdAt: new Date(clock()), updatedAt: new Date(clock()) });
    try {
      const sent = await sendGiveawayCode({
        to: identity.email, slug: identity.slug, challengeId, ...issued,
      }, sendEmail);
      await record.update({ status: 'accepted', providerId: sent?.id || null,
        acceptedAt: new Date(clock()), updatedAt: new Date(clock()) });
    } catch {
      // Keep cooldown and limits on upstream failure; a timeout can still mean
      // Resend accepted the message. Do not log mail bodies or recipient data.
      report('verification-email');
      await record.update({ status: 'uncertain', updatedAt: new Date(clock()) }).catch(() => report('email-record'));
      return { challengeId, retryAfter: 60, deliveryUncertain: true };
    }
    return { challengeId, retryAfter: 60 };
  }

  async function verifyCode(payload, ip) {
    const identity = getIdentity(payload);
    const { code, challengeId } = payload;
    if (typeof code !== 'string' || !/^\d{6}$/.test(code) ||
        typeof challengeId !== 'string' || !UUID.test(challengeId)) {
      throw new EntryError(400, 'Enter the six-digit code from your email.');
    }
    const source = refs(identity);
    const ipLimit = limitRef('verify-ip', ip);
    const result = await db.runTransaction(async (tx) => {
      const [giveaway, challenge, entry, bucket] = await tx.getAll(
        source.giveaway, source.challenge, source.entry, ipLimit,
      );
      const now = clock();
      const data = giveaway.data();
      requireOpen(data, now, identity.rulesVersion);
      const pending = challenge.data();
      tx.set(ipLimit, rateBucket(bucket, 60, now));
      if (!pending || pending.id !== challengeId || pending.rulesVersion !== identity.rulesVersion ||
          pending.expiresAt.toMillis() <= now || !pending.codeHash || pending.attempts >= 5) {
        return { error: 'That code is no longer usable. Request a new code.' };
      }
      const expected = Buffer.from(pending.codeHash, 'hex');
      const supplied = Buffer.from(codeHash(identity, challengeId, code), 'hex');
      if (!timingSafeEqual(expected, supplied)) {
        const attempts = pending.attempts + 1;
        tx.update(source.challenge, { attempts });
        return { error: attempts >= 5
          ? 'Too many incorrect attempts. Request a new code.'
          : 'That code doesn’t match. Check it and try again.' };
      }
      // Clear the code and pending profile in the same transaction as entry
      // creation. Keep the send marker until cleanup so success can't bypass cooldown.
      tx.set(source.challenge, { id: challengeId, sentAt: pending.sentAt, expiresAt: pending.expiresAt });
      countOperation(tx, db, identity.slug, entry.exists
        ? ['successfulVerifications', 'duplicateAttempts']
        : ['successfulVerifications', 'completedEntries'], now);
      if (entry.exists) return { alreadyEntered: true };
      tx.create(source.entry, {
        displayName: pending.displayName, email: identity.email, country: pending.country,
        rulesVersion: pending.rulesVersion, acceptedAt: pending.sentAt, verifiedAt: new Date(now),
      });
      queueGiveawayMail(tx, db, source.mail.id, {
        to: identity.email, slug: identity.slug, title: data.title, prize: data.prizeName,
        provider: data.providerName, closesAt: data.closesAt,
      }, now);
      return { alreadyEntered: false };
    });

    if (result.error) throw new EntryError(400, result.error);
    if (!result.alreadyEntered) {
      await deliverConfirmation(db, source.mail, { clock, sendEmail })
        .catch(() => report('confirmation-email'));
    }
    return result;
  }

  return { requestCode, verifyCode };
}

export async function retryGiveawayConfirmations(db, options = {}) {
  const now = (options.clock ?? Date.now)();
  const due = await db.collection(COLLECTION.mail).where('nextAt', '<=', new Date(now))
    .orderBy('nextAt').limit(12).get();
  await Promise.all(due.docs.map(({ ref }) => deliverConfirmation(db, ref, options)
    .catch(() => options.report?.('confirmation-retry'))));
}

export async function purgeExpiredGiveawayRecords(db, now = Date.now()) {
  const expirationFields = [
    [COLLECTION.challenges, 'expiresAt'],
    [COLLECTION.limits, 'resetAt'],
    [COLLECTION.mail, 'purgeAt'],
  ];
  await Promise.all(expirationFields.map(async ([collection, field]) => {
    const expired = await db.collection(collection).where(field, '<=', new Date(now)).limit(100).get();
    if (expired.empty) return;
    await db.runTransaction(async (tx) => {
      const current = await tx.getAll(...expired.docs.map((doc) => doc.ref));
      for (const doc of current) {
        // A new code or rate window can replace an expired record between
        // the query and the transaction. Never delete the newer record.
        if (doc.data()?.[field]?.toMillis() <= now) {
          if (collection === COLLECTION.mail) {
            tx.set(db.collection('giveaway_email_records').doc(doc.id), {
              status: 'expired', updatedAt: new Date(now),
            }, { merge: true });
            const job = doc.data();
            if (job.kind === 'prize' && job.entryId) tx.update(db.doc(`giveaway_private/${job.slug}/giveaway_entries/${job.entryId}`), {
              deliveryStatus: 'expired',
            });
            if (job.kind === 'prize') recordVaultDelivery(tx, db, job, 'expired', now);
          }
          tx.delete(doc.ref);
        }
      }
    });
  }));
}
