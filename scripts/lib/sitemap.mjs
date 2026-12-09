/**
 * GlitchRealm — sitemap generation.
 *
 * One list, built from `scripts/lib/site.mjs` (public pages) and
 * `scripts/lib/games.mjs` (published games as /game/<slug>/). Used by the
 * pre-build script that refreshes the committed sitemap.xml and by the build
 * itself, which writes dist/sitemap.xml — so the two can never disagree.
 */

import fs from 'node:fs';
import path from 'node:path';

import { ORIGIN, PUBLIC_PAGES, LEGAL_PAGES, absoluteUrl } from './site.mjs';
import { loadGames } from './games.mjs';
import { loadEditorial, editorialSitemapPages } from './editorial.mjs';

function escapeXml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function fileDate(root, source) {
  try {
    const stat = fs.statSync(path.join(root, source));
    return stat.mtime.toISOString().split('T')[0];
  } catch {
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
    push(absoluteUrl(page), fileDate(root, page.source), page.changefreq, page.priority);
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

  // Hand-built standalone game that lives outside the catalog pipeline.
  // (Not listed in the sitemap: it is a Godot WASM app shell, not a content page.)

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.join('\n')}
</urlset>
`;
}
