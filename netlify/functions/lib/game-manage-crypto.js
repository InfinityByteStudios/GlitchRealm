// Crypto helpers for the "Manage This Game" verification + session flow.
// Codes and session tokens are hashed with an HMAC keyed by
// GAME_MANAGE_CODE_SECRET before they ever reach the database, so a leaked
// database row can't be brute-forced or replayed without that server-only key.

const crypto = require('node:crypto');

function secret() {
  const value = process.env.GAME_MANAGE_CODE_SECRET || '';
  if (!value) throw new Error('GAME_MANAGE_CODE_SECRET is not configured');
  return value;
}

function randomSixDigitCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function randomSalt() {
  return crypto.randomBytes(16).toString('hex');
}

function hashCode(code, salt) {
  return crypto.createHmac('sha256', secret()).update(`code:${salt}:${code}`).digest('hex');
}

function randomSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashSessionToken(token) {
  return crypto.createHmac('sha256', secret()).update(`session:${token}`).digest('hex');
}

/** Constant-time string compare so a hash match can't be timed out. */
function timingSafeEqual(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = {
  randomSixDigitCode,
  randomSalt,
  hashCode,
  randomSessionToken,
  hashSessionToken,
  timingSafeEqual,
};
