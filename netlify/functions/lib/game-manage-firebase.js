// Shared Firebase Admin SDK access for the "Manage This Game" functions.
// Reads the same service-account env vars submit-game.js already uses.
// The admin SDK bypasses Firestore security rules by design, so this is the
// only place in this feature that is allowed to read or write game_submissions.

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'shared-sign-in';
const HAS_SERVICE_ACCOUNT = Boolean(process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY);

let app;
let db;
let auth;

function init() {
  if (app) return;
  if (!HAS_SERVICE_ACCOUNT) throw new Error('Firebase service account is not configured');
  const { initializeApp, cert } = require('firebase-admin/app');
  const serviceAccount = {
    projectId: PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
  };
  app = initializeApp({ credential: cert(serviceAccount), projectId: PROJECT_ID }, 'game-manage');
}

function getDb() {
  if (!db) {
    init();
    db = require('firebase-admin/firestore').getFirestore(app);
  }
  return db;
}

function getAdminAuth(authFactory) {
  if (!auth) {
    init();
    auth = authFactory ? authFactory(app) : require('firebase-admin/auth').getAuth(app);
  }
  return auth;
}

/** A Firestore auto-id: 20 alphanumeric characters. Guards every path built from user input. */
const GAME_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function isValidGameId(id) {
  return typeof id === 'string' && GAME_ID_PATTERN.test(id);
}

/**
 * Loads a game doc. Returns null when the id is malformed, the doc does not
 * exist, or (unless includeUnpublished) the game is not published — callers
 * generally should not reveal more than the public game-detail page would.
 */
async function loadGame(gameId, { includeUnpublished = false } = {}) {
  if (!isValidGameId(gameId)) return null;
  const snap = await getDb().collection('game_submissions').doc(gameId).get();
  if (!snap.exists) return null;
  const data = snap.data();
  if (!includeUnpublished && data.status !== 'published') return null;
  return { id: snap.id, ...data };
}

/** Verifies a Firebase ID token and requires the admin or developer custom claim. */
async function requireAdmin(event, authFactory) {
  const header = event.headers?.authorization || event.headers?.Authorization || '';
  const match = header.match(/^Bearer (.+)$/);
  if (!match) return null;
  try {
    const decoded = await getAdminAuth(authFactory).verifyIdToken(match[1], true);
    if (decoded.admin === true || decoded.developer === true) return decoded;
    return null;
  } catch {
    return null;
  }
}

function getFirebaseApp() {
  init();
  return app;
}

module.exports = { getDb, getFirebaseApp, getAdminAuth, loadGame, isValidGameId, requireAdmin };
