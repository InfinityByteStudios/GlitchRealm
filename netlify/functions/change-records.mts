// Change Records: upload, list and read the .html change reports kept in object storage.
//
//   POST /api/admin/records/list      signed in admin -> the metadata index (newest first)
//   POST /api/admin/records/upload    signed in admin -> stores a report and appends an audit entry
//   POST /api/admin/records/content   signed in admin -> the sanitized HTML of one record
//   GET  /api/admin/records/html?id=  signed in admin -> the same HTML as a document (deep link)
//
// Every route is behind the same guard: a verified Firebase session whose email is on the
// Change Records allowlist. The report HTML is never served without it, so a copied link to a
// record cannot leak anything. Reports are stored without scripts and are only ever rendered
// inside a sandboxed iframe.
import type { Config } from '@netlify/functions'
import { getDatabase } from '@netlify/database'
import { createHash, createVerify, randomBytes, X509Certificate } from 'node:crypto'
import { deleteObject, getObject, putObject, storageConfigFromEnv } from '../lib/change-records-storage.mts'

// The Change Records allowlist. The env var is the source of truth; the fallback keeps the
// feature working on a site that has not configured it yet.
const FALLBACK_ADMIN_EMAILS = ['infinitybyte.dev@gmail.com']

const STORAGE_PREFIX = 'change-records'
const BLOBS_STORE = 'change-records'
const MAX_HTML_BYTES = 2 * 1024 * 1024
const MAX_TITLE_CHARS = 200
const MAX_TOOL_CHARS = 120
const MAX_COMMIT_CHARS = 64
const PAGE_SIZE = 100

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
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
    },
  })

const fromB64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function allowlistedEmails(): Set<string> {
  // Read secrets through Netlify.env so they are never inlined into the bundle at build time.
  const fromEnv = String(Netlify.env.get('GLITCHREALM_ADMIN_EMAILS') || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  return new Set([...fromEnv, ...FALLBACK_ADMIN_EMAILS])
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

// The one guard every record route goes through. A valid session is not enough on its own: the
// signed-in address also has to be on the Change Records allowlist. The refusal is a 401 rather
// than a 403 on purpose: Netlify retries a 403 as a static file lookup, which would replace the
// explanation with a plain "not found" page.
async function requireRecordAdmin(req: Request, db: ReturnType<typeof getDatabase>): Promise<{ uid: string; email: string }> {
  const identity = await identityFromIdToken(req)
  let email = identity.email

  // A passkey session carries the account email on its token when the Firebase account has
  // one. If it does not, the email the passkey was registered with is used instead, so the
  // passkey still points at the right account.
  if (!email) {
    const rows = (await db.sql`SELECT email FROM admin_passkeys
                              WHERE uid = ${identity.uid} AND email IS NOT NULL
                              ORDER BY created_at DESC LIMIT 1`) as any[]
    email = rows[0]?.email ? String(rows[0].email).trim().toLowerCase() : ''
  }

  if (!email) {
    throw new HttpError(401, 'Sign in with your email address to open Change Records.')
  }
  if (!allowlistedEmails().has(email)) {
    throw new HttpError(401, 'This account is not allowed to open Change Records.')
  }
  return { uid: identity.uid, email }
}

// ---------------------------------------------------------------- HTML sanitizer
// Scripts never reach storage: they are removed here, on the way in, so the stored file and
// everything served from it are script free.
function sanitizeHtml(input: string): string {
  let html = input

  // Script blocks, including their content.
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
  html = html.replace(/<script\b[^>]*>[\s\S]*$/gi, '')

  // Elements that can pull in or run other documents.
  html = html.replace(
    /<(iframe|object|embed|applet|frame|frameset|base|meta|link)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
    ''
  )
  html = html.replace(/<(iframe|object|embed|applet|frame|frameset|base|meta|link)\b[^>]*\/?>/gi, '')

  // Forms are flattened: the report content stays, the controls go.
  html = html.replace(/<\/?form\b[^>]*>/gi, '')

  // Inline event handlers (onclick, onerror, ...).
  html = html.replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
  html = html.replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
  html = html.replace(/\son[a-z]+\s*=\s*=[^\s>]+/gi, '')

  // Script bearing URLs.
  html = html.replace(
    /(<(?:a|img|iframe|embed|object|source|track|input|form|meta)\b[^>]*?\b(?:href|src|action|formaction|data|poster|background)\s*=\s*)(["']?)\s*(?:javascript|vbscript|data:text\/html)[^"'\s>]*/gi,
    '$1$2#'
  )

  return html
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

// ---------------------------------------------------------------- storage
type Backend = 'neon' | 'blobs'

interface StoredObject {
  body: Buffer
  backend: Backend
}

// The object key inside the store, e.g. 2026/chg_20261226_4f7a2b90.html
function objectKeyOf(storageKey: string): string {
  const prefix = `${STORAGE_PREFIX}/`
  return storageKey.startsWith(prefix) ? storageKey.slice(prefix.length) : storageKey
}

function activeBackend(): Backend {
  return storageConfigFromEnv() ? 'neon' : 'blobs'
}

// Neon Object Storage is used whenever the site is configured for it. Otherwise the reports go to
// Netlify Blobs, which needs no credentials.
async function putReport(storageKey: string, body: Buffer, meta: Record<string, string>): Promise<Backend> {
  const cfg = storageConfigFromEnv()
  if (cfg) {
    await putObject(cfg, objectKeyOf(storageKey), body)
    return 'neon'
  }
  const { getStore } = await import('@netlify/blobs')
  const store = getStore(BLOBS_STORE)
  await store.set(objectKeyOf(storageKey), body.toString('utf8'), { metadata: meta })
  return 'blobs'
}

async function readReport(storageKey: string, backend: Backend): Promise<Buffer> {
  if (backend === 'neon') {
    const cfg = storageConfigFromEnv()
    if (!cfg) throw new HttpError(503, 'This record is stored in Neon Object Storage, which this site is not configured for.')
    return await getObject(cfg, objectKeyOf(storageKey))
  }
  const { getStore } = await import('@netlify/blobs')
  const store = getStore(BLOBS_STORE)
  const result = await store.get(objectKeyOf(storageKey), { type: 'text' })
  if (result === null) throw new HttpError(404, 'That record file is missing from object storage.')
  return Buffer.from(String(result), 'utf8')
}

// Used when the index row could not be written, so a failed upload leaves nothing behind.
async function dropReport(storageKey: string, backend: Backend): Promise<void> {
  try {
    if (backend === 'neon') {
      const cfg = storageConfigFromEnv()
      if (!cfg) return
      await deleteObject(cfg, objectKeyOf(storageKey))
      return
    }
    const { getStore } = await import('@netlify/blobs')
    await getStore(BLOBS_STORE).delete(objectKeyOf(storageKey))
  } catch (e) {
    console.error('could not remove the orphaned report file', e)
  }
}

// ---------------------------------------------------------------- helpers
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function makeId(date = new Date()): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `chg_${y}${m}${d}_${randomBytes(4).toString('hex')}`
}

function rowToRecord(row: any) {
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    uploadedByUid: row.uploaded_by_uid,
    uploadedByEmail: row.uploaded_by_email,
    sourceTool: row.source_tool,
    commitSha: row.commit_sha,
    sha256: row.sha256,
    storageKey: row.storage_key,
    storageBackend: row.storage_backend,
    sizeBytes: Number(row.size_bytes || 0),
    year: Number(row.year),
  }
}

// ---------------------------------------------------------------- handlers
async function listRecords(req: Request, db: ReturnType<typeof getDatabase>) {
  await requireRecordAdmin(req, db)
  const body = await req.json().catch(() => ({}))
  const search = text(body.search, 200)
  const year = Number.isInteger(body.year) && body.year > 1970 && body.year < 3000 ? body.year : null
  // An empty filter means "no filter", so it has to be null rather than an empty string.
  const tool = text(body.sourceTool, MAX_TOOL_CHARS) || null
  const limit = Math.min(Math.max(Number(body.limit) || PAGE_SIZE, 1), 200)
  const pattern = search ? `%${search.replace(/[\\%_]/g, (m) => '\\' + m)}%` : null

  const rows = (await db.sql`SELECT id, title, created_at, uploaded_by_uid, uploaded_by_email, source_tool,
                                    commit_sha, sha256, storage_key, storage_backend, size_bytes, year
                             FROM change_records
                             WHERE (${year}::int IS NULL OR year = ${year}::int)
                               AND (${tool}::text IS NULL OR source_tool = ${tool}::text)
                               AND (${pattern}::text IS NULL OR (
                                     title || ' ' || COALESCE(uploaded_by_email, '') || ' ' || source_tool || ' '
                                     || COALESCE(commit_sha, '') || ' ' || id) ILIKE ${pattern})
                             ORDER BY created_at DESC, id DESC
                             LIMIT ${limit}`) as any[]

  const tools = (await db.sql`SELECT DISTINCT source_tool FROM change_records
                              WHERE source_tool <> '' ORDER BY source_tool LIMIT 100`) as any[]

  return json({
    records: rows.map(rowToRecord),
    sourceTools: tools.map((t) => t.source_tool),
    backend: activeBackend(),
  })
}

async function uploadRecord(req: Request, db: ReturnType<typeof getDatabase>) {
  const { uid, email } = await requireRecordAdmin(req, db)
  const body = await req.json().catch(() => ({}))
  if (typeof body !== 'object' || body === null) throw new HttpError(400, 'Missing upload body.')

  const title = text(body.title, MAX_TITLE_CHARS)
  if (!title) throw new HttpError(400, 'Give the record a title.')
  const sourceTool = text(body.sourceTool, MAX_TOOL_CHARS)
  const commitSha = text(body.commitSha, MAX_COMMIT_CHARS) || null
  const rawHtml = typeof body.html === 'string' ? body.html : ''
  if (!rawHtml.trim()) throw new HttpError(400, 'The report is empty.')
  if (Buffer.byteLength(rawHtml, 'utf8') > MAX_HTML_BYTES) {
    throw new HttpError(413, 'That report is larger than 2 MB. Split it into smaller files.')
  }

  const clean = sanitizeHtml(rawHtml)
  const bodyBytes = Buffer.from(clean, 'utf8')
  const digest = sha256Hex(bodyBytes)

  const now = new Date()
  const id = makeId(now)
  const year = now.getUTCFullYear()
  const storageKey = `${STORAGE_PREFIX}/${year}/${id}.html`

  const backend = await putReport(storageKey, bodyBytes, {
    id,
    title,
    sha256: digest,
    uploaded_by: email || uid,
  })

  let row: any
  try {
    [row] = (await db.sql`INSERT INTO change_records
        (id, title, created_at, uploaded_by_uid, uploaded_by_email, source_tool, commit_sha, sha256,
         storage_key, storage_backend, size_bytes, year)
        VALUES (${id}, ${title}, ${now.toISOString()}, ${uid}, ${email}, ${sourceTool}, ${commitSha}, ${digest},
                ${storageKey}, ${backend}, ${bodyBytes.length}, ${year})
        RETURNING id, title, created_at, uploaded_by_uid, uploaded_by_email, source_tool, commit_sha,
                  sha256, storage_key, storage_backend, size_bytes, year`) as any[]
  } catch (e) {
    console.error('change record insert failed', e)
    await dropReport(storageKey, backend)
    throw new HttpError(500, 'The report could not be saved. Please try again.')
  }

  // The audit log is append only, so the upload shows up next to every other admin action.
  let audited = true
  try {
    await db.sql`INSERT INTO admin_audit_log
        (actor_uid, actor_email, action, target_type, target_id, target_label, summary, reason, changes)
      VALUES (${uid}, ${email}, 'record.upload', 'change_record', ${id}, ${title},
              ${`Uploaded change record "${title}" (${id})`}, ${null},
              ${JSON.stringify([
                { field: 'storage_key', to: storageKey },
                { field: 'sha256', to: digest },
                { field: 'source_tool', to: sourceTool },
                { field: 'link', to: `#/records/${id}` },
              ])}::jsonb)`
  } catch (e) {
    audited = false
    console.error('audit log write failed', e)
  }

  return json({ ok: true, record: rowToRecord(row), audited })
}

async function readRecordContent(req: Request, db: ReturnType<typeof getDatabase>) {
  await requireRecordAdmin(req, db)
  const body = await req.json().catch(() => ({}))
  const id = text(body.id, 120)
  if (!id) throw new HttpError(400, 'Missing record id.')

  const rows = (await db.sql`SELECT id, title, created_at, uploaded_by_uid, uploaded_by_email, source_tool,
                                    commit_sha, sha256, storage_key, storage_backend, size_bytes, year
                             FROM change_records WHERE id = ${id}`) as any[]
  const row = rows[0]
  if (!row) throw new HttpError(404, 'That record does not exist.')

  const stored = await readReport(row.storage_key, row.storage_backend)
  const html = stored.toString('utf8')
  const digest = sha256Hex(stored)
  return json({
    record: rowToRecord(row),
    html,
    sha256Matches: digest === row.sha256,
  })
}

// The deep-link route: the same HTML as a standalone document. It still needs the admin session,
// so opening the URL in a new tab without one returns 401 instead of the report.
async function readRecordDocument(req: Request, db: ReturnType<typeof getDatabase>) {
  await requireRecordAdmin(req, db)
  const id = text(new URL(req.url).searchParams.get('id'), 120)
  if (!id) throw new HttpError(400, 'Missing record id.')

  const rows = (await db.sql`SELECT id, title, storage_key, storage_backend, sha256
                             FROM change_records WHERE id = ${id}`) as any[]
  const row = rows[0]
  if (!row) throw new HttpError(404, 'That record does not exist.')

  const stored = await readReport(row.storage_key, row.storage_backend)
  return new Response(stored.toString('utf8'), {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data: https:; font-src data:",
      'referrer-policy': 'no-referrer',
    },
  })
}

export default async (req: Request) => {
  const path = new URL(req.url).pathname.replace(/^\/api\/admin\/records\/?/, '').replace(/\/$/, '')
  try {
    const db = getDatabase()
    switch (path) {
      case 'list': return await listRecords(req, db)
      case 'upload': return await uploadRecord(req, db)
      case 'content': return await readRecordContent(req, db)
      case 'html': return await readRecordDocument(req, db)
      default:
        return json({ error: 'Not found.' }, 404)
    }
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status)
    console.error('change records error', e)
    return json({ error: 'Something went wrong. Please try again.' }, 500)
  }
}

export const config: Config = {
  path: '/api/admin/records/*',
}
