import { createAppCheckVerifier } from './lib/giveaway-app-check.mjs';
import { EntryError, makeGiveawayEntry } from './lib/giveaway-entry.mjs';
import { getGiveawayDb } from './lib/giveaway-firestore.mjs';

const MAX_BYTES = 4096;

function json(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

async function readPayload(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new EntryError(400, 'Missing entry details.');
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > MAX_BYTES) {
      await reader.cancel();
      throw new EntryError(413, 'Entry details are too long.');
    }
    body += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(body + decoder.decode());
  } catch {
    throw new EntryError(400, 'Invalid entry details.');
  }
}

export function createEntryHandler({ getDb, attest, env, report, sendEmail, clock }) {
  return async (request, context) => {
    const unavailable = 'Email verification is temporarily unavailable. Please try again later.';
    if (request.method === 'GET') {
      return env.GIVEAWAY_APPCHECK_SITE_KEY
        ? json({ siteKey: env.GIVEAWAY_APPCHECK_SITE_KEY })
        : json({ error: unavailable }, 503);
    }
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405, { Allow: 'GET, POST' });
    const origin = request.headers.get('origin');
    if (origin !== new URL(request.url).origin || !context.ip) {
      return json({ error: 'Open the giveaway page on GlitchRealm to enter.' }, 403);
    }
    if (!env.GIVEAWAY_APPCHECK_SITE_KEY || !env.GIVEAWAY_HMAC_KEY || !env.RESEND_API_KEY) {
      return json({ error: unavailable }, 503);
    }
    if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return json({ error: 'Send JSON entry details.' }, 415);
    }
    try {
      const payload = await readPayload(request);
      if (!['request', 'verify'].includes(payload?.action)) throw new EntryError(400, 'Invalid entry action.');
      const token = request.headers.get('x-firebase-appcheck');
      if (!token || token.length > 4096 || !(await attest(token))) {
        throw new EntryError(403, 'Could not verify this browser. Reload and try again.');
      }
      const flow = makeGiveawayEntry({ db: getDb(), secret: env.GIVEAWAY_HMAC_KEY, report, sendEmail, clock });
      const result = payload.action === 'request'
        ? await flow.requestCode(payload, context.ip)
        : await flow.verifyCode(payload, context.ip);
      return json(result);
    } catch (error) {
      if (error instanceof EntryError) {
        const headers = error.retryAfter ? { 'Retry-After': String(error.retryAfter) } : {};
        return json({ error: error.message }, error.status, headers);
      }
      report('entry-request');
      return json({ error: unavailable }, 503);
    }
  };
}

export default createEntryHandler({
  getDb: getGiveawayDb,
  env: process.env,
  report: (stage) => console.error('[giveaways]', stage),
  attest: createAppCheckVerifier(),
});
