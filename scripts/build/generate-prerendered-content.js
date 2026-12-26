/**
 * GlitchRealm — Firestore snapshot refresh
 *
 * Fetches the published games from Firestore and writes one JSON snapshot per
 * game to `assets/game-data/`. The build (`scripts/build/build-content.mjs`) turns
 * those snapshots into static HTML for every visitor.
 *
 * Safety model (see docs/architecture/GAME_DATA_PIPELINE.md):
 *   - fresh data is paginated, retried, validated and normalised before it
 *     replaces anything
 *   - an unreachable or empty Firestore NEVER silently yields an empty catalog:
 *     the script falls back to the last known valid snapshot and says so loudly,
 *     or exits non-zero when there is nothing to fall back to
 *   - GAME_DATA_ALLOW_FALLBACK=0 makes any fallback a hard failure
 *
 * This script deliberately does NOT modify the source HTML any more. Every
 * build used to rewrite index.html and games.html in the working tree, which
 * made builds unreproducible and produced noisy diffs. All derivative markup
 * is now generated into dist/ at build time.
 */

const fs = require('fs');
const path = require('path');

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'shared-sign-in';
const FIRESTORE_RUN_QUERY =
  `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents:runQuery`;

const ROOT = path.resolve(__dirname, '..', '..');
const COVER_MANIFEST = path.join(ROOT, 'assets', 'cover-thumbs', 'manifest.json');
// Overridable so tests never touch the real snapshot directory.
const GAME_DATA_DIR = process.env.GAME_DATA_DIR
  ? path.resolve(process.env.GAME_DATA_DIR)
  : path.join(ROOT, 'assets', 'game-data');
const LAST_GOOD_FILE = process.env.GAME_SNAPSHOT_LASTGOOD
  ? path.resolve(process.env.GAME_SNAPSHOT_LASTGOOD)
  : path.join(ROOT, 'config', 'game-snapshot.lastgood.json');
// A Firestore runQuery response saved to disk. When set, no network is used.
const FIXTURE_FILE = process.env.GAME_DATA_FIXTURE ? path.resolve(process.env.GAME_DATA_FIXTURE) : '';
const ALLOW_FALLBACK = process.env.GAME_DATA_ALLOW_FALLBACK !== '0';

const PAGE_SIZE = 100;
const MAX_PAGES = 30;
const ATTEMPTS = 3;
const TIMEOUT_MS = 20000;

let coverThumbs = {};
try {
  coverThumbs = JSON.parse(fs.readFileSync(COVER_MANIFEST, 'utf8')) || {};
} catch (e) {
  coverThumbs = {};
}

function coverSrc(game, preferred = 'w960') {
  const original = typeof game.coverImageUrl === 'string' ? game.coverImageUrl : '';
  const thumb = original ? coverThumbs[original] : null;
  if (!thumb) return original || 'assets/icons/anonymous.png';
  return thumb[preferred] || thumb.w480 || thumb.w960 || original;
}

// Only the exact lowercase status is public. Drafts, delisted games and any
// other or legacy-capitalised value are left out of the catalog.
const PUBLISHED_STATUS = 'published';
// Soft-delete / visibility flags. Hard deletes simply do not come back.
const EXCLUDE_FLAGS = ['deleted', 'isDeleted', 'private', 'isPrivate', 'hidden', 'unpublished'];

function parseFirestoreFields(fields) {
  const game = {};
  for (const field of [
    'title', 'description', 'extendedDescription', 'howToPlay', 'coverImageUrl',
    'playUrl', 'gameEmbedUrl', 'badge', 'ownerUsername', 'ownerId', 'trailerUrl', 'status', 'visibility',
    'ageRating', 'thumbnailUrl', 'bannerUrl', 'inGamePurchases', 'inGamePurchaseDetails',
    'platformSupport',
  ]) {
    if (fields[field]?.stringValue !== undefined) game[field] = fields[field].stringValue;
  }
  for (const field of ['tags', 'screenshots']) {
    if (fields[field]?.arrayValue?.values) {
      game[field] = fields[field].arrayValue.values.map((value) => value.stringValue).filter(Boolean);
    }
  }
  if (fields.featured?.booleanValue !== undefined) game.featured = fields.featured.booleanValue;
  if (fields.featuredAt?.timestampValue) game.featuredAt = fields.featuredAt.timestampValue;
  if (fields.featuredAt?.nullValue !== undefined) game.featuredAt = null;
  for (const flag of EXCLUDE_FLAGS) {
    if (fields[flag]?.booleanValue !== undefined) game[flag] = fields[flag].booleanValue;
  }
  if (fields.createdAt?.timestampValue) game.createdAt = fields.createdAt.timestampValue;
  if (fields.updatedAt?.timestampValue) game.updatedAt = fields.updatedAt.timestampValue;
  return game;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runQueryPage(offset) {
  const query = {
    structuredQuery: {
      from: [{ collectionId: 'game_submissions' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'status' },
          op: 'EQUAL',
          value: { stringValue: PUBLISHED_STATUS },
        },
      },
      orderBy: [{ field: { fieldPath: 'createdAt' }, direction: 'DESCENDING' }],
      limit: { value: PAGE_SIZE },
      ...(offset ? { offset } : {}),
    },
  };

  let lastError;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(FIRESTORE_RUN_QUERY, {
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
      // 4xx other than 429 will not get better by retrying.
      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw Object.assign(new Error(`Firestore runQuery rejected the request (${response.status})`), { fatal: true });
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

/** One query per page of 100 — never one read per game. */
async function fetchRows() {
  if (FIXTURE_FILE) {
    const data = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8'));
    if (!Array.isArray(data)) throw new Error('GAME_DATA_FIXTURE must be a runQuery response array');
    return data;
  }
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const data = await runQueryPage(page * PAGE_SIZE);
    const documents = data.filter((row) => row.document);
    rows.push(...documents);
    if (documents.length < PAGE_SIZE) return rows;
  }
  throw new Error(`more than ${MAX_PAGES * PAGE_SIZE} games — raise MAX_PAGES deliberately`);
}

/**
 * Validates and normalises one record. Returns { game } or { reason }.
 * Ineligible records are dropped here so they can never reach a page or the
 * sitemap, whatever Firestore returns.
 */
function normalise(row) {
  if (!row.document?.fields || !row.document.name) return { reason: 'no document' };
  const game = parseFirestoreFields(row.document.fields);
  game.id = row.document.name.split('/').pop();

  if (!/^[A-Za-z0-9_-]{1,128}$/.test(game.id)) return { id: game.id, reason: 'invalid id' };
  if (game.status !== PUBLISHED_STATUS) return { id: game.id, reason: `status "${game.status}"` };
  for (const flag of EXCLUDE_FLAGS) {
    if (game[flag] === true) return { id: game.id, reason: `flag ${flag}` };
  }
  if (game.visibility && !/^public$/i.test(game.visibility)) return { id: game.id, reason: `visibility "${game.visibility}"` };

  game.title = String(game.title || '').trim();
  if (game.title.length < 2) return { id: game.id, reason: 'missing title' };
  if (!/^https:\/\/[^\s]+$/i.test(String(game.playUrl || '').trim())) return { id: game.id, reason: 'missing or non-https playUrl' };
  game.playUrl = game.playUrl.trim();
  game.description = String(game.description || '').trim();
  if (game.createdAt && Number.isNaN(Date.parse(game.createdAt))) delete game.createdAt;
  if (game.updatedAt && Number.isNaN(Date.parse(game.updatedAt))) delete game.updatedAt;
  game.tags = (game.tags || []).map((tag) => String(tag).trim()).filter(Boolean);
  return { game };
}

const GAME_DATA_FIELDS = [
  'title', 'description', 'extendedDescription', 'howToPlay',
  'coverImageUrl', 'playUrl', 'gameEmbedUrl', 'trailerUrl', 'screenshots',
  'tags', 'badge', 'status', 'ownerId', 'ownerUsername', 'createdAt', 'updatedAt',
  'ageRating', 'featured', 'featuredAt', 'thumbnailUrl', 'bannerUrl',
  'inGamePurchases', 'inGamePurchaseDetails', 'platformSupport',
];

function toSnapshot(game) {
  return { ...publicSnapshot(game), coverThumbUrl: coverSrc(game, 'w960') };
}

function publicSnapshot(game) {
  const data = { id: game.id };
  for (const field of GAME_DATA_FIELDS) {
    if (game[field] !== undefined) data[field] = game[field];
  }
  // Some submissions store the submitter's e-mail as the username. The snapshot
  // directory is served publicly, so an address must not be copied into it.
  if (/\S+@\S+\.\S+/.test(String(data.ownerUsername || ''))) delete data.ownerUsername;
  if (typeof game.coverThumbUrl === 'string') data.coverThumbUrl = game.coverThumbUrl;
  return data;
}

function writeGameDataJson(snapshots) {
  snapshots = snapshots.filter(({ id }) => /^[A-Za-z0-9_-]{1,128}$/.test(id)).map(publicSnapshot);
  if (!snapshots.length) fail('no valid public snapshots to write');
  fs.mkdirSync(GAME_DATA_DIR, { recursive: true });
  const keep = new Set(snapshots.map((data) => `${data.id}.json`));
  for (const file of fs.readdirSync(GAME_DATA_DIR)) {
    if (file.endsWith('.json') && !keep.has(file)) fs.unlinkSync(path.join(GAME_DATA_DIR, file));
  }
  for (const data of snapshots) {
    fs.writeFileSync(path.join(GAME_DATA_DIR, `${data.id}.json`), JSON.stringify(data));
  }
  console.log(`[snapshots] ${path.relative(ROOT, GAME_DATA_DIR) || GAME_DATA_DIR}: wrote ${snapshots.length} game snapshot(s)`);
}

function readExistingSnapshots() {
  try {
    return fs
      .readdirSync(GAME_DATA_DIR)
      .filter((file) => file.endsWith('.json'))
      .map((file) => JSON.parse(fs.readFileSync(path.join(GAME_DATA_DIR, file), 'utf8')))
      .filter((data) => data && data.id && data.title);
  } catch {
    return [];
  }
}

function readLastGood() {
  try {
    const parsed = JSON.parse(fs.readFileSync(LAST_GOOD_FILE, 'utf8'));
    return Array.isArray(parsed.games) ? parsed.games.filter((data) => data && data.id && data.title) : [];
  } catch {
    return [];
  }
}

function writeLastGood(snapshots) {
  fs.mkdirSync(path.dirname(LAST_GOOD_FILE), { recursive: true });
  // Public catalog fields only. No credentials are involved in this pipeline.
  fs.writeFileSync(
    LAST_GOOD_FILE,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), games: snapshots }, null, 1)}\n`
  );
}

function fail(message) {
  console.error(`[snapshots] ERROR: ${message}`);
  process.exit(1);
}

function useFallback(reason) {
  const warn = (text) => console.warn(`[snapshots] ::warning:: ${text}`);
  warn(`Fresh Firestore data is NOT available: ${reason}`);
  if (!ALLOW_FALLBACK) fail('fallback disabled (GAME_DATA_ALLOW_FALLBACK=0)');

  const existing = readExistingSnapshots();
  if (existing.length) {
    warn(`STALE DATA IN USE: rebuilding ${existing.length} snapshot(s) already in ${path.relative(ROOT, GAME_DATA_DIR)}`);
    writeGameDataJson(existing);
    return;
  }
  const lastGood = readLastGood();
  if (lastGood.length) {
    warn(`STALE DATA IN USE: restoring ${lastGood.length} game(s) from ${path.relative(ROOT, LAST_GOOD_FILE)}`);
    writeGameDataJson(lastGood);
    return;
  }
  fail('no fresh data and no last-known-good snapshot — refusing to build an empty catalog');
}

async function main() {
  let rows;
  try {
    rows = await fetchRows();
  } catch (error) {
    useFallback(error?.message || String(error));
    return;
  }

  const seen = new Set();
  const snapshots = [];
  const dropped = [];
  for (const row of rows) {
    const result = normalise(row);
    if (!result.game) {
      dropped.push(`${result.id || '?'}: ${result.reason}`);
      continue;
    }
    if (seen.has(result.game.id)) continue;
    seen.add(result.game.id);
    snapshots.push(toSnapshot(result.game));
  }
  for (const line of dropped) console.warn(`[snapshots] skipped ${line}`);

  if (!snapshots.length) {
    useFallback(`Firestore returned ${rows.length} record(s), none eligible`);
    return;
  }

  const previous = readLastGood();
  if (previous.length >= 4 && snapshots.length < previous.length / 2) {
    console.warn(`[snapshots] ::warning:: catalog shrank from ${previous.length} to ${snapshots.length} games — check that this is intended`);
  }

  console.log(`[snapshots] Fresh from Firestore: ${snapshots.length} eligible game(s), ${dropped.length} skipped`);
  writeGameDataJson(snapshots);
  writeLastGood(snapshots);
}

main().catch((error) => {
  console.error('[snapshots] Failed:', error?.message || error);
  process.exit(1);
});
