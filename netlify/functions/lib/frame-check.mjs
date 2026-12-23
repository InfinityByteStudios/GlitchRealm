/**
 * Framing check shared by the game embed functions: can a URL be shown inside
 * another site's iframe? Reads the refusal headers (X-Frame-Options, CSP
 * frame-ancestors) of the page, following redirects. Returns true, false, or
 * null when it cannot tell.
 */

const MAX_REDIRECTS = 5;

/** https URLs on a public DNS name only: no IP literals or internal hosts. */
export function isPublicHttps(url) {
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

export async function check(frameUrl, siteOrigin) {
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

