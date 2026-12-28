// Firebase Admin access for the Giveaways admin console.
//
// The giveaways collections (giveaway_admin, giveaway_private, giveaways) are closed to browser
// clients by the Firestore security rules, so every read and write happens here on the server with
// the service account, which bypasses the rules by design.
//
// The same Firebase project serves the public site, so the credentials are the ones already
// configured for the site (FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY).
import { cert, getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'

const APP_NAME = 'giveaway-admin'

let db: Firestore | null = null

function projectId(): string {
  return (process.env.FIREBASE_PROJECT_ID || 'shared-sign-in').trim()
}

function firebaseApp() {
  const existing = getApps().find((app) => app.name === APP_NAME)
  if (existing) return existing

  // The emulator ignores credentials, so the service account is optional there.
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    return initializeApp({ projectId: projectId() }, APP_NAME)
  }

  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim()
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n')
  if (!clientEmail || !privateKey) {
    throw new Error('Firebase service account is not configured')
  }
  return initializeApp(
    { credential: cert({ projectId: projectId(), clientEmail, privateKey }), projectId: projectId() },
    APP_NAME,
  )
}

/** The Firestore instance used for the giveaways collections. */
export function getGiveawayDb(): Firestore {
  if (!db) db = getFirestore(firebaseApp())
  return db
}
