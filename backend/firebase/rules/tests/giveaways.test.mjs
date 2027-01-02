import assert from 'node:assert/strict';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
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
import { createAdminGiveawaysHandler } from '../../../../netlify/functions/admin-giveaways.mjs';
import { DEFAULT_CLAIM_PAGE } from '../../../../netlify/functions/lib/giveaway-claims.mjs';
import { openGiveawayPrize } from '../../../../netlify/functions/lib/giveaway-prizes.mjs';

const projectId = 'demo-glitchrealm-rules';
const origin = 'https://glitchrealm.ca';
const now = Date.UTC(2026, 11, 27, 12);
const minute = 60_000;
const slug = 'emulator-test';
const secret = '11'.repeat(32);
const vaultKey = '22'.repeat(32);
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
let runtimeEnv;
const claimAccesses = new Map();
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
  claimAccesses.clear();
  await env.clearFirestore();
  await db.doc('giveaway_admin/emulator').set({ ...draft, confidentialPrizeKey: 'not public' });
  assert.equal((await publishGiveaway(db, 'emulator')).slug, slug);
  time = now;
  messages = [];
  failures = [];
  send = async (mail) => { messages.push(mail); };
  runtimeEnv = { GIVEAWAY_APPCHECK_SITE_KEY: 'emulator-only', GIVEAWAY_HMAC_KEY: secret,
    RESEND_API_KEY: 'not-a-key', GLITCHREALM_GIVEAWAY_VAULT_KEY: vaultKey };
  handle = createEntryHandler({
    getDb: () => db, attest: async (token) => token === 'emulator-attested',
    env: runtimeEnv,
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
    'giveaway_claims/secret', 'giveaway_email_records/secret', 'giveaway_operational_totals/all',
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

function adminHandler(authorized = true) {
  return createAdminGiveawaysHandler({ getDb: () => db, authorize: async () => authorized ? { uid: 'operator' } : null,
    clock: () => time, sendEmail: (mail) => send(mail), report: (stage) => failures.push(stage),
    vaultKey: runtimeEnv.GLITCHREALM_GIVEAWAY_VAULT_KEY });
}
async function adminPost(body, authorized = true) {
  const response = await adminHandler(authorized)(new Request(`${origin}/.netlify/functions/admin-giveaways`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ slug, ...body }),
  }));
  return { status: response.status, data: await response.json() };
}
async function prepareWinner() {
  const issued = await requestCode();
  await verifyCode(issued.data.challengeId, lastCode());
  const entry = (await entries().get()).docs[0];
  await db.doc(`giveaways/${slug}`).update({ status: 'closed' });
  return entry;
}
const invite = (entryId, extra = {}) => adminPost({ action: 'invite', entryId,
  expiresAt: new Date(time + 24 * 60 * minute).toISOString(), ...extra });
const lastClaimToken = () => messages.findLast(mail => mail.idempotencyKey.startsWith('giveaway-invitation/')).text.match(/claim-prize#([A-Za-z0-9_-]{43})/)[1];
async function authenticateClaim(token) {
  if (!claimAccesses.has(token)) claimAccesses.set(token, (async () => {
    const issued = await post({ action: 'claim-request-code', token });
    if (issued.status !== 200) return issued;
    const code = messages.findLast(mail => mail.idempotencyKey === `giveaway-claim-code/${issued.data.challengeId}`).text.match(/Prize access code: (\d{6})/)[1];
    return post({ action: 'claim-verify-code', token, challengeId: issued.data.challengeId, code });
  })());
  const proof = await claimAccesses.get(token);
  if (!proof.data.verificationToken) claimAccesses.delete(token);
  return proof;
}
async function claimPost(token, action = 'claim', accepted = true) {
  const proof = await authenticateClaim(token);
  if (proof.status !== 200) return proof;
  return post({ token, action, accepted, verificationToken: proof.data.verificationToken });
}

test('account-free claims are atomic, non-consuming on preview, and email a prize exactly once', async () => {
  const entry = await prepareWinner();
  assert.equal((await invite(entry.id, { secret: 'PRIVATE-PRIZE-123' })).status, 200);
  const token = lastClaimToken();
  const [claim] = (await db.collection('giveaway_claims').get()).docs;
  assert.notEqual(claim.id, token);
  assert.equal(claim.data().token, undefined);
  assert.equal((await claimPost(token, 'claim-info')).data.claimed, false);
  assert.equal((await entry.ref.get()).data().claimedAt, undefined);
  assert.equal((await claimPost(token, 'claim', false)).status, 400);
  const attempts = await Promise.all([claimPost(token), claimPost(token)]);
  assert.deepEqual(attempts.map(result => result.status), [200, 200]);
  assert.equal(attempts.filter(result => result.data.alreadyClaimed === false).length, 1);
  const prizeMail = messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/'));
  assert.equal(prizeMail.length, 1);
  assert.equal(prizeMail[0].from, sender);
  assert.match(prizeMail[0].text, /PRIVATE-PRIZE-123/);
  assert.match(prizeMail[0].html, /favicon-192.png/);
  assert.equal((await entry.ref.get()).data().claimedAt.toMillis(), time);
  assert.equal((await entry.ref.get()).data().deliveryStatus, 'accepted');
  assert.doesNotMatch(JSON.stringify(attempts), /PRIVATE-PRIZE|contestant@example/);
  assert.equal((await db.doc(`giveaway_private/${slug}/operations/totals`).get()).data().prizeClaims, 1);
  assert.equal((await outbox().get()).size, 0);
  const records = (await db.collection('giveaway_email_records').get()).docs.map(doc => doc.data());
  assert.deepEqual(records.map(record => record.kind).sort(), ['claim_verification', 'confirmation', 'invitation', 'prize', 'verification']);
  assert.ok(records.every(record => record.status === 'accepted'));
  assert.doesNotMatch(JSON.stringify(records), new RegExp(token));
  assert.doesNotMatch(JSON.stringify(records), /PRIVATE-PRIZE/);
});

test('winner limits, verification, closed entries and admin authorization are enforced', async () => {
  const entry = await prepareWinner();
  assert.equal((await adminPost({ action: 'save-claim-page', claimPage: DEFAULT_CLAIM_PAGE }, false)).status, 403);
  assert.equal((await invite('00'.repeat(32))).status, 404);
  await db.doc(`giveaways/${slug}`).update({ status: 'active' });
  assert.equal((await invite(entry.id)).status, 409);
  await db.doc(`giveaways/${slug}`).update({ status: 'closed' });
  assert.equal((await invite(entry.id, { expiresAt: new Date(time - 1).toISOString() })).status, 400);
  const extraEntry = entries().doc('00'.repeat(32));
  await extraEntry.set({ ...entry.data(), email: 'second@example.test' });
  const results = await Promise.all([invite(entry.id), invite(extraEntry.id)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  assert.equal((await db.collection('giveaway_claims').get()).size, 1);
});

test('expired, revoked, unknown and cancelled claim links cannot claim prizes', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const first = lastClaimToken();
  assert.equal((await claimPost('x'.repeat(43))).status, 404);
  assert.equal((await claimPost('../invalid')).status, 400);
  time += 24 * 60 * minute;
  assert.equal((await claimPost(first)).status, 410);
  assert.equal((await adminPost({ action: 'revoke', entryId: entry.id })).status, 200);
  assert.equal((await claimPost(first)).status, 409);
  assert.equal((await invite(entry.id)).status, 200);
  const second = lastClaimToken();
  assert.notEqual(first, second);
  await db.doc(`giveaways/${slug}`).update({ status: 'cancelled' });
  assert.equal((await claimPost(second)).status, 409);
  assert.equal((await entry.ref.get()).data().claimedAt, undefined);
  assert.equal((await db.doc(`giveaway_private/${slug}`).get()).data().selectedWinnerCount, 1);
});

test('claim page authoring, private admin timestamps and manual fulfilment work without sending a digital prize', async () => {
  const entry = await prepareWinner();
  const custom = { ...DEFAULT_CLAIM_PAGE, heading: 'Your exclusive reward', instructions: '<b>Plain text, no executable HTML</b>' };
  assert.equal((await adminPost({ action: 'save-claim-page', claimPage: custom })).status, 200);
  assert.equal((await adminPost({ action: 'save-claim-page', claimPage: { heading: 'incomplete' } })).status, 400);
  await invite(entry.id);
  const token = lastClaimToken();
  assert.equal((await claimPost(token, 'claim-info')).data.instructions, custom.instructions);
  assert.equal((await claimPost(token)).data.heading, custom.heading);
  assert.equal((await entry.ref.get()).data().deliveryStatus, 'manual_pending');
  assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length, 0);
  assert.equal((await adminPost({ action: 'revoke', entryId: entry.id })).status, 409);
  assert.equal((await adminPost({ action: 'mark-delivered', entryId: entry.id })).status, 200);
  const response = await adminHandler()(new Request(`${origin}/.netlify/functions/admin-giveaways?slug=${slug}`));
  assert.equal(response.status, 200);
  const row = (await response.json()).entries[0];
  assert.equal(row.claimedAt, new Date(time).toISOString());
  assert.equal(row.deliveredAt, new Date(time).toISOString());
  assert.equal(row.deliveryStatus, 'manual_delivered');
  assert.equal((await db.doc(`giveaways/${slug}`).get()).data().claimPage, undefined);
});

test('Firebase operational counters include verification, failures, entries and proven duplicates', async () => {
  const issued = await requestCode();
  const code = lastCode();
  assert.equal((await verifyCode(issued.data.challengeId, code === '000000' ? '000001' : '000000')).status, 400);
  assert.equal((await verifyCode(issued.data.challengeId, code)).status, 200);
  time += minute;
  const again = await requestCode();
  assert.equal((await verifyCode(again.data.challengeId, lastCode())).data.alreadyEntered, true);
  const totals = (await db.doc(`giveaway_private/${slug}/operations/totals`).get()).data();
  assert.equal(totals.verificationRequests, 2);
  assert.equal(totals.successfulVerifications, 2);
  assert.equal(totals.completedEntries, 1);
  assert.equal(totals.duplicateAttempts, 1);
  assert.equal(totals.failedAttempts, 1);
  assert.doesNotMatch(JSON.stringify(totals), /example|192\.0\.2|codeHash/);
});

test('failed prize sends retain the claim and retry with a stable provider idempotency key', async () => {
  const entry = await prepareWinner();
  await invite(entry.id, { secret: 'RETRY-PRIZE' });
  const token = lastClaimToken();
  await authenticateClaim(token);
  send = async (mail) => { messages.push(mail); throw new Error('provider unavailable'); };
  assert.equal((await claimPost(token)).status, 200);
  assert.equal((await entry.ref.get()).data().claimStatus, 'claimed');
  const jobs = await outbox().get();
  assert.equal(jobs.size, 1);
  const record = db.collection('giveaway_email_records').doc(jobs.docs[0].id);
  assert.equal((await record.get()).data().status, 'retrying');
  const key = messages.at(-1).idempotencyKey;
  time += 3 * minute;
  send = async (mail) => { messages.push(mail); return { id: 'resend-test-id' }; };
  await retryGiveawayConfirmations(db, { clock: () => time, sendEmail: send });
  assert.equal(messages.at(-1).idempotencyKey, key);
  assert.equal((await record.get()).data().providerId, 'resend-test-id');
  assert.equal((await entry.ref.get()).data().deliveryStatus, 'accepted');
  assert.equal((await outbox().get()).size, 0);
});

test('claim requests require same-origin App Check and rate limit invalid capabilities', async () => {
  assert.equal((await post({ action: 'claim', token: 'x'.repeat(43) }, { token: 'bad-token' })).status, 403);
  assert.equal((await post({ action: 'claim', token: 'x'.repeat(43) }, { source: 'https://other.example' })).status, 403);
  for (let i = 0; i < 60; i++) assert.equal((await claimPost('x'.repeat(43))).status, 404);
  assert.equal((await claimPost('x'.repeat(43))).status, 429);
});

test('expired invitation and prize jobs retain failure history without sending beyond the retry window', async () => {
  const entry = await prepareWinner();
  send = async () => { throw new Error('provider unavailable'); };
  await invite(entry.id, { expiresAt: new Date(time + minute).toISOString() });
  let jobs = await outbox().get();
  assert.equal(jobs.size, 1);
  const invitationId = jobs.docs[0].id;
  time += 3 * minute;
  send = async () => { throw new Error('expired invitation must not be sent'); };
  await retryGiveawayConfirmations(db, { clock: () => time, sendEmail: send });
  assert.equal((await outbox().get()).size, 0);
  assert.equal((await db.collection('giveaway_email_records').doc(invitationId).get()).data().status, 'expired');
  await adminPost({ action: 'revoke', entryId: entry.id });
  send = async (mail) => { messages.push(mail); };
  await invite(entry.id, { secret: 'EXPIRING-PRIZE' });
  const token = lastClaimToken();
  await authenticateClaim(token);
  send = async () => { throw new Error('provider unavailable'); };
  await claimPost(token);
  jobs = await outbox().get();
  assert.equal(jobs.size, 1);
  const prizeId = jobs.docs[0].id;
  time += 24 * 60 * minute;
  await purgeExpiredGiveawayRecords(db, time);
  assert.equal((await outbox().get()).size, 0);
  assert.equal((await db.collection('giveaway_email_records').doc(prizeId).get()).data().status, 'expired');
  assert.equal((await entry.ref.get()).data().claimStatus, 'claimed');
  assert.equal((await entry.ref.get()).data().deliveryStatus, 'expired');
});

// Matches the separate Admin Portal's AES-GCM envelope and original-path AAD.
async function assignVaultPrize(entry, { type = 'license_key', details = 'VAULT-PRIZE-FOR-THIS-WINNER', prizeId = 'fixture-prize' } = {}) {
  const prize = db.doc(`giveaway_admin/emulator/prizes/${prizeId}`);
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', Buffer.from(vaultKey, 'hex'), iv);
  cipher.setAAD(Buffer.from(prize.path));
  const ciphertext = Buffer.concat([cipher.update(details, 'utf8'), cipher.final()]);
  const encrypted = { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') };
  await db.doc(`giveaway_private/${slug}/giveaway_draws/primary`).set({ winners: [{ id: entry.id, displayName: 'Guest' }] });
  await prize.set({ type, label: 'Assigned prize from Admin Portal', assignedEntryId: entry.id, encrypted,
    createdAt: Timestamp.fromMillis(time), createdBy: 'fixture-operator' });
  const assignment = db.doc(`giveaway_private/${slug}/winner_prizes/${entry.id}`);
  await assignment.set({ authoringId: 'emulator', prizeId, status: 'reserved_not_sent', assignedAt: Timestamp.fromMillis(time), assignedBy: 'fixture-operator' });
  return { prize, assignment, encrypted, details };
}

test('decrypts an interoperable fixture produced by the actual separate Admin Portal vault', () => {
  const reward = { source: 'admin_vault', authoringId: 'emulator', prizeId: 'portal-fixture',
    type: 'license_key', label: 'Interop fixture', encrypted: { version: 1, iv: 'OFjkDKldE/bz/5PC',
      tag: '6II/OQkcpUavCUy+iaEUcQ==', ciphertext: 'CFCoLsZnNyACk9/U5Az9GPtVu5RThVw3' } };
  assert.equal(openGiveawayPrize(reward, vaultKey), 'ADMIN-VAULT-FIXTURE-ONLY');
  assert.throws(() => openGiveawayPrize(reward, '33'.repeat(32)), /temporarily unavailable/);
  assert.throws(() => openGiveawayPrize({ ...reward, prizeId: 'another-document' }, vaultKey), /temporarily unavailable/);
  assert.throws(() => openGiveawayPrize({ ...reward, encrypted: { ...reward.encrypted, tag: Buffer.alloc(16).toString('base64') } }, vaultKey), /temporarily unavailable/);
});

test('uses the Admin Portal assignment, reveals details only after claiming and emails exactly once', async () => {
  const entry = await prepareWinner();
  const fixture = await assignVaultPrize(entry);
  assert.equal((await invite(entry.id)).status, 200);
  const token = lastClaimToken();
  assert.doesNotMatch(messages.at(-1).text, /VAULT-PRIZE-FOR-THIS-WINNER/);
  const preview = await claimPost(token, 'claim-info');
  assert.deepEqual(preview.data.reward, { type: 'license_key', label: 'Assigned prize from Admin Portal' });
  assert.equal(preview.data.deliveryMode, 'email');
  assert.doesNotMatch(JSON.stringify(preview.data), /VAULT-PRIZE|encrypted|ciphertext|authoringId|prizeId/);
  assert.equal((await fixture.assignment.get()).data().status, 'invited');
  const attempts = await Promise.all([claimPost(token), claimPost(token)]);
  assert.deepEqual(attempts.map(result => result.status), [200, 200]);
  assert.equal(attempts.filter(result => result.data.alreadyClaimed === false).length, 1);
  assert.ok(attempts.every(result => result.data.reward.details === fixture.details));
  assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length, 1);
  assert.match(messages.at(-1).text, /VAULT-PRIZE-FOR-THIS-WINNER/);
  assert.equal((await claimPost(token, 'claim-info')).data.reward.details, fixture.details);
  assert.equal((await fixture.assignment.get()).data().status, 'claimed');
  assert.equal((await fixture.assignment.get()).data().claimedAt.toMillis(), time);
  assert.equal((await fixture.prize.get()).data().claimedAt.toMillis(), time);
  assert.equal((await fixture.prize.get()).data().deliveryStatus, 'accepted');
  assert.equal((await entry.ref.get()).data().prizeId, fixture.prize.id);
  const stored = [...(await db.collection('giveaway_claims').get()).docs, ...(await db.collection('giveaway_email_records').get()).docs];
  assert.doesNotMatch(JSON.stringify(stored.map(doc => doc.data())), /VAULT-PRIZE-FOR-THIS-WINNER/);
  for (const client of [env.unauthenticatedContext().firestore(), env.authenticatedContext('fixture-admin', { admin: true }).firestore()]) {
    await assertFails(getDoc(doc(client, fixture.prize.path)));
    await assertFails(getDoc(doc(client, fixture.assignment.path)));
  }
});

test('missing or incorrect vault keys never consume the claim; a corrected configuration can retry', async () => {
  const entry = await prepareWinner();
  await assignVaultPrize(entry);
  runtimeEnv.GLITCHREALM_GIVEAWAY_VAULT_KEY = null;
  assert.equal((await invite(entry.id)).status, 503);
  assert.equal((await db.collection('giveaway_claims').get()).size, 0);
  runtimeEnv.GLITCHREALM_GIVEAWAY_VAULT_KEY = vaultKey;
  await invite(entry.id);
  const token = lastClaimToken();
  for (const key of [null, '33'.repeat(32)]) {
    runtimeEnv.GLITCHREALM_GIVEAWAY_VAULT_KEY = key;
    assert.equal((await claimPost(token)).status, 503);
    assert.equal((await entry.ref.get()).data().claimStatus, 'invited');
    assert.equal((await entry.ref.get()).data().claimedAt, undefined);
    assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length, 0);
  }
  runtimeEnv.GLITCHREALM_GIVEAWAY_VAULT_KEY = vaultKey;
  assert.equal((await claimPost(token)).status, 200);
});

test('vault assignments enforce giveaway ownership, draw membership, winner binding and immutable prize contents', async () => {
  const entry = await prepareWinner();
  const fixture = await assignVaultPrize(entry);
  await fixture.assignment.update({ authoringId: 'another-campaign' });
  assert.equal((await invite(entry.id)).status, 409);
  await fixture.assignment.update({ authoringId: 'emulator' });
  assert.equal((await invite(entry.id, { secret: 'DO-NOT-OVERRIDE-VAULT' })).status, 409);
  await db.doc(`giveaway_private/${slug}/giveaway_draws/primary`).update({ winners: [] });
  assert.equal((await invite(entry.id)).status, 409);
  await db.doc(`giveaway_private/${slug}/giveaway_draws/primary`).update({ winners: [{ id: entry.id }] });
  await invite(entry.id);
  const token = lastClaimToken();
  await fixture.prize.update({ assignedEntryId: '0'.repeat(64) });
  assert.equal((await claimPost(token)).status, 409);
  await fixture.prize.update({ assignedEntryId: entry.id, 'encrypted.ciphertext': 'altered' });
  assert.equal((await claimPost(token)).status, 409);
  assert.equal((await entry.ref.get()).data().claimedAt, undefined);
  await fixture.prize.update({ encrypted: fixture.encrypted });
  const result = await post({ action: 'claim', accepted: true, token,
    verificationToken: (await authenticateClaim(token)).data.verificationToken,
    prizeId: 'forged-prize', authoringId: 'forged-campaign' });
  assert.equal(result.status, 200);
  assert.equal(result.data.reward.details, fixture.details);
});

test('existing invitation links pick up the winner’s subsequently assigned vault prize', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  const fixture = await assignVaultPrize(entry, { type: 'redemption_link', details: 'https://example.test/redeem/private-fixture' });
  assert.equal((await claimPost(token, 'claim-info')).data.reward.type, 'redemption_link');
  const result = await claimPost(token);
  assert.equal(result.status, 200);
  assert.equal(result.data.reward.details, fixture.details);
  assert.equal((await entry.ref.get()).data().deliveryStatus, 'accepted');
});

test('revocation preserves a vault reservation and replacement invitations remain tied to the same prize', async () => {
  const entry = await prepareWinner();
  const fixture = await assignVaultPrize(entry);
  await invite(entry.id);
  const original = lastClaimToken();
  assert.equal((await adminPost({ action: 'revoke', entryId: entry.id })).status, 200);
  assert.equal((await fixture.assignment.get()).data().status, 'reserved_not_sent');
  assert.equal((await fixture.assignment.get()).data().claimId, undefined);
  assert.equal((await fixture.prize.get()).data().assignedEntryId, entry.id);
  await invite(entry.id);
  assert.equal((await claimPost(original)).status, 409);
  assert.equal((await claimPost(lastClaimToken())).data.reward.details, fixture.details);
});

test('vault email retries retain only encrypted details and use the same delivery identity', async () => {
  const entry = await prepareWinner();
  const fixture = await assignVaultPrize(entry);
  await invite(entry.id);
  const token = lastClaimToken();
  await authenticateClaim(token);
  send = async mail => { messages.push(mail); throw new Error('fixture provider unavailable'); };
  const result = await claimPost(token);
  assert.equal(result.status, 200);
  assert.equal(result.data.reward.details, fixture.details);
  const jobs = await outbox().get();
  assert.equal(jobs.size, 1);
  assert.ok(jobs.docs[0].data().reward.encrypted);
  assert.equal(jobs.docs[0].data().secret, undefined);
  assert.doesNotMatch(JSON.stringify(jobs.docs[0].data()), /VAULT-PRIZE-FOR-THIS-WINNER/);
  const key = messages.at(-1).idempotencyKey;
  time += 3 * minute;
  send = async mail => { messages.push(mail); return { id: 'vault-retry-fixture' }; };
  await retryGiveawayConfirmations(db, { clock: () => time, sendEmail: send, vaultKey });
  assert.equal(messages.at(-1).idempotencyKey, key);
  assert.equal((await fixture.assignment.get()).data().deliveryStatus, 'accepted');
  assert.equal((await fixture.prize.get()).data().deliveryAcceptedAt.toMillis(), time);
  assert.equal((await outbox().get()).size, 0);
});

test('previously confirmed manual claims attach their Portal prize once without changing claim time or counters', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  assert.equal((await claimPost(token)).status, 200);
  const originalTime = time;
  time += 2 * minute;
  const fixture = await assignVaultPrize(entry);
  const responses = await Promise.all([claimPost(token, 'claim-info'), claimPost(token, 'claim-info')]);
  assert.ok(responses.every(result => result.status === 200 && result.data.reward.details === fixture.details));
  assert.equal((await entry.ref.get()).data().claimedAt.toMillis(), originalTime);
  assert.equal((await fixture.assignment.get()).data().claimedAt.toMillis(), originalTime);
  assert.equal((await db.doc(`giveaway_private/${slug}/operations/totals`).get()).data().prizeClaims, 1);
  assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length, 1);
  assert.equal((await outbox().get()).size, 0);
});

const requestClaimCode = (token, extra = {}, options) => post({ ...extra, action: 'claim-request-code', token }, options);
const claimCodeFor = (issued) => messages.findLast(mail => mail.idempotencyKey === `giveaway-claim-code/${issued.data.challengeId}`).text.match(/Prize access code: (\d{6})/)[1];
const verifyClaimCode = (token, issued, code = claimCodeFor(issued)) => post({ action: 'claim-verify-code', token, challengeId: issued.data.challengeId, code });
const privateClaimPost = (token, proof, action = 'claim-info', extra = {}) => post({ ...extra, action, token, verificationToken: proof.data.verificationToken });

test('a forwarded invitation alone exposes no private data, cannot claim, and cannot reveal a previously claimed vault prize', async () => {
  const entry = await prepareWinner();
  await assignVaultPrize(entry);
  await invite(entry.id);
  const token = lastClaimToken();
  const before = messages.length;
  assert.deepEqual((await post({ action: 'claim-info', token })).data, { verificationRequired: true });
  assert.equal((await post({ action: 'claim', token, accepted: true })).status, 403);
  assert.equal(messages.length, before);
  assert.equal((await entry.ref.get()).data().claimStatus, 'invited');
  assert.equal((await challenges().where('kind', '==', 'claim_access').get()).size, 0);
  assert.equal((await outbox().get()).size, 0);
  assert.equal((await claimPost(token)).status, 200);
  const after = messages.length;
  assert.deepEqual((await post({ action: 'claim-info', token })).data, { verificationRequired: true });
  const invalidProof = await post({ action: 'claim-info', token, verificationToken: 'x'.repeat(43) });
  assert.equal(invalidProof.status, 403);
  assert.doesNotMatch(JSON.stringify(invalidProof), /VAULT-PRIZE|Assigned prize|emulator-test|ciphertext/);
  assert.equal((await post({ action: 'claim', token, accepted: true })).status, 403);
  assert.equal(messages.length, after);
});

test('claim codes are sent only to the verified entry email with branded sender and no code in API/history', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  const issued = await requestClaimCode(token, { email: 'attacker@example.test', to: 'attacker@example.test' });
  assert.equal(issued.status, 200);
  const mail = messages.at(-1);
  const code = claimCodeFor(issued);
  assert.equal(mail.to, 'contestant@example.test');
  assert.equal(mail.from, sender);
  assert.match(mail.html, /favicon-192.png/);
  assert.match(mail.text, /Do not share this code/);
  assert.doesNotMatch(JSON.stringify(issued.data), new RegExp(code));
  assert.doesNotMatch(mail.text, new RegExp(token));
  const [pending] = (await challenges().where('kind', '==', 'claim_access').get()).docs;
  assert.equal(pending.data().code, undefined);
  assert.equal(pending.data().email, undefined);
  assert.match(pending.data().codeHash, /^[a-f0-9]{64}$/);
  const record = await db.collection('giveaway_email_records').doc(`claim-code_${issued.data.challengeId}`).get();
  assert.equal(record.data().kind, 'claim_verification');
  assert.equal(record.data().status, 'accepted');
  assert.equal(record.data().code, undefined);
  assert.equal(record.data().html, undefined);
});

test('verification consumes each claim code atomically once and issues a separate email/claim-bound access proof', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  const issued = await requestClaimCode(token);
  const code = claimCodeFor(issued);
  const attempts = await Promise.all([verifyClaimCode(token, issued, code), verifyClaimCode(token, issued, code)]);
  assert.deepEqual(attempts.map(result => result.status).sort(), [200, 400]);
  const proof = attempts.find(result => result.status === 200);
  assert.match(proof.data.verificationToken, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(proof.data.verified, true);
  assert.equal((await verifyClaimCode(token, issued, code)).status, 400);
  assert.equal((await entry.ref.get()).data().claimedAt, undefined);
  assert.equal((await privateClaimPost(token, proof)).data.emailVerified, true);
  const persisted = [...(await challenges().get()).docs, ...(await db.collection('giveaway_rate_limits').get()).docs];
  assert.ok(persisted.every(doc => !JSON.stringify(doc.data()).includes(proof.data.verificationToken)));
  assert.equal((await challenges().where('kind', '==', 'claim_access').get()).docs[0].data().codeHash, undefined);
  const totals = (await db.doc(`giveaway_private/${slug}/operations/totals`).get()).data();
  assert.equal(totals.claimVerificationRequests, 1);
  assert.equal(totals.claimSuccessfulVerifications, 1);
  assert.equal(totals.prizeClaims, undefined);
});

test('claim-code cooldown, resend replacement, five guesses and recipient hourly budget are enforced', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  const original = await requestClaimCode(token);
  const oldCode = claimCodeFor(original);
  assert.equal((await requestClaimCode(token)).status, 429);
  time += minute;
  const replacement = await requestClaimCode(token);
  const code = claimCodeFor(replacement);
  assert.notEqual(code, oldCode);
  assert.equal((await verifyClaimCode(token, original, oldCode)).status, 400);
  const incorrect = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await verifyClaimCode(token, replacement, incorrect)).status, 400);
  assert.equal((await verifyClaimCode(token, replacement, code)).status, 400);
  assert.equal((await post({ action: 'claim', token, accepted: true })).status, 403);
  for (let i = 0; i < 2; i++) { time += minute; assert.equal((await requestClaimCode(token)).status, 200); }
  time += minute;
  assert.equal((await requestClaimCode(token, {}, { ip: '192.0.2.21' })).status, 429);
  assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-claim-code/')).length, 4);
});

test('claim-code IP and global send budgets reject requests without sending mail', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  const hmac = (...parts) => createHmac('sha256', Buffer.from(secret, 'hex')).update(JSON.stringify(parts)).digest('hex');
  const bucket = name => db.collection('giveaway_rate_limits').doc(hmac(...name));
  const ip = bucket(['claim-send-ip', '192.0.2.20']);
  const global = bucket(['claim-send-global']);
  const count = messages.length;
  await ip.set({ count: 20, resetAt: Timestamp.fromMillis(time + 60 * minute) });
  assert.equal((await requestClaimCode(token)).status, 429);
  await ip.delete();
  await global.set({ count: 240, resetAt: Timestamp.fromMillis(time + 60 * minute) });
  assert.equal((await requestClaimCode(token)).status, 429);
  assert.equal(messages.length, count);
});

test('claim codes and authenticated access expire; already-claimed secrets require fresh verification again', async () => {
  const entry = await prepareWinner();
  await assignVaultPrize(entry);
  await invite(entry.id);
  const token = lastClaimToken();
  const expired = await requestClaimCode(token);
  const expiredCode = claimCodeFor(expired);
  time += 10 * minute;
  assert.equal((await verifyClaimCode(token, expired, expiredCode)).status, 400);
  const issued = await requestClaimCode(token);
  const proof = await verifyClaimCode(token, issued);
  assert.equal((await privateClaimPost(token, proof, 'claim', { accepted: true })).status, 200);
  assert.match((await privateClaimPost(token, proof)).data.reward.details, /VAULT-PRIZE/);
  const sent = messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length;
  time += 10 * minute;
  const denied = await privateClaimPost(token, proof);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(JSON.stringify(denied), /VAULT-PRIZE/);
  const fresh = await requestClaimCode(token);
  const freshProof = await verifyClaimCode(token, fresh);
  assert.match((await privateClaimPost(token, freshProof)).data.reward.details, /VAULT-PRIZE/);
  assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length, sent);
});

test('a verified access token cannot be transferred to another invitation or survive a winner-email change', async () => {
  const entry = await prepareWinner();
  const second = entries().doc('b'.repeat(64));
  await second.set({ ...entry.data(), email: 'second@example.test' });
  await db.doc(`giveaways/${slug}`).update({ winnerCount: 2 });
  await invite(entry.id);
  const firstToken = lastClaimToken();
  const issued = await requestClaimCode(firstToken);
  const proof = await verifyClaimCode(firstToken, issued);
  await invite(second.id);
  const secondToken = lastClaimToken();
  assert.equal((await privateClaimPost(secondToken, proof, 'claim', { accepted: true })).status, 403);
  assert.equal((await privateClaimPost(secondToken, proof)).status, 403);
  await entry.ref.update({ email: 'changed@example.test' });
  assert.equal((await privateClaimPost(firstToken, proof)).status, 409);
  assert.equal((await requestClaimCode(firstToken)).status, 409);
  assert.equal((await entry.ref.get()).data().claimedAt, undefined);
});

test('verified claim access still respects invitation deadlines, revocation and replacement links', async () => {
  const entry = await prepareWinner();
  await invite(entry.id, { expiresAt: new Date(time + 2 * minute).toISOString() });
  const token = lastClaimToken();
  const issued = await requestClaimCode(token);
  const proof = await verifyClaimCode(token, issued);
  assert.equal(Date.parse(proof.data.verificationExpiresAt), time + 2 * minute);
  time += 2 * minute;
  assert.equal((await privateClaimPost(token, proof, 'claim', { accepted: true })).status, 410);
  assert.equal((await requestClaimCode(token)).status, 410);
  await adminPost({ action: 'revoke', entryId: entry.id });
  await invite(entry.id);
  const replacement = lastClaimToken();
  assert.equal((await privateClaimPost(token, proof)).status, 409);
  assert.equal((await privateClaimPost(replacement, proof)).status, 403);
  assert.equal((await entry.ref.get()).data().claimedAt, undefined);
});

test('link-only legacy claim inspection cannot attach or email a newly assigned vault prize', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  await claimPost(token);
  await assignVaultPrize(entry);
  const before = messages.length;
  assert.deepEqual((await post({ action: 'claim-info', token })).data, { verificationRequired: true });
  assert.equal(messages.length, before);
  assert.equal((await outbox().get()).size, 0);
  assert.equal((await entry.ref.get()).data().deliveryStatus, 'manual_pending');
  const info = await claimPost(token, 'claim-info');
  assert.match(info.data.reward.details, /VAULT-PRIZE/);
  assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length, 1);
});

test('uncertain code delivery retains send limits and never bypasses prize verification', async () => {
  const entry = await prepareWinner();
  await invite(entry.id);
  const token = lastClaimToken();
  send = async mail => { messages.push(mail); throw new Error('fixture transport timeout'); };
  const issued = await requestClaimCode(token);
  assert.equal(issued.status, 200);
  assert.equal(issued.data.deliveryUncertain, true);
  assert.equal((await requestClaimCode(token)).status, 429);
  const record = await db.collection('giveaway_email_records').doc(`claim-code_${issued.data.challengeId}`).get();
  assert.equal(record.data().status, 'uncertain');
  assert.equal((await post({ action: 'claim', token, accepted: true })).status, 403);
  assert.equal((await entry.ref.get()).data().claimedAt, undefined);
  assert.equal(messages.filter(mail => mail.idempotencyKey.startsWith('giveaway-prize/')).length, 0);
});
