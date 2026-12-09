/**
 * GlitchRealm — community posts at build time.
 *
 * Loads the snapshots written by `scripts/build/generate-community-snapshot.mjs`
 * and renders them as real HTML: the post list inside /community and one page
 * per post at /community/post/<id>. Only public display fields exist in the
 * snapshot, so nothing private can be rendered from here.
 *
 * Eligibility
 *   - every snapshot post (already published + public) gets a readable page
 *   - a post is INDEXED (robots + sitemap) only when it has real substance:
 *     a title and at least MIN_INDEX_CHARS of body text. Short posts stay
 *     reachable from the feed but are `noindex, follow` and not in the sitemap.
 */

import fs from 'node:fs';
import path from 'node:path';

import { ORIGIN, breadcrumbNode } from './site.mjs';
import { escapeHtml } from './editorial.mjs';
import { documentShell, formatDate } from './editorial-render.mjs';

const esc = escapeHtml;

export const COMMUNITY_DATA_DIR = path.join('assets', 'community-data');
export const MIN_INDEX_CHARS = 200;
const FEED_LIMIT = 20;

export function loadCommunity(root) {
  const dir = path.join(root, COMMUNITY_DATA_DIR);
  let status = 'unavailable';
  try {
    status = JSON.parse(fs.readFileSync(path.join(dir, '_status.json'), 'utf8')).status || 'unavailable';
  } catch {
    /* no snapshot at all */
  }

  const posts = [];
  const seen = new Set();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((file) => file.endsWith('.json') && !file.startsWith('_'));
  } catch {
    files = [];
  }
  for (const file of files) {
    let post;
    try {
      post = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue;
    }
    // Second line of defence behind the snapshot script.
    if (!post || !/^[A-Za-z0-9_-]{1,128}$/.test(post.id || '') || seen.has(post.id)) continue;
    if (!post.title || !post.body || Number.isNaN(Date.parse(post.createdAt))) continue;
    seen.add(post.id);
    const path_ = `/community/post/${post.id}`;
    posts.push({
      ...post,
      tags: Array.isArray(post.tags) ? post.tags : [],
      path: path_,
      url: `${ORIGIN}${path_}`,
      indexable: post.body.trim().length >= MIN_INDEX_CHARS,
    });
  }
  // Pinned first, then newest first — the same order the live feed uses.
  posts.sort((a, b) => (Number(!!b.pinned) - Number(!!a.pinned)) || String(b.createdAt).localeCompare(String(a.createdAt)));
  return { status: posts.length && status === 'unavailable' ? 'stale' : status, posts };
}

const day = (iso) => new Date(iso).toISOString().split('T')[0];

function excerpt(body, max) {
  const text = String(body).replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
}

function tagList(post) {
  return post.tags.length
    ? `<div class="card-tags">${post.tags.map((tag) => `<span class="tag">#${esc(tag)}</span>`).join(' ')}</div>`
    : '';
}

function postMeta(post) {
  const parts = [];
  if (post.author) parts.push(`<span class="author-name">${esc(post.author)}</span>`);
  parts.push(`<time datetime="${day(post.createdAt)}">${esc(formatDate(day(post.createdAt)))}</time>`);
  return parts.join('<span class="meta-dot"> • </span>');
}

function feedCard(post) {
  return `<article class="game-card community-card${post.pinned ? ' pinned' : ''}" data-id="${esc(post.id)}" data-prerendered="1">
          <div class="card-content">
            <h3 class="card-title"><a href="${esc(post.path)}">${esc(post.title)}</a></h3>
            <p class="card-description">${esc(excerpt(post.body, 220))}</p>
            ${tagList(post)}
            <div class="card-meta community-meta">${postMeta(post)}</div>
            <p><a class="card-details-link" href="${esc(post.path)}">Read the full post →</a></p>
          </div>
        </article>`;
}

/**
 * Markup that goes inside #posts-list. The browser replaces it with the live
 * feed once Firestore answers; if that request fails the baked posts stay.
 */
export function communityFeedBlock(community) {
  if (!community.posts.length) return '';
  const shown = community.posts.slice(0, FEED_LIMIT);
  const stale = community.status === 'stale'
    ? '<p class="community-snapshot-note">These posts were captured at the last site update; the live feed below refreshes them when it loads.</p>'
    : '';
  return `${stale}${shown.map(feedCard).join('\n        ')}`;
}

/** Plain-text paragraphs; user text is escaped and never interpreted as HTML. */
function bodyHtml(body) {
  return String(body)
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${esc(block).replace(/\n/g, '<br>')}</p>`)
    .join('\n        ');
}

export function renderPostPage(post, community) {
  const trail = [
    { name: 'Home', href: '/' },
    { name: 'Community', href: '/community' },
    { name: post.title, href: post.path },
  ];
  const description = excerpt(post.body, 155);
  const nodes = [
    breadcrumbNode(trail.map((item) => ({ name: item.name, url: `${ORIGIN}${item.href}` }))),
    {
      '@type': 'DiscussionForumPosting',
      '@id': `${post.url}#post`,
      headline: post.title.slice(0, 110),
      text: post.body.slice(0, 5000),
      url: post.url,
      mainEntityOfPage: post.url,
      datePublished: post.createdAt,
      dateModified: post.updatedAt || post.createdAt,
      inLanguage: 'en',
      ...(post.author ? { author: { '@type': 'Person', name: post.author } } : {}),
      ...(post.tags.length ? { keywords: post.tags.join(', ') } : {}),
      isPartOf: { '@type': 'WebPage', '@id': `${ORIGIN}/community` },
    },
  ];

  const others = community.posts.filter((other) => other.id !== post.id).slice(0, 4);
  const more = others.length
    ? `<section class="policy-section" aria-labelledby="more-posts">
        <h2 id="more-posts">More from the community</h2>
        <ul class="community-more">
          ${others.map((other) => `<li><a href="${esc(other.path)}">${esc(other.title)}</a></li>`).join('\n          ')}
        </ul>
      </section>`
    : '';

  const body = `<main class="main" id="main-content">
    <section class="games-hero editorial-hero">
      <div class="container">
        <nav class="editorial-breadcrumb" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/community">Community</a></li><li aria-current="page">Post</li></ol></nav>
        <h1 class="page-title">${esc(post.title)}</h1>
        <p class="editorial-meta">${postMeta(post)}</p>
      </div>
    </section>
    <div class="policy-container editorial-article">
      <article class="policy-section editorial-body community-post-body">
        ${bodyHtml(post.body)}
        ${tagList(post)}
      </article>
      <p class="editorial-disclosure">Community posts are written by GlitchRealm members and moderated under the <a href="https://legal.glitchrealm.ca/code-of-conduct">Code of Conduct</a>. To reply, vote or report a post, open it in the <a href="/community">community feed</a>. Rules and how to report content are explained in the <a href="/support/reporting-content">Support Center</a>.</p>
      ${more}
      <p><a class="card-details-link" href="/community">← Back to the community feed</a></p>
    </div>
  </main>`;

  return documentShell({
    title: `${post.title} | GlitchRealm Community`,
    description,
    url: post.url,
    ogType: 'article',
    noindex: !post.indexable,
    nodes,
    body,
  });
}

export function communitySitemapPages(community) {
  return community.posts
    .filter((post) => post.indexable)
    .map((post) => ({
      url: post.url,
      title: post.title,
      description: excerpt(post.body, 155),
      lastmod: day(post.updatedAt || post.createdAt),
      changefreq: 'monthly',
      priority: '0.5',
    }));
}
