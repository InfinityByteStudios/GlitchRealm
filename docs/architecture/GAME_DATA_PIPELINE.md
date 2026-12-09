# Game data pipeline

Firestore (`game_submissions`, project `shared-sign-in`) stays the only source
of truth. Every production build refreshes the snapshot, then everything else
(game pages, catalog, redirects, sitemap, llms.txt) is generated from it.

Order (see `netlify.toml`): `generate-prerendered-content.js` (fetch, validate,
snapshot) → `generate-sitemap.mjs` → `build.mjs` (pages, editorial, sitemap into
`dist/`) → `sync-redirects` → link/SEO/static/quality checks →
`check-crawler-files.mjs`.

## Fetch
- Public Firestore REST `runQuery` (the same unauthenticated read the site has
  always used; no service-account key is involved or needed).
- `status IN (published, Published)`, ordered by `createdAt`, paged 100 at a
  time, 3 attempts with backoff, 20 s timeout per request.
- Records are dropped unless: valid id, published, not flagged
  `deleted/isDeleted/private/isPrivate/hidden/unpublished`, `visibility` absent or
  `public`, title ≥ 2 chars, `https://` `playUrl`. Duplicate ids are collapsed.

## Failure strategy
Never an empty catalog, never silent staleness:
1. Fresh data OK → writes `assets/game-data/` and `config/game-snapshot.lastgood.json`.
2. Fetch fails or nothing eligible → uses existing `assets/game-data/`, else the
   last-good file, and logs `::warning:: STALE DATA IN USE`.
3. No fallback available → exit 1 (build fails).
`GAME_DATA_ALLOW_FALLBACK=0` makes step 2 fail too. Commit
`config/game-snapshot.lastgood.json` now and then so recovery has data on a
clean checkout.

Test hooks (no network): `GAME_DATA_FIXTURE`, `GAME_DATA_DIR`,
`GAME_SNAPSHOT_LASTGOOD`.

## URLs
`config/game-slugs.json` records each game's first slug (+ retired `aliases`).
Registered ids keep their slug even if the title changes. New ids get a
title-derived slug (collisions → `-2`, `-3`, never a registered/retired slug).
The build warns about unregistered games: run `npm run slugs:sync` and commit.
To move a renamed game deliberately: `node scripts/maintenance/update-slug-registry.mjs
--adopt <id>`; the old slug becomes a forced 301 and the sitemap only lists the
new URL.

## Sitemap
One list (`scripts/lib/sitemap.mjs`), deduplicated. `lastmod` comes from the
record's `updatedAt`/`createdAt`, omitted if absent. Games whose page is still
thin (`contentReady` false) are generated but `noindex` and left out.

## Community posts, Support Center and public-output guards
- `scripts/build/generate-community-snapshot.mjs` reads published `community_posts`
  through the same public REST query, copies an allowlist of display fields only
  (never user ids, photos or e-mail) and writes `assets/community-data/`. A failed
  fetch keeps the previous posts (`stale`) or records `unavailable`; it never
  becomes "no posts". Test offline with `COMMUNITY_DATA_FIXTURE`.
- `scripts/lib/community.mjs` bakes the feed into `/community` and writes
  `/community/post/<id>`; posts of 200+ characters are indexed and in the sitemap.
- `scripts/lib/support.mjs` holds the Support Center articles (`/support`,
  `/support/<slug>`); `scripts/lib/sitemap.mjs` lists them.
- Guards: `check-ads-placement.mjs` (no ad loader on noindex, support, contact or
  post pages), `check-public-privacy.mjs` (no personal e-mail in public output),
  `test-community-pipeline.mjs` (fixture test).
