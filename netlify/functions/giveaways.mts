// Giveaways admin API.
//
//   POST /api/giveaways/list         signed in admin -> private authoring records and public giveaways
//   POST /api/giveaways/save         signed in admin -> creates or updates one authoring record
//   POST /api/giveaways/publish      signed in admin -> projects an authoring record onto the site
//   POST /api/giveaways/set-status   signed in admin -> changes the status and refreshes the public page
//   POST /api/giveaways/delete       signed in admin -> removes an unpublished authoring record
//
// The browser can never reach the giveaway collections directly: the Firestore security rules deny
// all client access to the private authoring records and all client writes to the public ones. Every
// request here is authenticated with the admin's Firebase ID token, and the server is the only
// writer, so a giveaway can only be published through this function.
import type { Config } from '@netlify/functions'
import { createVerify, X509Certificate } from 'node:crypto'
import { Timestamp, type Firestore } from 'firebase-admin/firestore'
import { getGiveawayDb } from '../lib/giveaway-firestore.mts'
import { publishGiveaway } from '../lib/giveaway-publication.mts'
import { AUTHORING_STATUSES, giveawayUrl } from '../lib/giveaway-model.mts'

// Same fallback list the admin console and the other admin functions ship with; the env var is the
// real source of truth.
const FALLBACK_ADMIN_UIDS = [
  '6iZDTXC78aVwX22qrY43BOxDRLt1',
  'YR3c4TBw09aK7yYxd7vo0AmI6iG3',
  'g14MPDZzUzR9ELP7TD6IZgk3nzx2',
  '4oGjihtDjRPYI0LsTDhpXaQAJjk1',
  'ZEkqLM6rNTZv1Sun0QWcKYOIbon1',
]

const AUTHORING_ID_RE = /^[A-Za-z0-9_-]{1,100}$/

// The public field limits, mirrored from the site's contract.
const TEXT_LIMITS: Record<string, number> = {
  title: 120,
  description: 8000,
  prizeName: 180,
  prizeDetails: 8000,
  providerName: 120,
  coverAlt: 240,
  eligibility: 8000,
  rules: 20000,
  rulesVersion: 100,
  cancellationNotice: 1500,
}
const INTERNAL_NOTES_LIMIT = 4000
const WINNER_LABEL_LIMIT = 80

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
  const fromEnv = String(process.env.GLITCHREALM_ADMIN_UIDS || '')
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

interface AdminIdentity {
  uid: string
  email: string | null
  admin: boolean
}

// Verifies a Firebase ID token (RS256, Google's rotating certs) and returns the caller.
async function identityFromIdToken(req: Request): Promise<AdminIdentity> {
  const header = req.headers.get('authorization') || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  const projectId = process.env.FIREBASE_PROJECT_ID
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
    return {
      uid: claims.sub,
      email: typeof claims.email === 'string' ? claims.email.slice(0, 254) : null,
      admin: claims.admin === true,
    }
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(401, 'Sign in again to continue.')
  }
}

async function requireAdmin(req: Request): Promise<AdminIdentity> {
  const identity = await identityFromIdToken(req)
  // Either the console's administrator list or the site's admin custom claim.
  if (!adminUids().has(identity.uid) && !identity.admin) {
    throw new HttpError(403, 'This account is not an administrator.')
  }
  return identity
}

// ---------------------------------------------------------------- input cleaning
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function cleanText(value: unknown, limit: number): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, limit)
}

function parseInstant(value: unknown, field: string): Timestamp | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string') throw new HttpError(400, `Invalid ${field}.`)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw new HttpError(400, `Invalid ${field}.`)
  return Timestamp.fromDate(date)
}

function parseWinnerLabels(value: unknown, winnerCount: number): string[] | null {
  if (value === null || value === undefined) return null
  if (!Array.isArray(value)) throw new HttpError(400, 'Invalid winner announcement labels.')
  if (value.length > winnerCount) throw new HttpError(400, `Use at most ${winnerCount} winner labels.`)
  const labels = value.map((label) => {
    if (typeof label !== 'string') throw new HttpError(400, 'Invalid winner announcement labels.')
    const trimmed = label.trim()
    if (!trimmed || trimmed.length > WINNER_LABEL_LIMIT || trimmed.includes('@')) {
      throw new HttpError(400, 'Winner labels must be 1-80 characters and cannot contain an email address.')
    }
    return trimmed
  })
  return labels
}

/**
 * Turns the request body into the field set that is written to the private authoring record.
 * A null value means "clear this field". Nothing outside the allowlist is ever stored.
 */
export function buildAuthoringFields(payload: Record<string, unknown>, winnerCount: number): Record<string, unknown> {
  const fields: Record<string, unknown> = {}

  if ('status' in payload) {
    const status = typeof payload.status === 'string' ? payload.status.trim() : ''
    if (!AUTHORING_STATUSES.includes(status)) throw new HttpError(400, 'Unknown giveaway status.')
    fields.status = status
  }

  for (const [field, limit] of Object.entries(TEXT_LIMITS)) {
    if (!(field in payload)) continue
    const value = payload[field]
    if (value === null) {
      fields[field] = null
      continue
    }
    if (typeof value !== 'string') throw new HttpError(400, `Invalid ${field}.`)
    const trimmed = value.trim().slice(0, limit)
    fields[field] = trimmed === '' ? null : trimmed
  }

  if ('internalNotes' in payload) {
    const value = payload.internalNotes
    if (value === null) fields.internalNotes = null
    else if (typeof value === 'string') fields.internalNotes = value.trim().slice(0, INTERNAL_NOTES_LIMIT)
    else throw new HttpError(400, 'Invalid internal notes.')
  }

  if ('coverUrl' in payload) {
    const value = payload.coverUrl
    if (value === null) fields.coverUrl = null
    else if (typeof value === 'string') fields.coverUrl = value.trim().slice(0, 2000)
    else throw new HttpError(400, 'Invalid cover URL.')
  }

  if ('providerUrl' in payload) {
    const value = payload.providerUrl
    if (value === null) fields.providerUrl = null
    else if (typeof value === 'string') fields.providerUrl = value.trim().slice(0, 2000)
    else throw new HttpError(400, 'Invalid provider URL.')
  }

  if ('retailValue' in payload) {
    const value = payload.retailValue
    if (value === null || value === '') fields.retailValue = null
    else {
      const number = typeof value === 'number' ? value : Number(value)
      if (!Number.isFinite(number) || number < 0) throw new HttpError(400, 'Invalid approximate retail value.')
      fields.retailValue = Math.round(number * 100) / 100
    }
  }

  if ('currency' in payload) {
    const value = payload.currency
    if (value === null || value === '') fields.currency = null
    else {
      const currency = String(value).trim().toUpperCase()
      if (!/^[A-Z]{3}$/.test(currency)) throw new HttpError(400, 'Use a three letter currency code, for example CAD.')
      fields.currency = currency
    }
  }

  if ('winnerCount' in payload) {
    const value = payload.winnerCount
    if (value === null || value === '') fields.winnerCount = null
    else {
      const count = typeof value === 'number' ? value : Number(value)
      if (!Number.isSafeInteger(count) || count < 1) throw new HttpError(400, 'Invalid winner count.')
      fields.winnerCount = count
    }
  }

  for (const field of ['opensAt', 'closesAt'] as const) {
    if (!(field in payload)) continue
    fields[field] = parseInstant(payload[field], field)
  }

  if ('winnerLabels' in payload) {
    fields.winnerLabels = parseWinnerLabels(payload.winnerLabels, winnerCount)
  }

  return fields
}

// ---------------------------------------------------------------- helpers
async function readAuthoring(db: Firestore, id: string) {
  const snap = await db.collection('giveaway_admin').doc(id).get()
  return snap.exists ? ({ id: snap.id, ...snap.data() } as Record<string, unknown>) : null
}

function toIso(value: unknown): string | null {
  if (!value) return null
  if (typeof value?.toMillis === 'function') return new Date(value.toMillis()).toISOString()
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return null
}

function serialiseAuthoring(record: Record<string, unknown>) {
  return {
    id: record.id,
    slug: typeof record.slug === 'string' ? record.slug : null,
    status: typeof record.status === 'string' ? record.status : 'draft',
    title: typeof record.title === 'string' ? record.title : '',
    description: typeof record.description === 'string' ? record.description : '',
    coverUrl: typeof record.coverUrl === 'string' ? record.coverUrl : '',
    coverAlt: typeof record.coverAlt === 'string' ? record.coverAlt : '',
    prizeName: typeof record.prizeName === 'string' ? record.prizeName : '',
    prizeDetails: typeof record.prizeDetails === 'string' ? record.prizeDetails : '',
    retailValue: typeof record.retailValue === 'number' ? record.retailValue : null,
    currency: typeof record.currency === 'string' ? record.currency : '',
    providerName: typeof record.providerName === 'string' ? record.providerName : '',
    providerUrl: typeof record.providerUrl === 'string' ? record.providerUrl : '',
    winnerCount: typeof record.winnerCount === 'number' ? record.winnerCount : null,
    opensAt: toIso(record.opensAt),
    closesAt: toIso(record.closesAt),
    eligibility: typeof record.eligibility === 'string' ? record.eligibility : '',
    rules: typeof record.rules === 'string' ? record.rules : '',
    rulesVersion: typeof record.rulesVersion === 'string' ? record.rulesVersion : '',
    winnerLabels: Array.isArray(record.winnerLabels) ? record.winnerLabels : [],
    cancellationNotice: typeof record.cancellationNotice === 'string' ? record.cancellationNotice : '',
    internalNotes: typeof record.internalNotes === 'string' ? record.internalNotes : '',
    createdAt: toIso(record.createdAt),
    updatedAt: toIso(record.updatedAt),
    updatedBy: typeof record.updatedBy === 'string' ? record.updatedBy : null,
  }
}

// ---------------------------------------------------------------- handlers
// The auth check is passed in, so the whole API can be driven by a test double.
type RequireAdmin = (req: Request) => Promise<AdminIdentity>

async function listGiveaways(req: Request, db: Firestore, auth: RequireAdmin) {
  await auth(req)

  const [authoringSnap, publishedSnap] = await Promise.all([
    db.collection('giveaway_admin').get(),
    db.collection('giveaways').get(),
  ])

  const authoring = authoringSnap.docs.map((doc) => serialiseAuthoring({ id: doc.id, ...doc.data() }))
  const published = publishedSnap.docs.map((doc) => {
    const data = doc.data()
    return {
      slug: doc.id,
      status: typeof data.status === 'string' ? data.status : 'draft',
      title: typeof data.title === 'string' ? data.title : '',
      prizeName: typeof data.prizeName === 'string' ? data.prizeName : '',
      coverUrl: typeof data.coverUrl === 'string' ? data.coverUrl : '',
      opensAt: toIso(data.opensAt),
      closesAt: toIso(data.closesAt),
      winnerCount: typeof data.winnerCount === 'number' ? data.winnerCount : null,
      winnerLabels: Array.isArray(data.winnerLabels) ? data.winnerLabels : [],
      url: giveawayUrl(doc.id),
    }
  })

  return json({ authoring, published })
}

async function saveGiveaway(req: Request, db: Firestore, auth: RequireAdmin) {
  const identity = await auth(req)
  const body = await req.json().catch(() => ({}))
  if (!isPlainObject(body)) throw new HttpError(400, 'Invalid request.')

  const id = typeof body.id === 'string' ? body.id.trim() : ''
  if (id && !AUTHORING_ID_RE.test(id)) throw new HttpError(400, 'Invalid giveaway ID.')

  const collection = db.collection('giveaway_admin')
  const existing = id ? await readAuthoring(db, id) : null

  // Winner labels are limited by the number of winners the giveaway runs, so the count is resolved
  // before the labels are checked.
  const existingCount = typeof existing?.winnerCount === 'number' ? existing.winnerCount : 0
  const requestedCount = body.winnerCount === null || body.winnerCount === undefined || body.winnerCount === ''
    ? existingCount
    : Number(body.winnerCount)
  const winnerCount = Number.isSafeInteger(requestedCount) && requestedCount > 0 ? requestedCount : 1000

  const fields = buildAuthoringFields(body, winnerCount)

  if (!id) {
    const ref = collection.doc()
    const now = Timestamp.now()
    await ref.set({ ...fields, createdAt: now, createdBy: identity.uid, updatedAt: now, updatedBy: identity.uid })
    const record = await readAuthoring(db, ref.id)
    return json({ ok: true, id: ref.id, record: record ? serialiseAuthoring(record) : null })
  }

  const ref = collection.doc(id)
  if (!existing) {
    const now = Timestamp.now()
    await ref.set({ ...fields, createdAt: now, createdBy: identity.uid, updatedAt: now, updatedBy: identity.uid })
  } else {
    const update: Record<string, unknown> = { updatedAt: Timestamp.now(), updatedBy: identity.uid }
    for (const [key, value] of Object.entries(fields)) {
      if (value === null) update[key] = null
      else update[key] = value
    }
    await ref.set(update, { merge: true })
  }

  const record = await readAuthoring(db, id)
  return json({ ok: true, id, record: record ? serialiseAuthoring(record) : null })
}

// The publication helper reports a refused giveaway with a plain error. Those are the admin's
// content problems, not a server fault, so they are passed on as a bad request.
const PUBLISH_REFUSAL_RE = /^(Invalid|Giveaway|Slug|This giveaway)/

async function publishOrRefuse(db: Firestore, id: string) {
  try {
    return await publishGiveaway(db, id)
  } catch (e) {
    const message = e instanceof Error ? e.message : ''
    if (PUBLISH_REFUSAL_RE.test(message)) {
      throw new HttpError(message.startsWith('Giveaway authoring document not found') ? 404 : 400, message)
    }
    throw e
  }
}

async function publishGiveawayAction(req: Request, db: Firestore, auth: RequireAdmin) {
  await auth(req)
  const body = await req.json().catch(() => ({}))
  const id = typeof body?.id === 'string' ? body.id.trim() : ''
  if (!AUTHORING_ID_RE.test(id)) throw new HttpError(400, 'Invalid giveaway ID.')

  const result = await publishOrRefuse(db, id)
  if (!result) {
    return json({ ok: true, slug: null, url: null, message: 'Saved as a draft. It is not published yet.' })
  }
  return json({ ok: true, slug: result.slug, url: result.url })
}

async function setStatus(req: Request, db: Firestore, auth: RequireAdmin) {
  const identity = await auth(req)
  const body = await req.json().catch(() => ({}))
  const id = typeof body?.id === 'string' ? body.id.trim() : ''
  const status = typeof body?.status === 'string' ? body.status.trim() : ''
  if (!AUTHORING_ID_RE.test(id)) throw new HttpError(400, 'Invalid giveaway ID.')
  if (!AUTHORING_STATUSES.includes(status)) throw new HttpError(400, 'Unknown giveaway status.')

  const ref = db.collection('giveaway_admin').doc(id)
  const existing = await readAuthoring(db, id)
  if (!existing) throw new HttpError(404, 'Giveaway not found.')

  await ref.set({ status, updatedAt: Timestamp.now(), updatedBy: identity.uid }, { merge: true })

  // A giveaway that already owns a slug is refreshed on the public site straight away, so the two
  // copies never drift apart.
  const hasSlug = typeof existing.slug === 'string' && existing.slug.length > 0
  if (!hasSlug) {
    return json({ ok: true, slug: null, url: null, message: 'Status saved. Publish the giveaway to show it on the site.' })
  }

  try {
    const result = await publishOrRefuse(db, id)
    return json({
      ok: true,
      slug: result?.slug ?? null,
      url: result?.url ?? null,
      message: status === 'draft' ? 'The public page is hidden again.' : 'Status updated.',
    })
  } catch (e) {
    // A refusal leaves the record as it was, so the private copy and the public page stay in step.
    await ref.set(
      { status: existing.status, updatedAt: Timestamp.now(), updatedBy: identity.uid },
      { merge: true },
    )
    throw e
  }
}

async function deleteGiveaway(req: Request, db: Firestore, auth: RequireAdmin) {
  await auth(req)
  const body = await req.json().catch(() => ({}))
  const id = typeof body?.id === 'string' ? body.id.trim() : ''
  if (!AUTHORING_ID_RE.test(id)) throw new HttpError(400, 'Invalid giveaway ID.')

  const existing = await readAuthoring(db, id)
  if (!existing) throw new HttpError(404, 'Giveaway not found.')
  if (typeof existing.slug === 'string' && existing.slug) {
    throw new HttpError(400, 'This giveaway is already published. Unpublish or archive it instead.')
  }
  await db.collection('giveaway_admin').doc(id).delete()
  return json({ ok: true })
}

export interface GiveawayDeps {
  requireAdmin: RequireAdmin
  getDb: () => Firestore
}

// The handler is built from its dependencies so the tests can drive the whole API against the
// Firestore emulator with a stand-in for the Firebase ID token check.
export function createGiveawaysHandler(deps: GiveawayDeps) {
  return async function handler(req: Request): Promise<Response> {
    if (req.method !== 'POST') return json({ error: 'Method not allowed.' }, 405)
    const action = new URL(req.url).pathname.replace(/^\/api\/giveaways\/?/, '').replace(/\/$/, '')
    try {
      const db = deps.getDb()
      switch (action) {
        case 'list': return await listGiveaways(req, db, deps.requireAdmin)
        case 'save': return await saveGiveaway(req, db, deps.requireAdmin)
        case 'publish': return await publishGiveawayAction(req, db, deps.requireAdmin)
        case 'set-status': return await setStatus(req, db, deps.requireAdmin)
        case 'delete': return await deleteGiveaway(req, db, deps.requireAdmin)
        default: return json({ error: 'Not found.' }, 404)
      }
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status)
      console.error('giveaways error', e)
      const message = e instanceof Error ? e.message : 'Something went wrong.'
      return json({ error: message }, 500)
    }
  }
}

export default createGiveawaysHandler({ requireAdmin, getDb: getGiveawayDb })

export const config: Config = {
  path: '/api/giveaways/*',
}
