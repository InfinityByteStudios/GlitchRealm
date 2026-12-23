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

const FIRESTORE_DOCUMENT =
  'https://firestore.googleapis.com/v1/projects/shared-sign-in/databases/(default)/documents/game_submissions/';
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_REDIRECTS = 5;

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

/** https URLs on a public DNS name only: no IP literals or internal hosts. */
function isPublicHttps(url) {
  const host = url.hostname;
  return url.protocol === 'https:'
    && host.includes('.')
    && !host.startsWith('[')
    && !/^[\d.]+$/.test(host)
    && !/\.(local|internal|localhost)$/i.test(host);
}

function sourceAllows(source, origin) {
  const value = source.toLowerCase();
  if (value === '*' || value === 'https:') return true;
  const { protocol, host } = new URL(origin);
  const match = value.match(/^(?:([a-z]+):\/\/)?([^/:]+)(?::(?:\d+|\*))?\/?$/);
  if (!match) return false;
  const [, scheme, pattern] = match;
  if (scheme && `${scheme}:` !== protocol) return false;
  const hostname = host.split(':')[0];
  return pattern.startsWith('*.') ? hostname.endsWith(pattern.slice(1)) : hostname === pattern;
}

function headersAllowFraming(headers, gameOrigin, siteOrigin) {
  // Several CSP headers arrive comma-joined, and every one of them applies.
  const lists = (headers.get('content-security-policy') || '')
    .split(',')
    .map((policy) => policy.match(/(?:^|;)\s*frame-ancestors\s+([^;]*)/i))
    .filter(Boolean)
    .map((match) => match[1].trim().split(/\s+/));

  // frame-ancestors, when present, replaces X-Frame-Options.
  if (lists.length) {
    return lists.every((sources) => sources.some((source) =>
      source === "'self'" ? gameOrigin === siteOrigin : sourceAllows(source, siteOrigin)));
  }

  const xfo = (headers.get('x-frame-options') || '').toUpperCase();
  if (/\bDENY\b/.test(xfo)) return false;
  if (/\bSAMEORIGIN\b/.test(xfo)) return gameOrigin === siteOrigin;
  return true;
}

async function check(frameUrl, siteOrigin) {
  let url = new URL(frameUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!isPublicHttps(url)) return null;
    const response = await fetch(url, {
      redirect: 'manual',
      headers: { accept: 'text/html' },
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();

    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      url = new URL(location, url);
      continue;
    }
    if (response.status === 404 || response.status === 410) return false;
    // Bot protection and temporary errors say nothing about framing.
    if (!response.ok) return null;
    return headersAllowFraming(response.headers, url.origin, siteOrigin);
  }
  return null;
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
