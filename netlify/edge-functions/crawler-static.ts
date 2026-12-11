/**
 * crawler-static — the baked HTML for search crawlers and AI agents.
 *
 * Declared in netlify.toml (so it runs before edge functions added by
 * extensions) and only for requests Netlify does not categorize as a browser.
 * Crawlers get the deployed static file, which already contains the
 * full content, metadata and JSON-LD: fast, always fresh for the current
 * deploy, with the site's security headers, and never a prerender 500.
 *
 * `/` and `/games` are handled by live-catalog instead. The dynamic
 * `/game-detail?id=` page is left to the prerender extension because its
 * content is rendered client-side.
 */

import type { Context } from "@netlify/edge-functions";

import {
  fetchStaticHtml,
  isHtmlResponse,
  isInternalRequest,
  isPageRequest,
  rewrittenHeaders,
} from "../edge-lib/static-html.ts";

export default async (request: Request, context: Context) => {
  if (isInternalRequest(request) || !isPageRequest(request)) return;

  const staticResponse = await fetchStaticHtml(request);
  // Anything unexpected (fetch failure, 5xx): fall back to the normal chain.
  if (!staticResponse) return context.next();
  if (!isHtmlResponse(staticResponse)) {
    // Redirects, 404s and non-HTML keep their own status and headers.
    if (staticResponse.status >= 300 && staticResponse.status < 500) {
      return new Response(staticResponse.body, {
        status: staticResponse.status,
        headers: rewrittenHeaders(staticResponse, false),
      });
    }
    return context.next();
  }

  const headers = rewrittenHeaders(staticResponse, false);
  headers.set("x-glitchrealm-render", "static");
  return new Response(staticResponse.body, { status: 200, headers });
};
