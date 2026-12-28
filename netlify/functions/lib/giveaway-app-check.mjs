import { createHash } from 'node:crypto';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { getGiveawayDb } from './giveaway-firestore.mjs';

const PROJECT_NUMBER = '332039027753';
const APP_ID = `1:${PROJECT_NUMBER}:web:aa7c6877d543bb90363038`;
const ISSUER = `https://firebaseappcheck.googleapis.com/${PROJECT_NUMBER}`;
const KEYS = createRemoteJWKSet(new URL('https://firebaseappcheck.googleapis.com/v1/jwks'));

export async function consumeGiveawayToken(db, token, expiresAt) {
  const digest = createHash('sha256').update(token).digest('hex');
  const replay = db.collection('giveaway_rate_limits').doc(`appcheck_${digest}`);
  // Create, not set: only one concurrent request can consume this token.
  try {
    await replay.create({ count: 1, resetAt: new Date(expiresAt * 1000) });
    return true;
  } catch (error) {
    if (error?.code === 6 || error?.code === 'already-exists') return false;
    throw error;
  }
}

// Validate Firebase's signed App Check JWT against its published JWKS, then
// consume it atomically within this service. Keep only a hash until expiry.
export function createAppCheckVerifier({
  keys = KEYS, consume = (token, expiresAt) => consumeGiveawayToken(getGiveawayDb(), token, expiresAt),
} = {}) {
  return async (token) => {
    let expiresAt;
    try {
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ['RS256'], typ: 'JWT', issuer: ISSUER,
        audience: `projects/${PROJECT_NUMBER}`, subject: APP_ID, requiredClaims: ['exp'],
      });
      expiresAt = payload.exp;
    } catch (error) {
      if (error instanceof errors.JWKSTimeout || !(error instanceof errors.JOSEError)) throw error;
      return false;
    }
    return consume(token, expiresAt);
  };
}
