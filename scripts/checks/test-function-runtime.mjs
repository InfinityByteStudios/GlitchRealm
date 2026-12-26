import assert from 'node:assert/strict';
import { test } from 'node:test';

import { modernHandler, toLambdaEvent, toResponse } from '../../netlify/functions/lib/lambda-compat.mjs';
import { classicRuntimeReasons, findClassicRuntimeFunctions } from './check-function-runtime.mjs';

test('the classic event carries the fields the handlers read', async () => {
  const request = new Request('https://glitchrealm.ca/.netlify/functions/game-manage-session?status=pending', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://glitchrealm.ca' },
    body: '{"gameId":"abc"}',
  });
  const body = await request.text();
  const event = toLambdaEvent(request, body);

  assert.equal(event.httpMethod, 'POST');
  assert.equal(event.body, '{"gameId":"abc"}');
  assert.equal(event.headers.origin, 'https://glitchrealm.ca');
  assert.equal(event.headers['content-type'], 'application/json');
  assert.deepEqual(event.queryStringParameters, { status: 'pending' });
  assert.equal(event.path, '/.netlify/functions/game-manage-session');
});

test('a request without query parameters reports null, like the classic runtime', () => {
  const request = new Request('https://glitchrealm.ca/.netlify/functions/admin-uids');
  const event = toLambdaEvent(request, '');
  assert.equal(event.queryStringParameters, null);
  assert.equal(event.httpMethod, 'GET');
});

test('responses keep their status, headers and body', async () => {
  const response = toResponse({
    statusCode: 201,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: '{"ok":true}',
  });
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), '{"ok":true}');
});

test('responses without a content type fall back to JSON, like the classic runtime', async () => {
  const response = toResponse({ statusCode: 400, body: '{"error":"nope"}' });
  assert.match(response.headers.get('content-type'), /application\/json/);
});

test('statuses that must not carry a body are sent without one', async () => {
  const response = toResponse({ statusCode: 204, headers: { 'Access-Control-Allow-Origin': '*' }, body: '' });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.equal(await response.text(), '');
});

test('the adapter hands a classic event to the handler and returns its response', async () => {
  const seen = [];
  const handler = modernHandler(async (event) => {
    seen.push(event);
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true }) };
  });

  const response = await handler(new Request('https://glitchrealm.ca/.netlify/functions/ping', { method: 'POST', body: 'x' }), {});

  assert.equal(seen.length, 1);
  assert.equal(seen[0].httpMethod, 'POST');
  assert.equal(seen[0].body, 'x');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test('no function falls back to the classic runtime', () => {
  const offenders = findClassicRuntimeFunctions();
  assert.deepEqual(
    offenders.map((entry) => entry.file),
    [],
  );
});

test('the classic runtime detector recognises both handler shapes', () => {
  assert.deepEqual(classicRuntimeReasons('exports.handler = async () => {}'), ['exports a `handler`', 'has no default export']);
  assert.deepEqual(classicRuntimeReasons('module.exports.handler = async () => {}'), ['exports a `handler`', 'has no default export']);
  assert.deepEqual(classicRuntimeReasons('export const handler = async () => {}'), ['exports a `handler`', 'has no default export']);
  assert.deepEqual(classicRuntimeReasons('export default async () => {}'), []);
  assert.deepEqual(classicRuntimeReasons('// exports.handler = async () => {}\nexport default async () => {}'), []);
});
