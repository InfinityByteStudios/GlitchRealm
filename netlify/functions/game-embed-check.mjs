/**
 * Can this game be shown in the GlitchRealm Player?
 *
 *   GET /.netlify/functions/game-embed-check?id=<gameId>&source=embed|play
 *   -> { "embeddable": true | false | null }
 *
 * A browser cannot tell a refused cross-origin iframe from a working one, but
 * the refusal is declared in response headers (X-Frame-Options, CSP
 * frame-ancestors) that a server can read. `null` means "could not tell", and
 * the player then tries to load the game anyway.
 *
 * Takes a game id, never a URL, so it only ever requests published game URLs.
 * `source` names the field the player is framing: gameEmbedUrl or playUrl.
 */
import { FEATURED_GAMES } from '../../scripts/lib/games.mjs';
import { isPublished } from '../../scripts/lib/game-catalog.mjs';
import { check } from './lib/frame-check.mjs';

const FIRESTORE_DOCUMENT =
  'https://firestore.googleapis.com/v1/projects/shared-sign-in/databases/(default)/documents/game_submissions/';
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

async function frameUrlFor(id, field) {
  const featured = FEATURED_GAMES.find((game) => game.id === id);
  if (featured) return featured[field] || null;

  const response = await fetch(FIRESTORE_DOCUMENT + encodeURIComponent(id), {
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) return null;
  const fields = (await response.json())?.fields;
  if (!isPublished(fields?.status?.stringValue)) return null;
  return String(fields?.[field]?.stringValue || '').trim() || null;
}

export default async (request) => {
  const requestUrl = new URL(request.url);
  const id = requestUrl.searchParams.get('id') || '';
  if (!ID_PATTERN.test(id)) return Response.json({ embeddable: null }, { status: 400 });

  const field = requestUrl.searchParams.get('source') === 'embed' ? 'gameEmbedUrl' : 'playUrl';
  let embeddable = null;
  try {
    const frameUrl = await frameUrlFor(id, field);
    if (frameUrl) embeddable = await check(frameUrl, requestUrl.origin);
  } catch (error) {
    if (error?.cause?.code === 'ENOTFOUND') embeddable = false;
  }

  return Response.json({ embeddable }, {
    headers: {
      'cache-control': 'public, max-age=60',
      'netlify-cdn-cache-control': embeddable === null ? 'no-store' : 'public, s-maxage=300',
      'netlify-vary': 'query=id|source',
    },
  });
};
