/**
 * game-availability — keeps delisted, draft and unknown games off the public site.
 *
 * Game pages are baked at build time (/game/<slug>/, plus /games/<slug>/ aliases)
 * and /game-detail renders on the client. A game delisted after the last deploy
 * would otherwise keep its static page until the next build. This function checks
 * each requested game against Firestore, as an anonymous client, and answers
 * with a neutral "no longer available" page (410) when the game is not published.
 *
 * - Public, published games: the page is returned unchanged.
 * - Delisted, draft or unknown ids (Firestore denies or no longer has them): 410,
 *   for the page, the dynamic detail page and the game's snapshot JSON.
 * - Firestore unreachable or slow: only the requested game returns a temporary
 *   503; browsing the rest of the site still works and the game is not delisted.
 *
 * The neutral page never shows why a game was removed.
 */

import type { Context } from "@netlify/edge-functions";
import { withRegionalConsent } from "../edge-lib/consent-region.mjs";

import { isPublished } from "../../scripts/lib/game-catalog.mjs";
import { FEATURED_GAME_IDS } from "../../scripts/lib/game-cards.mjs";

const FIRESTORE_DOCUMENT =
  "https://firestore.googleapis.com/v1/projects/shared-sign-in/databases/(default)/documents/game_submissions/";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const FRESH_MS = 5000;
const MAP_TTL_MS = 15000;
const MAX_ENTRIES = 256;
const TIMEOUT_MS = 1500;

type Access = "public" | "unavailable";

const cache = new Map<string, { access: Access; at: number }>();
const inFlight = new Map<string, Promise<Access | null>>();
const pathMaps = new Map<string, { at: number; ids: Map<string, string> }>();

function staticSlug(pathname: string): string | null {
  try {
    const match = decodeURIComponent(pathname).match(/^\/(?:game|games)\/([a-z0-9-]+)(?:\/index\.html|\.html|\/)?$/i);
    return match?.[1].toLowerCase() ?? null;
  } catch {
    return null;
  }
}

async function staticGameId(url: URL, slug: string): Promise<string | undefined> {
  const cached = pathMaps.get(url.origin);
  if (cached && Date.now() - cached.at < MAP_TTL_MS) return cached.ids.get(slug);
  const mapUrl = new URL("/assets/game-paths.json", url.origin);
  const response = await fetch(mapUrl, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error("Game route map unavailable");
  const ids = new Map<string, string>();
  const entries = await response.json() as Record<string, unknown>;
  for (const [id, route] of Object.entries(entries)) {
    if (!ID_PATTERN.test(id) || typeof route !== "string") continue;
    const key = staticSlug(route);
    if (key) ids.set(key, id);
  }
  if (pathMaps.size >= 8) pathMaps.clear();
  pathMaps.set(url.origin, { at: Date.now(), ids });
  return ids.get(slug);
}

/**
 * Anonymous read of the document. Firestore rules return 403 for anything that
 * is not published, including missing documents, so 403 and 404 both mean
 * "unavailable". Any other failure is unknown and yields a temporary outage.
 */
async function accessFor(id: string): Promise<Access | null> {
  // In-house games (CodeRunner, ByteSurge, NeuroCore) are defined in code and
  // have no Firestore document, so they are always public. Nothing else is exempt.
  if (FEATURED_GAME_IDS.has(id)) return "public";

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.access;

  const pending = inFlight.get(id);
  if (pending) return pending;
  if (inFlight.size >= MAX_ENTRIES) return null;
  const lookup = lookupAccess(id).finally(() => inFlight.delete(id));
  inFlight.set(id, lookup);
  return lookup;
}

async function lookupAccess(id: string): Promise<Access | null> {
  let result: Access | null = null;
  try {
    const response = await fetch(FIRESTORE_DOCUMENT + encodeURIComponent(id), {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) {
      const document = await response.json();
      result = isPublished(document?.fields?.status?.stringValue) ? "public" : "unavailable";
    } else if (response.status === 403 || response.status === 404) {
      result = "unavailable";
    }
  } catch {
    result = null;
  }

  if (result) {
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(id, { access: result, at: Date.now() });
  }
  return result;
}

const UNAVAILABLE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Game unavailable - GlitchRealm</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b12;color:#e6e6f0;font-family:system-ui,sans-serif;text-align:center;padding:24px}a{color:#00fff9}</style>
</head>
<body>
<main>
<h1>This game is no longer available</h1>
<p><a href="/games">Browse the GlitchRealm games</a></p>
</main>
</body>
</html>
`;

function unavailableResponse(): Response {
  return new Response(UNAVAILABLE_PAGE, {
    status: 410,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
      "x-glitchrealm-render": "unavailable",
    },
  });
}

export default async (request: Request, context: Context) => {
  if (request.method !== "GET" && request.method !== "HEAD") return;
  const url = new URL(request.url);
  const snapshot = /^\/assets\/game-data\//i.test(url.pathname);
  const slug = staticSlug(url.pathname);
  let id = "";
  if (snapshot) {
    id = url.pathname.match(/^\/assets\/game-data\/([A-Za-z0-9_-]+)\.json$/)?.[1] ?? "";
    if (!ID_PATTERN.test(id)) return new Response(null, { status: 404 });
  } else if (/^\/game-detail(?:\.html)?\/?$/i.test(url.pathname)) {
    id = url.searchParams.get("id") ?? "";
  } else if (slug && slug !== "url-tester") {
    try {
      id = await staticGameId(url, slug) ?? "";
    } catch {
      return temporarilyUnavailable();
    }
    if (!id) {
      const response = await context.next();
      // Keep legitimate redirects and 404 pages, but don't serve an HTML
      // artifact that isn't represented in the inventory for this deploy.
      if (!response.ok) return response;
      return new Response("Game not found", { status: 404, headers: { "cache-control": "no-store" } });
    }
  }
  if (!ID_PATTERN.test(id)) return;
  const access = await accessFor(id);
  if (access === null) return temporarilyUnavailable();
  if (access === "unavailable") {
    if (!snapshot) return unavailableResponse();
    return Response.json({}, { status: 410, headers: { "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  // Stream the origin response and never let a cached public copy skip the
  // takedown check on the next request.
  const response = await context.next();
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  headers.set("netlify-cdn-cache-control", "no-store");
  return withRegionalConsent(request, context, new Response(response.body, { status: response.status, headers }));
};

function temporarilyUnavailable() {
  return new Response("Game availability could not be checked. Please try again shortly.", {
    status: 503,
    headers: { "cache-control": "no-store", "retry-after": "10" },
  });
}
