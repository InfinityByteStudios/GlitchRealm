/**
 * Catalog rules for game_submissions documents, shared by the build
 * (scripts/lib/games.mjs), the live-catalog edge function and the card markup.
 *
 * Dependency-free on purpose so both Node and Deno can import it.
 *
 * The same rules are enforced by backend/firebase/rules/firestore.rules. Values
 * that do not pass are replaced with safe defaults here, never shown raw.
 */

/** The only status that is public. Drafts, delisted games and unknown values are hidden. */
export const PUBLISHED_STATUS = 'published';

export const AGE_RATINGS = ['E', 'E10+', 'T', 'M', 'AO', 'unrated'];
export const DEFAULT_AGE_RATING = 'unrated';

export const TAG_MAX_COUNT = 10;
const TAG_PATTERN = /^[a-z0-9 +-]{2,24}$/;

/** True only for the exact published status (case-sensitive). */
export function isPublished(status) {
  return status === PUBLISHED_STATUS;
}

/**
 * Lowercases, trims and de-duplicates tags. Tags that break the rules
 * (2-24 characters of a-z, 0-9, space, "+" or "-") are dropped. Never more
 * than TAG_MAX_COUNT are kept. Anything that is not a list becomes [].
 */
export function normaliseTags(value) {
  if (!Array.isArray(value)) return [];
  const tags = [];
  const seen = new Set();
  for (const raw of value.slice(0, 50)) {
    const tag = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!TAG_PATTERN.test(tag) || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length === TAG_MAX_COUNT) break;
  }
  return tags;
}

export function normaliseAgeRating(value) {
  return AGE_RATINGS.includes(value) ? value : DEFAULT_AGE_RATING;
}

export function normaliseFeatured(value) {
  return value === true;
}

/**
 * Artwork (thumbnailUrl / bannerUrl): an https:// URL or a site path that starts
 * with a single "/". Returns null for anything else, so callers show a placeholder.
 */
export function normaliseArtworkUrl(value) {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  if (!url || url.length > 2000) return null;
  if (/^https:\/\/[^\s"'<>]+$/i.test(url)) return url;
  if (/^\/(?!\/)[^\s"'<>\\]*$/.test(url)) return url;
  return null;
}

/** Placeholder artwork used when a game has no usable image or it fails to load. */
export const PLACEHOLDER_ARTWORK = '/assets/icons/anonymous.png';
