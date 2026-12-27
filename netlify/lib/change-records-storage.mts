/// <reference types="@netlify/functions" />

// Neon Object Storage client for the Change Records feature.
//
// Neon Object Storage speaks the S3 protocol, so a plain fetch plus an AWS Signature V4 header is
// all that is needed. Doing the signing here keeps the function bundle free of the AWS SDK.
//
// The credential is scoped to one Neon branch (storage:read + storage:write), and the endpoint is
// the branch's own storage host. Both come from the environment, set by the site configuration.
//
// The values are read through Netlify.env rather than process.env: Netlify inlines process.env
// values into the function bundle during a hosted build, which puts the secret in the deploy
// output and trips the build's secret scan.
import { createHash, createHmac } from 'node:crypto'

export interface StorageConfig {
  endpoint: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  bucket: string
}

// Where the reports live: the private 'change-records' bucket on the 'production' branch of
// the GlitchRealm Admin Portal project in Neon. None of this is secret, so it is built in and
// the environment only has to supply the two key values. The environment still wins, so the
// same settings can be pointed somewhere else without a code change.
//
// Netlify reserves the AWS_* names on some plans, so the NEON_STORAGE_* names are read first
// and the AWS_* ones are only a fallback for a site that already has them.
const DEFAULT_ENDPOINT = 'https://br-polished-art-bo6zxr9q.storage.c-11.us-east-2.aws.neon.tech'
const DEFAULT_REGION = 'us-east-2'
const DEFAULT_BUCKET = 'change-records'

export function storageConfigFromEnv(): StorageConfig | null {
  // Read the credentials through Netlify.env so they are never inlined into the bundle at build time.
  const endpoint = (Netlify.env.get('NEON_STORAGE_ENDPOINT') || Netlify.env.get('AWS_ENDPOINT_URL_S3') || DEFAULT_ENDPOINT).trim().replace(/\/+$/, '')
  const region = (Netlify.env.get('NEON_STORAGE_REGION') || Netlify.env.get('AWS_REGION') || DEFAULT_REGION).trim()
  const accessKeyId = (Netlify.env.get('NEON_STORAGE_ACCESS_KEY_ID') || Netlify.env.get('AWS_ACCESS_KEY_ID') || '').trim()
  const secretAccessKey = (Netlify.env.get('NEON_STORAGE_SECRET_ACCESS_KEY') || Netlify.env.get('AWS_SECRET_ACCESS_KEY') || '').trim()
  const bucket = (Netlify.env.get('NEON_STORAGE_BUCKET') || DEFAULT_BUCKET).trim()
  // Without the key pair there is no way to talk to Neon, so storage is not configured.
  if (!accessKeyId || !secretAccessKey) return null
  return { endpoint, region, accessKeyId, secretAccessKey, bucket }
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest()
}

// RFC 3986 encoding for a single path segment. Slashes are kept as path separators.
function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

function encodePath(path: string): string {
  return path.split('/').map(encodeSegment).join('/')
}

interface SignedRequest {
  url: string
  headers: Record<string, string>
}

function signRequest(
  cfg: StorageConfig,
  method: string,
  objectPath: string,
  payload: Buffer,
  extraHeaders: Record<string, string>
): SignedRequest {
  const url = new URL(`${cfg.endpoint}/${encodePath(objectPath)}`)
  const host = url.host
  const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '')
  const dateStamp = amzDate.slice(0, 8)
  const payloadHash = sha256Hex(payload)

  const headers: Record<string, string> = {
    host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...extraHeaders,
  }
  const sortedHeaderNames = Object.keys(headers).map((h) => h.toLowerCase()).sort()

  const canonicalHeaders = sortedHeaderNames.map((name) => {
    const value = Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1] ?? ''
    return `${name}:${String(value).trim()}\n`
  }).join('')

  const signedHeaders = sortedHeaderNames.join(';')
  const canonicalRequest = [
    method,
    url.pathname,
    url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n')

  const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const dateKey = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp)
  const regionKey = hmac(dateKey, cfg.region)
  const serviceKey = hmac(regionKey, 's3')
  const signingKey = hmac(serviceKey, 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')

  const requestHeaders: Record<string, string> = {
    ...extraHeaders,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
  return { url: url.toString(), headers: requestHeaders }
}

export async function putObject(
  cfg: StorageConfig,
  key: string,
  body: Buffer,
  contentType = 'text/html; charset=utf-8'
): Promise<void> {
  const objectPath = `${cfg.bucket}/${key}`
  const signed = signRequest(cfg, 'PUT', objectPath, body, { 'content-type': contentType })
  const res = await fetch(signed.url, { method: 'PUT', headers: signed.headers, body: new Uint8Array(body) })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`Storage write failed (${res.status}): ${detail.slice(0, 300)}`)
  }
}

export async function getObject(cfg: StorageConfig, key: string): Promise<Buffer> {
  const objectPath = `${cfg.bucket}/${key}`
  const signed = signRequest(cfg, 'GET', objectPath, Buffer.alloc(0), {})
  const res = await fetch(signed.url, { method: 'GET', headers: signed.headers })
  if (!res.ok) {
    if (res.status === 404) throw new Error('Record file not found.')
    const detail = await res.text().catch(() => '')
    throw new Error(`Storage read failed (${res.status}): ${detail.slice(0, 300)}`)
  }
  return Buffer.from(await res.arrayBuffer())
}

export async function deleteObject(cfg: StorageConfig, key: string): Promise<void> {
  const objectPath = `${cfg.bucket}/${key}`
  const signed = signRequest(cfg, 'DELETE', objectPath, Buffer.alloc(0), {})
  const res = await fetch(signed.url, { method: 'DELETE', headers: signed.headers })
  if (!res.ok && res.status !== 404) {
    const detail = await res.text().catch(() => '')
    throw new Error(`Storage delete failed (${res.status}): ${detail.slice(0, 300)}`)
  }
}
