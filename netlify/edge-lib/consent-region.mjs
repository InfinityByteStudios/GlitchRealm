import release from "../../config/analytics-release.json" with { type: "json" };
import regions from "../../config/analytics-opt-out-regions.json" with { type: "json" };

// Google’s EU user consent region is never eligible for a regional default.
const optInCountries = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE GB CH".split(" "));

export function consentTiming(country, subdivision, gpc, approvedRegions = regions) {
  if (gpc) return "gr-gpc";
  if (!/^[A-Z]{2}$/.test(country ?? "") || optInCountries.has(country) || !Array.isArray(approvedRegions)) {
    return "gr-analytics-optin";
  }

  // A country-level entry (currently US) covers the whole country. Otherwise,
  // require an exact country-subdivision match; country-only Canada and
  // unreviewed/unknown subdivisions must remain opt-in.
  const region = /^[A-Z0-9]{1,3}$/.test(subdivision ?? "")
    ? `${country}-${subdivision}`
    : null;
  return approvedRegions.includes(country) || (region && approvedRegions.includes(region))
    ? "gr-analytics-optout"
    : "gr-analytics-optin";
}

export function withRegionalConsent(request, context, response) {
  if (release.approved !== true || context.deploy?.context !== "production" ||
      new URL(request.url).origin !== "https://glitchrealm.ca" || request.method !== "GET" ||
      response.status !== 200 || !/text\/html/i.test(response.headers.get("content-type") ?? "")) return response;

  const timing = consentTiming(context.geo?.country?.code, context.geo?.subdivision?.code,
    request.headers.get("Sec-GPC") === "1");
  if (!timing) return response;

  const headers = new Headers(response.headers);
  // A few specialized page handlers already decorate their response. The
  // site-wide middleware is the fallback for every other HTML route.
  if (headers.has("Server-Timing") && /(?:^|,\s*)gr-(?:analytics-optin|analytics-optout|gpc)(?:;|,|$)/.test(headers.get("Server-Timing") ?? "")) return response;
  const country = context.geo?.country?.code ?? "unknown";
  const subdivision = context.geo?.subdivision?.code;
  const region = subdivision ? `${country}-${subdivision}` : country;
  headers.append("Server-Timing", `${timing};desc="${region}"`);
  // Do not reuse a per-request eligibility signal in another location.
  for (const name of ["Cache-Control", "CDN-Cache-Control", "Netlify-CDN-Cache-Control"]) {
    headers.set(name, "no-store");
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
