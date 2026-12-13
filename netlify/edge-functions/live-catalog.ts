/**
 * live-catalog — keeps the homepage "Newest Game" card and the /games grid
 * in the HTML in step with Firestore between deploys.
 *
 * The build bakes both into static HTML (scripts/build/build-content.mjs).
 * When a game is published (or unpublished) after the last deploy, people see
 * the change only once client-side JavaScript has refreshed the page, and
 * crawlers not at all. This function applies the same change to the HTML
 * itself, using the exact card markup the build uses
 * (scripts/lib/game-cards.mjs), so the document matches what the page shows
 * after hydration.
 *
 * - Crawlers / AI agents: wait (bounded) for fresh data, and get the static
 *   file directly instead of a headless-browser prerender.
 * - Browsers: never wait on Firestore. Cached data is applied when present;
 *   otherwise the baked page is served unchanged and the cache warms in the
 *   background. The page's own scripts refresh it as before.
 * - Any error or missing data: the baked page is served untouched.
 */

import type { Context } from "@netlify/edge-functions";

import {
  buildGameCard,
  buildNewestGameCard,
  elementEnd,
  FEATURED_GAME_IDS,
  NEWEST_GAME_EXCLUDED_IDS,
  publicCreatorName,
} from "../../scripts/lib/game-cards.mjs";
import {
  isPublished,
  normaliseAgeRating,
  normaliseArtworkUrl,
  normaliseTags,
  PLACEHOLDER_ARTWORK,
} from "../../scripts/lib/game-catalog.mjs";
import {
  fetchStaticHtml,
  isAgentRequest,
  isHtmlResponse,
  isInternalRequest,
  rewrittenHeaders,
} from "../edge-lib/static-html.ts";

// ---------------------------------------------------------------------------
// Firestore (public REST read, the same query the build runs)
// ---------------------------------------------------------------------------

const FIRESTORE_RUN_QUERY =
  "https://firestore.googleapis.com/v1/projects/shared-sign-in/databases/(default)/documents:runQuery";
const PAGE_SIZE = 100;
const FRESH_MS = 60_000; // reuse a result for a minute
const STALE_MS = 15 * 60_000; // ... and as a fallback for 15 minutes
const AGENT_TIMEOUT_MS = 2500;
const EXCLUDE_FLAGS = ["deleted", "isDeleted", "private", "isPrivate", "hidden", "unpublished"];

interface LiveGame {
  id: string;
  title: string;
  description: string;
  tags: string[];
  ageRating: string;
  developer: string;
  cover: string;
  coverSrcset: string;
  playUrl: string;
  badge: string | null;
  createdAt: string;
  detailPath: string;
}

interface LiveCatalog {
  at: number;
  games: LiveGame[]; // newest first
  complete: boolean; // false when the result may be truncated
}

let cache: LiveCatalog | null = null;
let inflight: Promise<LiveCatalog | null> | null = null;

// deno-lint-ignore no-explicit-any
type Fields = Record<string, any>;

const str = (fields: Fields, key: string) =>
  typeof fields[key]?.stringValue === "string" ? fields[key].stringValue : "";

/** Mirrors normalise() in scripts/build/generate-prerendered-content.js. */
function toLiveGame(row: Fields): LiveGame | null {
  const document = row.document;
  if (!document?.fields || !document.name) return null;
  const fields: Fields = document.fields;
  const id = String(document.name).split("/").pop() || "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
  if (!isPublished(str(fields, "status"))) return null;
  if (EXCLUDE_FLAGS.some((flag) => fields[flag]?.booleanValue === true)) return null;
  const visibility = str(fields, "visibility");
  if (visibility && !/^public$/i.test(visibility)) return null;

  const title = str(fields, "title").trim();
  if (title.length < 2) return null;
  const playUrl = str(fields, "playUrl").trim();
  if (!/^https:\/\/[^\s]+$/i.test(playUrl)) return null;

  const createdAt = fields.createdAt?.timestampValue || "";
  const tags = normaliseTags(
    Array.isArray(fields.tags?.arrayValue?.values)
      ? fields.tags.arrayValue.values.map((value: Fields) => value?.stringValue)
      : [],
  );
  // thumbnailUrl (when valid) replaces the cover; the card falls back to the placeholder.
  const thumbnailUrl = normaliseArtworkUrl(str(fields, "thumbnailUrl"));

  return {
    id,
    title,
    description: str(fields, "description").trim(),
    tags,
    ageRating: normaliseAgeRating(str(fields, "ageRating")),
    developer: publicCreatorName(str(fields, "ownerUsername")),
    cover: thumbnailUrl || str(fields, "coverImageUrl") || PLACEHOLDER_ARTWORK,
    coverSrcset: "",
    playUrl,
    badge: str(fields, "badge") || null,
    createdAt: createdAt && !Number.isNaN(Date.parse(createdAt)) ? createdAt : "",
    // Games published after the deploy have no static page yet; the dynamic
    // detail page renders them (and forwards known ids to their static page).
    detailPath: `/game-detail?id=${encodeURIComponent(id)}`,
  };
}

async function fetchCatalog(): Promise<LiveCatalog | null> {
  const query = {
    structuredQuery: {
      from: [{ collectionId: "game_submissions" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "status" },
          op: "EQUAL",
          value: { stringValue: "published" },
        },
      },
      orderBy: [{ field: { fieldPath: "createdAt" }, direction: "DESCENDING" }],
      limit: { value: PAGE_SIZE },
    },
  };
  try {
    const response = await fetch(FIRESTORE_RUN_QUERY, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(query),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return null;
    const rows = await response.json();
    if (!Array.isArray(rows)) return null;
    const documents = rows.filter((row) => row && row.document);
    const seen = new Set<string>();
    const games: LiveGame[] = [];
    for (const row of documents) {
      const game = toLiveGame(row);
      if (!game || seen.has(game.id)) continue;
      seen.add(game.id);
      games.push(game);
    }
    games.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    // Never act on an empty catalog: that is an outage, not "no games".
    if (!games.length) return null;
    return { at: Date.now(), games, complete: documents.length < PAGE_SIZE };
  } catch {
    return null;
  }
}

function refresh(): Promise<LiveCatalog | null> {
  if (!inflight) {
    inflight = fetchCatalog()
      .then((result) => {
        if (result) cache = result;
        return result;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

async function liveCatalog(wait: boolean, context: Context): Promise<LiveCatalog | null> {
  const age = cache ? Date.now() - cache.at : Infinity;
  if (age < FRESH_MS) return cache;

  const pending = refresh();
  context.waitUntil?.(pending.catch(() => null));
  const stale = age < STALE_MS ? cache : null;
  if (!wait) return stale;

  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), AGENT_TIMEOUT_MS));
  const fresh = await Promise.race([pending, timeout]);
  return fresh || stale;
}

// ---------------------------------------------------------------------------
// HTML updates
// ---------------------------------------------------------------------------

/** Replaces the homepage "Newest Game" card when a newer game is live. */
function updateHomepage(html: string, catalog: LiveCatalog): string {
  const openTag = '<div class="featured-card" id="newest-game-card"';
  const start = html.indexOf(openTag);
  if (start === -1) return html;
  const tagEnd = html.indexOf(">", start);
  const bakedId = (html.slice(start, tagEnd).match(/data-baked-id="([^"]*)"/) || [])[1] || "";

  const newest = catalog.games.find((game) => !NEWEST_GAME_EXCLUDED_IDS.has(game.id));
  if (!newest || newest.id === bakedId) return html;

  const end = elementEnd(html, start, "div");
  if (end === -1) return html;
  return html.slice(0, start) + buildNewestGameCard(newest) + html.slice(end);
}

const CARD_PATTERN = /<div class="game-card is-submission" data-prerendered="1" data-game="([^"]*)"/g;

/** Adds games published since the deploy and drops unpublished ones on /games. */
function updateGamesPage(html: string, catalog: LiveCatalog): string {
  const containerTag = '<div class="game-cards">';
  const containerStart = html.indexOf(containerTag);
  if (containerStart === -1) return html;
  const containerEnd = elementEnd(html, containerStart, "div");
  if (containerEnd === -1) return html;

  const cards: { id: string; start: number; end: number }[] = [];
  CARD_PATTERN.lastIndex = containerStart;
  for (let match = CARD_PATTERN.exec(html); match && match.index < containerEnd; match = CARD_PATTERN.exec(html)) {
    const end = elementEnd(html, match.index, "div");
    if (end === -1) return html;
    cards.push({ id: match[1], start: match.index, end });
    CARD_PATTERN.lastIndex = end;
  }
  if (!cards.length) return html;

  const liveIds = new Set(catalog.games.map((game) => game.id));
  const bakedIds = new Set(cards.map((card) => card.id));
  const added = catalog.games.filter((game) => !bakedIds.has(game.id));
  // Only a complete read can prove a game is gone.
  const removed = catalog.complete
    ? cards.filter((card) => !FEATURED_GAME_IDS.has(card.id) && !liveIds.has(card.id))
    : [];
  if (!added.length && !removed.length) return html;

  // New games are the newest community titles: they go right after the
  // in-house cards, newest first, like the build orders them.
  const firstCommunity = cards.find((card) => !FEATURED_GAME_IDS.has(card.id));
  const lastFeatured = [...cards].reverse().find((card) => FEATURED_GAME_IDS.has(card.id));
  const insertAt = firstCommunity
    ? firstCommunity.start
    : lastFeatured
      ? lastFeatured.end
      : containerStart + containerTag.length;
  const insertion = added.map((game) => `${buildGameCard(game)}\n                    `).join("");

  // Apply edits from the end of the document so earlier offsets stay valid.
  const edits: { start: number; end: number; text: string }[] = removed.map((card) => ({
    start: card.start,
    end: card.end,
    text: "",
  }));
  if (insertion) edits.push({ start: insertAt, end: insertAt, text: insertion });
  edits.sort((a, b) => b.start - a.start || b.end - a.end);

  let output = html;
  for (const edit of edits) output = output.slice(0, edit.start) + edit.text + output.slice(edit.end);
  return output;
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export default async (request: Request, context: Context) => {
  if (request.method !== "GET" || isInternalRequest(request)) return;

  const pathname = new URL(request.url).pathname;
  const page = pathname === "/" ? "home" : pathname === "/games" ? "games" : "";
  if (!page) return;

  const agent = isAgentRequest(request);
  const catalogPromise = liveCatalog(agent, context).catch(() => null);

  let response: Response | null = agent ? await fetchStaticHtml(request) : null;
  if (!response) response = await context.next();
  if (!isHtmlResponse(response)) return response;

  const baked = await response.text();
  let html = baked;
  try {
    const catalog = await catalogPromise;
    if (catalog) html = page === "home" ? updateHomepage(baked, catalog) : updateGamesPage(baked, catalog);
  } catch {
    html = baked;
  }

  const changed = html !== baked;
  const headers = rewrittenHeaders(response, changed);
  headers.set("x-glitchrealm-render", changed ? "static+live" : "static");
  return new Response(html, { status: 200, headers });
};
