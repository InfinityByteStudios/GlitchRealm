/**
 * GlitchRealm — editorial page rendering.
 *
 * Pure functions that turn loaded editorial entries (see `editorial.mjs`) into
 * static HTML. Pages reuse the existing guide layout (`games-hero`,
 * `policy-container`, `guide-card`) and add only what editorial needs in
 * `css/editorial.css`. Everything a reader or crawler needs is in the HTML —
 * `js/editorial.js` only adds filtering on top.
 */

import {
  ORIGIN,
  SITE_NAME,
  OG_IMAGE,
  OG_IMAGE_WIDTH,
  OG_IMAGE_HEIGHT,
  EDITORIAL_ADS_ENABLED,
  ADSENSE_CLIENT,
  organizationNode,
  websiteNode,
  breadcrumbNode,
} from './site.mjs';
import { escapeHtml } from './editorial.mjs';

const esc = escapeHtml;

const TYPE_LABEL = { guide: 'Guide', article: 'Article', review: 'Review', collection: 'Collection', page: 'Policy' };

export function absoluteImage(src) {
  if (!src) return OG_IMAGE;
  return /^https?:\/\//i.test(src) ? src : `${ORIGIN}${src}`;
}

export function formatDate(iso) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-CA', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

// ---------------------------------------------------------------------------
// Document shell
// ---------------------------------------------------------------------------

function adsHead() {
  // Disabled until AdSense placements are approved (see EDITORIAL_ADS_ENABLED).
  if (!EDITORIAL_ADS_ENABLED) return '';
  return `
  <meta name="google-adsense-account" content="${ADSENSE_CLIENT}">
  <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('consent','default',{'ad_storage':'denied','ad_user_data':'denied','ad_personalization':'denied','analytics_storage':'granted'});</script>
  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}" crossorigin="anonymous"></script>`;
}

export function documentShell({ title, description, url, image, ogType = 'website', noindex = false, nodes = [], body, articleMeta = '', styles = [], scripts = [] }) {
  const robots = noindex
    ? 'noindex, follow'
    : 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
  const graph = JSON.stringify({ '@context': 'https://schema.org', '@graph': [organizationNode(), websiteNode(), ...nodes] });
  const ogImage = absoluteImage(image);
  const imageDims = ogImage === OG_IMAGE
    ? `\n  <meta property="og:image:width" content="${OG_IMAGE_WIDTH}">\n  <meta property="og:image:height" content="${OG_IMAGE_HEIGHT}">`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  <meta name="robots" content="${robots}">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="${ogType}">
  <meta property="og:site_name" content="${SITE_NAME}">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(description)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${esc(ogImage)}">${imageDims}
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${esc(title)}">
  <meta name="twitter:description" content="${esc(description)}">
  <meta name="twitter:image" content="${esc(ogImage)}">${articleMeta}
  <script type="application/ld+json">${graph.replace(/</g, '\\u003c')}</script>${adsHead()}
  <link rel="stylesheet" href="/css/styles.css">
  <link rel="stylesheet" href="/css/guides.css">
  <link rel="stylesheet" href="/css/editorial.css">${styles.map((href) => `\n  <link rel="stylesheet" href="${href}">`).join('')}
  <link rel="icon" href="/favicon.ico" sizes="any">
  <link rel="icon" type="image/svg+xml" href="/assets/Favicon and Icons/favicon.svg">
</head>
<body>
  <div class="background-animation" aria-hidden="true"></div>

  <div id="header-placeholder"></div>

${body}

  <div id="footer-placeholder"></div>

  <script type="module" src="/js/script.js"></script>
  <script src="/js/editorial.js" defer></script>${scripts.map((src) => `\n  <script src="${src}" defer></script>`).join('')}
</body>
</html>
`;
}

function breadcrumbNav(trail) {
  const items = trail
    .map((item, index) =>
      index === trail.length - 1
        ? `<li aria-current="page">${esc(item.name)}</li>`
        : `<li><a href="${esc(item.href)}">${esc(item.name)}</a></li>`
    )
    .join('');
  return `<nav class="editorial-breadcrumb" aria-label="Breadcrumb"><ol>${items}</ol></nav>`;
}

function trailNodes(trail) {
  return breadcrumbNode(trail.map((item) => ({ name: item.name, url: `${ORIGIN}${item.href}` })));
}

function hero({ trail, title, subtitle, meta = '' }) {
  return `<section class="games-hero editorial-hero">
      <div class="container">
        ${breadcrumbNav(trail)}
        <h1 class="page-title">${esc(title)}</h1>
        <p class="page-subtitle">${esc(subtitle)}</p>
        ${meta}
      </div>
    </section>`;
}

// ---------------------------------------------------------------------------
// Shared components
// ---------------------------------------------------------------------------

export function entryCard(entry) {
  const meta = entry.type === 'page' ? '' : `<span class="guide-card__meta">${esc(formatDate(entry.updated))} · ${entry.readingMinutes} min read</span>`;
  return `<a class="guide-card editorial-card" href="${esc(entry.path)}" data-editorial-item data-category="${esc(entry.category)}" data-type="${entry.type}" data-search="${esc(`${entry.title} ${entry.description} ${entry.tags.join(' ')} ${entry.category}`.toLowerCase())}">
          <span class="guide-card__kicker">${esc(TYPE_LABEL[entry.type])} · ${esc(entry.category)}</span>
          <span class="guide-card__title">${esc(entry.title)}</span>
          <span class="guide-card__text">${esc(entry.description)}</span>
          ${meta}
        </a>`;
}

function cardGrid(entries) {
  return `<div class="guide-grid">\n        ${entries.map(entryCard).join('\n        ')}\n      </div>`;
}

export function gameCard(game, note = '') {
  const cover = esc(game.cover || '/assets/icons/anonymous.png');
  const tags = (game.tags || []).slice(0, 3).map((tag) => `<span class="tag">${esc(tag)}</span>`).join('');
  return `<article class="editorial-game">
          <a class="editorial-game__image" href="${esc(game.detailPath)}" tabindex="-1" aria-hidden="true"><img src="${cover}" alt="" loading="lazy" decoding="async" width="320" height="180"></a>
          <div class="editorial-game__body">
            <h3 class="editorial-game__title"><a href="${esc(game.detailPath)}">${esc(game.title)}</a></h3>
            <p class="editorial-game__dev">By ${esc(game.developer || 'Community Creator')}</p>
            ${note ? `<p class="editorial-game__note">${esc(note)}</p>` : ''}
            <div class="card-tags">${tags}</div>
            <a class="editorial-game__link" href="${esc(game.detailPath)}">Game details &rarr;</a>
          </div>
        </article>`;
}

function gameGrid(games, notes = []) {
  return `<div class="editorial-game-grid">\n        ${games.map((game, index) => gameCard(game, notes[index])).join('\n        ')}\n      </div>`;
}

function authorBox(author) {
  return `<aside class="editorial-author" aria-label="About the author">
        <h2>${esc(author.name)}</h2>
        <p>${esc(author.description)}</p>
        <p><a href="${esc(author.path)}">About the GlitchRealm editorial team</a> · <a href="/editorial/guidelines">Editorial guidelines</a> · <a href="/editorial/corrections">Request a correction</a></p>
      </aside>`;
}

function tocBlock(entry) {
  if (entry.toc.length < 3) return '';
  return `<nav class="editorial-toc" aria-label="On this page"><h2>On this page</h2><ol>${entry.toc
    .map((item) => `<li><a href="#${item.id}">${esc(item.text)}</a></li>`)
    .join('')}</ol></nav>`;
}

function metaLine(entry) {
  const updated = entry.updated !== entry.published
    ? ` · Updated <time datetime="${entry.updated}">${esc(formatDate(entry.updated))}</time>`
    : '';
  return `<p class="editorial-meta">By <a href="${esc(entry.author.path)}">${esc(entry.author.name)}</a> · Published <time datetime="${entry.published}">${esc(formatDate(entry.published))}</time>${updated} · ${entry.readingMinutes} min read</p>`;
}

function reviewFacts(entry) {
  const { basis, strengths, weaknesses, audience } = entry.reviewMeta;
  return `<section class="policy-section editorial-review">
        <h2>How this review was done</h2>
        <p>${esc(basis)} See the <a href="/editorial/review-methodology">review methodology</a> for how GlitchRealm evaluates games.</p>
        <div class="editorial-pros-cons">
          <div><h3>Strengths</h3><ul>${strengths.map((item) => `<li>${esc(item)}</li>`).join('')}</ul></div>
          <div><h3>Weaknesses</h3><ul>${weaknesses.map((item) => `<li>${esc(item)}</li>`).join('')}</ul></div>
        </div>
        ${audience ? `<p><strong>Who it suits:</strong> ${esc(audience)}</p>` : ''}
      </section>`;
}

function relatedBlocks(entry) {
  const parts = [];
  if (entry.type !== 'collection' && entry.relatedGames.length) {
    parts.push(`<section class="policy-section">
        <h2>Related games</h2>
        ${gameGrid(entry.relatedGames.slice(0, 4))}
      </section>`);
  }
  if (entry.relatedArticles.length) {
    parts.push(`<section class="policy-section">
        <h2>Keep reading</h2>
        ${cardGrid(entry.relatedArticles)}
      </section>`);
  }
  return parts.join('\n      ');
}

// ---------------------------------------------------------------------------
// Entry pages
// ---------------------------------------------------------------------------

function sectionTrail(entry) {
  const base = [{ name: 'Home', href: '/' }];
  if (entry.type === 'guide') return [...base, { name: 'Guides', href: '/guides' }, { name: entry.title, href: entry.path }];
  if (entry.type === 'collection') {
    return [...base, { name: 'Editorial', href: '/editorial' }, { name: 'Collections', href: '/editorial/collections' }, { name: entry.title, href: entry.path }];
  }
  return [...base, { name: 'Editorial', href: '/editorial' }, { name: entry.title, href: entry.path }];
}

export function renderEntryPage(entry, { collectionsIndexed = false } = {}) {
  let trail = sectionTrail(entry);
  if (entry.type === 'collection' && !collectionsIndexed) trail = trail.filter((item) => item.href !== '/editorial/collections');
  const image = entry.image || (entry.game && entry.game.cover) || '';
  const imageSrc = absoluteImage(image);

  const nodes = [trailNodes(trail)];
  if (entry.type === 'collection') {
    nodes.push({
      '@type': 'CollectionPage',
      '@id': `${entry.url}#webpage`,
      url: entry.url,
      name: entry.title,
      description: entry.description,
      inLanguage: 'en',
      isPartOf: { '@id': `${ORIGIN}/#website` },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: entry.items.length,
        itemListElement: entry.items.map((item, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          url: item.game.canonicalUrl,
          name: item.game.title,
        })),
      },
    });
  } else {
    nodes.push({
      '@type': 'Article',
      '@id': `${entry.url}#article`,
      headline: entry.title,
      description: entry.description,
      image: [imageSrc],
      datePublished: entry.published,
      dateModified: entry.updated,
      inLanguage: 'en',
      articleSection: entry.category,
      keywords: entry.tags.join(', '),
      wordCount: entry.words,
      mainEntityOfPage: { '@type': 'WebPage', '@id': entry.url },
      author: { '@type': 'Organization', name: entry.author.name, url: entry.author.url },
      publisher: { '@id': `${ORIGIN}/#organization` },
      ...(entry.game ? { about: { '@type': 'VideoGame', name: entry.game.title, url: entry.game.canonicalUrl } } : {}),
    });
  }

  const articleMeta = entry.type === 'collection'
    ? ''
    : `\n  <meta property="article:published_time" content="${entry.published}">\n  <meta property="article:modified_time" content="${entry.updated}">\n  <meta property="article:section" content="${esc(entry.category)}">${entry.tags
        .map((tag) => `\n  <meta property="article:tag" content="${esc(tag)}">`)
        .join('')}`;

  const figure = image
    ? `<figure class="editorial-figure"><img src="${esc(image.startsWith('http') || image.startsWith('/') ? image : `/${image}`)}" alt="${esc(entry.game ? `${entry.game.title} cover art` : entry.title)}" width="960" height="540" decoding="async" fetchpriority="high"></figure>`
    : '';

  const collectionBody = entry.type === 'collection'
    ? `<section class="policy-section">
        <h2>The games</h2>
        <ol class="editorial-collection">
        ${entry.items
          .map((item) => `<li>${gameCard(item.game, item.note)}</li>`)
          .join('\n        ')}
        </ol>
      </section>`
    : '';

  const tagList = entry.tags.length
    ? `<p class="editorial-tags" aria-label="Tags">${entry.tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join(' ')}</p>`
    : '';

  const body = `<main class="main" id="main-content">
    ${hero({ trail, title: entry.title, subtitle: entry.description, meta: entry.type === 'collection' ? `<p class="editorial-meta">Curated by <a href="${esc(entry.author.path)}">${esc(entry.author.name)}</a> · Updated <time datetime="${entry.updated}">${esc(formatDate(entry.updated))}</time></p>` : metaLine(entry) })}

    <div class="policy-container editorial-article">
      ${figure}
      ${entry.type === 'review' ? reviewFacts(entry) : ''}
      ${tocBlock(entry)}
      <div class="policy-section editorial-body">
${entry.html}
      </div>
      ${collectionBody}
      ${tagList}
      ${relatedBlocks(entry)}
      ${authorBox(entry.author)}
      <p class="editorial-disclosure">GlitchRealm editorial content is written independently of advertising. <a href="/editorial/advertising">Read our advertising disclosure</a>.</p>
    </div>
  </main>`;

  return documentShell({
    title: `${entry.title} | GlitchRealm`,
    description: entry.description,
    url: entry.url,
    image,
    ogType: entry.type === 'collection' ? 'website' : 'article',
    noindex: !entry.index,
    nodes,
    body,
    articleMeta,
  });
}

export function renderAuthorPage(author, editorial) {
  const trail = [{ name: 'Home', href: '/' }, { name: 'Editorial', href: '/editorial' }, { name: author.name, href: author.path }];
  const works = [...editorial.guides, ...editorial.articles, ...editorial.reviews].filter((entry) => entry.author.slug === author.slug);
  const body = `<main class="main" id="main-content">
    ${hero({ trail, title: author.name, subtitle: author.description })}
    <div class="policy-container editorial-article">
      <div class="policy-section editorial-body">
${author.html}
      </div>
      <section class="policy-section">
        <h2>Published by this team</h2>
        ${works.length ? cardGrid(works) : '<p>No articles have been published yet.</p>'}
      </section>
      <p class="editorial-disclosure"><a href="/editorial/guidelines">Editorial guidelines</a> · <a href="/editorial/corrections">Corrections</a> · <a href="/editorial/advertising">Advertising disclosure</a></p>
    </div>
  </main>`;
  return documentShell({
    title: `${author.name} | GlitchRealm`,
    description: author.description,
    url: author.url,
    noindex: !author.index,
    nodes: [
      trailNodes(trail),
      {
        '@type': 'ProfilePage',
        '@id': `${author.url}#webpage`,
        url: author.url,
        name: author.title,
        mainEntity: { '@type': 'Organization', name: author.name, url: author.url, parentOrganization: { '@id': `${ORIGIN}/#organization` } },
      },
    ],
    body,
  });
}

// ---------------------------------------------------------------------------
// Hub and collections index
// ---------------------------------------------------------------------------

function sectionBlock(id, heading, intro, content) {
  return `<section class="policy-section editorial-section" id="${id}">
        <h2>${esc(heading)}</h2>
        ${intro ? `<p>${intro}</p>` : ''}
        ${content}
      </section>`;
}

export function renderHub(editorial) {
  const trail = [{ name: 'Home', href: '/' }, { name: 'Editorial', href: '/editorial' }];
  const featured = editorial.all.filter((entry) => entry.featured && entry.index && entry.type !== 'page');
  const articleLike = [...editorial.guides, ...editorial.articles, ...editorial.reviews].sort((a, b) => b.published.localeCompare(a.published));
  const lead = (featured.length ? featured : articleLike).slice(0, 3);
  const categories = [...new Set(articleLike.map((entry) => entry.category))].sort();

  const filter = `<div class="editorial-filter" data-editorial-filter hidden>
        <label class="editorial-filter__search" for="editorial-search"><span class="sr-only">Search editorial content</span>
          <input id="editorial-search" type="search" placeholder="Search guides, articles and collections" autocomplete="off"></label>
        <div class="editorial-chips" role="group" aria-label="Filter by category">
          <button type="button" class="editorial-chip is-active" data-category="" aria-pressed="true">All</button>
          ${categories.map((category) => `<button type="button" class="editorial-chip" data-category="${esc(category)}" aria-pressed="false">${esc(category)}</button>`).join('\n          ')}
        </div>
        <p class="editorial-filter__empty" data-editorial-empty hidden>Nothing matches that search. Clear the filter to see everything.</p>
      </div>`;

  const sections = [
    sectionBlock('featured', featured.length ? 'Featured' : 'Start here', 'Where most readers begin.', cardGrid(lead)),
    editorial.guides.length ? sectionBlock('guides', 'Game guides', 'Practical walkthroughs for specific games, written from each game\'s own published controls and rules. The <a href="/guides">full guides library</a> also covers setup, performance and publishing.', cardGrid(editorial.guides)) : '',
    editorial.articles.length ? sectionBlock('articles', 'Articles', 'Longer reads on browser gaming technology, design, accessibility and privacy.', cardGrid(editorial.articles)) : '',
    editorial.reviews.length ? sectionBlock('reviews', 'Reviews', 'Reviews state how each game was evaluated. See the <a href="/editorial/review-methodology">review methodology</a>.', cardGrid(editorial.reviews)) : '',
    editorial.collections.length ? sectionBlock('collections', 'Curated collections', 'Hand-picked groups of games, each with a reason for being there.', cardGrid(editorial.collections)) : '',
  ].filter(Boolean).join('\n      ');

  const policyLinks = editorial.pages.map((page) => `<li><a href="${esc(page.path)}">${esc(page.title)}</a> — ${esc(page.description)}</li>`).join('');

  const body = `<main class="main" id="main-content">
    ${hero({ trail, title: 'GlitchRealm Editorial', subtitle: 'Guides, articles and curated collections about browser games, written by the GlitchRealm team' })}
    <div class="policy-container editorial-hub">
      <div class="policy-section">
        <p>GlitchRealm Editorial explains how to get more out of free browser games: how specific games work, how the technology behind them behaves, and which games suit a short break, a keyboard or a touch screen. Everything here is written about games that are on the platform, and nothing is paid for. <a href="/editorial/guidelines">Read how we work</a>.</p>
      </div>
      ${filter}
      ${sections}
      <section class="policy-section editorial-section" id="categories">
        <h2>Categories</h2>
        <p class="editorial-chip-list">${categories.map((category) => `<a class="editorial-chip" href="#featured" data-jump-category="${esc(category)}">${esc(category)} <span class="editorial-chip__count">${articleLike.filter((entry) => entry.category === category).length}</span></a>`).join(' ')}</p>
      </section>
      <section class="policy-section editorial-section" id="policies">
        <h2>How we work</h2>
        <ul>${policyLinks}</ul>
        <p>Platform policies — terms, privacy, cookies, moderation and submissions — are published on the <a href="https://legal.glitchrealm.ca/">GlitchRealm legal site</a>.</p>
      </section>
      <section class="policy-section editorial-section">
        <h2>Play something</h2>
        <ul>
          <li><a href="/games">Browse the games library</a> and filter by genre.</li>
          <li><a href="/guides">Read the setup and performance guides</a>.</li>
          <li><a href="/guides/submit-a-game">Learn how to submit a game</a>.</li>
        </ul>
      </section>
    </div>
  </main>`;

  const items = [...editorial.collections, ...articleLike].slice(0, 50);
  return documentShell({
    title: 'GlitchRealm Editorial - Guides, Articles & Collections',
    description: 'Guides, articles and curated collections about browser games, from the GlitchRealm team: how games work, how to play them well and which to try next.',
    url: `${ORIGIN}/editorial`,
    nodes: [
      trailNodes(trail),
      {
        '@type': 'CollectionPage',
        '@id': `${ORIGIN}/editorial#webpage`,
        url: `${ORIGIN}/editorial`,
        name: 'GlitchRealm Editorial',
        inLanguage: 'en',
        isPartOf: { '@id': `${ORIGIN}/#website` },
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: items.length,
          itemListElement: items.map((entry, index) => ({ '@type': 'ListItem', position: index + 1, url: entry.url, name: entry.title })),
        },
      },
    ],
    body,
  });
}

export function renderCollectionsIndex(editorial) {
  const trail = [{ name: 'Home', href: '/' }, { name: 'Editorial', href: '/editorial' }, { name: 'Collections', href: '/editorial/collections' }];
  const body = `<main class="main" id="main-content">
    ${hero({ trail, title: 'Curated Game Collections', subtitle: 'Hand-picked groups of GlitchRealm games, each with a reason for being on the list' })}
    <div class="policy-container editorial-hub">
      <div class="policy-section">
        <p>Collections answer practical questions — what can I play in a few minutes, what works with just a keyboard, what runs well on a touch screen. Every game listed is on GlitchRealm today, and every claim comes from the game's own page. Lists are re-checked when games change, and games are removed when they leave the platform.</p>
      </div>
      ${cardGrid(editorial.collections)}
      <p><a href="/editorial">Back to GlitchRealm Editorial</a> · <a href="/games">Browse all games</a></p>
    </div>
  </main>`;
  return documentShell({
    title: 'Curated Game Collections | GlitchRealm Editorial',
    description: 'Hand-picked groups of GlitchRealm games for short sessions, keyboard play, touch screens and more, each with a reason for being on the list.',
    url: `${ORIGIN}/editorial/collections`,
    nodes: [trailNodes(trail)],
    body,
  });
}

// ---------------------------------------------------------------------------
// Fragments baked into other pages
// ---------------------------------------------------------------------------

/** Homepage "From the Editorial Desk" block. Empty string when there is nothing real to show. */
export function homeEditorialBlock(editorial) {
  if (!editorial) return '';
  const guides = editorial.guides.filter((e) => e.index).slice(0, 3);
  const articles = editorial.articles.filter((e) => e.index).slice(0, 3);
  const reviews = editorial.reviews.filter((e) => e.index).slice(0, 3);
  const collections = editorial.collections.filter((e) => e.index).slice(0, 3);
  if (!guides.length && !articles.length && !reviews.length && !collections.length) return '';

  const group = (heading, entries, href, linkText) => entries.length
    ? `<div class="home-editorial__group"><h3>${esc(heading)}</h3>${cardGrid(entries)}<p class="home-more"><a href="${href}">${esc(linkText)} &rarr;</a></p></div>`
    : '';

  return `<section class="home-section home-editorial" id="editorial-desk" aria-labelledby="editorial-desk-title">
            <div class="container">
                <h2 class="section-title" id="editorial-desk-title">From the Editorial Desk</h2>
                <p class="home-section__intro">Guides, articles and collections written by the GlitchRealm team about the games on this platform and the technology behind them. <a href="/editorial">See everything</a>.</p>
                ${group('Game guides', guides, '/guides', 'All guides')}
                ${group('Latest articles', articles, '/editorial#articles', 'All articles')}
                ${group('Reviews', reviews, '/editorial#reviews', 'All reviews')}
                ${group('Curated collections', collections, '/editorial/collections', 'All collections')}
            </div>
        </section>`;
}

function homeGameCard(game) {
  const cover = esc(game.cover || '/assets/icons/anonymous.png');
  const srcset = game.coverSrcset ? ` srcset="${esc(game.coverSrcset)}" sizes="(max-width: 480px) 100vw, (max-width: 900px) 50vw, 320px"` : '';
  const tags = (game.tags || []).slice(0, 3).map((tag) => `<span class="tag">${esc(tag)}</span>`).join('');
  const plain = String(game.description || '').replace(/\s+/g, ' ').trim();
  const description = esc(plain.length > 150 ? `${plain.slice(0, 150).replace(/\s+\S*$/, '')}…` : plain);
  return `<article class="game-card home-game-card">
                        <div class="card-image">
                            <a class="card-image-link" href="${esc(game.detailPath)}" aria-label="View ${esc(game.title)} details" style="display:block;width:100%;height:100%;position:relative;">
                                <img src="${cover}"${srcset} alt="${esc(game.title)} cover art" class="game-logo-image" loading="lazy" decoding="async" width="320" height="180">
                                <div class="card-overlay"></div>
                            </a>
                        </div>
                        <div class="card-content">
                            <h3 class="card-title"><a href="${esc(game.detailPath)}">${esc(game.title)}</a></h3>
                            <p class="card-description">${description}</p>
                            <p class="card-developer">By <strong>${esc(game.developer || 'Community Creator')}</strong></p>
                            <div class="card-tags">${tags}</div>
                            <a class="card-details-link" href="${esc(game.detailPath)}">View game details →</a>
                        </div>
                    </article>`;
}

/** Homepage game discovery: original titles, recently added, genres. */
export function homeGamesBlock(games, editorial, { excludeId = '' } = {}) {
  const originals = games.filter((game) => game.source === 'featured' && game.contentReady !== false).slice(0, 3);
  const recent = games.filter((game) => game.source === 'community' && game.id !== excludeId && game.contentReady !== false).slice(0, 6);

  const counts = new Map();
  for (const game of games) {
    for (const tag of game.tags || []) {
      const key = String(tag).trim();
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const genres = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 14);

  const parts = [];
  if (originals.length) {
    parts.push(`<section class="home-section" id="originals" aria-labelledby="originals-title">
            <div class="container">
                <h2 class="section-title" id="originals-title">Original GlitchRealm Games</h2>
                <p class="home-section__intro">Built in-house by the studios behind GlitchRealm. Free, in your browser, no install.</p>
                <div class="game-cards">
                    ${originals.map(homeGameCard).join('\n                    ')}
                </div>
            </div>
        </section>`);
  }
  if (recent.length) {
    parts.push(`<section class="home-section" id="recent" aria-labelledby="recent-title">
            <div class="container">
                <h2 class="section-title" id="recent-title">Recently Added</h2>
                <p class="home-section__intro">The latest community games to pass review, newest first.</p>
                <div class="game-cards">
                    ${recent.map(homeGameCard).join('\n                    ')}
                </div>
                <p class="home-more"><a href="/games">Browse the full catalog of ${games.length} games &rarr;</a></p>
            </div>
        </section>`);
  }
  if (genres.length) {
    parts.push(`<section class="home-section" id="genres" aria-labelledby="genres-title">
            <div class="container">
                <h2 class="section-title" id="genres-title">Browse by Genre</h2>
                <p class="home-section__intro">Genres come from the tags each developer gives their game.</p>
                <ul class="home-genres">
                    ${genres.map(([tag, count]) => `<li><a class="editorial-chip" href="/games?genre=${encodeURIComponent(tag)}">${esc(tag)} <span class="editorial-chip__count">${count}</span></a></li>`).join('\n                    ')}
                </ul>
            </div>
        </section>`);
  }
  const collections = (editorial ? editorial.collections : []).filter((entry) => entry.index);
  if (collections.length) {
    parts.push(`<section class="home-section" id="collections" aria-labelledby="collections-title">
            <div class="container">
                <h2 class="section-title" id="collections-title">Curated Collections</h2>
                <p class="home-section__intro">Hand-picked lists for the way you want to play.</p>
                ${cardGrid(collections.slice(0, 3))}
            </div>
        </section>`);
  }
  return parts.join('\n        ');
}

/** Filter bar baked above the catalog. Hidden until editorial.js enables it. */
export function gamesFilterBar(games, editorial) {
  const counts = new Map();
  for (const game of games) {
    for (const tag of game.tags || []) {
      const key = String(tag).trim();
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const genres = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 16);
  const collections = (editorial ? editorial.collections : []).filter((entry) => entry.index);

  return `<div class="catalog-filter" data-catalog-filter hidden>
                    <label class="catalog-filter__search" for="catalog-search"><span class="sr-only">Search games</span>
                        <input id="catalog-search" type="search" placeholder="Search games by title, genre or developer" autocomplete="off"></label>
                    <div class="editorial-chips" role="group" aria-label="Filter by genre">
                        <button type="button" class="editorial-chip is-active" data-genre="" aria-pressed="true">All genres</button>
                        ${genres.map(([tag, count]) => `<button type="button" class="editorial-chip" data-genre="${esc(tag.toLowerCase())}" aria-pressed="false">${esc(tag)} <span class="editorial-chip__count">${count}</span></button>`).join('\n                        ')}
                    </div>
                    <p class="catalog-filter__status" data-catalog-status role="status" aria-live="polite"></p>
                    <p class="catalog-filter__empty" data-catalog-empty hidden>No games match that search. <button type="button" class="editorial-link-button" data-catalog-reset>Clear filters</button> to see the whole catalog.</p>
                    ${collections.length ? `<p class="catalog-filter__collections">Looking for ideas? Try a collection: ${collections.map((entry) => `<a href="${esc(entry.path)}">${esc(entry.title)}</a>`).join(' · ')}</p>` : ''}
                </div>`;
}

/** Guides and articles that mention a game, shown on its detail page. */
export function gameEditorialSection(entries) {
  if (!entries.length) return '';
  const labelOf = { guide: 'Guide', article: 'Article', review: 'Review', collection: 'Collection' };
  const items = entries
    .slice(0, 6)
    .map((entry) => `<li><a href="${esc(entry.path)}">${esc(entry.title)}</a> <span class="editorial-inline-type">${labelOf[entry.type]}</span></li>`)
    .join('\n            ');
  return `<section id="relatedEditorial" class="detail-section">
        <h2>Guides, Reviews &amp; Collections</h2>
        <ul class="related-games-list" style="padding-left:20px;">
            ${items}
        </ul>
      </section>`;
}

/** New /guides section listing markdown guides alongside the four hand-written ones. */
export function guidesIndexBlock(editorial) {
  const guides = (editorial ? editorial.guides : []).filter((entry) => entry.index);
  if (!guides.length) return '';
  return `<div class="policy-section" id="game-guides">
                <h2>Game guides</h2>
                <p>Step-by-step help for specific games, based on each game's own published controls and rules.</p>
                ${cardGrid(guides)}
            </div>

            <div class="policy-section">
                <h2>More from GlitchRealm Editorial</h2>
                <ul>
                    <li><a href="/editorial">Editorial home</a> — articles, guides and collections in one place.</li>
                    <li><a href="/editorial/guidelines">Editorial guidelines</a> and <a href="/editorial/review-methodology">review methodology</a>.</li>
                </ul>
            </div>`;
}
