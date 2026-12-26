/**
 * Framing check shared by the game embed functions: can a URL be shown inside
 * another site's iframe? Reads the refusal headers (X-Frame-Options, CSP
 * frame-ancestors) of the page, following redirects. Returns true, false, or
 * null when it cannot tell.
 */

const FRAME_CHECK_ORIGINS = new Set([
  'https://glitchrealm.ca',
  'https://coderunner.glitchrealm.ca',
  'https://bytesurge.glitchrealm.ca',
  'https://neurocore.glitchrealm.ca',
]);

/** Probe only first-party hosting; other titles are tried by the browser. */
export function isPublicHttps(url) {
  return FRAME_CHECK_ORIGINS.has(url.origin) && !url.username && !url.password;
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

export async function check(frameUrl, siteOrigin) {
  const url = new URL(frameUrl);
  if (!isPublicHttps(url)) return null;
  const response = await fetch(url, {
    redirect: 'manual',
    headers: { accept: 'text/html' },
    signal: AbortSignal.timeout(3500),
  });
  await response.body?.cancel();
  if (response.status === 404 || response.status === 410) return false;
  if (!response.ok) return null;
  return headersAllowFraming(response.headers, url.origin, siteOrigin);
}
