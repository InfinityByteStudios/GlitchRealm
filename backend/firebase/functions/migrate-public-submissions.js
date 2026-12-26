// Operator command: inspect by default, move known private fields only with --apply.
const { initializeApp } = require('firebase-admin/app');
const { FieldPath, getFirestore } = require('firebase-admin/firestore');
const { legacyPrivateFields, protectPublicSubmission } = require('./public-catalog');
const { parseArgs } = require('node:util');

async function main() {
  const { values } = parseArgs({ options: { project: { type: 'string' }, apply: { type: 'boolean' } } });
  if (!values.project) throw new Error('Specify --project explicitly');
  const db = getFirestore(initializeApp({ projectId: values.project }));
  let query = db.collection('game_submissions').where('status', '==', 'published').orderBy(FieldPath.documentId()).limit(100);
  let inspected = 0;
  let affected = 0;
  do {
    const page = await query.get();
    if (page.empty) break;
    for (const doc of page.docs) {
      inspected++;
      if (!Object.keys(legacyPrivateFields(doc.data())).length) continue;
      if (!values.apply || await protectPublicSubmission(db, doc.ref)) affected++;
    }
    query = db.collection('game_submissions').where('status', '==', 'published').orderBy(FieldPath.documentId()).startAfter(page.docs.at(-1)).limit(100);
  } while (true);
  console.log(`${values.apply ? 'Migrated' : 'Would migrate'} ${affected} of ${inspected} published records.`);
}

main().catch((error) => {
  console.error('Migration failed:', error.message);
  process.exitCode = 1;
});
