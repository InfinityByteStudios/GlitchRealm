import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderMarkdown, safeMediaUrl, trailerEmbedUrl } from '../../js/game-markdown.mjs';
import { check } from '../../netlify/functions/lib/frame-check.mjs';
import retiredAi from '../../netlify/functions/ai-chat.js';
import retiredUrlChecker from '../../netlify/functions/url-embed-check.mjs';
import retiredSupport from '../../netlify/functions/support-proxy.js';
import availability from '../../netlify/edge-functions/game-availability.ts';

test('creator Markdown renders formatting without interpreting raw HTML', () => {
  const html = renderMarkdown('**Bold** and <em>literal</em>\n\n[Game](https://example.org/play)');
  assert.ok(html.includes('<strong>Bold</strong>'));
  assert.ok(html.includes('&lt;em&gt;literal&lt;/em&gt;'));
  assert.ok(html.includes('href="https://example.org/play"'));
  assert.equal(safeMediaUrl('//example.org/image.png'), null);
  assert.equal(trailerEmbedUrl('https://example.org/watch?v=abcdefghijk'), null);
  assert.match(trailerEmbedUrl('https://youtu.be/abcdefghijk'), /^https:\/\/www\.youtube-nocookie\.com\//);
});

test('fallback snapshots are reprojected before publishing', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gr-audit-fixture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const data = path.join(dir, 'data');
  fs.mkdirSync(data);
  const fixture = path.join(dir, 'fixture.json');
  const lastGood = path.join(dir, 'last-good.json');
  fs.writeFileSync(fixture, '[]');
  const generator = fileURLToPath(new URL('../build/generate-prerendered-content.js', import.meta.url));
  for (const kind of ['stored', 'last-good']) {
    const file = path.join(data, 'example.json');
    fs.writeFileSync(kind === 'stored' ? file : lastGood, JSON.stringify(kind === 'stored' ? {
      id: 'example', title: 'Example', ownerUsername: 'account@example.org', internalNote: 'private',
    } : { games: [{ id: 'example', title: 'Example', ownerUsername: 'account@example.org', internalNote: 'private' }] }));
    const result = spawnSync(process.execPath, [generator], {
      encoding: 'utf8',
      env: { ...process.env, GAME_DATA_DIR: data, GAME_DATA_FIXTURE: fixture, GAME_SNAPSHOT_LASTGOOD: lastGood, GAME_DATA_ALLOW_FALLBACK: '1' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { id: 'example', title: 'Example' });
    fs.unlinkSync(file);
  }
});

test('catalog checker does not make outbound requests for third-party titles', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch');
  assert.equal(await check('https://example.org/game', 'https://glitchrealm.ca'), null);
  assert.equal(fetch.mock.callCount(), 0);
});

test('retired proxy handlers return 410 without calling providers', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch');
  assert.equal((await retiredAi()).status, 410);
  assert.equal((await retiredUrlChecker()).status, 410);
  const supportProxy = await retiredSupport(new Request('https://example.com/.netlify/functions/support-proxy'), {});
  assert.equal(supportProxy.status, 410);
  assert.equal(fetch.mock.callCount(), 0);
});

test('edge takedowns distinguish unavailable from an upstream outage', async (t) => {
  const origin = 'https://example.com';
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith('game-paths.json')) return Response.json({ removed: '/game/removed/', live: '/game/live/' });
    if (url.pathname.endsWith('/removed')) return new Response(null, { status: 403 });
    if (url.pathname.endsWith('/live')) return Response.json({ fields: { status: { stringValue: 'published' } } });
    return new Response(null, { status: 503 });
  });
  const context = { next: async () => new Response('Game page') };
  assert.equal((await availability(new Request(origin + '/game/removed/index.html'), context)).status, 410);
  assert.equal((await availability(new Request(origin + '/assets/game-data/removed.json'), context)).status, 410);
  assert.equal((await availability(new Request(origin + '/game-detail.html?id=unknown'), context)).status, 503);
  const live = await availability(new Request(origin + '/game/live/'), context);
  assert.equal(await live.text(), 'Game page');
  assert.equal(live.headers.get('cache-control'), 'no-store');
});
