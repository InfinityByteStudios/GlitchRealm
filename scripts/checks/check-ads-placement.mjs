#!/usr/bin/env node
/**
 * Build guard — advertising only on public publisher content.
 *
 * Fails when the AdSense loader is present on a noindex page (loading,
 * duplicate, admin and redirect screens), on the Support Center or contact
 * page, or on a community post page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = path.join(ROOT, 'dist');
const errors = [];

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['assets', 'css', 'js'].includes(entry.name)) continue;
      yield* walk(full);
    } else if (entry.name.endsWith('.html')) yield full;
  }
}

let checked = 0;
for (const file of walk(DIST)) {
  const rel = path.relative(DIST, file).split(path.sep).join('/');
  const html = fs.readFileSync(file, 'utf8');
  if (!/adsbygoogle\.js|google-adsense-account/i.test(html)) continue;
  checked += 1;
  const noindex = /<meta[^>]+name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(html);
  if (noindex) errors.push(`${rel}: ad loader on a noindex page`);
  if (/^(support(\/|\.html$)|community\/post\/|sites\/main\/pages\/info\/(support|contact)\.html$|contact\.html$)/.test(rel)) {
    errors.push(`${rel}: ad loader on a functional/help/community-post page`);
  }
}

if (errors.length) {
  console.error(`[ads] ${errors.length} problem(s):\n  - ${errors.slice(0, 40).join('\n  - ')}`);
  process.exit(1);
}
console.log(`[ads] ${checked} page(s) with ads are all indexable publisher pages`);
