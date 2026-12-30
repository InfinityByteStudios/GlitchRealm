import type { Context } from "@netlify/edge-functions";
import { withRegionalConsent } from "../edge-lib/consent-region.mjs";

/** Add the same request-scoped region signal to every eligible main-site page. */
export default async (request: Request, context: Context) => {
  const response = await context.next();
  return withRegionalConsent(request, context, response);
};
