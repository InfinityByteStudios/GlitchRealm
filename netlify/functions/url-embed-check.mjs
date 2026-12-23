/**
 * Can an arbitrary URL be shown in the GlitchRealm Player?
 *
 *   GET /.netlify/functions/url-embed-check?url=<https URL>
 *   -> { "embeddable": true | false | null }
 *
 * Used by the player test page (/game/url-tester/). Same header rules as
 * game-embed-check, but takes the URL itself. Only public https hosts are
 * requested, and redirects are followed with the same checks.
 */
import { check } from './lib/frame-check.mjs';

const MAX_LENGTH = 2048;

export default async (request) => {
  const requestUrl = new URL(request.url);
  const raw = (requestUrl.searchParams.get('url') || '').trim();
  let target;
  try {
    target = new URL(raw);
  } catch {
    return Response.json({ embeddable: null, error: 'invalid-url' }, { status: 400 });
  }
  if (raw.length > MAX_LENGTH || target.protocol !== 'https:') {
    return Response.json({ embeddable: null, error: 'invalid-url' }, { status: 400 });
  }

  let embeddable = null;
  try {
    embeddable = await check(target.href, requestUrl.origin);
  } catch (error) {
    if (error?.cause?.code === 'ENOTFOUND') embeddable = false;
  }

  return Response.json({ embeddable }, {
    headers: { 'cache-control': 'no-store' },
  });
};
