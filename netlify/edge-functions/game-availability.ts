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
 * - Firestore unreachable or slow: the page is returned unchanged; the page's own
 *   script still checks status before it shows any game content.
 *
 * The neutral page never shows why a game was removed.
 */

import type { Context } from "@netlify/edge-functions";

import { isPublished } from "../../scripts/lib/game-catalog.mjs";
import { FEATURED_GAME_IDS } from "../../scripts/lib/game-cards.mjs";
import { isHtmlResponse, isInternalRequest, rewrittenHeaders } from "../edge-lib/static-html.ts";

const FIRESTORE_DOCUMENT =
  "https://firestore.googleapis.com/v1/projects/shared-sign-in/databases/(default)/documents/game_submissions/";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const BAKED_ID = /window\.__GAME_DETAIL_STATIC__ = \{"id":"([A-Za-z0-9_-]{1,128})"/;
const FRESH_MS = 60_000;
const TIMEOUT_MS = 2500;

type Access = "public" | "unavailable";

const cache = new Map<string, { access: Access; at: number }>();

/**
 * Anonymous read of the document. Firestore rules return 403 for anything that
 * is not published, including missing documents, so 403 and 404 both mean
 * "unavailable". Any other failure is unknown and returns null (fail open).
 */
async function accessFor(id: string): Promise<Access | null> {
  // In-house games (CodeRunner, ByteSurge, NeuroCore) are defined in code and
  // have no Firestore document, so they are always public. Nothing else is exempt.
  if (FEATURED_GAME_IDS.has(id)) return "public";

  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.access;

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

  if (result) cache.set(id, { access: result, at: Date.now() });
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
      "cache-control": "public, max-age=60",
      "x-robots-tag": "noindex",
      "x-glitchrealm-render": "unavailable",
    },
  });
}

export default async (request: Request, context: Context) => {
  if (request.method !== "GET" || isInternalRequest(request)) return;

  const url = new URL(request.url);

  // Game snapshot the detail page fetches first: /assets/game-data/<id>.json.
  // It is only rebuilt on deploy, so a delisted game's snapshot must be blocked here.
  if (url.pathname.startsWith("/assets/game-data/")) {
    const file = url.pathname.slice("/assets/game-data/".length);
    const id = file.endsWith(".json") ? file.slice(0, -".json".length) : "";
    if (!ID_PATTERN.test(id)) return;
    if ((await accessFor(id)) === "unavailable") {
      return new Response("{}", {
        status: 410,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "x-robots-tag": "noindex",
        },
      });
    }
    return;
  }

  // Dynamic detail page: the id is in the query string.
  if (url.pathname === "/game-detail") {
    const id = url.searchParams.get("id") || "";
    if (!ID_PATTERN.test(id)) return;
    if ((await accessFor(id)) === "unavailable") return unavailableResponse();
    return;
  }

  // Baked static game pages: the id is embedded in the page's hydration data.
  const response = await context.next();
  if (!isHtmlResponse(response)) return response;

  const html = await response.text();
  const id = (html.match(BAKED_ID) || [])[1] || "";
  if (ID_PATTERN.test(id) && (await accessFor(id)) === "unavailable") {
    return unavailableResponse();
  }
  return new Response(html, { status: response.status, headers: rewrittenHeaders(response, false) });
};
