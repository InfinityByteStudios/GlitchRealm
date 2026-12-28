// Production deploy trigger for the admin console.
//
//   POST /api/admin/deploy/trigger   signed in admin -> starts a new production build from the
//                                    site's latest committed source, without pushing a Git commit
//
// The build hook URL lives only in the NETLIFY_BUILD_HOOK environment variable. It is read here on
// the server and never sent to the browser, logged or echoed back in an error. The caller is checked
// against the admin list with the same verified Firebase ID token the audit function uses.
import type { Config } from '@netlify/functions'
import { createVerify, X509Certificate } from 'node:crypto'

// Same fallback list the admin console and the other admin functions ship with; the env var is the real source of truth.
const FALLBACK_ADMIN_UIDS = [
  '6iZDTXC78aVwX22qrY43BOxDRLt1',
  'YR3c4TBw09aK7yYxd7vo0AmI6iG3',
  'g14MPDZzUzR9ELP7TD6IZgk3nzx2',
  '4oGjihtDjRPYI0LsTDhpXaQAJjk1',
  'ZEkqLM6rNTZv1Sun0QWcKYOIbon1',
]

const HOOK_TIMEOUT_MS = 15_000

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

const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function adminUids(): Set<string> {
  // Read secrets through Netlify.env so they are never inlined into the bundle at build time.
  const fromEnv = String(Netlify.env.get('GLITCHREALM_ADMIN_UIDS') || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  return new Set([...fromEnv, ...FALLBACK_ADMIN_UIDS])
}

// ---------------------------------------------------------------- Firebase ID token
let certCache: { certs: Record<string, string>; expires: number } | null = null

async function googleCerts() {
  if (certCache && certCache.expires > Date.now()) return certCache.certs
  const res = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com')
  if (!res.ok) throw new HttpError(502, 'Could not load Firebase signing keys.')
  const certs = (await res.json()) as Record<string, string>
  certCache = { certs, expires: Date.now() + 60 * 60 * 1000 }
  return certs
}

// Verifies a Firebase ID token (RS256) and returns the caller's uid.
async function uidFromIdToken(req: Request): Promise<string> {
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
    return claims.sub
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(401, 'Sign in again to continue.')
  }
}

async function requireAdmin(req: Request) {
  const uid = await uidFromIdToken(req)
  if (!adminUids().has(uid)) throw new HttpError(403, 'This account is not an administrator.')
  return uid
}

// ---------------------------------------------------------------- handler
async function triggerDeploy(req: Request) {
  await requireAdmin(req)

  const hookUrl = Netlify.env.get('NETLIFY_BUILD_HOOK')
  if (!hookUrl) throw new HttpError(503, 'The deploy trigger is not configured yet.')

  // Build hooks accept an optional trigger_title, which shows up next to the deploy in the Netlify UI.
  let target: URL
  try {
    target = new URL(hookUrl)
  } catch {
    throw new HttpError(503, 'The deploy trigger is not configured correctly.')
  }
  target.searchParams.set('trigger_title', 'Triggered from the admin console')

  let res: Response
  try {
    res = await fetch(target, { method: 'POST', signal: AbortSignal.timeout(HOOK_TIMEOUT_MS) })
  } catch {
    throw new HttpError(502, 'Could not reach Netlify to start the deploy. Try again in a moment.')
  }
  if (!res.ok) throw new HttpError(502, `Netlify refused the deploy request (${res.status}).`)

  return { ok: true, message: 'Production deploy started. It appears in the deploy list within a few seconds.' }
}

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)
  try {
    return json(await triggerDeploy(req))
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status)
    console.error('Deploy trigger failed:', err instanceof Error ? err.name : 'unknown error')
    return json({ error: 'The deploy could not be started. Try again in a moment.' }, 500)
  }
}

export const config: Config = {
  path: '/api/admin/deploy/trigger',
}
