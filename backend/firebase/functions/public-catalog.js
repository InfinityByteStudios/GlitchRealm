const { FieldValue } = require('firebase-admin/firestore');

const PRIVATE_FIELDS = [
  'externalOwnerId', 'internalNotes', 'moderatorNotes', 'contactEmail',
  'delistReason', 'unpublishReason', 'delistedBy', 'unpublishedBy', 'relistedBy', 'catalogUpdatedBy',
];

function legacyPrivateFields(data) {
  const result = {};
  for (const key of PRIVATE_FIELDS) {
    if (Object.hasOwn(data, key)) result[key] = data[key];
  }
  if (typeof data.ownerUsername === 'string' && /\S+@\S+\.\S+/.test(data.ownerUsername)) {
    result.ownerUsername = data.ownerUsername;
  }
  return result;
}

async function protectPublicSubmission(db, doc, patch = null) {
  return db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(doc);
    if (!snapshot.exists || (!patch && snapshot.get('status') !== 'published')) return false;
    const fields = legacyPrivateFields(snapshot.data());
    const keys = Object.keys(fields);
    if (!keys.length && !patch) return false;
    const update = { ...patch };
    for (const key of keys) update[key] = key === 'ownerUsername' ? 'Community Creator' : FieldValue.delete();
    if (keys.length) transaction.set(doc.collection('private').doc('legacy'), fields, { merge: true });
    transaction.update(doc, update);
    return true;
  });
}

module.exports = { legacyPrivateFields, protectPublicSubmission };
