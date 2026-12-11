/**
 * Helpers shared by the crawler-facing edge functions.
 *
 * Every public page on GlitchRealm is baked into static HTML at build time,
 * so crawlers and AI agents can read the deployed file directly. The Netlify
 * Prerender extension instead loads pages in a headless browser for those
 * clients, which sometimes fails with "Prerender failed. Navigation returned
 * no response." (HTTP 500), serves copies cached for days, and drops the
 * site's security headers.
 *
 * `fetchStaticHtml` asks for the same URL again with a regular browser
 * User-Agent plus a loop-guard header. That request skips the prerender
 * extension and gets the deployed file, the same document a person receives.
 */

/** Set on internal requests so our edge functions step aside on re-entry. */
export const INTERNAL_HEADER = "x-glitchrealm-static";

// A plain desktop Chrome UA: Netlify categorizes it as `browser`, so the
// prerender extension leaves the internal request alone.
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const STATIC_TIMEOUT_MS = 8000;

/**
 * True for clients that Netlify does not categorize as a browser: search
 * crawlers, AI agents, link previews, tooling and unknown/empty UAs. Local
 * `netlify dev` does not set the header, which is treated as a browser.
 */
export function isAgentRequest(request: Request): boolean {
  const category = (request.headers.get("netlify-agent-category") || "").toLowerCase();
  return category !== "" && !category.startsWith("browser");
}

export function isInternalRequest(request: Request): boolean {
  return request.headers.has(INTERNAL_HEADER);
}

/** Only plain page loads are handled; everything else passes straight through. */
export function isPageRequest(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  const url = new URL(request.url);
  if (url.pathname.startsWith("/.netlify/") || url.pathname.includes("prerender")) return false;
  const last = url.pathname.split("/").pop() || "";
  // Extensionless pretty URLs and .html files only.
  return !last.includes(".") || last.endsWith(".html");
}

/**
 * The deployed static response for `request.url`, or null when it cannot be
 * fetched. Redirects are passed back unchanged.
 */
export async function fetchStaticHtml(request: Request): Promise<Response | null> {
  const headers = new Headers();
  headers.set("user-agent", BROWSER_UA);
  headers.set("accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8");
  headers.set("accept-encoding", "identity");
  headers.set(INTERNAL_HEADER, "1");
  const language = request.headers.get("accept-language");
  if (language) headers.set("accept-language", language);

  try {
    const response = await fetch(request.url, {
      method: request.method === "HEAD" ? "HEAD" : "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(STATIC_TIMEOUT_MS),
    });
    if (response.status >= 500) return null;
    return response;
  } catch {
    return null;
  }
}

/**
 * Copies a response's headers for a body that was re-read or rewritten.
 * Length/encoding/ETag describe the original bytes, not the new body.
 */
export function rewrittenHeaders(source: Response, changed: boolean): Headers {
  const headers = new Headers(source.headers);
  headers.delete("content-length");
  headers.delete("content-encoding");
  if (changed) headers.delete("etag");
  return headers;
}

export function isHtmlResponse(response: Response): boolean {
  return response.status === 200 && /text\/html/i.test(response.headers.get("content-type") || "");
}
