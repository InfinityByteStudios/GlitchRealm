import type { Config, Context } from '@netlify/functions'
import { createHash, createHmac, createVerify, randomUUID, X509Certificate } from 'node:crypto'

const FALLBACK_ADMIN_UIDS = [
  '6iZDTXC78aVwX22qrY43BOxDRLt1',
  'YR3c4TBw09aK7yYxd7vo0AmI6iG3',
  'g14MPDZzUzR9ELP7TD6IZgk3nzx2',
  '4oGjihtDjRPYI0LsTDhpXaQAJjk1',
  'ZEkqLM6rNTZv1Sun0QWcKYOIbon1',
]

const DEFAULT_FORMS_ORIGIN = 'https://forms.glitchrealm.ca'
const ADMIN_ORIGIN = 'https://admin.glitchrealm.ca'
const MAX_BODY_BYTES = 64 * 1024
const UPSTREAM_TIMEOUT_MS = 15_000
const SUBMISSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

const TEXT_LIMITS: Record<string, number> = {
  title: 200,
  shortDescription: 1000,
  inGamePurchaseDetails: 1000,
  extendedDescription: 10000,
  howToPlay: 5000,
}

const URL_FIELDS = new Set([
  'coverImageUrl',
  'playUrl',
  'gameEmbedUrl',
  'videoTrailerUrl',
])

const ENUM_FIELDS: Record<string, string[]> = {
  badge: ['none', 'NEW', 'UPDATED', 'BETA'],
  platformSupport: ['desktop', 'mobile', 'both'],
  inGamePurchases: ['no', 'yes', 'planned'],
}

const ARRAY_FIELDS = new Set(['tags', 'screenshots'])
const ALLOWED_FIELDS = new Set([...Object.keys(TEXT_LIMITS), ...URL_FIELDS, ...Object.keys(ENUM_FIELDS), ...ARRAY_FIELDS])

class HttpError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      ...headers,
    },
  })

const fromB64url = (value: string) => Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64')

function adminUids(): Set<string> {
  const configured = Netlify.env.get('GLITCHREALM_ADMIN_UIDS') || ''
  const uids = configured.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean)
  return new Set([...uids, ...FALLBACK_ADMIN_UIDS])
}

let certCache: { certs: Record<string, string>; expires: number } | null = null

async function googleCerts(): Promise<Record<string, string>> {
  if (certCache && certCache.expires > Date.now()) return certCache.certs
  const response = await fetch('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com')
  if (!response.ok) throw new HttpError(502, 'Could not verify the admin session.')
  const certs = await response.json() as Record<string, string>
  certCache = { certs, expires: Date.now() + 60 * 60 * 1000 }
  return certs
}

async function uidFromIdToken(req: Request): Promise<string> {
  const authorization = req.headers.get('authorization') || ''
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : ''
  const projectId = Netlify.env.get('FIREBASE_PROJECT_ID')
  if (!token || !projectId) throw new HttpError(401, 'Sign in again to continue.')

  const parts = token.split('.')
  if (parts.length !== 3) throw new HttpError(401, 'Sign in again to continue.')

  try {
    const header = JSON.parse(fromB64url(parts[0]).toString('utf8'))
    const claims = JSON.parse(fromB64url(parts[1]).toString('utf8'))
    if (header.alg !== 'RS256' || !header.kid) throw new Error('invalid header')

    const certs = await googleCerts()
    const pem = certs[header.kid]
    if (!pem) throw new Error('unknown key')

    const verified = createVerify('RSA-SHA256')
      .update(`${parts[0]}.${parts[1]}`)
      .verify(new X509Certificate(pem).publicKey, fromB64url(parts[2]))

    const now = Math.floor(Date.now() / 1000)
    if (
      !verified ||
      claims.aud !== projectId ||
      claims.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof claims.sub !== 'string' ||
      !claims.sub ||
      typeof claims.exp !== 'number' ||
      typeof claims.iat !== 'number' ||
      claims.exp <= now ||
      claims.iat > now + 60
    ) {
      throw new Error('invalid claims')
    }

    return claims.sub
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(401, 'Sign in again to continue.')
  }
}

async function requireAdmin(req: Request): Promise<string> {
  const uid = await uidFromIdToken(req)
  if (!adminUids().has(uid)) throw new HttpError(403, 'This account is not an administrator.')
  return uid
}

function validateText(field: string, value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, `Field "${field}" must be text.`)
  if (value.length > TEXT_LIMITS[field]) throw new HttpError(400, `Field "${field}" is too long.`)
  return value
}

function validateUrl(field: string, value: unknown): string {
  if (typeof value !== 'string') throw new HttpError(400, `Field "${field}" must be a link.`)
  if (!value) return value
  if (value.length > 2048) throw new HttpError(400, `Field "${field}" is too long.`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new HttpError(400, `Field "${field}" must be a valid link.`)
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new HttpError(400, `Field "${field}" must be an HTTP or HTTPS link.`)
  if (field === 'gameEmbedUrl' && url.protocol !== 'https:') throw new HttpError(400, 'Field "gameEmbedUrl" must use HTTPS.')
  return value
}

function validateEnum(field: string, value: unknown): string {
  if (typeof value !== 'string' || !ENUM_FIELDS[field].includes(value)) {
    throw new HttpError(400, `Field "${field}" has an unsupported value.`)
  }
  return value
}

function validateArray(field: string, value: unknown): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, `Field "${field}" must be a list.`)
  if (value.length > 10) throw new HttpError(400, `Field "${field}" has too many entries.`)
  return value.map((entry) => {
    if (typeof entry !== 'string') throw new HttpError(400, `Field "${field}" must contain only text.`)
    if (entry.length > 2048) throw new HttpError(400, `Field "${field}" contains an entry that is too long.`)
    if (field === 'screenshots' && entry) {
      try {
        const url = new URL(entry)
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('invalid protocol')
      } catch {
        throw new HttpError(400, `Field "${field}" contains an invalid link.`)
      }
    }
    return entry
  })
}

function validateChanges(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, 'Send the fields to update in a changes object.')
  }

  const entries = Object.entries(value as Record<string, unknown>)
  if (!entries.length) throw new HttpError(400, 'There are no changes to apply.')

  const changes: Record<string, unknown> = {}
  for (const [field, fieldValue] of entries) {
    if (!ALLOWED_FIELDS.has(field)) {
      throw new HttpError(400, `Field "${field}" cannot be edited through this endpoint.`)
    }
    if (field in TEXT_LIMITS) changes[field] = validateText(field, fieldValue)
    else if (URL_FIELDS.has(field)) changes[field] = validateUrl(field, fieldValue)
    else if (field in ENUM_FIELDS) changes[field] = validateEnum(field, fieldValue)
    else if (ARRAY_FIELDS.has(field)) changes[field] = validateArray(field, fieldValue)
  }

  return changes
}

function formsOrigin(): string {
  const configured = (Netlify.env.get('GLITCHREALM_FORMS_ORIGIN') || '').trim()
  const raw = configured || DEFAULT_FORMS_ORIGIN
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new HttpError(503, 'The forms proxy origin is not configured correctly.')
  }
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== '' && url.pathname !== '/')
  ) {
    throw new HttpError(503, 'The forms proxy origin is not configured correctly.')
  }
  return url.origin
}

function hmacSha256Hex(secret: string, canonical: string): string {
  return createHmac('sha256', secret).update(canonical).digest('hex')
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

async function proxySubmissionUpdate(req: Request, context: Context) {
  await requireAdmin(req)

  const id = String(context.params.id || '').trim()
  if (!SUBMISSION_ID_RE.test(id)) throw new HttpError(400, 'The submission id is invalid.')

  const rawBody = await req.text()
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) {
    throw new HttpError(413, 'The update is too large.')
  }

  let payload: unknown
  try {
    payload = JSON.parse(rawBody)
  } catch {
    throw new HttpError(400, 'Send a valid JSON body.')
  }

  const source = payload && typeof payload === 'object' && !Array.isArray(payload) && 'changes' in payload
    ? (payload as { changes?: unknown }).changes
    : payload
  const changes = validateChanges(source)
  const body = JSON.stringify(changes)
  const bodyHash = sha256Hex(body)
  const timestamp = String(Math.floor(Date.now() / 1000))
  const canonical = `${timestamp}\nPATCH\n/api/submissions/${id}\n${bodyHash}`
  const secret = Netlify.env.get('GLITCHREALM_PROXY_HMAC_SECRET')
  if (!secret || !secret.trim()) throw new HttpError(503, 'The forms proxy is not configured yet.')

  const requestId = randomUUID()
  const target = new URL(`/api/submissions/${id}`, formsOrigin())
  let response: Response
  try {
    response = await fetch(target, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        Origin: ADMIN_ORIGIN,
        'X-Admin-Timestamp': timestamp,
        'X-Admin-Signature': hmacSha256Hex(secret, canonical),
        'X-Admin-Request-Id': requestId,
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
  } catch {
    throw new HttpError(502, 'Could not reach the forms service. Try again in a moment.')
  }

  const responseText = await response.text()
  let responseBody: unknown = null
  if (responseText) {
    try {
      responseBody = JSON.parse(responseText)
    } catch {
      responseBody = responseText
    }
  }

  if (!response.ok || (responseBody && typeof responseBody === 'object' && (responseBody as { valid?: boolean }).valid === false)) {
    const upstreamError = responseBody && typeof responseBody === 'object'
      ? (responseBody as { error?: unknown }).error
      : undefined
    const message = response.status < 500 && response.status !== 401 && response.status !== 403 && typeof upstreamError === 'string'
      ? upstreamError
      : 'The forms service rejected the update.'
    const status = response.status >= 400 && response.status < 500 && response.status !== 401 && response.status !== 403
      ? response.status
      : 502
    console.error('Forms submission proxy rejected an update', { requestId, status: response.status })
    return json({ error: message, requestId }, status)
  }

  return json({ ok: true, requestId, data: responseBody })
}

export default async (req: Request, context: Context) => {
  if (req.method !== 'PATCH') {
    return json({ error: 'Method not allowed.' }, 405, { allow: 'PATCH' })
  }
  try {
    return await proxySubmissionUpdate(req, context)
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status)
    console.error('Forms submission proxy failed', { error: error instanceof Error ? error.name : 'unknown' })
    return json({ error: 'The submission could not be updated. Try again in a moment.' }, 500)
  }
}

export const config: Config = {
  path: ['/api/admin/forms/submissions/:id', '/api/submissions/:id'],
  method: 'PATCH',
}
