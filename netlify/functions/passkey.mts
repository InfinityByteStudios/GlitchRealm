// Passkey (WebAuthn) support for the admin console.
//
//   POST /api/passkey/register/options   signed in  -> creation options
//   POST /api/passkey/register/verify    signed in  -> stores the new passkey
//   POST /api/passkey/list               signed in  -> the caller's passkeys
//   POST /api/passkey/remove             signed in  -> deletes one of the caller's passkeys
//   POST /api/passkey/login/options      public     -> request options (discoverable credentials)
//   POST /api/passkey/login/verify       public     -> verifies the assertion, returns a Firebase custom token
//
// Firebase Auth has no passkey support of its own, so a verified passkey is exchanged for a Firebase
// custom token and the browser then calls signInWithCustomToken(). Only UIDs on the admin list can
// register a passkey or receive a token.
import type { Config } from '@netlify/functions'
import { getDatabase } from '@netlify/database'
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { createSign, createVerify, randomBytes, X509Certificate } from 'node:crypto'

const RP_NAME = 'GlitchRealm Admin'
const CHALLENGE_TTL_MS = 5 * 60 * 1000
const MAX_OPEN_CHALLENGES = 500
const MAX_PASSKEYS_PER_ADMIN = 10

// Same fallback list the admin console already ships with; the env var is the real source of truth.
const FALLBACK_ADMIN_UIDS = [
  '6iZDTXC78aVwX22qrY43BOxDRLt1',
  'YR3c4TBw09aK7yYxd7vo0AmI6iG3',
  'g14MPDZzUzR9ELP7TD6IZgk3nzx2',
  '4oGjihtDjRPYI0LsTDhpXaQAJjk1',
  'ZEkqLM6rNTZv1Sun0QWcKYOIbon1',
]

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })

const b64url = (input: Buffer | string) =>
  Buffer.from(input).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')

const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function adminUids(): Set<string> {
  // Read secrets through Netlify.env so they are never inlined into the bundle at build time.
  const fromEnv = String(Netlify.env.get('GLITCHREALM_ADMIN_UIDS') || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  return new Set([...fromEnv, ...FALLBACK_ADMIN_UIDS])
}

// ---------------------------------------------------------------- origin / relying party
function resolveRelyingParty(req: Request) {
  const origin = req.headers.get('origin') || ''
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new HttpError(400, 'Missing or invalid Origin header.')
  }
  const host = url.hostname
  const isLocal = host === 'localhost' && url.protocol === 'http:'
  const isProd = host === 'glitchrealm.ca' || host.endsWith('.glitchrealm.ca')
  const isNetlify = host.endsWith('.netlify.app')
  if (url.protocol !== 'https:' && !isLocal) throw new HttpError(400, 'Passkeys need a secure (https) origin.')
  if (!isProd && !isNetlify && !isLocal) throw new HttpError(403, 'This origin is not allowed to use passkeys.')
  // glitchrealm.ca and admin.glitchrealm.ca share one passkey.
  const rpID = isProd ? 'glitchrealm.ca' : host
  return { rpID, origin: url.origin }
}

// ---------------------------------------------------------------- Firebase helpers
let certCache: { certs: Record<string, string>; expires: number } | null = null

async function googleCerts() {
  if (certCache && certCache.expires > Date.now()) return certCache.certs
  const res = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com')
  if (!res.ok) throw new HttpError(502, 'Could not load Firebase signing keys.')
  const certs = (await res.json()) as Record<string, string>
  certCache = { certs, expires: Date.now() + 60 * 60 * 1000 }
  return certs
}

// Verifies a Firebase ID token (RS256, Google's rotating certs) and returns the caller's uid
// and email address.
async function identityFromIdToken(req: Request): Promise<{ uid: string; email: string }> {
  const header = req.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  const projectId = Netlify.env.get('FIREBASE_PROJECT_ID')
  if (!token || !projectId) throw new HttpError(401, 'Sign in again to continue.')

  const parts = token.split('.')
  if (parts.length !== 3) throw new HttpError(401, 'Sign in again to continue.')
  try {
    const head = JSON.parse(fromB64url(parts[0]).toString('utf8'))
    const claims = JSON.parse(fromB64url(parts[1]).toString('utf8'))
    if (head.alg !== 'RS256' || !head.kid) throw new Error('bad header')
    const certs = await googleCerts()
    const pem = certs[head.kid]
    if (!pem) throw new Error('unknown key')
    const ok = createVerify('RSA-SHA256')
      .update(`${parts[0]}.${parts[1]}`)
      .verify(new X509Certificate(pem).publicKey, fromB64url(parts[2]))
    const now = Math.floor(Date.now() / 1000)
    if (
      !ok ||
      claims.aud !== projectId ||
      claims.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof claims.sub !== 'string' ||
      !claims.sub ||
      claims.exp <= now ||
      claims.iat > now + 60
    ) {
      throw new Error('invalid claims')
    }
    const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : ''
    return { uid: claims.sub, email }
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(401, 'Sign in again to continue.')
  }
}

async function requireAdmin(req: Request): Promise<{ uid: string; email: string }> {
  const identity = await identityFromIdToken(req)
  if (!adminUids().has(identity.uid)) throw new HttpError(403, 'This account is not an administrator.')
  return identity
}

// Mints a Firebase custom token, signed with the service account (no firebase-admin needed).
function createCustomToken(uid: string): string {
  const email = Netlify.env.get('FIREBASE_CLIENT_EMAIL')
  const key = (Netlify.env.get('FIREBASE_PRIVATE_KEY') || '').replace(/\\n/g, '\n')
  if (!email || !key) throw new HttpError(500, 'Passkey sign-in is not configured on the server.')
  const now = Math.floor(Date.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const body = b64url(
    JSON.stringify({
      iss: email,
      sub: email,
      aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
      iat: now,
      exp: now + 3600,
      uid,
    }),
  )
  const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(key)
  return `${head}.${body}.${b64url(sig)}`
}

// ---------------------------------------------------------------- challenge storage
async function saveChallenge(db: ReturnType<typeof getDatabase>, challenge: string, kind: string, uid: string | null) {
  await db.sql`DELETE FROM admin_passkey_challenges WHERE expires_at < NOW()`
  const [{ n }] = (await db.sql`SELECT COUNT(*)::int AS n FROM admin_passkey_challenges`) as any[]
  if (n > MAX_OPEN_CHALLENGES) throw new HttpError(429, 'Too many sign-in attempts. Try again in a few minutes.')
  const id = b64url(randomBytes(18))
  const expires = new Date(Date.now() + CHALLENGE_TTL_MS).toISOString()
  await db.sql`INSERT INTO admin_passkey_challenges (id, challenge, kind, uid, expires_at)
               VALUES (${id}, ${challenge}, ${kind}, ${uid}, ${expires})`
  return id
}

// Single use: the row is deleted as it is read.
async function takeChallenge(db: ReturnType<typeof getDatabase>, id: unknown, kind: string) {
  if (typeof id !== 'string' || !id) throw new HttpError(400, 'Missing challenge.')
  const rows = (await db.sql`DELETE FROM admin_passkey_challenges
                             WHERE id = ${id} AND kind = ${kind} AND expires_at > NOW()
                             RETURNING challenge, uid`) as any[]
  if (!rows.length) throw new HttpError(400, 'That request expired. Please try again.')
  return rows[0] as { challenge: string; uid: string | null }
}

// ---------------------------------------------------------------- handlers
async function registerOptions(req: Request, db: ReturnType<typeof getDatabase>) {
  const { uid } = await requireAdmin(req)
  const { rpID } = resolveRelyingParty(req)
  const existing = (await db.sql`SELECT credential_id, transports FROM admin_passkeys WHERE uid = ${uid}`) as any[]
  if (existing.length >= MAX_PASSKEYS_PER_ADMIN) {
    throw new HttpError(400, `You can register up to ${MAX_PASSKEYS_PER_ADMIN} passkeys. Remove one first.`)
  }
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: uid,
    userDisplayName: 'GlitchRealm admin',
    userID: new TextEncoder().encode(uid),
    attestationType: 'none',
    excludeCredentials: existing.map((r) => ({
      id: r.credential_id,
      transports: r.transports ? String(r.transports).split(',') : undefined,
    })),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  })
  const challengeId = await saveChallenge(db, options.challenge, 'register', uid)
  return json({ options, challengeId })
}

async function registerVerify(req: Request, db: ReturnType<typeof getDatabase>) {
  const { uid, email } = await requireAdmin(req)
  const { rpID, origin } = resolveRelyingParty(req)
  const body = await req.json().catch(() => ({}))
  const stored = await takeChallenge(db, body.challengeId, 'register')
  if (stored.uid !== uid) throw new HttpError(400, 'That request does not belong to this account.')

  let verification
  try {
    verification = await verifyRegistrationResponse({
      response: body.response,
      expectedChallenge: stored.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    })
  } catch {
    throw new HttpError(400, 'The passkey could not be verified.')
  }
  if (!verification.verified) throw new HttpError(400, 'The passkey could not be verified.')

  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo
  const name = String(body.name || '').trim().slice(0, 60) || 'Passkey'
  const transports = (credential.transports || []).join(',')
  // The email is kept with the credential so a passkey session can be tied back to the
  // account it was registered from. Registering the same passkey again refreshes it.
  await db.sql`INSERT INTO admin_passkeys (credential_id, uid, public_key, counter, transports, device_type, backed_up, name, email)
               VALUES (${credential.id}, ${uid}, ${b64url(Buffer.from(credential.publicKey))}, ${credential.counter},
                       ${transports}, ${credentialDeviceType}, ${credentialBackedUp}, ${name}, ${email || null})
               ON CONFLICT (credential_id) DO UPDATE SET email = COALESCE(EXCLUDED.email, admin_passkeys.email)`
  return json({ ok: true, email })
}

async function listPasskeys(req: Request, db: ReturnType<typeof getDatabase>) {
  const { uid } = await requireAdmin(req)
  const rows = (await db.sql`SELECT credential_id, name, device_type, backed_up, created_at, last_used_at, email
                             FROM admin_passkeys WHERE uid = ${uid} ORDER BY created_at ASC`) as any[]
  return json({
    passkeys: rows.map((r) => ({
      id: r.credential_id,
      name: r.name,
      deviceType: r.device_type,
      backedUp: r.backed_up,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      email: r.email,
    })),
  })
}

async function removePasskey(req: Request, db: ReturnType<typeof getDatabase>) {
  const { uid } = await requireAdmin(req)
  const body = await req.json().catch(() => ({}))
  if (typeof body.id !== 'string' || !body.id) throw new HttpError(400, 'Missing passkey id.')
  await db.sql`DELETE FROM admin_passkeys WHERE credential_id = ${body.id} AND uid = ${uid}`
  return json({ ok: true })
}

async function loginOptions(req: Request, db: ReturnType<typeof getDatabase>) {
  const { rpID } = resolveRelyingParty(req)
  const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' })
  const challengeId = await saveChallenge(db, options.challenge, 'login', null)
  return json({ options, challengeId })
}

async function loginVerify(req: Request, db: ReturnType<typeof getDatabase>) {
  const { rpID, origin } = resolveRelyingParty(req)
  const body = await req.json().catch(() => ({}))
  const stored = await takeChallenge(db, body.challengeId, 'login')
  const credentialId = body?.response?.id
  const denied = new HttpError(401, 'That passkey is not registered for any admin account.')
  if (typeof credentialId !== 'string') throw denied

  const rows = (await db.sql`SELECT credential_id, uid, public_key, counter, transports, email
                             FROM admin_passkeys WHERE credential_id = ${credentialId}`) as any[]
  const row = rows[0]
  if (!row) throw denied

  // The passkey's user handle must match the account it was stored under.
  const handle = body?.response?.response?.userHandle
  if (handle && Buffer.from(fromB64url(handle)).toString('utf8') !== row.uid) throw denied

  let verification
  try {
    verification = await verifyAuthenticationResponse({
      response: body.response,
      expectedChallenge: stored.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: row.credential_id,
        publicKey: new Uint8Array(fromB64url(row.public_key)),
        counter: Number(row.counter),
        transports: row.transports ? String(row.transports).split(',') : undefined,
      } as any,
    })
  } catch {
    throw new HttpError(401, 'The passkey could not be verified.')
  }
  if (!verification.verified) throw new HttpError(401, 'The passkey could not be verified.')

  // Access can be revoked by removing a UID from the admin list.
  if (!adminUids().has(row.uid)) throw new HttpError(403, 'This account is not an administrator.')

  await db.sql`UPDATE admin_passkeys
               SET counter = ${verification.authenticationInfo.newCounter}, last_used_at = NOW()
               WHERE credential_id = ${row.credential_id}`

  // The email of the account the passkey belongs to. Firebase puts it on the ID token when
  // the account has one; this is the fallback for the admin console and for the Change
  // Records allowlist, which is keyed on the email address.
  const email = row.email ? String(row.email) : ''
  return json({ token: createCustomToken(row.uid), email })
}

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)
  const action = new URL(req.url).pathname.replace(/^\/api\/passkey\/?/, '').replace(/\/$/, '')
  try {
    const db = getDatabase()
    switch (action) {
      case 'register/options': return await registerOptions(req, db)
      case 'register/verify': return await registerVerify(req, db)
      case 'list': return await listPasskeys(req, db)
      case 'remove': return await removePasskey(req, db)
      case 'login/options': return await loginOptions(req, db)
      case 'login/verify': return await loginVerify(req, db)
      default: return json({ error: 'Not found.' }, 404)
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    console.error('passkey error', e)
    return json({ error: 'Something went wrong. Please try again.' }, 500)
  }
}

export const config: Config = {
  path: '/api/passkey/*',
}
