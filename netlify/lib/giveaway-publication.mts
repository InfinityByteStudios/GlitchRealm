// Publishes a giveaway from its private authoring record to the public collection.
//
// This is a port of the publication helper the main site ships (netlify/functions/lib/
// giveaway-publication.mjs on the main branch). The behaviour is intentionally identical, so the
// admin console and a trusted operator script produce the same public documents.
//
// The authoring record is private and the public write is a full replacement, so unapproved fields
// are never copied across. Call this only from an authorized server action.
import { randomBytes } from 'node:crypto'
import type { Firestore } from 'firebase-admin/firestore'
import { PUBLIC_STATUSES, giveawayUrl, httpsUrl, validSlug } from './giveaway-model.mts'

const TEXT_FIELDS: Record<string, number> = {
  title: 120,
  description: 8000,
  prizeName: 180,
  prizeDetails: 8000,
  providerName: 120,
  coverAlt: 240,
  eligibility: 8000,
  rules: 20000,
  rulesVersion: 100,
}

interface AuthoringRecord {
  status?: string
  slug?: string
  title?: string
  description?: string
  prizeName?: string
  prizeDetails?: string
  providerName?: string
  coverAlt?: string
  eligibility?: string
  rules?: string
  rulesVersion?: string
  coverUrl?: string
  providerUrl?: string
  opensAt?: { toMillis?: () => number }
  closesAt?: { toMillis?: () => number }
  retailValue?: number
  currency?: string
  winnerCount?: number
  winnerLabels?: unknown
  cancellationNotice?: unknown
}

// Builds the public document. Every field is validated here, so a document that reaches the
// public collection is complete and within the published limits.
export function publicProjection(draft: AuthoringRecord): Record<string, unknown> {
  if (!draft.status || !PUBLIC_STATUSES.includes(draft.status)) throw new Error('Invalid publication status.')
  const data: Record<string, unknown> = { status: draft.status }

  for (const [field, limit] of Object.entries(TEXT_FIELDS)) {
    const value = draft[field]
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new Error(`Invalid ${field}.`)
    data[field] = value.trim()
  }

  for (const field of ['coverUrl', 'providerUrl'] as const) {
    const value = httpsUrl(draft[field])
    if (!value || (field === 'providerUrl' && !String(draft[field]).startsWith('https://'))) {
      throw new Error(`Invalid ${field}.`)
    }
    data[field] = value
  }

  const { opensAt, closesAt, retailValue, currency, winnerCount, winnerLabels, cancellationNotice } = draft
  if (!Number.isFinite(opensAt?.toMillis?.()) || !Number.isFinite(closesAt?.toMillis?.()) ||
      (closesAt!.toMillis!() <= opensAt!.toMillis!())) {
    throw new Error('Invalid entry dates.')
  }
  if (!Number.isFinite(retailValue) || retailValue! < 0 || !/^[A-Z]{3}$/.test(String(currency))) {
    throw new Error('Invalid approximate retail value or currency.')
  }
  if (!Number.isSafeInteger(winnerCount) || winnerCount! < 1) throw new Error('Invalid winner count.')
  Object.assign(data, { opensAt, closesAt, retailValue, currency, winnerCount })

  if (['completed', 'archived'].includes(data.status as string) && winnerLabels !== undefined) {
    if (!Array.isArray(winnerLabels) || winnerLabels.length > winnerCount! ||
        winnerLabels.some((label) => typeof label !== 'string' || !label.trim() || label.length > 80 || label.includes('@'))) {
      throw new Error('Invalid winner announcement labels.')
    }
    data.winnerLabels = winnerLabels.map((label) => String(label).trim())
  }

  if (data.status === 'cancelled' && cancellationNotice !== undefined) {
    if (typeof cancellationNotice !== 'string' || cancellationNotice.length > 1500) {
      throw new Error('Invalid cancellation notice.')
    }
    data.cancellationNotice = cancellationNotice.trim()
  }

  return data
}

export interface PublishResult {
  slug: string
  url: string
}

/**
 * Projects the authoring record onto the public collection.
 *
 * The first publication allocates and reserves a collision-safe slug, which is kept on the private
 * record from then on. A draft without a slug has nothing to publish and returns null. Setting the
 * authoring status back to 'draft' writes a tombstone, which hides the public page.
 */
export async function publishGiveaway(db: Firestore, authoringId: string): Promise<PublishResult | null> {
  if (typeof authoringId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(authoringId)) {
    throw new Error('Invalid giveaway authoring document ID.')
  }
  const admin = db.collection('giveaway_admin').doc(authoringId)
  const directory = db.collection('giveaways')
  const privateData = db.collection('giveaway_private')
  const suffix = randomBytes(8).toString('hex')

  return db.runTransaction(async (tx) => {
    const draft = ((await tx.get(admin)).data() ?? undefined) as AuthoringRecord | undefined
    if (!draft) throw new Error('Giveaway authoring document not found.')

    const data = draft.status === 'draft' ? { status: 'draft' } : publicProjection(draft)
    let slug = draft.slug

    if (slug === undefined && data.status === 'draft') return null

    if (slug === undefined) {
      const base = String(data.title)
        .normalize('NFKD')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 72)
        .replace(/-+$/g, '') || 'giveaway'
      const collision = (await tx.get(directory.doc(base))).exists
      slug = collision ? `${base}-${suffix}` : base
      if (collision && (await tx.get(directory.doc(slug))).exists) {
        throw new Error('Slug allocation collided. Retry publication.')
      }
      tx.create(privateData.doc(slug), { authoringId })
      tx.update(admin, { slug })
    } else if (!validSlug(slug)) {
      throw new Error('Invalid reserved slug.')
    } else if (((await tx.get(privateData.doc(slug))).data() ?? undefined)?.authoringId !== authoringId) {
      throw new Error('This giveaway does not own the reserved slug.')
    }

    tx.set(directory.doc(slug), data)
    return { slug, url: giveawayUrl(slug) }
  })
}
