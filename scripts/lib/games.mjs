/**
 * GlitchRealm — build-time game content.
 *
 * Reads the Firestore snapshots in `assets/game-data/` plus the curated
 * in-house titles, then renders real HTML: catalog cards, the homepage
 * "newest game" card and a full static detail page per game.
 *
 * The browser no longer has to fetch Firestore before it can show a game.
 */

import fs from 'node:fs';
import path from 'node:path';

import { GAME_CONTENT, computeContentReady } from './game-content.mjs';
import {
  escapeHtml,
  escapeAttr,
  markdownToText,
  publicCreatorName,
  buildNewestGameCard,
  buildGameCard,
  FEATURED_GAME_IDS,
} from './game-cards.mjs';
import {
  isPublished,
  normaliseAgeRating,
  normaliseArtworkUrl,
  normaliseFeatured,
  normaliseTags,
  PLACEHOLDER_ARTWORK,
} from './game-catalog.mjs';

// Card markup and text helpers live in game-cards.mjs (no Node built-ins) so
// the live-catalog edge function renders byte-identical cards.
export { escapeAttr, markdownToText, publicCreatorName, buildNewestGameCard, buildGameCard };

/** In-house games that are authored directly in games.html. */
export const FEATURED_GAMES = [
  {
    id: 'coderunner',
    title: 'CodeRunner',
    description:
      'Navigate through digital mazes while solving programming challenges. Race against time in this cyberpunk coding adventure.',
    extendedDescription:
      '**CodeRunner** is a free cyberpunk puzzle game from NanoShade Studios. Guide your runner through neon digital mazes while solving programming challenges against the clock.\n\nLike every game on GlitchRealm it runs in your browser, so there is nothing to download or install.',
    howToPlay:
      '### Controls\n\n- Move with the **arrow keys** or **WASD**.\n- Read each room\'s programming puzzle and plan your route before you move.\n- Beat the timer to clear the maze.\n\nCodeRunner runs in the GlitchRealm Player on this page.',
    tags: ['Puzzle', 'Coding', 'Adventure'],
    developer: 'NanoShade Studios',
    playUrl: 'https://coderunner.game.glitchrealm.ca/',
    cover: '/assets/game%20logos/coderunner%20logo.webp',
    badge: null,
    status: 'published',
  },
  {
    id: 'bytesurge',
    title: 'ByteSurge',
    description:
      'Ride the digital waves in this high-speed cyberpunk racing adventure. Master the art of data surfing through neon-lit networks.',
    extendedDescription:
      '**ByteSurge** is a high-speed cyberpunk racer from NanoShade Studios. Surf data streams through neon-lit networks, dodge corrupted traffic and chase the fastest line through the grid.\n\nRuns are short by design. Each attempt is a single stretch of network: learn where the traffic patterns bunch up, find the line that keeps your speed high, and restart immediately when a crash ends the run. The score is speed and distance, so a clean line beats a cautious one.\n\nThe visual language is borrowed from terminal interfaces and neon signage — hard edges, bright traces on dark backgrounds and a constant sense of motion. It is a free browser game: no download, no install and no account required to play.',
    howToPlay:
      '### Controls\n\n- Steer with the **arrow keys** or **A/D**.\n- Keep your speed up through the data streams and avoid corrupted traffic.\n- Restart instantly after a crash and chase a faster run.\n\nByteSurge runs in the GlitchRealm Player on this page.',
    tags: ['Racing', 'Speed', 'Cyberpunk'],
    developer: 'NanoShade Studios',
    playUrl: 'https://bytesurgeloop.netlify.app/',
    cover: '/assets/game%20logos/ByteSurge.webp',
    badge: 'new',
    status: 'published',
  },
  {
    id: 'neurocore',
    title: 'NeuroCore: Byte Wars',
    description:
      'Engage in neural combat using advanced algorithms. Battle through digital networks in this strategic warfare game.',
    extendedDescription:
      '**NeuroCore: Byte Wars** is a strategy game from InfinityByte Studios. Command neural combat programs, out-think rival algorithms and fight for control of the network.\n\nThe match is decided by position, not by the size of your army. Each round you commit programs to nodes while the enemy does the same, and the network state shifts as nodes change hands. Watching how the opposition spends its units is more useful than spending yours quickly.\n\nIt is built for short sessions: a few rounds, a clear result, and a reason to try a different opening next time. The interface keeps the board readable so the decision stays in the open rather than in hidden statistics.\n\nIt runs directly in your browser as part of the GlitchRealm library, with no download and no install.',
    howToPlay:
      '### Controls\n\n- Build and deploy your programs using the in-game command panel.\n- Watch enemy movement and commit your units to the right node.\n- Adapt your strategy each round as the network changes.\n\nNeuroCore: Byte Wars runs in the GlitchRealm Player on this page.',
    tags: ['Strategy', 'Combat', 'Sci-Fi'],
    developer: 'InfinityByte Studios',
    playUrl: 'https://bytewars.game.glitchrealm.ca/',
    cover: '/assets/game%20logos/neurocore%20byte%20wars%20logo.webp',
    badge: null,
    status: 'published',
  },
];

// The edge function tells in-house cards from community cards by these ids.
for (const game of FEATURED_GAMES) {
  if (!FEATURED_GAME_IDS.has(game.id)) {
    throw new Error(`[games] add "${game.id}" to FEATURED_GAME_IDS in scripts/lib/game-cards.mjs`);
  }
}

const GAME_DATA_DIR = path.join('assets', 'game-data');

const SLUG_REGISTRY = path.join('config', 'game-slugs.json');
const EXCLUDE_FLAGS = ['deleted', 'isDeleted', 'private', 'isPrivate', 'hidden', 'unpublished'];
const COVER_MANIFEST = path.join('assets', 'cover-thumbs', 'manifest.json');

/** Forced redirects for one game: old id links, legacy path and retired slugs. */
export function gameRedirectLines(game) {
  const lines = [
    `/game-detail.html  id=${game.id}   ${game.detailPath}   301!`,
    `/game-detail       id=${game.id}   ${game.detailPath}   301!`,
    `${game.legacyPath}   ${game.detailPath}   301!`,
  ];
  for (const alias of game.aliases || []) {
    lines.push(`/game/${alias}/   ${game.detailPath}   301!`);
    lines.push(`/games/${alias}/   ${game.detailPath}   301!`);
  }
  return lines;
}

export function slugify(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '') || 'game';
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Loads every published game, gives it a stable slug and returns the list in
 * catalog order (in-house titles first, then community submissions newest
 * first, matching games.html).
 */
export function loadGames(root) {
  const manifest = readJson(path.join(root, COVER_MANIFEST), {});
  const dataDir = path.join(root, GAME_DATA_DIR);
  const community = [];

  let files = [];
  try {
    files = fs.readdirSync(dataDir).filter((file) => file.endsWith('.json'));
  } catch {
    files = [];
  }

  for (const file of files) {
    const data = readJson(path.join(dataDir, file), null);
    if (!data || !data.title) continue;
    // Only the exact "published" status is public. A missing or unknown status is hidden.
    if (!isPublished(data.status)) continue;
    // Second line of defence behind the snapshot generator.
    if (EXCLUDE_FLAGS.some((flag) => data[flag] === true)) continue;
    if (data.visibility && !/^public$/i.test(data.visibility)) continue;

    const cover = data.coverImageUrl || '';
    // thumbnailUrl (when valid) is the card image; otherwise the cover thumbnail, then the placeholder.
    const thumbnailUrl = normaliseArtworkUrl(data.thumbnailUrl);
    const thumb = !thumbnailUrl && cover ? manifest[cover] : null;
    community.push({
      ...data,
      id: data.id || file.replace(/\.json$/, ''),
      tags: normaliseTags(data.tags),
      ageRating: normaliseAgeRating(data.ageRating),
      featured: normaliseFeatured(data.featured),
      thumbnailUrl,
      bannerUrl: normaliseArtworkUrl(data.bannerUrl),
      developer: publicCreatorName(data.ownerUsername),
      cover: thumbnailUrl || (thumb && (thumb.w960 || thumb.w480)) || cover || PLACEHOLDER_ARTWORK,
      coverSrcset: thumb && thumb.w480 && thumb.w960
        ? `${thumb.w480} 480w, ${thumb.w960} 960w`
        : '',
      screenshots: Array.isArray(data.screenshots) ? data.screenshots : [],
      source: 'community',
    });
  }

  community.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  const games = [
    ...FEATURED_GAMES.map((game) => ({ ...game, screenshots: [], source: 'featured' })),
    ...community,
  ];

  // Slugs. An id that is in config/game-slugs.json keeps the slug it was first
  // published under, so renaming a game can never silently move an indexed URL.
  // Everything else gets a deterministic slug from its title; collisions get
  // -2, -3, … in catalog order and never take a slug that is registered to
  // another game (current or retired).
  const registry = readJson(path.join(root, SLUG_REGISTRY), {});
  const reserved = new Set();
  for (const entry of Object.values(registry)) {
    if (entry && entry.slug) reserved.add(entry.slug);
    for (const alias of (entry && entry.aliases) || []) reserved.add(alias);
  }
  const used = new Set();
  for (const game of games) {
    const fixed = registry[game.id] && registry[game.id].slug;
    if (!fixed) continue;
    if (used.has(fixed)) throw new Error(`[games] config/game-slugs.json assigns "${fixed}" to more than one live game`);
    used.add(fixed);
    game.slug = fixed;
    game.slugSource = 'registry';
  }
  for (const game of games) {
    if (game.slug) continue;
    const base = slugify(game.title);
    let slug = base;
    let suffix = 2;
    while (used.has(slug) || reserved.has(slug)) slug = `${base}-${suffix++}`.slice(0, 70);
    used.add(slug);
    game.slug = slug;
    game.slugSource = 'derived';
  }
  for (const game of games) {
    const slug = game.slug;
    game.aliases = (((registry[game.id] || {}).aliases) || []).filter((alias) => alias !== slug && !used.has(alias));
    game.detailPath = `/game/${slug}/`;
    game.canonicalUrl = `https://glitchrealm.ca/game/${slug}/`;
    game.legacyPath = `/games/${slug}/`;

    // Content that lives outside Firestore. Existing copy always wins; the
    // override file only fills fields the snapshot left empty and adds the
    // structural sections (controls / tips / FAQ) around the game's own text.
    const override = GAME_CONTENT[slug] || GAME_CONTENT[game.id] || {};
    if (!String(game.extendedDescription || '').trim()) {
      game.extendedDescription = override.extendedDescription || '';
    }
    if (!String(game.howToPlay || '').trim()) {
      game.howToPlay = override.howToPlay || '';
    }
    game.controls = Array.isArray(game.controls) ? game.controls : (override.controls || []);
    game.tips = Array.isArray(game.tips) ? game.tips : (override.tips || []);
    game.faq = Array.isArray(game.faq) ? game.faq : (override.faq || []);
    game.contentReady = computeContentReady(game);
  }

  return games;
}

// ---------------------------------------------------------------------------
// Markdown (a small, safe subset: headings, bold, italics, lists, links, code)
// ---------------------------------------------------------------------------

function renderInline(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" rel="noopener">$1</a>');
  return out;
}

/** Renders the Markdown used in game descriptions. Headings are demoted so a
 *  game page keeps exactly one <h1> (its title) and section <h2>s. */
export function renderMarkdown(markdown, { breaks = false } = {}) {
  if (!markdown) return '';
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let list = null;
  let paragraph = [];

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(renderInline).join(breaks ? '<br>' : ' ')}</p>`);
      paragraph = [];
    }
  };
  const closeList = () => {
    if (list) {
      out.push(`</${list}>`);
      list = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushParagraph();
      closeList();
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushParagraph();
      closeList();
      const source = heading[1].length;
      const level = source <= 2 ? 3 : Math.min(6, source + 1);
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      continue;
    }

    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      flushParagraph();
      if (list !== 'ul') {
        closeList();
        out.push('<ul>');
        list = 'ul';
      }
      out.push(`<li>${renderInline(bullet[1])}</li>`);
      continue;
    }

    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ordered) {
      flushParagraph();
      if (list !== 'ol') {
        closeList();
        out.push('<ol>');
        list = 'ol';
      }
      out.push(`<li>${renderInline(ordered[1])}</li>`);
      continue;
    }

    closeList();
    paragraph.push(line.trim());
  }

  flushParagraph();
  closeList();
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Catalog cards
// ---------------------------------------------------------------------------

/** VideoGame + BreadcrumbList structured data for a static game page. */
export function gameJsonLd(game, allGames) {
  const related = allGames
    .filter((other) => other.slug !== game.slug)
    .slice(0, 6)
    .map((other) => ({ '@type': 'VideoGame', name: other.title, url: other.canonicalUrl }));

  const shots = (game.screenshots || []).map(usableScreenshot).filter(Boolean).slice(0, 6);

  return [
    {
      '@context': 'https://schema.org',
      '@type': 'VideoGame',
      '@id': `${game.canonicalUrl}#videogame`,
      name: game.title,
      description: markdownToText(game.description || game.extendedDescription || '', 300),
      url: game.canonicalUrl,
      image: game.cover && game.cover.startsWith('http')
        ? game.cover
        : `https://glitchrealm.ca${game.cover || '/assets/icons/anonymous.png'}`,
      ...(shots.length ? { screenshot: shots } : {}),
      genre: game.tags,
      gamePlatform: 'Web Browser',
      operatingSystem: 'Any',
      applicationCategory: 'Game',
      playMode: 'SinglePlayer',
      inLanguage: 'en',
      isAccessibleForFree: true,
      publisher: {
        '@type': 'Organization',
        name: game.developer || 'GlitchRealm',
      },
      ...(game.playUrl ? { sameAs: game.playUrl } : {}),
      ...(related.length ? { isRelatedTo: related } : {}),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://glitchrealm.ca/' },
        { '@type': 'ListItem', position: 2, name: 'Games', item: 'https://glitchrealm.ca/games' },
        { '@type': 'ListItem', position: 3, name: game.title, item: game.canonicalUrl },
      ],
    },
  ];
}

/** FAQPage structured data for the visible FAQ section on a game page. */
export function gameFaqJsonLd(game) {
  if (!Array.isArray(game.faq) || game.faq.length < 3) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    '@id': `${game.canonicalUrl}#faq`,
    mainEntity: game.faq.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  };
}

/** Turns stored screenshot URLs into ones an <img> can actually load. */
export function usableScreenshot(url) {
  if (!url) return null;
  let clean = String(url).trim();
  const githubBlob = clean.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i);
  if (githubBlob) {
    clean = `https://raw.githubusercontent.com/${githubBlob[1]}/${githubBlob[2]}/${githubBlob[3]}`;
  }
  return /\.(png|jpe?g|webp|gif|avif)(\?|#|$)/i.test(clean) ? clean : null;
}
