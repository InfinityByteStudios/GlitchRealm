// The shared giveaway contract: statuses, slug rules and public URLs.
//
// This mirrors the model the public site uses (js/giveaway-model.mjs on the main branch) so the
// admin console and the site agree on what a valid giveaway is. Only the parts the server needs
// are kept here.
export const SITE = 'https://glitchrealm.ca'

// Lowercase ASCII words separated by single hyphens. The slug is the document ID of the public
// projection, so it is also the last part of the public URL.
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

// Statuses the public directory lists.
export const DIRECTORY_STATUSES = ['scheduled', 'active', 'closed', 'drawing', 'completed', 'cancelled']

// Statuses a public document may carry. 'archived' stays readable but is left out of the directory.
export const PUBLIC_STATUSES = [...DIRECTORY_STATUSES, 'archived']

// A draft is hidden: the public document is a tombstone and the URL returns 404.
export const AUTHORING_STATUSES = ['draft', ...PUBLIC_STATUSES]

export const validSlug = (slug: unknown): boolean =>
  typeof slug === 'string' && slug.length <= 96 && SLUG.test(slug)

export const giveawayUrl = (slug: string) => `${SITE}/giveaways/${slug}`

// Artwork and provider links must be public HTTPS URLs without embedded credentials.
export function httpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null
  try {
    const url = new URL(value, SITE)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}
