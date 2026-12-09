#!/usr/bin/env node
/**
 * Maintains config/game-slugs.json — the record of which URL each game was
 * first published under.
 *
 *   node scripts/maintenance/update-slug-registry.mjs               add games that are not registered yet
 *   node scripts/maintenance/update-slug-registry.mjs --report      list renamed games, change nothing
 *   node scripts/maintenance/update-slug-registry.mjs --adopt <id>  move a renamed game to the slug its
 *                                                       new title produces; the old slug becomes
 *                                                       a permanent 301 to the new one
 *
 * A game already in the registry keeps its slug when it is renamed, so an
 * indexed URL never moves by accident. Commit the file after running this.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadGames, slugify } from '../lib/games.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FILE = path.join(ROOT, 'config', 'game-slugs.json');
const args = process.argv.slice(2);

const registry = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {};
const games = loadGames(ROOT);

const renamed = games.filter((game) => game.slugSource === 'registry' && slugify(game.title) !== game.slug && !game.slug.startsWith(`${slugify(game.title)}-`));

if (args.includes('--report')) {
  for (const game of renamed) console.log(`renamed: ${game.id} "${game.title}" still served at /game/${game.slug}/`);
  console.log(`${renamed.length} renamed game(s); ${games.filter((g) => g.slugSource === 'derived').length} unregistered`);
  process.exit(0);
}

const adoptAt = args.indexOf('--adopt');
if (adoptAt !== -1) {
  const id = args[adoptAt + 1];
  const game = games.find((item) => item.id === id);
  if (!game) { console.error(`no published game with id ${id}`); process.exit(1); }
  const next = slugify(game.title);
  const taken = games.some((item) => item.id !== id && item.slug === next);
  if (taken) { console.error(`slug "${next}" is already used by another game`); process.exit(1); }
  const entry = registry[id] || { slug: game.slug, aliases: [] };
  if (entry.slug !== next) {
    entry.aliases = [...new Set([...(entry.aliases || []), entry.slug])].filter((alias) => alias !== next);
    entry.slug = next;
  }
  registry[id] = entry;
} else {
  for (const game of games) {
    if (!registry[game.id]) registry[game.id] = { slug: game.slug, aliases: [] };
  }
}

const sorted = Object.fromEntries(Object.entries(registry).sort(([a], [b]) => a.localeCompare(b)));
fs.mkdirSync(path.dirname(FILE), { recursive: true });
fs.writeFileSync(FILE, `${JSON.stringify(sorted, null, 2)}\n`);
console.log(`[slugs] ${Object.keys(sorted).length} game(s) in config/game-slugs.json`);
