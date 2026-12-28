// Admin audit log for the admin console.
//
//   POST /api/admin/audit/write   signed in admin -> appends one entry
//   POST /api/admin/audit/query   signed in admin -> filtered, newest-first page of entries
//   POST /api/admin/audit/facets  signed in admin -> distinct actors, actions and target types
//
// The actor is always taken from the verified Firebase ID token, never from the request body, so a
// browser cannot write entries as another admin. The table is append-only: there is no update or
// delete route.
import type { Config } from '@netlify/functions'
import { getDatabase } from '@netlify/database'
import { createVerify, X509Certificate } from 'node:crypto'

// Same fallback list the admin console and passkey function ship with; the env var is the real source of truth.
const FALLBACK_ADMIN_UIDS = [
  '6iZDTXC78aVwX22qrY43BOxDRLt1',
  'YR3c4TBw09aK7yYxd7vo0AmI6iG3',
  'g14MPDZzUzR9ELP7TD6IZgk3nzx2',
  '4oGjihtDjRPYI0LsTDhpXaQAJjk1',
  'ZEkqLM6rNTZv1Sun0QWcKYOIbon1',
]

const ACTION_RE = /^[a-z_]{2,30}\.[a-z_]{2,40}$/
const TARGET_TYPE_RE = /^[A-Za-z0-9_-]{2,60}$/
const MAX_CHANGES = 50
const MAX_VALUE_CHARS = 500
const PAGE_SIZE = 50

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

// Verifies a Firebase ID token (RS256) and returns the caller's uid and email.
async function identityFromIdToken(req: Request): Promise<{ uid: string; email: string | null }> {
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
    return { uid: claims.sub, email: typeof claims.email === 'string' ? claims.email.slice(0, 254) : null }
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(401, 'Sign in again to continue.')
  }
}

async function requireAdmin(req: Request) {
  const identity = await identityFromIdToken(req)
  if (!adminUids().has(identity.uid)) throw new HttpError(403, 'This account is not an administrator.')
  return identity
}

// ---------------------------------------------------------------- input cleaning
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

// Change values are shown to admins only; keep them scalar and bounded.
function cleanValue(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'boolean') return v
  if (typeof v === 'number' && Number.isFinite(v)) return v
  return String(v).slice(0, MAX_VALUE_CHARS)
}

function cleanChanges(raw: unknown) {
  if (!Array.isArray(raw)) return []
  return raw.slice(0, MAX_CHANGES).flatMap((c: any) => {
    const field = text(c?.field, 80)
    if (!field) return []
    const entry: { field: string; from?: unknown; to?: unknown } = { field }
    if (c && 'from' in c) entry.from = cleanValue(c.from)
    if (c && 'to' in c) entry.to = cleanValue(c.to)
    return [entry]
  })
}

// ---------------------------------------------------------------- handlers
async function writeEntry(req: Request, db: ReturnType<typeof getDatabase>) {
  const { uid, email } = await requireAdmin(req)
  const body = await req.json().catch(() => ({}))

  const action = text(body.action, 80)
  const targetType = text(body.targetType, 40)
  const targetId = text(body.targetId, 200)
  if (!ACTION_RE.test(action)) throw new HttpError(400, 'Unknown audit action.')
  if (!TARGET_TYPE_RE.test(targetType)) throw new HttpError(400, 'Unknown audit target.')
  if (!targetId) throw new HttpError(400, 'Missing audit target id.')

  const targetLabel = text(body.targetLabel, 200)
  const summary = text(body.summary, 500)
  const reason = text(body.reason, 500) || null
  const changes = JSON.stringify(cleanChanges(body.changes))

  const [row] = (await db.sql`INSERT INTO admin_audit_log
      (actor_uid, actor_email, action, target_type, target_id, target_label, summary, reason, changes)
    VALUES (${uid}, ${email}, ${action}, ${targetType}, ${targetId}, ${targetLabel}, ${summary}, ${reason}, ${changes}::jsonb)
    RETURNING id, created_at`) as any[]
  return json({ ok: true, id: Number(row.id), createdAt: row.created_at })
}

function optionalText(v: unknown, max: number): string | null {
  const s = text(v, max)
  return s ? s : null
}

function optionalDate(v: unknown): string | null {
  if (typeof v !== 'string' || !v) return null
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

async function queryEntries(req: Request, db: ReturnType<typeof getDatabase>) {
  await requireAdmin(req)
  const body = await req.json().catch(() => ({}))

  const action = optionalText(body.action, 80)
  const actor = optionalText(body.actor, 128)
  const targetType = optionalText(body.targetType, 40)
  const from = optionalDate(body.from)
  const to = optionalDate(body.to)
  const search = optionalText(body.search, 200)
  const before = Number.isSafeInteger(body.before) && body.before > 0 ? body.before : null
  const limit = Math.min(Math.max(Number(body.limit) || PAGE_SIZE, 1), 100)
  // Escape LIKE wildcards so the search is a plain substring match.
  const pattern = search ? `%${search.replace(/[\\%_]/g, (m) => '\\' + m)}%` : null

  const rows = (await db.sql`SELECT id, created_at, actor_uid, actor_email, action, target_type, target_id,
                                    target_label, summary, reason, changes
                             FROM admin_audit_log
                             WHERE (${action}::text IS NULL OR action = ${action})
                               AND (${actor}::text IS NULL OR actor_uid = ${actor})
                               AND (${targetType}::text IS NULL OR target_type = ${targetType})
                               AND (${from}::timestamptz IS NULL OR created_at >= ${from}::timestamptz)
                               AND (${to}::timestamptz IS NULL OR created_at < ${to}::timestamptz)
                               AND (${before}::bigint IS NULL OR id < ${before}::bigint)
                               AND (${pattern}::text IS NULL OR (
                                     target_label || ' ' || summary || ' ' || action || ' ' || target_id || ' '
                                     || COALESCE(actor_email, '') || ' ' || COALESCE(reason, '')) ILIKE ${pattern})
                             ORDER BY id DESC
                             LIMIT ${limit}`) as any[]

  return json({
    entries: rows.map((r) => ({
      id: Number(r.id),
      createdAt: r.created_at,
      actorUid: r.actor_uid,
      actorEmail: r.actor_email,
      action: r.action,
      targetType: r.target_type,
      targetId: r.target_id,
      targetLabel: r.target_label,
      summary: r.summary,
      reason: r.reason,
      changes: r.changes || [],
    })),
    hasMore: rows.length === limit,
  })
}

async function facets(req: Request, db: ReturnType<typeof getDatabase>) {
  await requireAdmin(req)
  const actors = (await db.sql`SELECT DISTINCT ON (actor_uid) actor_uid, actor_email
                               FROM admin_audit_log ORDER BY actor_uid, id DESC LIMIT 200`) as any[]
  const actions = (await db.sql`SELECT DISTINCT action FROM admin_audit_log ORDER BY action LIMIT 200`) as any[]
  const targetTypes = (await db.sql`SELECT DISTINCT target_type FROM admin_audit_log ORDER BY target_type LIMIT 200`) as any[]
  return json({
    actors: actors.map((a) => ({ uid: a.actor_uid, email: a.actor_email })),
    actions: actions.map((a) => a.action),
    targetTypes: targetTypes.map((t) => t.target_type),
  })
}

export default async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)
  const action = new URL(req.url).pathname.replace(/^\/api\/admin\/audit\/?/, '').replace(/\/$/, '')
  try {
    const db = getDatabase()
    switch (action) {
      case 'write': return await writeEntry(req, db)
      case 'query': return await queryEntries(req, db)
      case 'facets': return await facets(req, db)
      default: return json({ error: 'Not found.' }, 404)
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    console.error('audit error', e)
    return json({ error: 'Something went wrong. Please try again.' }, 500)
  }
}

export const config: Config = {
  path: '/api/admin/audit/*',
}
