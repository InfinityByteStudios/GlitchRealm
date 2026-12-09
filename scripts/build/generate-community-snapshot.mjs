#!/usr/bin/env node
/**
 * GlitchRealm — community post snapshot.
 *
 * The community feed used to be rendered only in the browser, so a crawler
 * (or any visitor without JavaScript) saw an empty list next to a hidden
 * "No posts yet" message. This script fetches the PUBLISHED posts at build
 * time, using the same unauthenticated Firestore REST read the games snapshot
 * uses (Firestore rules already allow public reads of published posts), and
 * writes one JSON file per post to `assets/community-data/`. The build
 * (`scripts/lib/community.mjs`) turns those into HTML.
 *
 * Privacy: only an explicit allowlist of public display fields is copied.
 * The author's user id, photo URL, e-mail and every other Firestore field are
 * dropped here, so they can never reach a page, the sitemap or llms.txt.
 *
 * Failure strategy: a failed fetch NEVER becomes "the community is empty".
 *   1. fresh data OK        -> snapshots + config/community-snapshot.lastgood.json
 *   2. fetch fails          -> keep existing snapshots / restore last-good, warn loudly
 *   3. nothing to fall back -> write `status: "unavailable"`; the page then says
 *                              posts load in the browser and never claims there are none
 *
 * Test hooks (no network): COMMUNITY_DATA_FIXTURE (a Firestore runQuery
 * response saved to disk), COMMUNITY_DATA_DIR, COMMUNITY_SNAPSHOT_LASTGOOD.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT = process.env.FIREBASE_PROJECT_ID || 'shared-sign-in';
const RUN_QUERY = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`;

const DATA_DIR = process.env.COMMUNITY_DATA_DIR
  ? path.resolve(process.env.COMMUNITY_DATA_DIR)
  : path.join(ROOT, 'assets', 'community-data');
const LAST_GOOD = process.env.COMMUNITY_SNAPSHOT_LASTGOOD
  ? path.resolve(process.env.COMMUNITY_SNAPSHOT_LASTGOOD)
  : path.join(ROOT, 'config', 'community-snapshot.lastgood.json');
const FIXTURE = process.env.COMMUNITY_DATA_FIXTURE ? path.resolve(process.env.COMMUNITY_DATA_FIXTURE) : '';

const PAGE_SIZE = 100;
const MAX_PAGES = 5; // newest 500 posts are more than the feed ever shows
const ATTEMPTS = 3;
const TIMEOUT_MS = 20000;
const EXCLUDE_FLAGS = ['deleted', 'isDeleted', 'private', 'isPrivate', 'hidden', 'unpublished', 'archived'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Public display fields only. */
function parseFields(fields) {
  const out = {};
  for (const key of ['title', 'body', 'status', 'visibility', 'userDisplayName', 'userName', 'authorName']) {
    if (fields[key]?.stringValue !== undefined) out[key] = fields[key].stringValue;
  }
  if (fields.tags?.arrayValue?.values) {
    out.tags = fields.tags.arrayValue.values.map((value) => value.stringValue).filter(Boolean);
  }
  if (fields.pinned?.booleanValue !== undefined) out.pinned = fields.pinned.booleanValue;
  for (const key of ['likesCount', 'commentsCount']) {
    if (fields[key]?.integerValue !== undefined) out[key] = Number(fields[key].integerValue);
  }
  for (const key of ['createdAt', 'updatedAt']) {
    if (fields[key]?.timestampValue) out[key] = fields[key].timestampValue;
  }
  for (const flag of EXCLUDE_FLAGS) {
    if (fields[flag]?.booleanValue !== undefined) out[flag] = fields[flag].booleanValue;
  }
  return out;
}

async function runQueryPage(offset) {
  const query = {
    structuredQuery: {
      from: [{ collectionId: 'community_posts' }],
      where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: { value: PAGE_SIZE },
      ...(offset ? { offset } : {}),
    },
  };
  let lastError;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(RUN_QUERY, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(query),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) {
        const data = await response.json();
        if (!Array.isArray(data)) throw new Error('unexpected response shape');
        return data;
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw Object.assign(new Error(`Firestore rejected the request (${response.status})`), { fatal: true });
      }
      lastError = new Error(`Firestore runQuery failed (${response.status})`);
    } catch (error) {
      if (error.fatal) throw error;
      lastError = error;
    }
    if (attempt < ATTEMPTS) await sleep(1000 * 2 ** (attempt - 1));
  }
  throw lastError;
}

async function fetchRows() {
  if (FIXTURE) {
    const data = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    if (!Array.isArray(data)) throw new Error('COMMUNITY_DATA_FIXTURE must be a runQuery response array');
    return data.filter((row) => row.document);
  }
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const documents = (await runQueryPage(page * PAGE_SIZE)).filter((row) => row.document);
    rows.push(...documents);
    if (documents.length < PAGE_SIZE) break;
  }
  return rows;
}

/** Returns { post } or { reason }. Ineligible records never reach a page. */
export function normalise(row) {
  if (!row.document?.fields || !row.document.name) return { reason: 'no document' };
  const data = parseFields(row.document.fields);
  const id = row.document.name.split('/').pop();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return { id, reason: 'invalid id' };
  if (data.status !== 'published') return { id, reason: `status "${data.status}"` };
  for (const flag of EXCLUDE_FLAGS) if (data[flag] === true) return { id, reason: `flag ${flag}` };
  if (data.visibility && !/^public$/i.test(data.visibility)) return { id, reason: `visibility "${data.visibility}"` };

  const title = String(data.title || '').trim();
  const body = String(data.body || '').trim();
  if (!title || !body) return { id, reason: 'missing title or body' };
  if (!data.createdAt || Number.isNaN(Date.parse(data.createdAt))) return { id, reason: 'missing createdAt' };

  const post = {
    id,
    title: title.slice(0, 200),
    body: body.slice(0, 20000),
    author: String(data.userDisplayName || data.userName || data.authorName || '').trim().slice(0, 80),
    tags: (data.tags || []).map((tag) => String(tag).trim().toLowerCase()).filter(Boolean).slice(0, 10),
    pinned: data.pinned === true,
    likesCount: Number.isFinite(data.likesCount) ? data.likesCount : 0,
    commentsCount: Number.isFinite(data.commentsCount) ? data.commentsCount : 0,
    createdAt: data.createdAt,
  };
  if (data.updatedAt && !Number.isNaN(Date.parse(data.updatedAt))) post.updatedAt = data.updatedAt;
  return { post };
}

function writeSnapshots(posts, status) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const keep = new Set(posts.map((post) => `${post.id}.json`));
  for (const file of fs.readdirSync(DATA_DIR)) {
    if (file.endsWith('.json') && !keep.has(file)) fs.unlinkSync(path.join(DATA_DIR, file));
  }
  for (const post of posts) fs.writeFileSync(path.join(DATA_DIR, `${post.id}.json`), JSON.stringify(post));
  fs.writeFileSync(path.join(DATA_DIR, '_status.json'), JSON.stringify({ status, count: posts.length }));
  console.log(`[community] ${path.relative(ROOT, DATA_DIR) || DATA_DIR}: ${posts.length} post snapshot(s), status ${status}`);
}

function readExisting() {
  try {
    return fs.readdirSync(DATA_DIR)
      .filter((file) => file.endsWith('.json') && !file.startsWith('_'))
      .map((file) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')));
  } catch {
    return [];
  }
}

function readLastGood() {
  try {
    const parsed = JSON.parse(fs.readFileSync(LAST_GOOD, 'utf8'));
    return Array.isArray(parsed.posts) ? parsed.posts : [];
  } catch {
    return [];
  }
}

function fallback(reason) {
  console.warn(`[community] ::warning:: fresh community data is NOT available: ${reason}`);
  const existing = readExisting();
  if (existing.length) {
    console.warn(`[community] ::warning:: STALE DATA IN USE: keeping ${existing.length} snapshot(s) already on disk`);
    writeSnapshots(existing, 'stale');
    return;
  }
  const lastGood = readLastGood();
  if (lastGood.length) {
    console.warn(`[community] ::warning:: STALE DATA IN USE: restoring ${lastGood.length} post(s) from ${path.relative(ROOT, LAST_GOOD)}`);
    writeSnapshots(lastGood, 'stale');
    return;
  }
  // Never publish "no posts" because a request failed.
  writeSnapshots([], 'unavailable');
}

async function main() {
  let rows;
  try {
    rows = await fetchRows();
  } catch (error) {
    fallback(error?.message || String(error));
    return;
  }

  const seen = new Set();
  const posts = [];
  for (const row of rows) {
    const result = normalise(row);
    if (!result.post) {
      console.warn(`[community] skipped ${result.id || '?'}: ${result.reason}`);
      continue;
    }
    if (seen.has(result.post.id)) continue;
    seen.add(result.post.id);
    posts.push(result.post);
  }

  writeSnapshots(posts, 'fresh');
  // An empty result is a real result when the request succeeded, but it is not
  // allowed to overwrite a last-good file that has posts in it.
  if (posts.length) {
    fs.mkdirSync(path.dirname(LAST_GOOD), { recursive: true });
    fs.writeFileSync(LAST_GOOD, `${JSON.stringify({ generatedAt: new Date().toISOString(), posts }, null, 1)}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error('[community] failed:', error?.message || error);
    process.exit(0); // a community snapshot problem must not take the whole site down
  });
}
