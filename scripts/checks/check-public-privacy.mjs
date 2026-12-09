#!/usr/bin/env node
/**
 * Build guard — no personal e-mail addresses in public output.
 *
 * Scans generated HTML, text and JSON for e-mail addresses. Only GlitchRealm /
 * studio contact addresses published on purpose are allowed. A submitter's
 * address used as a "creator name" would show up here and fail the build.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = path.join(ROOT, 'dist');
const ALLOWED = /@(glitchrealm\.ca|infinitybyte[a-z.]*|example\.(com|org)|[a-z0-9.-]*\.(png|webp|jpg|svg|gif))$/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Team contact cards published deliberately on /contact.
const PUBLISHED = new Set(['ghostpixel.dev@outlook.com', 'spirtesinner.dev@outlook.com', 'pixelpunk.dev@outlook.com']);
const SKIP_DIRS = new Set(['js', 'css', 'node_modules', 'sites', 'subdomains']);
const errors = [];

function* walk(dir, top = true) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (top && SKIP_DIRS.has(entry.name)) continue;
      if (entry.name === 'cover-thumbs' || entry.name === 'fonts') continue;
      yield* walk(full, false);
    } else if (/\.(html|txt|json|xml)$/.test(entry.name)) yield full;
  }
}

let files = 0;
for (const file of walk(DIST)) {
  files += 1;
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(EMAIL)) {
    if (!ALLOWED.test(match[0]) && !PUBLISHED.has(match[0].toLowerCase())) errors.push(`${path.relative(DIST, file)}: ${match[0].replace(/^(.{2}).*(@.*)$/, '$1***$2')}`);
  }
}

if (errors.length) {
  console.error(`[privacy] ${errors.length} unexpected e-mail address(es) in public output:\n  - ${[...new Set(errors)].slice(0, 30).join('\n  - ')}`);
  process.exit(1);
}
console.log(`[privacy] ${files} public file(s) contain no personal e-mail addresses`);
