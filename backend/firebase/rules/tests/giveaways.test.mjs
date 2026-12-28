import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { generateKeyPair, SignJWT } from 'jose';
import { createEntryHandler } from '../../../../netlify/functions/giveaway-entry.mjs';
import { consumeGiveawayToken, createAppCheckVerifier } from '../../../../netlify/functions/lib/giveaway-app-check.mjs';
import { purgeExpiredGiveawayRecords, retryGiveawayConfirmations } from '../../../../netlify/functions/lib/giveaway-entry.mjs';
import { publishGiveaway } from '../../../../netlify/functions/lib/giveaway-publication.mjs';
import { giveawayStatus, DIRECTORY_STATUSES } from '../../../../js/giveaway-model.mjs';

const projectId = 'demo-glitchrealm-rules';
const origin = 'https://glitchrealm.ca';
const now = Date.UTC(2026, 11, 27, 12);
const minute = 60_000;
const slug = 'emulator-test';
const secret = '11'.repeat(32);
const sender = 'GlitchRealm Giveaways <giveaways@glitchrealm.ca>';
const draft = {
  status: 'scheduled',
  title: 'Emulator Test',
  description: 'Firestore emulator fixture only.',
  prizeName: 'Test prize',
  prizeDetails: 'Not a real giveaway.',
  providerName: 'Emulator',
  providerUrl: 'https://example.test/',
  coverUrl: '/assets/favicon-192.png',
  coverAlt: 'GlitchRealm',
  winnerCount: 1,
  retailValue: 10,
  currency: 'CAD',
  opensAt: Timestamp.fromMillis(now - minute),
  closesAt: Timestamp.fromMillis(now + 120 * minute),
  eligibility: 'Emulator tests only.',
  rules: 'Emulator tests only.',
  rulesVersion: 'test-v1',
};

let app;
let db;
let env;
let time;
let messages;
let failures;
let send;
let handle;
const base = {
  slug, email: ' Contestant@Example.Test ', displayName: 'Guest', country: 'CA',
  rulesVersion: draft.rulesVersion, eligible: true, acceptedRules: true,
};
const entries = () => db.collection('giveaway_private').doc(slug).collection('giveaway_entries');
const challenges = () => db.collection('giveaway_challenges');
const outbox = () => db.collection('giveaway_confirmation_outbox');

before(async () => {
  app = initializeApp({ projectId }, 'giveaway-emulator');
  db = getFirestore(app);
  env = await initializeTestEnvironment({
    projectId, firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') },
  });
});
beforeEach(async () => {
  await env.clearFirestore();
  await db.doc('giveaway_admin/emulator').set({ ...draft, confidentialPrizeKey: 'not public' });
  assert.equal((await publishGiveaway(db, 'emulator')).slug, slug);
  time = now;
  messages = [];
  failures = [];
  send = async (mail) => { messages.push(mail); };
  handle = createEntryHandler({
    getDb: () => db, attest: async (token) => token === 'emulator-attested',
    env: { GIVEAWAY_APPCHECK_SITE_KEY: 'emulator-only', GIVEAWAY_HMAC_KEY: secret, RESEND_API_KEY: 'not-a-key' },
    report: (stage) => failures.push(stage),
    sendEmail: (mail) => send(mail), clock: () => time,
  });
});
after(async () => {
  await env?.cleanup();
  if (app) await deleteApp(app);
});

async function post(payload, { ip = '192.0.2.20', token = 'emulator-attested', source = origin } = {}) {
  const response = await handle(new Request(`${origin}/.netlify/functions/giveaway-entry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: source, 'X-Firebase-AppCheck': token },
    body: JSON.stringify(payload),
  }), { ip });
  return { status: response.status, retry: response.headers.get('retry-after'), data: await response.json() };
}

const requestCode = (overrides = {}, options) => post({ ...base, ...overrides, action: 'request' }, options);
const verifyCode = (challengeId, code, overrides = {}, options) =>
  post({ ...base, ...overrides, challengeId, code, action: 'verify' }, options);
const lastCode = () => messages.at(-1).text.match(/\b\d{6}\b/)[0];

test('publishes stable unique URLs, never copies private data, and enforces document/query visibility', async () => {
  const guest = env.unauthenticatedContext().firestore();
  const clientAdmin = env.authenticatedContext('test-admin', { admin: true }).firestore();
  assert.equal((await assertSucceeds(getDoc(doc(guest, 'giveaways', slug)))).data().confidentialPrizeKey, undefined);
  await db.doc('giveaway_admin/another').set(draft);
  const second = await publishGiveaway(db, 'another');
  assert.match(second.slug, /^emulator-test-[0-9a-f]{16}$/);
  await db.doc('giveaway_admin/another').update({ title: 'Updated', status: 'archived', winnerLabels: ['Player G.'] });
  assert.equal((await publishGiveaway(db, 'another')).url, second.url);
  assert.equal((await assertSucceeds(getDoc(doc(guest, 'giveaways', second.slug)))).data().status, 'archived');
  assert.equal((await assertSucceeds(getDocs(query(collection(guest, 'giveaways'),
    where('status', 'in', DIRECTORY_STATUSES))))).size, 1);
  await assertFails(getDocs(collection(guest, 'giveaways')));
  await assertFails(getDocs(query(collection(guest, 'giveaways'), where('status', '==', 'archived'))));
  await db.doc('giveaway_admin/another').update({ status: 'draft' });
  await publishGiveaway(db, 'another');
  await assertFails(getDoc(doc(guest, 'giveaways', second.slug)));
  for (const path of [
    'giveaway_admin/emulator', 'giveaway_private/emulator-test',
    'giveaway_private/emulator-test/giveaway_entries/secret',
    'giveaway_challenges/secret',
    'giveaway_rate_limits/secret', 'giveaway_confirmation_outbox/secret',
  ]) {
    await assertFails(getDoc(doc(guest, path)));
    await assertFails(getDoc(doc(clientAdmin, path)));
    await assertFails(setDoc(doc(guest, path), { test: true }));
  }
  await assertFails(setDoc(doc(clientAdmin, 'giveaways', slug), { status: 'completed' }));
});

test('requires attestation, consent and an open giveaway on both requests', async () => {
  assert.equal((await requestCode({}, { token: 'bad-token' })).status, 403);
  assert.equal((await requestCode({}, { source: 'https://other.example' })).status, 403);
  assert.equal((await requestCode({ acceptedRules: false })).status, 400);
  assert.equal((await requestCode({ country: 'ZZ' })).status, 400);
  await db.doc(`giveaways/${slug}`).update({ opensAt: Timestamp.fromMillis(now + 1) });
  assert.equal((await requestCode()).status, 409);
  assert.equal(messages.length, 0);
  time += 1;
  const issued = await requestCode();
  const code = lastCode();
  assert.equal(issued.status, 200);
  await db.doc(`giveaways/${slug}`).update({ rulesVersion: 'test-v2' });
  assert.equal((await verifyCode(issued.data.challengeId, code)).status, 409);
  assert.equal((await verifyCode(issued.data.challengeId, code, { rulesVersion: 'test-v2' })).status, 400);
  await db.doc(`giveaways/${slug}`).update({ rulesVersion: draft.rulesVersion });
  time = draft.closesAt.toMillis();
  assert.equal((await verifyCode(issued.data.challengeId, code)).status, 409);
  assert.equal((await requestCode()).status, 409);
  assert.equal((await entries().get()).size, 0);
});

test('sends one code for concurrent requests and verifies exactly one normalized entry', async () => {
  const attempts = await Promise.all([requestCode(), requestCode({ email: 'contestant@example.test' })]);
  const issued = attempts.find(({ status }) => status === 200);
  assert.equal(attempts.find(({ status }) => status === 429)?.retry, '60');
  assert.ok(issued?.data.challengeId);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].from, sender);
  assert.equal(messages[0].to, 'contestant@example.test');
  const code = lastCode();
  assert.doesNotMatch(JSON.stringify(issued.data), /"code":/);
  const [stored] = (await challenges().get()).docs;
  assert.match(stored.data().codeHash, /^[a-f0-9]{64}$/);
  assert.equal(stored.data().code, undefined);
  assert.equal(stored.data().email, undefined);
  assert.equal((await entries().get()).size, 0);

  const responses = await Promise.all([
    verifyCode(issued.data.challengeId, code),
    verifyCode(issued.data.challengeId, code, { email: 'contestant@example.test' }),
  ]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 400]);
  assert.equal((await entries().get()).size, 1);
  const [saved] = (await entries().get()).docs;
  assert.equal(saved.data().email, 'contestant@example.test');
  assert.equal(saved.data().displayName, 'Guest');
  assert.equal(saved.data().country, 'CA');
  assert.equal(saved.data().rulesVersion, draft.rulesVersion);
  assert.equal((await stored.ref.get()).data().codeHash, undefined);
  assert.equal(messages.length, 2);
  const [verification, confirmation] = messages;
  for (const mail of messages) {
    assert.equal(mail.from, sender);
    assert.match(mail.html, /assets\/favicon-192\.png/);
    assert.match(mail.html, /https:\/\/legal.glitchrealm.ca\//);
    assert.match(mail.html, /https:\/\/glitchrealm.ca\/giveaways\/emulator-test/);
  }
  assert.match(verification.html, /expires in 10 minutes/);
  assert.match(confirmation.html, /Your entry is confirmed/);
  assert.equal((await outbox().get()).size, 0);
  time += minute;
  const replacement = await requestCode();
  assert.equal((await verifyCode(replacement.data.challengeId, lastCode())).data.alreadyEntered, true);
  assert.equal((await entries().get()).size, 1);
  assert.equal(messages.length, 3);
});

test('replacement, five guesses, expiry and recipient limits are enforced', async () => {
  const first = await requestCode();
  const oldCode = lastCode();
  time += minute;
  const replacement = await requestCode();
  const correct = lastCode();
  assert.notEqual(oldCode, correct);
  assert.equal((await verifyCode(first.data.challengeId, oldCode)).status, 400);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await verifyCode(replacement.data.challengeId, oldCode)).status, 400);
  }
  assert.equal((await verifyCode(replacement.data.challengeId, correct)).status, 400);
  time += minute;
  const expiring = await requestCode();
  time += 10 * minute;
  assert.equal((await verifyCode(expiring.data.challengeId, lastCode())).status, 400);
  assert.equal((await entries().get()).size, 0);
  assert.equal((await requestCode({}, { ip: '192.0.2.31' })).status, 200);
  time += minute;
  assert.equal((await requestCode({}, { ip: '192.0.2.32' })).status, 429);
});

test('a temporary confirmation delivery failure does not roll back entry; retries are idempotent', async () => {
  const issued = await requestCode();
  const code = lastCode();
  const attempted = [];
  send = async (mail) => {
    attempted.push(mail.idempotencyKey);
    throw new Error('test failure');
  };
  assert.equal((await verifyCode(issued.data.challengeId, code)).status, 200);
  assert.deepEqual(failures, ['confirmation-email']);
  assert.equal((await entries().get()).size, 1);
  assert.equal((await outbox().get()).size, 1);

  time += 2 * minute;
  const options = {
    clock: () => time,
    sendEmail: async (mail) => { attempted.push(mail.idempotencyKey); messages.push(mail); },
  };
  await Promise.all([retryGiveawayConfirmations(db, options), retryGiveawayConfirmations(db, options)]);
  assert.equal(attempted.length, 2);
  assert.equal(attempted[0], attempted[1]);
  assert.equal((await outbox().get()).size, 0);
});

test('schedule boundaries automatically change display and entry status', () => {
  assert.equal(giveawayStatus(draft, draft.opensAt.toMillis() - 1), 'scheduled');
  assert.equal(giveawayStatus(draft, draft.opensAt.toMillis()), 'active');
  assert.equal(giveawayStatus(draft, draft.closesAt.toMillis()), 'closed');
  for (const status of ['draft', 'closed', 'drawing', 'completed', 'cancelled', 'archived']) {
    assert.equal(giveawayStatus({ ...draft, status }, now), status);
  }
});

test('scheduled cleanup removes expired operational records without Firestore TTL', async () => {
  const limits = db.collection('giveaway_rate_limits');
  await Promise.all([
    challenges().doc('expired').set({ expiresAt: Timestamp.fromMillis(now) }),
    challenges().doc('current').set({ expiresAt: Timestamp.fromMillis(now + 1) }),
    limits.doc('expired').set({ resetAt: Timestamp.fromMillis(now) }),
    outbox().doc('expired').set({ purgeAt: Timestamp.fromMillis(now) }),
    entries().doc('retained').set({ verifiedAt: Timestamp.fromMillis(now - minute) }),
  ]);
  await purgeExpiredGiveawayRecords(db, now);
  assert.deepEqual((await challenges().get()).docs.map((entry) => entry.id), ['current']);
  assert.equal((await limits.get()).size, 0);
  assert.equal((await outbox().get()).size, 0);
  assert.equal((await entries().get()).size, 1);
});

test('App Check accepts only fresh main-app tokens and rejects replay', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const claims = {
    iss: 'https://firebaseappcheck.googleapis.com/332039027753',
    aud: ['projects/332039027753', 'projects/shared-sign-in'],
    sub: '1:332039027753:web:aa7c6877d543bb90363038',
    exp: Math.floor(Date.now() / 1000) + 600,
  };
  const issue = (overrides = {}) => new SignJWT({ ...claims, ...overrides })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' }).sign(privateKey);
  const consumed = new Set();
  const verify = createAppCheckVerifier({
    keys: publicKey,
    consume(token) {
      if (consumed.has(token)) return false;
      consumed.add(token);
      return true;
    },
  });
  assert.equal(await verify(await issue({ sub: 'another-app' })), false);
  assert.equal(await verify(await issue({ aud: 'projects/1234' })), false);
  assert.equal(await verify(await issue({ exp: 1 })), false);
  assert.equal(consumed.size, 0);
  const valid = await issue();
  assert.equal(await verify(valid), true);
  assert.equal(await verify(valid), false);
});

test('Firestore App Check replay records are atomic and expire without persisting a token', async () => {
  const expiration = Math.floor(now / 1000) + 30;
  const results = await Promise.all([consumeGiveawayToken(db, 'signed-fixture', expiration),
    consumeGiveawayToken(db, 'signed-fixture', expiration)]);
  assert.deepEqual(results.sort(), [false, true]);
  const [record] = (await db.collection('giveaway_rate_limits').get()).docs;
  assert.match(record.id, /^appcheck_[a-f0-9]{64}$/);
  assert.equal(record.get('resetAt').toMillis(), expiration * 1000);
  assert.equal(Object.keys(record.data()).sort().join(','), 'count,resetAt');
  await purgeExpiredGiveawayRecords(db, expiration * 1000);
  assert.equal((await record.ref.get()).exists, false);
});
