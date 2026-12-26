// POST /.netlify/functions/game-manage-start-verification
// Body: { gameId, email, note? }
//
// Starts the "Manage This Game" ownership check: if `email` matches the
// game's developerEmail, emails a 6-digit code. Whether or not it matched,
// the HTTP response is identical, so the endpoint can't be used to test
// which email a game is registered under.

import * as gameManageFirebase from './lib/game-manage-firebase.js';
import * as crypto from './lib/game-manage-crypto.js';
import * as email from './lib/game-manage-email.js';
import * as repo from './lib/game-manage-db.js';
import { modernHandler } from './lib/lambda-compat.mjs';

const { loadGame } = gameManageFirebase;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_COOLDOWN_MS = 60 * 1000;

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function json(statusCode, body, origin) {
  return { statusCode, headers: { ...corsHeaders(origin), 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

// Always the same shape and wording, whether or not the email matched, so a
// caller can't distinguish "wrong email" from "code sent" from the response.
const GENERIC_OK = { ok: true, message: "If that email is on file for this game, we've sent a 6-digit code. It expires in 10 minutes." };

const handler = async (event) => {
  const origin = event.headers?.origin || event.headers?.Origin || '';
  if (event.httpMethod === 'OPTIONS') return { statusCode: 204, headers: corsHeaders(origin), body: '' };
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' }, origin);

  let payload;
  try {
    payload = JSON.parse(event.body || '{}');
  } catch {
    return json(400, { error: 'Invalid JSON body' }, origin);
  }

  const gameId = String(payload.gameId || '').trim();
  const candidateEmail = String(payload.email || '').trim().toLowerCase();
  const note = String(payload.note || '').trim().slice(0, 500);
  if (!gameId || !candidateEmail || !EMAIL_PATTERN.test(candidateEmail)) {
    return json(400, { error: 'gameId and a valid email are required' }, origin);
  }

  const ip = event.headers?.['x-nf-client-connection-ip'] || event.headers?.['client-ip'] || '';

  try {
    // Coarse abuse controls: a handful of codes per game+email per hour, and a
    // broader per-IP cap across every game, on top of the resend cooldown below.
    if (await repo.rateLimitHit(`email:${gameId}:${candidateEmail}`, 5, 3600)) {
      return json(429, { error: 'Too many requests for this game. Try again later.' }, origin);
    }
    if (ip && await repo.rateLimitHit(`ip:${ip}`, 20, 3600)) {
      return json(429, { error: 'Too many requests. Try again later.' }, origin);
    }

    const last = await repo.latestVerificationRequest(gameId, candidateEmail);
    if (last && !last.consumed_at && Date.now() - new Date(last.created_at).getTime() < RESEND_COOLDOWN_MS) {
      return json(429, { error: 'Please wait a minute before requesting another code.' }, origin);
    }

    const game = await loadGame(gameId, { includeUnpublished: true });
    if (!game) return json(404, { error: 'Game not found' }, origin);

    const registeredEmail = String(game.developerEmail || '').trim().toLowerCase();

    if (!registeredEmail) {
      // No developer email on file at all (a pre-verification-era submission):
      // nothing to automatically match against, so this goes to manual review
      // instead of a code. The game having no contact on file isn't a secret
      // about any particular person, so a distinct response here is fine.
      await repo.createOwnershipClaim({ gameId, claimedEmail: candidateEmail, note });
      await repo.logEvent({ gameId, actorType: 'developer', actorLabel: candidateEmail, eventType: 'ownership_claim_submitted', detail: { note } });
      return json(200, {
        ok: true,
        manualReview: true,
        message: "This game doesn't have a verified contact on file yet. We've sent your claim to our team for manual review.",
      }, origin);
    }

    const matched = crypto.timingSafeEqual(registeredEmail, candidateEmail);
    const code = crypto.randomSixDigitCode();
    const salt = crypto.randomSalt();
    const codeHash = crypto.hashCode(code, salt);
    const expiresAt = new Date(Date.now() + CODE_TTL_MS).toISOString();

    await repo.createVerificationRequest({ gameId, email: candidateEmail, codeHash, codeSalt: salt, matched, expiresAt, ip });
    await repo.logEvent({ gameId, actorType: 'developer', actorLabel: candidateEmail, eventType: 'verification_code_requested', detail: { matched } });

    if (matched) {
      await email.sendVerificationCodeEmail({ to: registeredEmail, gameTitle: game.title || 'your game', code });
    }
    // When it doesn't match, no email is sent and no code could ever verify —
    // the response below is identical either way.

    return json(200, GENERIC_OK, origin);
  } catch (err) {
    console.error('[game-manage-start-verification] failed:', err?.message);
    return json(500, { error: 'Something went wrong. Please try again.' }, origin);
  }
};

export default modernHandler(handler);
