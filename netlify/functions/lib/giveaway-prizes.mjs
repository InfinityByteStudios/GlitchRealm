import { createDecipheriv } from 'node:crypto';
import { EntryError } from './giveaway-error.mjs';

// Interoperates with the separate Admin Portal's giveaway-prizes.mts vault.
// Do not create another inventory or use the entry HMAC key for decryption.
const IDENTIFIER = /^[A-Za-z0-9_-]{1,100}$/;
const TYPES = new Set(['gift_card', 'license_key', 'redemption_link', 'other']);
const unavailable = () => new EntryError(409, 'The assigned prize needs review. Contact GlitchRealm; no prize was changed.');

export function requireVaultKey(key) {
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/i.test(key)) {
    throw new EntryError(503, 'Prize delivery is temporarily unavailable. Please try again later.');
  }
  return Buffer.from(key, 'hex');
}

function validPrize(value) {
  return value && IDENTIFIER.test(value.authoringId || '') && IDENTIFIER.test(value.prizeId || '') &&
    TYPES.has(value.type) && typeof value.label === 'string' && value.label.trim() && value.label.length <= 100;
}

export function openGiveawayPrize(prize, vaultKey) {
  const key = requireVaultKey(vaultKey);
  try {
    if (!validPrize(prize) || prize.encrypted?.version !== 1) throw new Error();
    const { iv, tag, ciphertext } = prize.encrypted;
    if ([iv, tag, ciphertext].some(value => typeof value !== 'string') || ciphertext.length > 44000) throw new Error();
    const nonce = Buffer.from(iv, 'base64'), authTag = Buffer.from(tag, 'base64');
    if (nonce.length !== 12 || authTag.length !== 16) throw new Error();
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    // The exact original document path is the Admin Portal's authenticated data.
    decipher.setAAD(Buffer.from(`giveaway_admin/${prize.authoringId}/prizes/${prize.prizeId}`));
    decipher.setAuthTag(authTag);
    const details = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8');
    if (!details.trim() || details.length > 8000) throw new Error();
    return details;
  } catch {
    throw new EntryError(503, 'Prize delivery is temporarily unavailable. Please try again later.');
  }
}

export async function readAssignedGiveawayPrize(tx, db, { slug, entryId, authoringId, draw, expected, claimId }) {
  const assignmentRef = db.doc(`giveaway_private/${slug}/winner_prizes/${entryId}`);
  const assignment = (await tx.get(assignmentRef)).data();
  if (!assignment) {
    if (expected) throw unavailable();
    return null;
  }
  if (!IDENTIFIER.test(authoringId || '') || assignment.authoringId !== authoringId ||
      !IDENTIFIER.test(assignment.prizeId || '') || !draw?.winners?.some(winner => winner.id === entryId) ||
      !['reserved_not_sent', 'invited', 'claimed'].includes(assignment.status) ||
      (assignment.claimId && assignment.claimId !== claimId) ||
      (expected && (expected.authoringId !== authoringId || expected.prizeId !== assignment.prizeId))) throw unavailable();
  const authorRef = db.doc(`giveaway_admin/${authoringId}`);
  const prizeRef = authorRef.collection('prizes').doc(assignment.prizeId);
  const [author, stored] = await tx.getAll(authorRef, prizeRef);
  const value = stored.data();
  if (!author.exists || author.data().deletedAt || author.data().slug !== slug ||
      !value || value.assignedEntryId !== entryId || value.encrypted?.version !== 1) throw unavailable();
  const prize = { source: 'admin_vault', authoringId, prizeId: stored.id,
    type: value.type, label: value.label, encrypted: value.encrypted };
  if (!validPrize(prize)) throw unavailable();
  // A claim's encrypted snapshot is immutable even if an operator edits the source later.
  if (expected && (expected.type !== prize.type || expected.label !== prize.label ||
      ['version', 'iv', 'tag', 'ciphertext'].some(field => expected.encrypted?.[field] !== prize.encrypted[field]))) throw unavailable();
  return prize;
}

export function recordVaultDelivery(tx, db, { slug, entryId, reward }, status, now) {
  if (reward?.source !== 'admin_vault') return;
  if (!validPrize(reward)) throw unavailable();
  const details = { deliveryStatus: status,
    ...(status === 'accepted' ? { deliveryAcceptedAt: new Date(now) } : {}) };
  tx.update(db.doc(`giveaway_private/${slug}/winner_prizes/${entryId}`), details);
  tx.update(db.doc(`giveaway_admin/${reward.authoringId}/prizes/${reward.prizeId}`), details);
}
