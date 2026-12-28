import { randomBytes } from 'node:crypto';
import { PUBLIC_STATUSES, giveawayUrl, httpsUrl, validSlug } from '../../../js/giveaway-model.mjs';

const TEXT_FIELDS = {
  title: 120, description: 8000, prizeName: 180, prizeDetails: 8000, providerName: 120,
  coverAlt: 240, eligibility: 8000, rules: 20000, rulesVersion: 100,
};

function publicProjection(draft) {
  if (!PUBLIC_STATUSES.includes(draft.status)) throw new Error('Invalid publication status.');
  const data = { status: draft.status };
  for (const [field, limit] of Object.entries(TEXT_FIELDS)) {
    const value = draft[field];
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`Invalid ${field}.`);
    data[field] = value.trim();
  }
  for (const field of ['coverUrl', 'providerUrl']) {
    const value = httpsUrl(draft[field]);
    if (!value || (field === 'providerUrl' && !draft[field].startsWith('https://'))) {
      throw new Error(`Invalid ${field}.`);
    }
    data[field] = value;
  }
  const { opensAt, closesAt, retailValue, currency, winnerCount, winnerLabels, cancellationNotice } = draft;
  if (!Number.isFinite(opensAt?.toMillis?.()) || !Number.isFinite(closesAt?.toMillis?.()) ||
      closesAt.toMillis() <= opensAt.toMillis()) throw new Error('Invalid entry dates.');
  if (!Number.isFinite(retailValue) || retailValue < 0 || !/^[A-Z]{3}$/.test(currency)) {
    throw new Error('Invalid approximate retail value or currency.');
  }
  if (!Number.isSafeInteger(winnerCount) || winnerCount < 1) throw new Error('Invalid winner count.');
  Object.assign(data, { opensAt, closesAt, retailValue, currency, winnerCount });
  if (['completed', 'archived'].includes(data.status) && winnerLabels !== undefined) {
    if (!Array.isArray(winnerLabels) || winnerLabels.length > winnerCount ||
        winnerLabels.some((label) => typeof label !== 'string' || !label.trim() || label.length > 80 || label.includes('@'))) {
      throw new Error('Invalid winner announcement labels.');
    }
    data.winnerLabels = winnerLabels.map((label) => label.trim());
  }
  if (data.status === 'cancelled' && cancellationNotice !== undefined) {
    if (typeof cancellationNotice !== 'string' || cancellationNotice.length > 1500) {
      throw new Error('Invalid cancellation notice.');
    }
    data.cancellationNotice = cancellationNotice.trim();
  }
  return data;
}

// Call only from an authorized Admin Console server action or a trusted
// provisioning script. The input path is private and the public write is a
// full replacement so unapproved fields are never copied across.
export async function publishGiveaway(db, authoringId) {
  if (typeof authoringId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(authoringId)) {
    throw new Error('Invalid giveaway authoring document ID.');
  }
  const admin = db.collection('giveaway_admin').doc(authoringId);
  const directory = db.collection('giveaways');
  const privateData = db.collection('giveaway_private');
  const suffix = randomBytes(8).toString('hex');
  return db.runTransaction(async (tx) => {
    const draft = (await tx.get(admin)).data();
    if (!draft) throw new Error('Giveaway authoring document not found.');
    const data = draft.status === 'draft' ? { status: 'draft' } : publicProjection(draft);
    let slug = draft.slug;
    if (slug === undefined && data.status === 'draft') return null;
    if (slug === undefined) {
      const base = data.title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '').slice(0, 72).replace(/-+$/g, '') || 'giveaway';
      const collision = (await tx.get(directory.doc(base))).exists;
      slug = collision ? `${base}-${suffix}` : base;
      if (collision && (await tx.get(directory.doc(slug))).exists) {
        throw new Error('Slug allocation collided. Retry publication.');
      }
      tx.create(privateData.doc(slug), { authoringId });
      tx.update(admin, { slug });
    } else if (!validSlug(slug)) {
      throw new Error('Invalid reserved slug.');
    } else if ((await tx.get(privateData.doc(slug))).data()?.authoringId !== authoringId) {
      throw new Error('This giveaway does not own the reserved slug.');
    }
    tx.set(directory.doc(slug), data);
    return { slug, url: giveawayUrl(slug) };
  });
}
