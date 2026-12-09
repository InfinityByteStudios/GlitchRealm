/**
 * GlitchRealm — editorial build step.
 *
 * Called from `bakeContent` (scripts/build/build-content.mjs) so editorial output
 * flows through the same pipeline as everything else: header/footer inlining,
 * asset versioning, pretty links and minification all run afterwards.
 *
 *   - writes one static HTML file per published entry
 *   - bakes the editorial hub, collections index and author pages
 *   - fills the homepage, catalog and guides-index markers with real data
 *   - appends editorial URLs to llms.txt / llms-full.txt
 */

import fs from 'node:fs';
import path from 'node:path';

import { ORIGIN } from '../lib/site.mjs';
import { editorialForGame, editorialSitemapPages } from '../lib/editorial.mjs';
import {
  renderEntryPage,
  renderAuthorPage,
  renderHub,
  renderCollectionsIndex,
  homeEditorialBlock,
  homeGamesBlock,
  gamesFilterBar,
  gameEditorialSection,
  guidesIndexBlock,
} from '../lib/editorial-render.mjs';

const log = (message) => console.log(`[editorial] ${message}`);

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** `/guides/x` -> dist/guides/x.html, `/editorial` -> dist/editorial.html */
function distFileFor(dist, urlPath) {
  return path.join(dist, `${urlPath.replace(/^\//, '')}.html`);
}

export function writeEditorialPages(dist, editorial) {
  if (!editorial || !editorial.all.length) {
    log('no editorial content found — nothing written');
    return 0;
  }
  const collectionsIndexed = editorial.collections.length >= 2;
  let count = 0;

  for (const entry of editorial.all) {
    write(distFileFor(dist, entry.path), renderEntryPage(entry, { collectionsIndexed }));
    count += 1;
  }
  for (const author of editorial.authors) {
    write(distFileFor(dist, author.path), renderAuthorPage(author, editorial));
    count += 1;
  }
  write(distFileFor(dist, '/editorial'), renderHub(editorial));
  count += 1;
  if (collectionsIndexed) {
    write(distFileFor(dist, '/editorial/collections'), renderCollectionsIndex(editorial));
    count += 1;
  }

  for (const warning of editorial.warnings) log(`warning: ${warning}`);
  log(`wrote ${count} editorial page(s)`);
  return count;
}

/** Replaces `<!-- MARKER -->` with markup, or removes it when markup is empty. */
export function fillMarker(html, marker, markup) {
  return html.replace(new RegExp(`[ \\t]*<!--\\s*${marker}\\s*-->`, 'g'), markup || '');
}

export function bakeHomeMarkers(html, games, editorial, excludeId) {
  html = fillMarker(html, 'HOME-GAMES', homeGamesBlock(games, editorial, { excludeId }));
  html = fillMarker(html, 'HOME-EDITORIAL', homeEditorialBlock(editorial));
  return html;
}

export function bakeCatalogFilter(html, games, editorial) {
  return fillMarker(html, 'GAMES-FILTER', gamesFilterBar(games, editorial));
}

export function bakeGuidesIndex(dist, editorial) {
  const file = path.join(dist, 'sites', 'main', 'pages', 'guides', 'index.html');
  if (!fs.existsSync(file)) return;
  const html = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, fillMarker(html, 'GAME-GUIDES', guidesIndexBlock(editorial)));
}

export { editorialForGame, gameEditorialSection };

/** Lines appended to llms.txt so every sitemap URL is also listed there. */
export function llmsEditorialLines(editorial) {
  const pages = editorialSitemapPages(editorial);
  if (!pages.length) return [];
  return ['## Editorial', '', ...pages.map((page) => `- [${page.title}](${page.url}): ${page.description}`), ''];
}

export function llmsFullEditorialLines(editorial) {
  const lines = [];
  for (const entry of editorial ? editorial.all : []) {
    if (!entry.index) continue;
    lines.push(`## ${entry.title}`, '', `URL: ${entry.url}`, `Type: ${entry.type}`, `Published: ${entry.published} · Updated: ${entry.updated}`, '', entry.description, '');
  }
  return lines;
}

export { ORIGIN };
