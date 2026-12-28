// Tests for the Giveaways admin console server code.
//
// They run against the local Firestore emulator, so nothing here touches live data. The emulator
// is started by the npm script in this folder.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { publishGiveaway } from '../../netlify/lib/giveaway-publication.mts';
import { buildAuthoringFields, createGiveawaysHandler, default as giveawaysHandler } from '../../netlify/functions/giveaways.mts';

const projectId = 'demo-glitchrealm-admin';
const now = Date.UTC(2026, 11, 27, 12);
const minute = 60_000;

let app;
let db;

function draft(overrides = {}) {
  return {
    status: 'scheduled',
    title: 'Launch Week Giveaway',
    description: 'A giveaway used by the emulator tests.',
    prizeName: 'One year of Pro',
    prizeDetails: 'Everything unlocked for a year.',
    providerName: 'GlitchRealm Games',
    providerUrl: 'https://glitchrealm.ca/',
    coverUrl: '/assets/favicon-192.png',
    coverAlt: 'The GlitchRealm logo',
    winnerCount: 1,
    retailValue: 49.99,
    currency: 'CAD',
    opensAt: Timestamp.fromMillis(now - minute),
    closesAt: Timestamp.fromMillis(now + 120 * minute),
    eligibility: 'Open to everyone.',
    rules: 'The standard giveaway rules.',
    rulesVersion: '1.0',
    ...overrides,
  };
}

async function clear() {
  for (const name of ['giveaway_admin', 'giveaways', 'giveaway_private']) {
    const snap = await db.collection(name).get();
    await Promise.all(snap.docs.map((doc) => doc.ref.delete()));
  }
}

before(() => {
  app = initializeApp({ projectId });
  db = getFirestore(app);
});

after(async () => {
  await deleteApp(app);
});

beforeEach(clear);

test('publishing reserves a slug and writes the public page', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft());

  const result = await publishGiveaway(db, 'emulator');
  assert.equal(result.slug, 'launch-week-giveaway');
  assert.equal(result.url, 'https://glitchrealm.ca/giveaways/launch-week-giveaway');

  const publicDoc = await db.collection('giveaways').doc('launch-week-giveaway').get();
  assert.equal(publicDoc.exists, true);
  const data = publicDoc.data();
  assert.equal(data.status, 'scheduled');
  assert.equal(data.title, 'Launch Week Giveaway');
  assert.equal(data.currency, 'CAD');
  assert.equal(data.winnerCount, 1);
  assert.equal(data.coverUrl, 'https://glitchrealm.ca/assets/favicon-192.png');

  const reservation = await db.collection('giveaway_private').doc('launch-week-giveaway').get();
  assert.equal(reservation.data().authoringId, 'emulator');

  const authoring = await db.collection('giveaway_admin').doc('emulator').get();
  assert.equal(authoring.data().slug, 'launch-week-giveaway');
});

test('the public page only carries the approved fields', async () => {
  await db.collection('giveaway_admin').doc('emulator').set({
    ...draft(),
    internalNotes: 'Keep for the audit trail.',
    confidentialPrizeKey: 'never-public',
  });

  await publishGiveaway(db, 'emulator');

  const data = (await db.collection('giveaways').doc('launch-week-giveaway').get()).data();
  assert.equal('internalNotes' in data, false);
  assert.equal('confidentialPrizeKey' in data, false);
  assert.equal('createdBy' in data, false);
});

test('an edited title keeps the reserved slug', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft());
  const first = await publishGiveaway(db, 'emulator');

  await db.collection('giveaway_admin').doc('emulator').update({ title: 'Launch Week Giveaway 2027' });
  const second = await publishGiveaway(db, 'emulator');

  assert.equal(second.slug, first.slug);
  const data = (await db.collection('giveaways').doc(first.slug).get()).data();
  assert.equal(data.title, 'Launch Week Giveaway 2027');
});

test('a draft without a slug is not published', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({ status: 'draft' }));

  const result = await publishGiveaway(db, 'emulator');
  assert.equal(result, null);
  assert.equal((await db.collection('giveaways').get()).docs.length, 0);
});

test('a draft status hides the public page but keeps the address', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft());
  const { slug } = await publishGiveaway(db, 'emulator');

  await db.collection('giveaway_admin').doc('emulator').update({ status: 'draft' });
  const result = await publishGiveaway(db, 'emulator');

  assert.equal(result.slug, slug);
  const data = (await db.collection('giveaways').doc(slug).get()).data();
  assert.deepEqual(data, { status: 'draft' });
  const reservation = await db.collection('giveaway_private').doc(slug).get();
  assert.equal(reservation.exists, true);
});

test('a second giveaway with the same title gets its own address', async () => {
  await db.collection('giveaway_admin').doc('one').set(draft());
  await db.collection('giveaway_admin').doc('two').set(draft());

  const first = await publishGiveaway(db, 'one');
  const second = await publishGiveaway(db, 'two');

  assert.equal(first.slug, 'launch-week-giveaway');
  assert.notEqual(second.slug, first.slug);
  assert.match(second.slug, /^launch-week-giveaway-[0-9a-f]{16}$/);
});

test('a giveaway cannot publish on an address it does not own', async () => {
  await db.collection('giveaway_admin').doc('one').set(draft());
  await publishGiveaway(db, 'one');

  await db.collection('giveaway_admin').doc('two').set(draft({ slug: 'launch-week-giveaway' }));
  await assert.rejects(() => publishGiveaway(db, 'two'), /does not own the reserved slug/);
});

test('an incomplete giveaway is refused', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({ title: '   ' }));
  await assert.rejects(() => publishGiveaway(db, 'emulator'), /Invalid title/);
});

test('the closing date has to be after the opening date', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({
    opensAt: Timestamp.fromMillis(now),
    closesAt: Timestamp.fromMillis(now),
  }));
  await assert.rejects(() => publishGiveaway(db, 'emulator'), /Invalid entry dates/);
});

test('the currency has to be a three letter code', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({ currency: 'Canadian dollars' }));
  await assert.rejects(() => publishGiveaway(db, 'emulator'), /retail value or currency/);
});

test('the provider link has to be a full https link', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({ providerUrl: '/relative' }));
  await assert.rejects(() => publishGiveaway(db, 'emulator'), /Invalid providerUrl/);
});

test('winner labels cannot look like a contact detail', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({
    status: 'completed',
    winnerLabels: ['winner@example.com'],
  }));
  await assert.rejects(() => publishGiveaway(db, 'emulator'), /Invalid winner announcement labels/);
});

test('there cannot be more winner labels than winners', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({
    status: 'completed',
    winnerCount: 1,
    winnerLabels: ['First', 'Second'],
  }));
  await assert.rejects(() => publishGiveaway(db, 'emulator'), /Invalid winner announcement labels/);
});

test('a cancellation notice is only published for a cancelled giveaway', async () => {
  await db.collection('giveaway_admin').doc('emulator').set(draft({ status: 'cancelled' }));
  const { slug } = await publishGiveaway(db, 'emulator');
  const data = (await db.collection('giveaways').doc(slug).get()).data();
  assert.equal(data.status, 'cancelled');
  assert.equal('cancellationNotice' in data, false);
});

test('the authoring payload keeps only known fields', () => {
  const fields = buildAuthoringFields({
    title: '  A title  ',
    currency: 'cad',
    retailValue: 10.005,
    winnerCount: 2,
    opensAt: new Date(now).toISOString(),
    closesAt: new Date(now + minute).toISOString(),
    winnerLabels: [' First ', 'Second'],
    internalNotes: 'note',
    somethingElse: 'should not survive',
  }, 2);

  assert.equal(fields.title, 'A title');
  assert.equal(fields.currency, 'CAD');
  assert.equal(fields.retailValue, 10.01);
  assert.equal(fields.winnerCount, 2);
  assert.equal(fields.winnerLabels.length, 2);
  assert.equal(fields.winnerLabels[0], 'First');
  assert.ok(fields.opensAt instanceof Timestamp);
  assert.equal('somethingElse' in fields, false);
});

test('an emptied field is cleared instead of saved empty', () => {
  const fields = buildAuthoringFields({ title: '', rulesVersion: '' }, 1);
  assert.equal(fields.title, null);
  assert.equal(fields.rulesVersion, null);
});

test('an unknown status is refused', () => {
  assert.throws(() => buildAuthoringFields({ status: 'live' }, 1), /Unknown giveaway status/);
});

test('winner labels cannot outnumber the winners', () => {
  assert.throws(() => buildAuthoringFields({ winnerLabels: ['One', 'Two'] }, 1), /at most 1 winner labels/);
});

// ---------------------------------------------------------------- the admin API
const adminApi = createGiveawaysHandler({
  requireAdmin: async () => ({ uid: 'test-admin', email: 'admin@example.test', admin: true }),
  getDb: () => db,
});

async function callApi(handler, action, body) {
  const res = await handler(new Request(`https://admin.glitchrealm.ca/api/giveaways/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  }));
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

const formFields = {
  status: 'scheduled',
  title: 'Admin API Giveaway',
  description: 'A giveaway created through the admin API.',
  prizeName: 'A prize',
  prizeDetails: 'Details of the prize.',
  retailValue: 20,
  currency: 'cad',
  winnerCount: 1,
  providerName: 'GlitchRealm Games',
  providerUrl: 'https://glitchrealm.ca/',
  coverUrl: '/assets/favicon-192.png',
  coverAlt: 'The GlitchRealm logo',
  opensAt: new Date(now).toISOString(),
  closesAt: new Date(now + 60 * minute).toISOString(),
  eligibility: 'Everyone.',
  rules: 'The rules.',
  rulesVersion: '1.0',
};

test('the api refuses a request without an admin token', async () => {
  const res = await giveawaysHandler(new Request('https://admin.glitchrealm.ca/api/giveaways/list', { method: 'POST' }));
  assert.equal(res.status, 401);
});

test('the api saves a draft and keeps it private', async () => {
  const saved = await callApi(adminApi, 'save', formFields);
  assert.equal(saved.status, 200);
  assert.ok(saved.body.id);
  assert.equal(saved.body.record.status, 'scheduled');

  const stored = await db.collection('giveaway_admin').doc(saved.body.id).get();
  assert.equal(stored.exists, true);
  assert.equal('slug' in stored.data(), false);
  assert.equal((await db.collection('giveaways').get()).docs.length, 0);
});

test('the api publishes a giveaway and reports its address', async () => {
  const saved = await callApi(adminApi, 'save', formFields);
  const published = await callApi(adminApi, 'publish', { id: saved.body.id });
  assert.equal(published.status, 200);
  assert.equal(published.body.slug, 'admin-api-giveaway');
  assert.equal(published.body.url, 'https://glitchrealm.ca/giveaways/admin-api-giveaway');

  const listed = await callApi(adminApi, 'list', {});
  assert.equal(listed.body.authoring.length, 1);
  assert.equal(listed.body.published.length, 1);
  assert.equal(listed.body.authoring[0].slug, 'admin-api-giveaway');
  assert.equal(listed.body.published[0].title, 'Admin API Giveaway');
});

test('the api hides a published giveaway and keeps the address', async () => {
  const saved = await callApi(adminApi, 'save', formFields);
  await callApi(adminApi, 'publish', { id: saved.body.id });

  const hidden = await callApi(adminApi, 'set-status', { id: saved.body.id, status: 'draft' });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.slug, 'admin-api-giveaway');

  const publicDoc = await db.collection('giveaways').doc('admin-api-giveaway').get();
  assert.deepEqual(publicDoc.data(), { status: 'draft' });
});

test('the api refuses to delete a published giveaway', async () => {
  const saved = await callApi(adminApi, 'save', formFields);
  await callApi(adminApi, 'publish', { id: saved.body.id });

  const deleted = await callApi(adminApi, 'delete', { id: saved.body.id });
  assert.equal(deleted.status, 400);
  assert.match(deleted.body.error, /already published/);
});

test('the api deletes an unpublished draft', async () => {
  const saved = await callApi(adminApi, 'save', formFields);
  const deleted = await callApi(adminApi, 'delete', { id: saved.body.id });
  assert.equal(deleted.status, 200);
  assert.equal((await db.collection('giveaway_admin').doc(saved.body.id).get()).exists, false);
});

test('the api refuses an unknown status', async () => {
  const saved = await callApi(adminApi, 'save', formFields);
  const result = await callApi(adminApi, 'set-status', { id: saved.body.id, status: 'live' });
  assert.equal(result.status, 400);
});

test('the api refuses an incomplete giveaway at publication time', async () => {
  const saved = await callApi(adminApi, 'save', { ...formFields, title: '' });
  const published = await callApi(adminApi, 'publish', { id: saved.body.id });
  assert.equal(published.status, 400);
  assert.match(published.body.error, /Invalid title/);
});

test('a refused status change leaves the record as it was', async () => {
  const saved = await callApi(adminApi, 'save', formFields);
  await callApi(adminApi, 'publish', { id: saved.body.id });

  // An empty title makes the projection impossible.
  await db.collection('giveaway_admin').doc(saved.body.id).update({ title: '' });
  const refused = await callApi(adminApi, 'set-status', { id: saved.body.id, status: 'closed' });
  assert.equal(refused.status, 400);

  const record = await db.collection('giveaway_admin').doc(saved.body.id).get();
  assert.equal(record.data().status, 'scheduled');
});
