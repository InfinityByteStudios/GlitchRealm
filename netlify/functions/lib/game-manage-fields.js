// Field rules for developer-submitted game updates. Mirrors the validation
// in netlify/functions/submit-game.js so an edit can't introduce data the
// original submission flow would have rejected. Only fields listed in
// EDITABLE_FIELDS can ever appear in a proposed update — ownership,
// publication status, moderation fields and the developer email itself are
// never accepted here, no matter what a request body contains.

const TAG_PATTERN = /^[a-z0-9 +-]{2,24}$/;
const TAG_MAX_COUNT = 10;
const AGE_RATINGS = ['E', 'E10+', 'T', 'M', 'AO', 'unrated'];
const IN_GAME_PURCHASE_VALUES = ['no', 'yes', 'planned'];
const PLATFORM_SUPPORT_VALUES = ['desktop', 'both'];
const BADGE_VALUES = ['new', 'updated', 'beta'];

const EDITABLE_FIELDS = [
  'title', 'description', 'extendedDescription', 'howToPlay',
  'coverImageUrl', 'coverThumbUrl', 'screenshots',
  'playUrl', 'gameEmbedUrl', 'trailerUrl',
  'tags', 'ageRating', 'badge',
  'platformSupport', 'controls',
  'inGamePurchases', 'inGamePurchaseDetails',
];

function parseTags(input, errors) {
  const tags = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const tag = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!tag) continue;
    if (!TAG_PATTERN.test(tag)) {
      errors.push('each tag must be 2-24 characters of a-z, 0-9, space, + or -');
      continue;
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > TAG_MAX_COUNT) errors.push(`tags allows at most ${TAG_MAX_COUNT} entries`);
  return tags;
}

function parseControls(input, errors) {
  if (input == null) return [];
  if (!Array.isArray(input)) {
    errors.push('controls must be a list');
    return [];
  }
  const controls = [];
  for (const raw of input.slice(0, 20)) {
    const action = String(raw?.action ?? '').trim().slice(0, 60);
    const keys = String(raw?.keys ?? '').trim().slice(0, 60);
    if (!action || !keys) continue;
    controls.push({ action, keys });
  }
  return controls;
}

/**
 * Validates and sanitizes the subset of `payload` that is both present and
 * in EDITABLE_FIELDS. Unknown or protected keys are silently dropped, not
 * rejected, so a confused client doesn't get a cryptic error for sending
 * back fields the editor merely displayed (like id or status).
 */
function sanitizeUpdate(payload) {
  const errors = [];
  const clean = {};
  const has = (key) => Object.prototype.hasOwnProperty.call(payload || {}, key);

  if (has('title')) {
    const title = String(payload.title || '').trim();
    if (!title) errors.push('title is required');
    else if (title.length > 120) errors.push('title exceeds 120 characters');
    else clean.title = title;
  }
  if (has('description')) {
    const description = String(payload.description || '').trim();
    if (!description) errors.push('description is required');
    else if (description.length > 5000) errors.push('description exceeds 5000 characters');
    else clean.description = description;
  }
  if (has('extendedDescription')) {
    const value = String(payload.extendedDescription || '').trim();
    if (value.length > 10000) errors.push('extendedDescription exceeds 10000 characters');
    else clean.extendedDescription = value;
  }
  if (has('howToPlay')) {
    const value = String(payload.howToPlay || '').trim();
    if (value.length > 5000) errors.push('howToPlay exceeds 5000 characters');
    else clean.howToPlay = value;
  }
  if (has('playUrl')) {
    const value = String(payload.playUrl || '').trim();
    if (!/^https?:\/\//i.test(value)) errors.push('playUrl must be a valid http(s) URL');
    else if (value.length > 2000) errors.push('playUrl exceeds 2000 characters');
    else clean.playUrl = value;
  }
  if (has('gameEmbedUrl')) {
    const value = payload.gameEmbedUrl == null ? '' : String(payload.gameEmbedUrl).trim();
    if (value) {
      if (value.length > 2000) errors.push('gameEmbedUrl exceeds 2000 characters');
      else if (!/^https:\/\/[^\s"'<>]+$/i.test(value)) errors.push('gameEmbedUrl must be an HTTPS URL');
      else clean.gameEmbedUrl = value;
    } else {
      clean.gameEmbedUrl = '';
    }
  }
  if (has('trailerUrl')) {
    const value = String(payload.trailerUrl || '').trim();
    if (value && !/^https?:\/\/(www\.)?(youtube\.com|youtu\.be|vimeo\.com)/i.test(value)) {
      errors.push('trailerUrl must be a youtube.com, youtu.be or vimeo.com URL');
    } else {
      clean.trailerUrl = value;
    }
  }
  if (has('coverImageUrl')) {
    const value = String(payload.coverImageUrl || '').trim();
    if (value.length > 2000) errors.push('coverImageUrl exceeds 2000 characters');
    else clean.coverImageUrl = value;
  }
  if (has('coverThumbUrl')) {
    const value = String(payload.coverThumbUrl || '').trim();
    if (value.length > 2000) errors.push('coverThumbUrl exceeds 2000 characters');
    else clean.coverThumbUrl = value;
  }
  if (has('screenshots')) {
    const value = Array.isArray(payload.screenshots)
      ? payload.screenshots.map((s) => String(s).trim()).filter((s) => /^https?:\/\//i.test(s))
      : [];
    if (value.length > 10) errors.push('screenshots allows at most 10 entries');
    else clean.screenshots = value;
  }
  if (has('tags')) {
    clean.tags = parseTags(payload.tags, errors);
  }
  if (has('ageRating')) {
    const value = String(payload.ageRating || '').trim() || 'unrated';
    if (!AGE_RATINGS.includes(value)) errors.push(`ageRating must be one of: ${AGE_RATINGS.join(', ')}`);
    else clean.ageRating = value;
  }
  if (has('badge')) {
    const value = String(payload.badge || '').trim();
    if (value && !BADGE_VALUES.includes(value)) errors.push(`badge must be one of: ${BADGE_VALUES.join(', ')}`);
    else clean.badge = value;
  }
  if (has('platformSupport')) {
    const value = String(payload.platformSupport || '').trim();
    if (value && !PLATFORM_SUPPORT_VALUES.includes(value)) {
      errors.push(`platformSupport must be one of: ${PLATFORM_SUPPORT_VALUES.join(', ')}`);
    } else {
      clean.platformSupport = value;
    }
  }
  if (has('controls')) {
    clean.controls = parseControls(payload.controls, errors);
  }
  if (has('inGamePurchases')) {
    const value = String(payload.inGamePurchases || '').trim();
    if (!IN_GAME_PURCHASE_VALUES.includes(value)) {
      errors.push(`inGamePurchases must be one of: ${IN_GAME_PURCHASE_VALUES.join(', ')}`);
    } else {
      clean.inGamePurchases = value;
    }
  }
  if (has('inGamePurchaseDetails')) {
    const value = payload.inGamePurchaseDetails == null ? '' : String(payload.inGamePurchaseDetails).trim();
    if (value.length > 1000) errors.push('inGamePurchaseDetails exceeds 1000 characters');
    else clean.inGamePurchaseDetails = value;
  }

  return { errors, clean };
}

/** Field-by-field {old, new} for every editable field that actually changed. */
function diffFields(original, proposed) {
  const diff = {};
  for (const field of EDITABLE_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(proposed, field)) continue;
    const before = original[field] ?? (Array.isArray(proposed[field]) ? [] : '');
    const after = proposed[field];
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      diff[field] = { old: before, new: after };
    }
  }
  return diff;
}

module.exports = { EDITABLE_FIELDS, sanitizeUpdate, diffFields };
