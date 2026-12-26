// Bridges Netlify's modern function runtime (a `Request` in, a `Response` out)
// to the classic Lambda handler shape (`event` in, `{ statusCode, headers,
// body }` out) so the existing handler bodies keep working unchanged.
//
// Why the modern runtime: the classic runtime runs on AWS Lambda, which caps
// the combined size of a function's environment variables at 4 KB. This site's
// function-scoped variables (the Firebase service-account key, the SendFox and
// Resend tokens, the Netlify database URL, ...) add up to more than that, so
// AWS refuses to create the function and the deploy fails with "Your
// environment variables exceed the 4KB limit imposed by AWS Lambda".
// Netlify's modern runtime is not AWS Lambda and has no such limit.
//
// The handler only ever reads `event.httpMethod`, `event.headers`,
// `event.body` and `event.queryStringParameters`, so the conversion below is
// a straight translation of those four fields.

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

function headersToObject(headers) {
  const result = {};
  for (const [key, value] of headers) result[key] = value;
  return result;
}

function queryToObject(searchParams) {
  const result = {};
  for (const [key, value] of searchParams) result[key] = value;
  return Object.keys(result).length > 0 ? result : null;
}

/** Builds the classic Lambda `event` for an incoming request. */
export function toLambdaEvent(req, body) {
  const url = new URL(req.url);
  return {
    httpMethod: req.method,
    headers: headersToObject(req.headers),
    body,
    path: url.pathname,
    queryStringParameters: queryToObject(url.searchParams),
    isBase64Encoded: false,
  };
}

/** Turns a classic Lambda response into a `Response`. */
export function toResponse(result) {
  const statusCode = result?.statusCode ?? 200;
  // 204/304 and friends must not carry a body.
  const body = NULL_BODY_STATUSES.has(statusCode) ? null : (result?.body ?? '');
  const headers = { ...(result?.headers ?? {}) };
  // The classic runtime went through API Gateway, which defaulted the content
  // type to JSON when a handler did not set one.
  if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
  }
  return new Response(body, { status: statusCode, headers });
}

/**
 * Wraps a classic Lambda handler so it can run on the modern runtime.
 *
 * @param {(event: object, context: object) => Promise<object>} handler
 * @returns {(req: Request, context: object) => Promise<Response>}
 */
export function modernHandler(handler) {
  return async (req, context) => {
    const body = await req.text();
    return toResponse(await handler(toLambdaEvent(req, body), context));
  };
}
