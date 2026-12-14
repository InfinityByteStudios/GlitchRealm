/**
 * GlitchRealm — game card markup shared by the build and the edge.
 *
 * Used by scripts/lib/games.mjs at build time and by the live-catalog edge
 * function (netlify/edge-functions/live-catalog.ts) at request time, so a game
 * published after the last deploy is rendered with exactly the same markup as
 * the baked cards. Keep this file free of Node built-ins: it is bundled for
 * the Deno edge runtime.
 */

/** Community games never shown in the homepage "Newest Game" slot. */
export const NEWEST_GAME_EXCLUDED_IDS = new Set(['YxnZNN7g1gT0ih5Q1wqo']);

/** Matches the homepage slot heading so the build and the edge can rewrite it. */
export const NEWEST_HEADING_PATTERN = /<h2 class="section-title" id="newest-game-title">[^<]*<\/h2>/;

/** Heading for the homepage slot: "Featured Game" when the slot shows a featured game. */
export function newestSlotHeading(featured) {
  return `<h2 class="section-title" id="newest-game-title">${featured ? 'Featured Game' : 'Newest Game'}</h2>`;
}

/**
 * The game for the homepage slot: the featured game with the newest featuredAt,
 * otherwise the newest game. `communityGames` must be newest first.
 */
export function pickHomeSlotGame(communityGames) {
  const eligible = communityGames.filter((game) => !NEWEST_GAME_EXCLUDED_IDS.has(game.id));
  const featuredTime = (game) => Date.parse(game.featuredAt || '') || 0;
  const featured = eligible
    .filter((game) => game.featured === true)
    .sort((a, b) => featuredTime(b) - featuredTime(a))[0];
  return featured || eligible[0] || null;
}

/** Ids of the in-house titles authored in scripts/lib/games.mjs (not in Firestore). */
export const FEATURED_GAME_IDS = new Set(['coderunner', 'bytesurge', 'neurocore']);

/**
 * Creator name that is safe to print. Some submissions stored the submitter's
 * e-mail address as `ownerUsername`; an address must never become a public
 * byline, so those fall back to the neutral label.
 */
export function publicCreatorName(value) {
  const name = String(value || '').trim();
  if (!name || /\S+@\S+\.\S+/.test(name)) return 'Community Creator';
  return name;
}

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, '&#96;');
}

/** Plain text version of a Markdown block, for meta descriptions. */
export function markdownToText(markdown, maxLength = 0) {
  let text = String(markdown || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (maxLength && text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1).replace(/\s+\S*$/, '')}…`;
  }
  return text;
}

// ---------------------------------------------------------------------------
// Catalog cards
// ---------------------------------------------------------------------------

import { normaliseAgeRating, PLACEHOLDER_ARTWORK } from './game-catalog.mjs';

const AGE_RATING_LABELS = {
  E: 'Everyone',
  'E10+': 'Everyone 10+',
  T: 'Teen',
  M: 'Mature 17+',
  AO: 'Adults only',
  unrated: 'Not rated',
};

/** Rating badge markup. Unknown or missing ratings show as "Unrated". */
export function ageRatingBadge(value) {
  const rating = normaliseAgeRating(value);
  const label = rating === 'unrated' ? 'Unrated' : rating;
  return `<span class="age-rating-badge" data-rating="${escapeAttr(rating)}" title="${escapeAttr(AGE_RATING_LABELS[rating])}">${escapeHtml(label)}</span>`;
}

export function buildNewestGameCard(game) {
  const cover = escapeAttr(game.cover || '');
  // Small first candidate of the srcset: used for the placeholder background so
  // the browser never fetches the 960px cover just for the backdrop.
  const smallCover = game.coverSrcset ? escapeAttr(String(game.coverSrcset).split(/\s+/)[0]) : cover;
  const coverStyle = cover
    ? `style="background-image:url('${smallCover}');background-size:cover;background-position:center;"`
    : '';
  // The image column is ~45vw on phones and ~400px on desktop, so the 480w
  // thumbnail is enough nearly everywhere (Lighthouse "properly size images").
  const coverSrcset = game.coverSrcset
    ? ` srcset="${escapeAttr(game.coverSrcset)}" sizes="(max-width: 768px) 45vw, 400px"`
    : '';
  const title = escapeHtml(game.title);
  const description = escapeHtml(game.description || 'No description available.');
  const developer = escapeHtml(game.developer || 'Community Creator');
  const playUrl = /^https?:\/\//i.test(game.playUrl || '') ? escapeAttr(game.playUrl) : '';
  const coverImg = cover
    ? `<img src="${cover}"${coverSrcset} alt="${title} cover art" class="featured-logo-image" width="600" height="250" loading="eager" fetchpriority="high" decoding="async" data-fallback-src="${PLACEHOLDER_ARTWORK}">`
    : '';

  return `<div class="featured-card" id="newest-game-card" data-prerendered="1" data-slot="${game.featured === true ? 'featured' : 'newest'}" data-baked-id="${escapeAttr(game.id)}" data-cover-src="${escapeAttr(game.coverImageUrl || '')}" data-detail-path="${escapeAttr(game.detailPath)}">
                    <div class="featured-image" id="newest-game-image" data-baked-id="${escapeAttr(game.id)}" data-detail-path="${escapeAttr(game.detailPath)}" ${coverStyle}>
                        <a class="featured-image-link" href="${escapeAttr(game.detailPath)}" aria-label="View ${title} details" style="display:block;position:absolute;inset:0;z-index:1;">
                            ${coverImg}
                            <div class="game-badge new">NEW</div>
                        </a>
                        <div class="age-rating-slot">${ageRatingBadge(game.ageRating)}</div>
                    </div>
                    <div class="featured-info" id="newest-game-info">
                        <h3><a href="${escapeAttr(game.detailPath)}">${title}</a></h3>
                        <p class="featured-description"><a href="${escapeAttr(game.detailPath)}" style="color:inherit;text-decoration:none;">${description}</a></p>
                        <p class="featured-developer">Made by <strong>${developer}</strong></p>
                        <p><a href="${escapeAttr(game.detailPath)}" class="featured-details-link">Game details</a></p>
                        <a href="${playUrl || escapeAttr(game.detailPath)}" class="play-btn featured-play-btn" target="_blank" rel="noopener noreferrer">
                            <svg width="10" height="12" viewBox="0 0 10 12" fill="currentColor" style="flex-shrink:0;" aria-hidden="true">
                                <polygon points="0,0 10,6 0,12"/>
                            </svg>
                            <span>${playUrl ? 'Play Now' : 'View Game'}</span>
                        </a>
                    </div>
                </div>`;
}

export function buildGameCard(game) {
  const title = escapeHtml(game.title);
  const description = escapeHtml(markdownToText(game.description || '', 180));
  const cover = escapeAttr(game.cover || '/assets/icons/anonymous.png');
  const srcset = game.coverSrcset ? ` srcset="${escapeAttr(game.coverSrcset)}" sizes="(max-width: 480px) 100vw, (max-width: 900px) 50vw, 320px"` : '';
  const playUrl = /^https?:\/\//i.test(game.playUrl || '') ? escapeAttr(game.playUrl) : '';
  const tags = game.tags.slice(0, 4)
    .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
    .join('');
  const developer = escapeHtml(game.developer || 'Community Creator');

  const playMarkup = playUrl
    ? `<a class="btn btn-primary card-btn play-now-btn" href="${playUrl}" target="_blank" rel="noopener noreferrer" data-play-url="${playUrl}" data-play-game="${escapeAttr(game.id)}" data-play-name="${escapeAttr(game.title)}">Play Now</a>`
    : '<span class="btn btn-disabled card-btn" aria-disabled="true">Play link pending</span>';

  const filterTags = escapeAttr(game.tags.map((tag) => String(tag).trim().toLowerCase()).filter(Boolean).join('|'));

  return `<div class="game-card is-submission" data-prerendered="1" data-game="${escapeAttr(game.id)}" data-detail-path="${escapeAttr(game.detailPath)}" data-title="${escapeAttr(game.title)}" data-tags="${filterTags}" data-rating="${escapeAttr(normaliseAgeRating(game.ageRating))}" data-developer="${escapeAttr(game.developer || '')}">
                        <div class="card-image">
                            <a class="card-image-link" href="${escapeAttr(game.detailPath)}" aria-label="View ${title} details" style="display:block;width:100%;height:100%;position:relative;">
                                <img src="${cover}"${srcset} alt="${title}" class="game-logo-image" loading="lazy" decoding="async" width="320" height="180" data-fallback-src="${PLACEHOLDER_ARTWORK}">
                                <div class="card-overlay"></div>
                            </a>
                            <div class="game-badge new" style="display:${game.badge === 'new' ? 'block' : 'none'};">NEW</div>
                            ${ageRatingBadge(game.ageRating)}
                        </div>
                        <div class="card-content">
                            <h3 class="card-title"><a href="${escapeAttr(game.detailPath)}">${title}</a></h3>
                            <p class="card-description"><a href="${escapeAttr(game.detailPath)}" style="color:inherit;text-decoration:none;">${description || 'No description provided.'}</a></p>
                            <p class="card-developer">Made by <strong>${developer}</strong></p>
                            <div class="card-tags">${tags}</div>
                            <a class="card-details-link" href="${escapeAttr(game.detailPath)}">View game details →</a>
                            ${playMarkup}
                        </div>
                    </div>`;
}

/**
 * Index just past the element whose opening tag starts at `start`, matching
 * nested tags of the same name. Returns -1 when the element is not closed.
 */
export function elementEnd(html, start, tagName = 'div') {
  const openPattern = new RegExp(`<${tagName}\\b`, 'gi');
  const closePattern = new RegExp(`</${tagName}\\s*>`, 'gi');
  let depth = 0;
  let index = start;
  while (index < html.length) {
    openPattern.lastIndex = index;
    closePattern.lastIndex = index;
    const nextOpen = openPattern.exec(html);
    const nextClose = closePattern.exec(html);
    if (!nextClose) return -1;
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth += 1;
      index = nextOpen.index + nextOpen[0].length;
      continue;
    }
    depth -= 1;
    index = nextClose.index + nextClose[0].length;
    if (depth === 0) return index;
  }
  return -1;
}
