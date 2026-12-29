import type { Context } from '@netlify/edge-functions';
import { withRegionalConsent } from '../edge-lib/consent-region.mjs';
import { PUBLIC_STATUSES, SITE, giveawayUrl, httpsUrl, validSlug } from '../../js/giveaway-model.mjs';
import { fetchStaticHtml, isHtmlResponse, rewrittenHeaders } from '../edge-lib/static-html.ts';

const FIRESTORE = 'https://firestore.googleapis.com/v1/projects/shared-sign-in/databases/(default)/documents';
const DEFAULT_IMAGE = `${SITE}/assets/favicon-512.png`;
const TEMPLATE = '/sites/main/pages/giveaways/giveaway.html';

type DocumentFields = Record<string, { stringValue?: string }>;
const safe = (value: string) => value.replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char] ?? char);

export function withGiveawayMetadata(html: string, slug: string, fields: DocumentFields) {
  const label = fields.title?.stringValue ?? 'Giveaway';
  const description = fields.description?.stringValue ?? '';
  const title = `${label} | GlitchRealm Giveaways`;
  const summary = description.replace(/\s+/g, ' ').trim().slice(0, 180);
  const url = giveawayUrl(slug);
  const image = httpsUrl(fields.coverUrl?.stringValue) ?? DEFAULT_IMAGE;
  const alt = fields.coverAlt?.stringValue || (image === DEFAULT_IMAGE ? 'GlitchRealm' : label);
  const values: Record<string, string> = {
    description: summary, 'og:title': title, 'og:description': summary, 'og:url': url,
    'og:image': image, 'og:image:alt': alt, 'twitter:title': title,
    'twitter:description': summary, 'twitter:image': image, 'twitter:image:alt': alt,
    robots: 'index, follow',
  };
  return html
    .replace(/<title>[^<]*<\/title>/i, () => `<title>${safe(title)}</title>`)
    .replace(/(<link rel="canonical" href=")[^"]*/i, (_, prefix) => prefix + safe(url))
    .replace(/<meta (name|property)="([^"]+)" content="[^"]*"\s*\/?\s*>/gi, (tag, attribute, key) =>
      Object.hasOwn(values, key) ? `<meta ${attribute}="${key}" content="${safe(values[key])}">` : tag)
    .replace(/(<header\b[^>]*\bid="giveaway-intro"[^>]*>)[\s\S]*?(<\/header>)/i,
      (_, open, close) => `${open}<h1>${safe(label)}</h1><p>${safe(description)}</p>${close}`);
}

export default async (request: Request, context: Context) => {
  if (!['GET', 'HEAD'].includes(request.method)) return context.next();
  const url = new URL(request.url);
  const { pathname } = url;

  if (pathname === '/giveaways/' || pathname === '/giveaways') {
    return withRegionalConsent(request, context, await context.next());
  }
  const slug = pathname.match(/^\/giveaways\/([^/]+)\/?$/)?.[1];
  if (!validSlug(slug)) return new Response('Giveaway not found.', { status: 404 });
  if (pathname.endsWith('/')) return Response.redirect(new URL(pathname.slice(0, -1) + url.search, url), 301);

  // Anonymous REST reads enforce the same Firestore rules as the browser.
  const [page, doc] = await Promise.all([
    fetchStaticHtml(new Request(new URL(TEMPLATE, url), { method: request.method })),
    fetch(`${FIRESTORE}/giveaways/${slug}`, { signal: AbortSignal.timeout(2500) }).catch(() => null),
  ]);
  const fields: DocumentFields | undefined = doc?.ok
    ? (await doc.json().catch(() => null))?.fields : undefined;
  const found = fields && PUBLIC_STATUSES.includes(fields.status?.stringValue ?? '');
  const missing = (doc && [403, 404].includes(doc.status)) || (fields && !found);
  const status = found ? 200 : missing ? 404 : 503;
  if (!page?.ok || (request.method !== 'HEAD' && !isHtmlResponse(page))) {
    return new Response(request.method === 'HEAD' ? null : 'Giveaway temporarily unavailable.', {
      status: 503, headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
    });
  }
  const headers = rewrittenHeaders(page, true);
  ['last-modified', 'netlify-cdn-cache-control', 'cdn-cache-control'].forEach((name) => headers.delete(name));
  headers.set('Cache-Control', 'no-store');
  if (!found) headers.set('X-Robots-Tag', 'noindex');
  if (request.method === 'HEAD') return new Response(null, { status, headers });

  const html = await page.text();
  if (!found || !fields) return new Response(html, { status, headers });
  return withRegionalConsent(request, context, new Response(withGiveawayMetadata(html, slug, fields), { status, headers }));
};
