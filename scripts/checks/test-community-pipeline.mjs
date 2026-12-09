#!/usr/bin/env node
/**
 * Offline test for the community pipeline. Uses a saved Firestore response
 * (fixtures/community-runquery.json) — no network, no production data.
 *
 *   snapshot script  -> eligibility + privacy allowlist
 *   lib/community    -> feed markup, post pages, sitemap eligibility
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loadCommunity, communityFeedBlock, renderPostPage, communitySitemapPages } from '../lib/community.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '..', 'build', 'generate-community-snapshot.mjs');
const fixture = path.join(here, 'fixtures', 'community-runquery.json');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gr-community-'));
const failures = [];
const expect = (ok, message) => { if (!ok) failures.push(message); };

const run = (env) => execFileSync('node', [script], {
  env: { ...process.env, COMMUNITY_DATA_DIR: path.join(tmp, 'assets', 'community-data'), COMMUNITY_SNAPSHOT_LASTGOOD: path.join(tmp, 'lastgood.json'), ...env },
  encoding: 'utf8',
});

// 1. fresh data from the fixture
run({ COMMUNITY_DATA_FIXTURE: fixture });
const files = fs.readdirSync(path.join(tmp, 'assets', 'community-data')).filter((f) => !f.startsWith('_')).sort();
expect(files.join() === 'aaaaaaaaaaaaaaaaaaaa.json,bbbbbbbbbbbbbbbbbbbb.json', `only the 2 eligible posts are snapshotted, got ${files}`);
const raw = files.map((f) => fs.readFileSync(path.join(tmp, 'assets', 'community-data', f), 'utf8')).join('');
for (const secret of ['SECRET-UID-123', 'private@example.com', 'private.png', 'userId', 'email']) {
  expect(!raw.includes(secret), `snapshot leaks "${secret}"`);
}

const community = loadCommunity(tmp);
expect(community.status === 'fresh' && community.posts.length === 2, 'community loads 2 fresh posts');
const long = community.posts.find((p) => p.id.startsWith('a'));
const short = community.posts.find((p) => p.id.startsWith('b'));
expect(long.indexable && !short.indexable, 'long post is indexable, short post is not');

const feed = communityFeedBlock(community);
expect(feed.includes('href="/community/post/aaaaaaaaaaaaaaaaaaaa"') && feed.includes(long.title), 'feed links to the post page');
expect(!/No posts yet/i.test(feed), 'feed never contains the empty-state text');
expect(!feed.includes('<b>Tester</b>') && feed.includes('&lt;b&gt;Tester&lt;/b&gt;'), 'user text is escaped');

const page = renderPostPage(long, community);
expect(page.includes('<h1 class="page-title">ByteSurge patch notes') && page.includes('rel="canonical" href="https://glitchrealm.ca/community/post/aaaaaaaaaaaaaaaaaaaa"'), 'post page has h1 and canonical');
expect(/content="index, follow/.test(page), 'long post page is indexable');
expect(/content="noindex, follow"/.test(renderPostPage(short, community)), 'short post page is noindex');
expect(!page.includes('SECRET'), 'post page has no private fields');
expect(!/adsbygoogle/.test(page), 'post page carries no ad loader');

const sitemap = communitySitemapPages(community);
expect(sitemap.length === 1 && sitemap[0].url.endsWith(long.id), 'only the indexable post is in the sitemap');

// 2. failed fetch with no data must be "unavailable", not an empty community
const empty = path.join(tmp, 'empty');
fs.mkdirSync(path.join(empty, 'assets', 'community-data'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'bad.json'), '{ not json');
run({ COMMUNITY_DATA_FIXTURE: path.join(tmp, 'bad.json'), COMMUNITY_DATA_DIR: path.join(empty, 'assets', 'community-data'), COMMUNITY_SNAPSHOT_LASTGOOD: path.join(empty, 'none.json') });
expect(loadCommunity(empty).status === 'unavailable', 'a failed fetch with no fallback is "unavailable"');

// 3. failed fetch with a last-good file restores posts, marked stale
run({ COMMUNITY_DATA_FIXTURE: path.join(tmp, 'bad.json') });
const stale = loadCommunity(tmp);
expect(stale.status === 'stale' && stale.posts.length === 2, 'a failed fetch keeps the previous posts as stale');

fs.rmSync(tmp, { recursive: true, force: true });
if (failures.length) {
  console.error(`[community-test] ${failures.length} failure(s):\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log('[community-test] snapshot eligibility, privacy, markup, sitemap and failure handling all pass');
