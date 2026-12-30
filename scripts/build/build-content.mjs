/**
 * GlitchRealm — build-time content baking.
 *
 * Runs inside `scripts/build/build.mjs` right after the site is copied into `dist/`
 * and before header/footer inlining, minification and asset versioning.
 *
 * What it produces:
 *   - the homepage "newest game" card and the full games catalog as real HTML
 *   - one static HTML page per game: /games/<slug>/ with title, description,
 *     how-to-play, screenshots, related games and JSON-LD
 *   - canonical / robots / Open Graph / Twitter / JSON-LD on every public page
 *   - llms.txt and llms-full.txt
 *   - legal.glitchrealm.ca robots.txt and sitemap.xml
 *   - pretty (extensionless) internal links
 *
 * Everything is baked for every visitor — crawlers and people receive the same
 * document. No UA sniffing, no client-side rendering required to read a page.
 */

import fs from 'node:fs';
import path from 'node:path';
import { trailerEmbedUrl } from '../../js/game-markdown.mjs';

import {
  ORIGIN,
  LEGAL_ORIGIN,
  SITE_NAME,
  OG_IMAGE,
  OG_IMAGE_WIDTH,
  OG_IMAGE_HEIGHT,
  PUBLIC_PAGES,
  LEGAL_PAGES,
  LEGAL_INDEX,
  isNoindexPath,
  NO_ADS_PATHS,
  GOOGLE_CONSENT_DEFAULT,
  absoluteUrl,
  organizationNode,
  websiteNode,
  breadcrumbNode,
} from '../lib/site.mjs';

import {
  loadGames,
  gameRedirectLines,
  renderMarkdown,
  markdownToText,
  escapeAttr,
  buildGameCard,
  buildNewestGameCard,
  gameJsonLd,
  gameFaqJsonLd,
  usableScreenshot,
} from '../lib/games.mjs';
import {
  NEWEST_HEADING_PATTERN,
  newestSlotHeading,
  pickHomeSlotGame,
} from '../lib/game-cards.mjs';
import { buildSitemapXml } from '../lib/sitemap.mjs';
import { loadEditorial } from '../lib/editorial.mjs';
import { loadCommunity, communityFeedBlock, renderPostPage, communitySitemapPages } from '../lib/community.mjs';
import {
  validateSupport,
  renderSupportIndex,
  renderSupportArticle,
  SUPPORT_ARTICLES,
  supportSitemapPages,
} from '../lib/support.mjs';
import {
  writeEditorialPages,
  bakeHomeMarkers,
  bakeCatalogFilter,
  bakeGuidesIndex,
  editorialForGame,
  gameEditorialSection,
  llmsEditorialLines,
  llmsFullEditorialLines,
} from './build-editorial.mjs';

const log = (message) => console.log(`[content] ${message}`);

/** JSON for an inline <script>: a title such as "</script>" must not end the tag. */
const safeJson = (value) =>
  JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function replaceOnce(html, search, replacement, label) {
  if (!html.includes(search)) {
    throw new Error(`[content] anchor not found (${label}): ${search.slice(0, 70)}`);
  }
  return html.replace(search, replacement);
}

function stripDataAttribute(attribute) {
  return (html) => html.replace(new RegExp(`\\s${attribute}(?:="[^"]*")?`, 'g'), '');
}

// ---------------------------------------------------------------------------
// Homepage
// ---------------------------------------------------------------------------

function bakeHomepage(dist, games, editorial) {
  const file = path.join(dist, 'index.html');
  if (!fs.existsSync(file)) return;
  const newest = pickHomeSlotGame(games.filter((game) => game.source === 'community')) || games[0];

  // Discovery sections (originals, recent, genres, collections, editorial) are
  // real HTML from the catalog and editorial content — never client-rendered.
  let html = bakeHomeMarkers(read(file), games, editorial, newest ? newest.id : '');
  html = html.replace(NEWEST_HEADING_PATTERN, newestSlotHeading(newest?.featured === true));
  write(file, html);
  if (!newest) return;
  const card = buildNewestGameCard(newest);
  const openTag = '<div class="featured-card" id="newest-game-card"';

  const start = html.indexOf(openTag);
  if (start === -1) return;

  // Balanced-tag replacement: the card contains nested <div>s.
  let depth = 0;
  let index = start;
  let end = -1;
  const openPattern = /<div\b/gi;
  const closePattern = /<\/div\s*>/gi;
  while (index < html.length) {
    openPattern.lastIndex = index;
    closePattern.lastIndex = index;
    const nextOpen = openPattern.exec(html);
    const nextClose = closePattern.exec(html);
    if (!nextClose) break;
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth += 1;
      index = nextOpen.index + nextOpen[0].length;
      continue;
    }
    depth -= 1;
    index = nextClose.index + nextClose[0].length;
    if (depth === 0) {
      end = index;
      break;
    }
  }
  if (end === -1) return;

  html = html.slice(0, start) + card + html.slice(end);
  write(file, html);
  log(`index.html: newest game "${newest.title}"`);
}

// ---------------------------------------------------------------------------
// Games catalog
// ---------------------------------------------------------------------------

function bakeGamesPage(dist, games, editorial) {
  const file = path.join(dist, 'sites', 'main', 'pages', 'games', 'games.html');
  if (!fs.existsSync(file)) return;

  let html = read(file);

  // Hand-authored cards duplicate the generated ones and are not fully
  // clickable. Replace the whole set so each game appears exactly once.
  html = removeAllCards(html);
  html = bakeCatalogFilter(html, games, editorial);
  const cards = games.map(buildGameCard).join('\n                    ');
  const marker = '<div class="game-cards">';
  const at = html.indexOf(marker);
  if (at === -1) {
    log('games.html: game-cards container missing, cards not inserted');
    return;
  }
  const insertAt = at + marker.length;
  html = `${html.slice(0, insertAt)}\n                    ${cards}\n                    ${html.slice(insertAt)}`;

  write(file, html);
  log(`games.html: ${games.length} game cards baked into HTML`);
}

/** Removes one element by its exact opening tag, matching nested tags. */
function removeElement(html, openTag) {
  const start = html.indexOf(openTag);
  if (start === -1) return html;
  const tagName = openTag.match(/^<([a-zA-Z0-9-]+)/)[1];
  const openPattern = new RegExp(`<${tagName}\\b`, 'gi');
  const closePattern = new RegExp(`</${tagName}\\s*>`, 'gi');
  let depth = 0;
  let index = start;
  while (index < html.length) {
    openPattern.lastIndex = index;
    closePattern.lastIndex = index;
    const nextOpen = openPattern.exec(html);
    const nextClose = closePattern.exec(html);
    if (!nextClose) return html;
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth += 1;
      index = nextOpen.index + nextOpen[0].length;
      continue;
    }
    depth -= 1;
    index = nextClose.index + nextClose[0].length;
    if (depth === 0) return html.slice(0, start) + html.slice(index);
  }
  return html;
}

/**
 * Removes every hand-authored `.game-card` block from the catalog source.
 * The source cards are kept for no-JS fallbacks and local previews, but the
 * generated cards replace them so each game appears exactly once and every
 * card is fully clickable.
 */
function removeAllCards(html) {
  let output = html;
  let guard = 0;

  while (guard < 200) {
    guard += 1;
    const match = /<div class="game-card(?:\s[^"]*)?"/.exec(output);
    if (!match) break;

    const start = match.index;
    let depth = 0;
    let index = start;
    let end = -1;
    const openPattern = /<div\b/gi;
    const closePattern = /<\/div\s*>/gi;

    while (index < output.length) {
      openPattern.lastIndex = index;
      closePattern.lastIndex = index;
      const nextOpen = openPattern.exec(output);
      const nextClose = closePattern.exec(output);
      if (!nextClose) break;
      if (nextOpen && nextOpen.index < nextClose.index) {
        depth += 1;
        index = nextOpen.index + nextOpen[0].length;
        continue;
      }
      depth -= 1;
      index = nextClose.index + nextClose[0].length;
      if (depth === 0) {
        end = index;
        break;
      }
    }

    if (end === -1) break;
    output = output.slice(0, start) + output.slice(end);
  }

  return output.replace(/\n(?:[ \t]*\n){2,}/g, '\n\n');
}

/**
 * Expands the GAME-DETAIL-REDIRECTS marker in dist/_redirects with one forced
 * rule per published game. Old `/game-detail.html?id=<id>` links then land on
 * the static page immediately, even for games approved after the last deploy.
 */
function writeGameRedirects(dist, games) {
  const file = path.join(dist, '_redirects');
  if (!fs.existsSync(file)) return;

  const marker = '# GAME-DETAIL-REDIRECTS';
  const lines = [];
  for (const game of games) {
    if (!game.id || !game.slug) continue;
    lines.push(...gameRedirectLines(game));
  }

  const html = read(file);
  if (!html.includes(marker)) return;
  write(file, html.replace(marker, lines.join('\n')));
  log(`_redirects: ${games.length} game-detail id rule(s)`);
}

// ---------------------------------------------------------------------------
// Static game pages
// ---------------------------------------------------------------------------

function absoluteAssetUrls(html) {
  return html.replace(/\b(src|href)="([^"]+)"/g, (match, attr, url) => {
    if (!url || /^(?:https?:)?\/\//i.test(url) || /^(?:#|data:|mailto:|tel:|javascript:)/i.test(url)) {
      return match;
    }
    if (url.startsWith('/')) return match;
    return `${attr}="/${url}"`;
  });
}

// Price row: "Paid" (yes), "Planned" (planned) or "Free" (anything else),
// followed by the developer's purchase details when there are any.
function priceText(game) {
  const label = { yes: 'Paid', planned: 'Planned' }[game.inGamePurchases] || 'Free';
  const details = label === 'Free' ? '' : String(game.inGamePurchaseDetails || '').trim();
  return escapeHtmlText(details ? `${label} — ${details}` : label);
}

// Platform row: the developer's platformSupport ("desktop" or "both"), falling
// back to "Web browser" for games that have not set it.
const PLATFORM_SUPPORT_LABELS = { desktop: 'Desktop', both: 'Desktop and Mobile' };

function detailsRows(game) {
  const host = game.playUrl ? new URL(game.playUrl).hostname.replace(/^www\./, '') : '';
  const platform = PLATFORM_SUPPORT_LABELS[game.platformSupport] || 'Web browser';
  return [
    ['Developer', escapeHtmlText(game.developer || 'GlitchRealm')],
    ['Game Website', host ? `<a data-gr-launch href="${escapeAttr(game.playUrl)}" target="_blank" rel="noopener">${escapeHtmlText(host)}</a>` : ''],
    ['Genre &amp; tags', escapeHtmlText((game.tags || []).join(', '))],
    ['Platform', escapeHtmlText(platform)],
    ['Price', priceText(game)],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`)
    .join('');
}

function controlsSection(game) {
  if (!Array.isArray(game.controls) || !game.controls.length) return '';
  const rows = game.controls
    .map(
      (control) =>
        `<tr><th scope="row" style="text-align:left;padding:6px 16px 6px 0;font-weight:600;">${escapeHtmlText(control.action)}</th><td style="padding:6px 0;">${escapeHtmlText(control.keys)}</td></tr>`
    )
    .join('');
  return `<section id="controlsSection" class="detail-section">
        <h2>Controls</h2>
        <table class="controls-table" style="border-collapse:collapse;width:100%;max-width:720px;">
            <tbody>${rows}</tbody>
        </table>
      </section>`;
}

function tipsSection(game) {
  if (!Array.isArray(game.tips) || !game.tips.length) return '';
  const items = game.tips.map((tip) => `<li>${escapeHtmlText(tip)}</li>`).join('');
  return `<section id="tipsSection" class="detail-section">
        <h2>Tips &amp; Strategy</h2>
        <ul>${items}</ul>
      </section>`;
}

function faqSection(game) {
  if (!Array.isArray(game.faq) || !game.faq.length) return '';
  const items = game.faq
    .map((item) => `<h3>${escapeHtmlText(item.q)}</h3>\n        <p>${escapeHtmlText(item.a)}</p>`)
    .join('\n        ');
  return `<section id="faqSection" class="detail-section">
        <h2>Frequently Asked Questions</h2>
        ${items}
      </section>`;
}

function renderGamePage(template, game, games, options = {}) {
  const alias = Boolean(options.alias);
  const url = alias ? `${ORIGIN}${game.legacyPath}` : game.canonicalUrl;
  const title = `${game.title} - Play Free on GlitchRealm`;
  const description = markdownToText(game.description || game.extendedDescription || '', 158);
  const cover = game.cover && game.cover.startsWith('http')
    ? game.cover
    : `${ORIGIN}${game.cover || '/assets/icons/anonymous.png'}`;

  let html = template;

  // --- head -------------------------------------------------------------
  html = replaceOnce(html, '<title>Game Details - GlitchRealm</title>', `<title>${escapeAttr(title)}</title>`, 'title');
  html = replaceOnce(
    html,
    '<meta name="description" content="Explore cyberpunk games on GlitchRealm - Play original indie games in your browser.">',
    `<meta name="description" content="${escapeAttr(description)}">`,
    'description'
  );
  html = replaceOnce(
    html,
    '<link rel="canonical" href="https://glitchrealm.ca/game-detail.html">',
    `<link rel="canonical" href="${escapeAttr(game.canonicalUrl)}">`,
    'canonical'
  );

  // The static page never re-renders, so the Markdown library is dead weight.
  html = html.replace(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/marked@[^"]+"><\/script>\s*/i, '');

  // The template ships generic Open Graph tags; replace them so the page has
  // exactly one of each, describing this game.
  html = html.replace(/<meta\s+property=["']og:[^"']*["'][^>]*>\s*/gi, '');
  html = html.replace(/<meta\s+name=["']twitter:[^"']*["'][^>]*>\s*/gi, '');

  const ogTags = [
    `<meta property="og:type" content="article">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    `<meta property="og:title" content="${escapeAttr(title)}">`,
    `<meta property="og:description" content="${escapeAttr(description)}">`,
    `<meta property="og:url" content="${escapeAttr(url)}">`,
    `<meta property="og:image" content="${escapeAttr(cover)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeAttr(title)}">`,
    `<meta name="twitter:description" content="${escapeAttr(description)}">`,
    `<meta name="twitter:image" content="${escapeAttr(cover)}">`,
  ].join('\n  ');

  const structuredNodes = [...gameJsonLd(game, games)];
  const faqNode = gameFaqJsonLd(game);
  if (faqNode) structuredNodes.push(faqNode);

  const structuredData = structuredNodes
    .map((node) => `<script type="application/ld+json">${safeJson(node)}</script>`)
    .join('\n  ');

  html = html.replace(
    '</head>',
    `  ${ogTags}\n  ${structuredData}\n</head>`
  );

  // Legacy alias (/games/<slug>/) keeps working but must never compete with the
  // canonical /game/<slug>/ page in search. Thin submissions are published but
  // kept out of the index until their copy is filled in.
  if (alias || game.contentReady === false) {
    if (/<meta[^>]+name=["']robots["']/i.test(html)) {
      html = html.replace(
        /<meta[^>]+name=["']robots["'][^>]*>/gi,
        '<meta name="robots" content="noindex, follow">'
      );
    } else {
      html = html.replace('</head>', '  <meta name="robots" content="noindex, follow">\n</head>');
    }
  }

  // --- breadcrumbs ------------------------------------------------------
  html = html.replace(/href="\/index\.html"/g, 'href="/"');
  html = html.replace(/href="\/games\.html"/g, 'href="/games"');
  html = replaceOnce(
    html,
    '<li aria-hidden="true" style="color: rgba(255,255,255,0.4);" id="breadcrumbSeparator" style="display:none;">/</li>',
    '<li aria-hidden="true" style="color: rgba(255,255,255,0.4);" id="breadcrumbSeparator">/</li>',
    'breadcrumb separator'
  );
  html = replaceOnce(
    html,
    '<li id="breadcrumbGame" aria-current="page" style="display:none;"></li>',
    `<li id="breadcrumbGame" aria-current="page">${escapeHtmlText(game.title)}</li>`,
    'breadcrumb game'
  );

  // --- content state ----------------------------------------------------
  // The baked page is already complete. Drop the loading and not-found
  // placeholders so they cannot leak into the document text.
  html = removeElement(html, '<div id="loadingState" class="loading-state">');
  html = removeElement(html, '<div id="notFoundState" class="not-found" style="display:none;">');
  html = replaceOnce(
    html,
    '<article id="gameContent" itemscope itemtype="https://schema.org/VideoGame" style="display:none;">',
    `<article id="gameContent" itemscope itemtype="https://schema.org/VideoGame" data-ga-game-id="${escapeAttr(game.id)}" data-ga-game-tags="${escapeAttr(game.tags.join('|'))}"${game.playUrl ? ` data-ga-game-hosting="${game.playUrl.startsWith(ORIGIN + '/') ? 'first_party' : 'third_party'}"` : ''}>`,
    'game content'
  );

  // --- hero -------------------------------------------------------------
  const coverUrl = escapeAttr(game.cover || '');
  const coverSizes = '(max-width: 900px) calc(100vw - 40px), 360px';
  const responsiveCover = game.coverSrcset
    ? ` srcset="${escapeAttr(game.coverSrcset)}" sizes="${coverSizes}"`
    : '';
  if (game.cover?.startsWith('/') && !game.cover.startsWith('//')) {
    const responsivePreload = game.coverSrcset
      ? ` imagesrcset="${escapeAttr(game.coverSrcset)}" imagesizes="${coverSizes}"`
      : '';
    html = html.replace('</head>',
      `<link rel="preload" as="image" href="${coverUrl}"${responsivePreload} fetchpriority="high"></head>`);
  }
  html = replaceOnce(
    html,
    '<h1 id="gameTitle" itemprop="name">Game Title</h1>',
    `<h1 id="gameTitle" itemprop="name">${escapeHtmlText(game.title)}</h1>`,
    'game title'
  );
  html = replaceOnce(
    html,
    '<img id="gameCover" src="" alt="Game Cover" itemprop="image" width="560" height="315" loading="eager" fetchpriority="high">',
    `<img id="gameCover" src="${coverUrl}"${responsiveCover} alt="${escapeAttr(game.title)} cover art" itemprop="image" width="560" height="315" loading="eager" fetchpriority="high">`,
    'game cover'
  );
  html = replaceOnce(
    html,
    '<span id="gameBadge" class="detail-badge" style="display:none;"></span>',
    game.badge
      ? `<span id="gameBadge" class="detail-badge ${escapeAttr(game.badge)}">${escapeAttr(String(game.badge).toUpperCase())}</span>`
      : '<span id="gameBadge" class="detail-badge" style="display:none;"></span>',
    'game badge'
  );
  const tags = game.tags
    .map((tag) => `<a class="detail-tag" href="/games?tag=${escapeAttr(encodeURIComponent(String(tag).toLowerCase()))}">${escapeHtmlText(tag)}</a>`)
    .join('');
  html = replaceOnce(
    html,
    '<div id="gameTags" class="detail-tags" itemprop="genre"></div>',
    `<div id="gameTags" class="detail-tags" itemprop="genre">${tags}</div>`,
    'game tags'
  );
  html = replaceOnce(
    html,
    '<p id="gameDescription" itemprop="description"></p>',
    `<p id="gameDescription" itemprop="description">${escapeHtmlText(game.description)}</p>`,
    'game description'
  );

  // --- creator, player and details --------------------------------------
  const developer = game.developer || 'GlitchRealm';
  html = replaceOnce(
    html,
    '<p id="gameCreator" class="detail-creator"></p>',
    `<p id="gameCreator" class="detail-creator">By ${escapeHtmlText(developer)}</p>`,
    'game creator'
  );
  html = replaceOnce(
    html,
    '<div id="grPlayer" class="gr-player"></div>',
    game.playUrl
      ? `<div id="grPlayer" class="gr-player" data-gr-player data-gr-id="${escapeAttr(game.id)}" data-gr-title="${escapeAttr(game.title)}" data-gr-developer="${escapeAttr(developer)}" data-gr-url="${escapeAttr(game.playUrl)}" data-gr-embed-url="${escapeAttr(game.gameEmbedUrl || '')}" data-gr-platform="${escapeAttr(game.platformSupport || '')}"></div>
      <noscript><p><a href="${escapeAttr(game.playUrl)}" target="_blank" rel="noopener">Open ${escapeHtmlText(game.title)} in a new tab</a></p></noscript>`
      : '',
    'player'
  );
  if (game.playUrl) {
    html = replaceOnce(
      html,
      'data-gr-launch target="_blank" rel="noopener" style="display:none;">',
      `data-gr-launch href="${escapeAttr(game.playUrl)}" target="_blank" rel="noopener">`,
      'game website link'
    );
  }
  html = replaceOnce(
    html,
    '<dl id="gameDetailsList" class="game-details-list"></dl>',
    `<dl id="gameDetailsList" class="game-details-list">${detailsRows(game)}</dl>`,
    'game details'
  );

  // --- long-form content ------------------------------------------------
  const extended = renderMarkdown(game.extendedDescription);
  const trailer = trailerEmbedUrl(game.trailerUrl);
  if (extended) {
    html = replaceOnce(
      html,
      '<div id="extendedDescription"></div>',
      `<div id="extendedDescription">${extended}</div>`,
      'extended description'
    );
  }
  if (trailer) {
    html = replaceOnce(
      html,
      '<div id="trailerFeature" class="trailer-feature" style="display:none;">',
      '<div id="trailerFeature" class="trailer-feature">',
      'trailer feature'
    );
    html = replaceOnce(
      html,
      '<div id="trailerContainer" class="trailer-container"></div>',
      `<div id="trailerContainer" class="trailer-container"><a class="play-btn" data-load-trailer href="${escapeAttr(trailer)}">Watch trailer</a></div>`,
      'trailer container'
    );
  }

  const howTo = renderMarkdown(game.howToPlay, { breaks: true });
  if (howTo) {
    html = html.replace(
      '<section id="howToPlaySection" class="detail-section" style="display:none;">',
      '<section id="howToPlaySection" class="detail-section">'
    );
    html = replaceOnce(
      html,
      '<div id="howToPlay"></div>',
      `<div id="howToPlay">${howTo}</div>`,
      'how to play'
    );
  } else {
    html = removeElement(html, '<section id="howToPlaySection"');
  }

  const shots = game.screenshots.map(usableScreenshot).filter(Boolean).slice(0, 6);
  if (shots.length) {
    html = html.replace(
      '<section id="screenshotsSection" class="detail-section" style="display:none;">',
      '<section id="screenshotsSection" class="detail-section">'
    );
    const grid = shots
      .map(
        (src, index) =>
          `<a class="screenshot" href="${escapeAttr(src)}" target="_blank" rel="noopener"><img src="${escapeAttr(src)}" alt="${escapeAttr(game.title)} screenshot ${index + 1}" loading="lazy"></a>`
      )
      .join('\n            ');
    html = replaceOnce(
      html,
      '<div id="screenshotsGrid" class="screenshots-grid"></div>',
      `<div id="screenshotsGrid" class="screenshots-grid">\n            ${grid}\n          </div>`,
      'screenshots'
    );
  } else {
    html = html.replace(
      /<section id="screenshotsSection"[\s\S]*?<\/section>/,
      ''
    );
  }

  // --- related games ----------------------------------------------------
  // Related games: shared genre tags first (strongest signal we really have),
  // then the rest of the catalog in order.
  const ownTags = new Set((game.tags || []).map((tag) => String(tag).toLowerCase()));
  const sharedTags = (other) => (other.tags || []).filter((tag) => ownTags.has(String(tag).toLowerCase())).length;
  const related = games
    .filter((other) => other.slug !== game.slug)
    .map((other, index) => ({ other, index, score: sharedTags(other) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.other)
    .slice(0, 6)
    .map(
      (other) =>
        `<li><a href="${escapeAttr(other.detailPath)}">${escapeHtmlText(other.title)}</a></li>`
    )
    .join('\n            ');

  const relatedSection = `<section id="relatedGames" class="detail-section">
        <h2>More GlitchRealm Games</h2>
        <ul class="related-games-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px 24px;padding-left:20px;">
            ${related}
        </ul>
        <p><a href="/games">Browse the full games library</a></p>
      </section>
      `;

  const extras = [
    controlsSection(game),
    tipsSection(game),
    faqSection(game),
    gameEditorialSection(editorialForGame(options.editorial, game)),
  ].filter(Boolean).join('\n      ');

  html = html.replace(
    '</article>',
    `${extras}\n      ${relatedSection}\n    </article>`
  );

  // --- hydration data ---------------------------------------------------
  const staticData = {
    id: game.id,
    slug: game.slug,
    title: game.title,
    description: game.description || '',
    tags: game.tags,
    playUrl: game.playUrl || '',
    ownerId: game.ownerId || '',
    status: game.status || 'published',
    ageRating: game.ageRating || 'unrated',
    bannerUrl: game.bannerUrl || null,
    canonicalUrl: game.canonicalUrl,
  };
  html = html.replace(
    '<script type="module">',
    `<script>window.__GAME_DETAIL_STATIC__ = ${safeJson(staticData)};</script>\n  <script type="module">`
  );

  return absoluteAssetUrls(html);
}

function escapeHtmlText(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function generateGamePages(dist, games, editorial) {
  const templateFile = path.join(dist, 'sites', 'main', 'pages', 'games', 'game-detail.html');
  if (!fs.existsSync(templateFile)) {
    throw new Error('[content] game-detail template missing from dist');
  }
  const template = read(templateFile);

  for (const game of games) {
    const html = renderGamePage(template, game, games, { editorial });
    write(path.join(dist, 'game', game.slug, 'index.html'), html);

    // Legacy /games/<slug>/ URL: identical content, canonical + noindex.
    const aliasHtml = renderGamePage(template, game, games, { alias: true, editorial });
    write(path.join(dist, 'games', game.slug, 'index.html'), aliasHtml);
  }
  log(`wrote ${games.length} static game page(s) under /game/<slug>/ (+ legacy aliases)`);
}

/** Injects a slug map into the dynamic game-detail fallback and redirects
 *  known ids to their static page even when the redirect rules are skipped. */
// ---------------------------------------------------------------------------
// Community feed + post pages
// ---------------------------------------------------------------------------

function bakeCommunity(dist, community) {
  const feedFile = path.join(dist, 'sites', 'main', 'pages', 'community', 'community.html');
  if (fs.existsSync(feedFile)) {
    const html = read(feedFile);
    const marker = '<!-- COMMUNITY-POSTS -->';
    // The community page is a static "discontinued" notice; only bake the feed when the marker exists.
    if (html.includes(marker)) write(feedFile, html.replace(marker, communityFeedBlock(community)));
  }
  for (const post of community.posts) {
    write(path.join(dist, 'community', 'post', `${post.id}.html`), renderPostPage(post, community));
  }
  const indexed = community.posts.filter((post) => post.indexable).length;
  log(`community: snapshot ${community.status}, ${community.posts.length} post page(s), ${indexed} indexable`);
}

// ---------------------------------------------------------------------------
// Support Center
// ---------------------------------------------------------------------------

function writeSupportPages(dist) {
  validateSupport();
  // The index is served for /support through the existing rewrite to this file.
  write(path.join(dist, 'sites', 'main', 'pages', 'info', 'support.html'), renderSupportIndex());
  for (const article of SUPPORT_ARTICLES) {
    write(path.join(dist, 'support', `${article.slug}.html`), renderSupportArticle(article));
  }
  log(`support: index + ${SUPPORT_ARTICLES.length} article page(s)`);
}

function injectGameSlugRedirects(dist, games) {
  const file = path.join(dist, 'sites', 'main', 'pages', 'games', 'game-detail.html');
  if (!fs.existsSync(file)) return;

  const map = Object.fromEntries(games.map((game) => [game.id, game.slug]));
  const script = `<script>(function(){try{var m=${safeJson(map)};var id=new URLSearchParams(location.search).get('id');var slug=id&&m[id];if(slug){location.replace('/game/'+slug+'/');}}catch(e){}})();</script>`;

  let html = read(file);
  html = html.replace('</head>', `  ${script}\n</head>`);
  write(file, html);
}

// ---------------------------------------------------------------------------
// Head metadata for every public page
// ---------------------------------------------------------------------------

const ROBOTS_INDEX = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
const ROBOTS_NOINDEX = 'noindex, nofollow';

function targetsFor(page) {
  const files = [];
  if (page.origin === 'legal') {
    const name = page.path === '/' ? null : page.path.slice(1);
    if (name) {
      files.push(path.join('dist', `${name}.html`));
      files.push(path.join('dist', 'sites', 'legal', 'documents', `${name}.html`));
    } else {
      files.push(path.join('dist', 'sites', 'legal', 'index.html'));
    }
  } else {
    const rel = page.path === '/' ? 'index.html' : `${page.path.slice(1)}.html`;
    files.push(path.join('dist', rel));
    const source = page.source;
    if (source) files.push(path.join('dist', source));
  }
  return files.filter((file) => fs.existsSync(file));
}

function setMeta(html, attribute, key, content) {
  const pattern = new RegExp(`<meta\\s+${attribute}=["']${key}["'][^>]*>\\s*`, 'gi');
  html = html.replace(pattern, '');
  return html.replace(
    '</head>',
    `  <meta ${attribute}="${key}" content="${escapeAttr(content)}">\n</head>`
  );
}

function setCanonical(html, url) {
  html = html.replace(/<link\s+rel=["']canonical["'][^>]*>\s*/gi, '');
  return html.replace('</head>', `  <link rel="canonical" href="${escapeAttr(url)}">\n</head>`);
}

function setStructuredData(html, nodes) {
  html = html.replace(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>\s*/gi,
    ''
  );
  const payload = safeJson({ '@context': 'https://schema.org', '@graph': nodes });
  return html.replace(
    '</head>',
    `  <script type="application/ld+json">${payload}</script>\n</head>`
  );
}

function webPageNode(page) {
  const url = absoluteUrl(page);
  return {
    '@type': 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: page.title,
    description: page.description,
    isPartOf: { '@id': `${ORIGIN}/#website` },
    about: { '@id': `${ORIGIN}/#organization` },
    inLanguage: 'en',
  };
}

function pageTrail(page) {
  const url = absoluteUrl(page);
  if (page.kind === 'legal') {
    return [
      { name: 'Home', url: `${ORIGIN}/` },
      { name: 'Legal', url: `${LEGAL_ORIGIN}/` },
      ...(page.path === '/' ? [] : [{ name: page.title.replace(/ - GlitchRealm$/, ''), url }]),
    ];
  }
  if (page.path === '/') return [{ name: 'Home', url }];
  return [
    { name: 'Home', url: `${ORIGIN}/` },
    { name: page.title.replace(/ [-|].*$/, ''), url },
  ];
}

function applyHeadMetadata(dist, games) {
  let updated = 0;

  for (const page of [...PUBLIC_PAGES, ...LEGAL_PAGES, LEGAL_INDEX]) {
    for (const file of targetsFor(page)) {
      let html = read(file);
      const url = absoluteUrl(page);

      html = html.replace(/<title[^>]*>[\s\S]*?<\/title>/i, `<title>${escapeHtmlText(page.title)}</title>`);
      html = setMeta(html, 'name', 'description', page.description);
      html = setMeta(html, 'name', 'robots', ROBOTS_INDEX);
      // Main Site advertising preferences are stored for future use only.
      // Leave the separately managed Legal Center's build behavior unchanged.
      const withAds = url.startsWith(`${LEGAL_ORIGIN}/`) && !NO_ADS_PATHS.includes(page.path);
      if (withAds) html = setMeta(html, 'name', 'google-adsense-account', 'ca-pub-7271783548299942');

      // Google Auto ads: one loader per public page. The loader is injected on
      // the visitor's first interaction (scroll, tap, pointer move, key) rather
      // than during page load: the AdSense chain was the only late main-thread
      // layout work, and Lighthouse's lab model counted it against Speed Index.
      // Individual ad units are
      // not hand-placed — Auto ads decides placement from the page content.
      // Consent Mode defaults to denied for advertising before the ad script
      // runs; js/cookie-consent.js updates it when the visitor chooses.
      if (withAds && !/adsbygoogle\.js/i.test(html)) {
        html = html.replace(
          '</head>',
          `  ${GOOGLE_CONSENT_DEFAULT}
  <script data-ads-loader>(function(){var done=false;function load(){if(done)return;done=true;EV.forEach(function(e){removeEventListener(e,load,OPT)});var s=document.createElement('script');s.async=true;s.crossOrigin='anonymous';s.src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-7271783548299942';document.head.appendChild(s)}var EV=['scroll','pointerdown','pointermove','keydown','touchstart','wheel'],OPT={passive:true};EV.forEach(function(e){addEventListener(e,load,OPT)})})();</script>
</head>`
        );
      }
      html = setCanonical(html, url);
      html = setMeta(html, 'property', 'og:type', 'website');
      html = setMeta(html, 'property', 'og:site_name', SITE_NAME);
      html = setMeta(html, 'property', 'og:title', page.title);
      html = setMeta(html, 'property', 'og:description', page.description);
      html = setMeta(html, 'property', 'og:url', url);
      html = setMeta(html, 'property', 'og:image', OG_IMAGE);
      html = setMeta(html, 'property', 'og:image:width', String(OG_IMAGE_WIDTH));
      html = setMeta(html, 'property', 'og:image:height', String(OG_IMAGE_HEIGHT));
      html = setMeta(html, 'name', 'twitter:card', 'summary_large_image');
      html = setMeta(html, 'name', 'twitter:title', page.title);
      html = setMeta(html, 'name', 'twitter:description', page.description);
      html = setMeta(html, 'name', 'twitter:image', OG_IMAGE);

      if (!/<html[^>]*\blang=/i.test(html)) {
        html = html.replace(/<html\b/i, '<html lang="en"');
      }

      const nodes = [organizationNode(), websiteNode()];
      if (page.path === '/games') {
        const items = games.slice(0, 50).map((game, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          url: game.canonicalUrl,
          name: game.title,
        }));
        nodes.push({
          '@type': 'CollectionPage',
          '@id': `${url}#webpage`,
          url,
          name: page.title,
          description: page.description,
          isPartOf: { '@id': `${ORIGIN}/#website` },
          inLanguage: 'en',
          mainEntity: { '@type': 'ItemList', numberOfItems: games.length, itemListElement: items },
        });
      } else {
        nodes.push(webPageNode(page));
      }
      nodes.push(breadcrumbNode(pageTrail(page)));

      html = setStructuredData(html, nodes);
      write(file, html);
      updated += 1;
    }
  }

  log(`head metadata + JSON-LD on ${updated} public page(s)`);
}

/** Adds noindex to internal, duplicate and utility pages. */
function applyNoindex(dist) {
  // Map a dist file back to the public URL it is served at. The mirrored
  // sources under sites/... are public pages, not internal ones.
  const publicByFile = new Map();
  try {
    for (const raw of read(path.join(dist, '_redirects')).split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const [from, to, status] = line.split(/\s+/);
      if (!from?.startsWith('/') || !to?.startsWith('/') || status !== '200') continue;
      const key = to.replace(/^\//, '');
      if (!publicByFile.has(key)) publicByFile.set(key, from);
    }
  } catch {
    /* no redirects file — fall back to path-based rules */
  }

  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'assets' || entry.name === 'css' || entry.name === 'js' || entry.name === 'components') continue;
        walk(full);
      } else if (entry.name.endsWith('.html')) {
        files.push(full);
      }
    }
  };
  walk(dist);

  let updated = 0;
  for (const file of files) {
    const rel = path.relative(dist, file).split(path.sep).join('/');
    const publicPath = publicByFile.get(rel);
    const urlPath = publicPath || `/${rel.replace(/\.html$/, '')}`;
    const dirUrl = publicPath || `/${rel.replace(/\/index\.html$/, '')}`;
    const noindex =
      isNoindexPath(urlPath)
      || isNoindexPath(dirUrl)
      || rel.startsWith('sites/admin/')
      || rel.startsWith('sites/admin/pages/')
      || rel.startsWith('sites/main/pages/account/')
      || rel.startsWith('sites/auth/pages/');

    const original = read(file);
    // Pages marked noindex elsewhere (e.g. game pages whose copy is not ready,
    // see renderGamePage) must also lose the ad loader, not only the pages
    // matched by URL rules above.
    const alreadyNoindex = /<meta[^>]+name=["']robots["'][^>]*noindex/i.test(original);
    if (!noindex && !alreadyNoindex) continue;

    let html = original;
    // Pages kept out of search are functional or duplicate screens, never
    // publisher content, so they must not load the ad script either.
    html = html
      .replace(/<script[^>]+adsbygoogle\.js[^>]*><\/script>\s*/gi, '')
      .replace(/<script data-ads-loader>[\s\S]*?<\/script>\s*/gi, '')
      .replace(/<meta[^>]+name=["']google-adsense-account["'][^>]*>\s*/gi, '');
    if (!noindex) {
      // Already noindex from its own generator: only the ad loader needed removing.
      write(file, html);
      updated += 1;
      continue;
    }
    if (/<meta[^>]+name=["']robots["']/i.test(html)) {
      html = html.replace(
        /<meta[^>]+name=["']robots["'][^>]*>/gi,
        `<meta name="robots" content="${ROBOTS_NOINDEX}">`
      );
    } else {
      html = html.replace('</head>', `  <meta name="robots" content="${ROBOTS_NOINDEX}">\n</head>`);
    }
    write(file, html);
    updated += 1;
  }
  log(`noindex on ${updated} internal/duplicate page(s)`);
}

// ---------------------------------------------------------------------------
// Pretty URLs
// ---------------------------------------------------------------------------

function prettyUrlMap() {
  const map = new Map([['/index.html', '/']]);
  for (const page of [...PUBLIC_PAGES, ...LEGAL_PAGES]) {
    if (page.path === '/') continue;
    if (page.origin === 'legal') {
      map.set(`/${page.path.slice(1)}.html`, `${LEGAL_ORIGIN}${page.path}`);
      map.set(`${LEGAL_ORIGIN}${page.path}.html`, `${LEGAL_ORIGIN}${page.path}`);
    } else {
      map.set(`/${page.path.slice(1)}.html`, page.path);
      map.set(`${ORIGIN}${page.path.slice(1)}.html`, `${ORIGIN}${page.path}`);
    }
  }
  return map;
}

function rewritePrettyLinks(dist, games) {
  const map = prettyUrlMap();
  const gameMap = new Map(games.map((game) => [game.id, game.detailPath]));
  const files = [];

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'assets' || entry.name === 'css' || entry.name === 'js' || entry.name === 'components') continue;
        walk(full);
      } else if (entry.name.endsWith('.html')) {
        files.push(full);
      }
    }
  };
  walk(dist);

  let changed = 0;
  for (const file of files) {
    const before = read(file);
    let html = before;

    // /game-detail.html?id=X (and ?id=X&…) -> the static page
    html = html.replace(
      /(?:https:\/\/glitchrealm\.ca)?\/game-detail(?:\.html)?\?id=([A-Za-z0-9]+)[^"'\s<]*/g,
      (match, id) => gameMap.get(id) || match
    );

    html = html.replace(/\b(href)="([^"]+)"/g, (match, attr, url) => {
      const [pathname, suffix] = url.split(/(?=[?#])/);
      const pretty = map.get(pathname);
      return pretty ? `${attr}="${pretty}${suffix || ''}"` : match;
    });

    if (html !== before) {
      write(file, html);
      changed += 1;
    }
  }
  log(`pretty internal links on ${changed} page(s)`);
}

// ---------------------------------------------------------------------------
// llms.txt
// ---------------------------------------------------------------------------

function writeLlmsTxt(dist, games, editorial, community) {
  const lines = [];
  lines.push(`# ${SITE_NAME}`);
  lines.push('');
  lines.push('> GlitchRealm is a free cyberpunk and indie browser gaming platform. Every game runs in the browser — no download or install.');
  lines.push('');
  lines.push('GlitchRealm hosts original in-house titles and community-submitted HTML5 games. Games are played on the site or launched in a new tab, and all of them are free to play.');
  lines.push('');
  lines.push('## Games');
  lines.push('');
  for (const game of games) {
    const text = markdownToText(game.description || game.extendedDescription || '', 180);
    lines.push(`- [${game.title}](${game.canonicalUrl}): ${text || 'Free browser game on GlitchRealm.'}`);
  }
  lines.push('');
  lines.push('## Core pages');
  lines.push('');
  for (const page of PUBLIC_PAGES) {
    lines.push(`- [${page.title.replace(/ [-|].*$/, '')}](${absoluteUrl(page)}): ${page.description}`);
  }
  lines.push('');
  lines.push(...llmsEditorialLines(editorial));
  lines.push('## Support Center', '');
  for (const page of supportSitemapPages()) lines.push(`- [${page.title}](${page.url}): ${page.description}`);
  lines.push('');
  const communityPages = communitySitemapPages(community);
  if (communityPages.length) {
    lines.push('## Community posts', '');
    for (const page of communityPages) lines.push(`- [${page.title}](${page.url}): ${page.description}`);
    lines.push('');
  }
  lines.push('## Legal');
  lines.push('');
  for (const page of LEGAL_PAGES) {
    lines.push(`- [${page.title.replace(/ - GlitchRealm$/, '')}](${absoluteUrl(page)}): ${page.description}`);
  }
  lines.push(`- [Legal Center](${LEGAL_ORIGIN}/): Every GlitchRealm policy in one place.`);
  lines.push('');
  lines.push('## Optional');
  lines.push('');
  lines.push(`- [Sitemap](${ORIGIN}/sitemap.xml): Machine-readable list of every indexable page.`);
  lines.push(`- [Full text reference](${ORIGIN}/llms-full.txt): Complete game descriptions, how-to-play guides and page summaries.`);
  lines.push(`- [Games feed](${ORIGIN}/games): The full catalog with descriptions.`);
  lines.push('');

  write(path.join(dist, 'llms.txt'), lines.join('\n'));

  // Expanded version: full descriptions for games, one line per other page.
  const full = [];
  full.push(`# ${SITE_NAME} — Full Reference`);
  full.push('');
  full.push('The complete text index of GlitchRealm for language models and agents. Every URL below returns the same content to humans and crawlers.');
  full.push('');
  for (const game of games) {
    full.push(`## ${game.title}`);
    full.push('');
    full.push(`URL: ${game.canonicalUrl}`);
    full.push(`Play: ${game.playUrl || 'Not available'}`);
    full.push(`Developer: ${game.developer || 'GlitchRealm'}`);
    full.push(`Tags: ${game.tags.join(', ') || 'None'}`);
    full.push('');
    full.push(markdownToText(game.description || '', 0) || 'No short description.');
    full.push('');
    const extended = markdownToText(game.extendedDescription || '', 0);
    if (extended) full.push(extended);
    full.push('');
    const howTo = markdownToText(game.howToPlay || '', 0);
    if (howTo) {
      full.push('How to play:');
      full.push('');
      full.push(howTo);
      full.push('');
    }
    if (Array.isArray(game.controls) && game.controls.length) {
      full.push('Controls:');
      full.push('');
      for (const control of game.controls) full.push(`- ${control.action}: ${control.keys}`);
      full.push('');
    }
    if (Array.isArray(game.tips) && game.tips.length) {
      full.push('Tips:');
      full.push('');
      for (const tip of game.tips) full.push(`- ${tip}`);
      full.push('');
    }
    if (Array.isArray(game.faq) && game.faq.length) {
      full.push('FAQ:');
      full.push('');
      for (const item of game.faq) {
        full.push(`Q: ${item.q}`);
        full.push(`A: ${item.a}`);
        full.push('');
      }
    }
  }
  for (const page of [...PUBLIC_PAGES, ...LEGAL_PAGES]) {
    full.push(`## ${page.title.replace(/ [-|].*$/, '')}`);
    full.push('');
    full.push(`URL: ${absoluteUrl(page)}`);
    full.push('');
    full.push(page.description);
    full.push('');
  }
  full.push(...llmsFullEditorialLines(editorial));
  for (const page of [...supportSitemapPages(), ...communitySitemapPages(community)]) {
    full.push(`## ${page.title}`, '', `URL: ${page.url}`, '', page.description, '');
  }
  write(path.join(dist, 'llms-full.txt'), full.join('\n'));

  log('wrote llms.txt and llms-full.txt');
}

// ---------------------------------------------------------------------------
// Legal host files
// ---------------------------------------------------------------------------

function writeLegalHostFiles(dist) {
  const robots = [
    '# legal.glitchrealm.ca',
    'User-agent: *',
    'Allow: /',
    '',
    'User-agent: GPTBot',
    'Allow: /',
    '',
    'User-agent: ClaudeBot',
    'Allow: /',
    '',
    'User-agent: PerplexityBot',
    'Allow: /',
    '',
    `Sitemap: ${LEGAL_ORIGIN}/sitemap.xml`,
    '',
  ].join('\n');
  write(path.join(dist, 'legal-robots.txt'), robots);

  const urls = [LEGAL_INDEX, ...LEGAL_PAGES];
  const entries = urls
    .map((page) => `  <url>\n    <loc>${absoluteUrl(page)}</loc>\n    <changefreq>${page.changefreq}</changefreq>\n    <priority>${page.priority}</priority>\n  </url>`)
    .join('\n');
  write(
    path.join(dist, 'legal-sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>\n`
  );

  log('wrote legal host robots.txt and sitemap.xml');
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function bakeContent(dist, root) {
  const games = loadGames(root);
  const editorial = loadEditorial(root, games);

  const unregistered = games.filter((game) => game.slugSource === 'derived');
  if (unregistered.length) {
    log(`warning: ${unregistered.length} game(s) are not in config/game-slugs.json (${unregistered.map((g) => g.slug).join(', ')}). ` +
      'Their URLs come from the title today; run `node scripts/maintenance/update-slug-registry.mjs` and commit the file so a rename cannot move them.');
  }

  bakeHomepage(dist, games, editorial);
  bakeGamesPage(dist, games, editorial);
  generateGamePages(dist, games, editorial);
  writeEditorialPages(dist, editorial);
  const community = loadCommunity(root);
  bakeCommunity(dist, community);
  writeSupportPages(dist);
  bakeGuidesIndex(dist, editorial);
  injectGameSlugRedirects(dist, games);
  writeGameRedirects(dist, games);
  // id -> static page path, used by the dynamic /game-detail?id= page to forward old links.
  write(
    path.join(dist, 'assets', 'game-paths.json'),
    JSON.stringify(Object.fromEntries(games.filter((game) => game.id && game.detailPath).map((game) => [game.id, game.detailPath])))
  );

  applyHeadMetadata(dist, games);
  applyNoindex(dist);
  rewritePrettyLinks(dist, games);
  writeLlmsTxt(dist, games, editorial, community);
  writeLegalHostFiles(dist);
  write(path.join(dist, 'sitemap.xml'), buildSitemapXml(root));
  log('wrote sitemap.xml');

  return games;
}

/**
 * Second pretty-link pass, run by build.mjs after the header and footer
 * partials are inlined (they are added to every page after bakeContent).
 */
export function finalizePrettyLinks(dist, root) {
  rewritePrettyLinks(dist, loadGames(root));
}
