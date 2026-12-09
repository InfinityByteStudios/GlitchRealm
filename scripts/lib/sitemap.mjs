/**
 * GlitchRealm — sitemap generation.
 *
 * One list, built from `scripts/lib/site.mjs` (public pages) and
 * `scripts/lib/games.mjs` (published games as /game/<slug>/). Used by the
 * pre-build script that refreshes the committed sitemap.xml and by the build
 * itself, which writes dist/sitemap.xml — so the two can never disagree.
 */

import { execFileSync } from 'node:child_process';

import { ORIGIN, PUBLIC_PAGES, LEGAL_PAGES, absoluteUrl } from './site.mjs';
import { loadGames } from './games.mjs';
import { loadEditorial, editorialSitemapPages } from './editorial.mjs';
import { loadCommunity, communitySitemapPages } from './community.mjs';
import { supportSitemapPages, SUPPORT_REVIEWED } from './support.mjs';

function escapeXml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Last-modified date of a source page: the date of the last commit that touched
 * it. A file's mtime is the checkout time on a CI clone, so it is never used,
 * and a shallow clone (whose history says nothing about a single file) yields
 * no date at all. A missing lastmod is better than a wrong one.
 */
let shallow;
function fileDate(root, source) {
  try {
    if (shallow === undefined) {
      shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() !== 'false';
    }
    if (shallow) return null;
    const out = execFileSync('git', ['log', '-1', '--format=%cs', '--', source], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(out) ? out : null;
  } catch {
    shallow = true;
    return null;
  }
}

function urlEntry(loc, lastmod, changefreq, priority) {
  return [
    '  <url>',
    `    <loc>${escapeXml(loc)}</loc>`,
    lastmod ? `    <lastmod>${lastmod}</lastmod>` : null,
    changefreq ? `    <changefreq>${changefreq}</changefreq>` : null,
    priority ? `    <priority>${priority}</priority>` : null,
    '  </url>',
  ].filter(Boolean).join('\n');
}

/** Real last-modified date from the record itself; never the build time. */
function gameLastmod(game) {
  const value = game.updatedAt || game.createdAt || '';
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString().split('T')[0];
}

export function buildSitemapXml(root) {
  const games = loadGames(root);
  const entries = [];
  const seen = new Set();
  const push = (loc, ...rest) => {
    if (seen.has(loc)) return;
    seen.add(loc);
    entries.push(urlEntry(loc, ...rest));
  };

  for (const page of PUBLIC_PAGES) {
    // The Support Center is generated from data, so its date is its review date.
    const lastmod = page.path === '/support' ? SUPPORT_REVIEWED : fileDate(root, page.source);
    push(absoluteUrl(page), lastmod, page.changefreq, page.priority);
  }

  for (const page of LEGAL_PAGES) {
    push(absoluteUrl(page), fileDate(root, page.source), page.changefreq, page.priority);
  }

  for (const game of games) {
    // Thin submissions are generated but stay out of the index until their
    // copy is filled in (see computeContentReady).
    if (game.contentReady === false) continue;
    push(game.canonicalUrl, gameLastmod(game), 'weekly', '0.8');
  }

  // Editorial: guides, articles, reviews, collections, policies and authors.
  // Entries with `index: false` and drafts never reach this list.
  for (const page of editorialSitemapPages(loadEditorial(root, games))) {
    push(page.url, page.lastmod, page.changefreq, page.priority);
  }

  // Support articles (static content, reviewed with the site).
  for (const page of supportSitemapPages()) push(page.url, page.lastmod, page.changefreq, page.priority);

  // Public community posts with enough substance to index (see community.mjs).
  for (const page of communitySitemapPages(loadCommunity(root))) {
    push(page.url, page.lastmod, page.changefreq, page.priority);
  }

  // Hand-built standalone game that lives outside the catalog pipeline.
  // (Not listed in the sitemap: it is a Godot WASM app shell, not a content page.)

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join('\n')}
</urlset>
`;
}
