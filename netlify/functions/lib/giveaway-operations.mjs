import { FieldValue } from 'firebase-admin/firestore';

export const METRICS = new Set([
  'verificationRequests', 'successfulVerifications', 'completedEntries',
  'failedAttempts', 'duplicateAttempts', 'prizeClaims',
  'claimVerificationRequests', 'claimSuccessfulVerifications',
]);

// Counters are operational Firebase data, not GA4 events. No participant PII.
export function countOperation(tx, db, slug, names, now) {
  const increments = Object.fromEntries(names.filter((name) => METRICS.has(name))
    .map((name) => [name, FieldValue.increment(1)]));
  const data = { ...increments, updatedAt: new Date(now) };
  tx.set(db.doc('giveaway_operational_totals/all'), data, { merge: true });
  if (slug) tx.set(db.doc(`giveaway_private/${slug}/operations/totals`), data, { merge: true });
}

export function queueGiveawayMail(tx, db, id, job, now) {
  tx.create(db.collection('giveaway_confirmation_outbox').doc(id), {
    ...job, attempts: 0, nextAt: new Date(now), purgeAt: new Date(now + 23 * 60 * 60_000),
  });
  tx.create(db.collection('giveaway_email_records').doc(id), {
    slug: job.slug, to: job.to, kind: job.kind || 'confirmation',
    status: 'queued', attempts: 0, createdAt: new Date(now), updatedAt: new Date(now),
  });
}
