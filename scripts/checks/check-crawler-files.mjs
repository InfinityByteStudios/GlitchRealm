#!/usr/bin/env node
/**
 * Build guard — robots.txt and ads.txt in the publish directory.
 *
 * AdSense reported robots.txt as missing once. This runs against dist/ (what
 * Netlify actually publishes) and fails the build if either file is absent,
 * redirected, malformed, or blocks a crawler that search or AdSense needs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ORIGIN, ADSENSE_CLIENT } from '../lib/site.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = process.env.CHECK_DIST ? path.resolve(process.env.CHECK_DIST) : path.join(ROOT, 'dist');
const errors = [];
const fail = (message) => errors.push(message);

const read = (name) => {
  const file = path.join(DIST, name);
  if (!fs.existsSync(file)) {
    fail(`${name} is missing from the publish directory`);
    return null;
  }
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) fail(`${name} is empty`);
  if (/<html|<!doctype/i.test(text)) fail(`${name} contains HTML`);
  return text;
};

// -- redirects must not capture the two files ---------------------------------
const redirectsFile = path.join(DIST, '_redirects');
if (fs.existsSync(redirectsFile)) {
  for (const raw of fs.readFileSync(redirectsFile, 'utf8').split(/\r?\n/)) {
    const from = raw.trim().split(/\s+/)[0];
    if (!from || from.startsWith('#')) continue;
    if (from === '/robots.txt' || from === '/ads.txt' || from === '/*') fail(`_redirects rule would capture a crawler file: ${raw.trim()}`);
  }
}

// -- robots.txt ------------------------------------------------------------------
const robots = read('robots.txt');
if (robots) {
  const groups = [];
  let current = null;
  let sitemaps = [];
  robots.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) return;
    const match = line.match(/^([A-Za-z-]+):\s*(.*)$/);
    if (!match) return fail(`robots.txt line ${index + 1} is not valid syntax: "${raw}"`);
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === 'user-agent') {
      if (!current || current.rules.length) { current = { agents: [], rules: [] }; groups.push(current); }
      current.agents.push(value.toLowerCase());
    } else if (key === 'sitemap') {
      sitemaps.push(value);
    } else if (['allow', 'disallow', 'crawl-delay'].includes(key)) {
      if (!current) return fail(`robots.txt line ${index + 1}: rule before any User-agent`);
      current.rules.push({ key, value });
    } else {
      fail(`robots.txt line ${index + 1}: unknown directive "${match[1]}"`);
    }
  });

  if (!sitemaps.includes(`${ORIGIN}/sitemap.xml`)) fail(`robots.txt must declare Sitemap: ${ORIGIN}/sitemap.xml`);

  const blocksAll = (agent) => {
    const group = groups.find((item) => item.agents.includes(agent)) || groups.find((item) => item.agents.includes('*'));
    return group ? group.rules.some((rule) => rule.key === 'disallow' && rule.value === '/') && !group.rules.some((rule) => rule.key === 'allow' && rule.value === '/') : false;
  };
  for (const agent of ['googlebot', 'googlebot-image', 'mediapartners-google', 'adsbot-google', 'adsbot-google-mobile', 'google-adwords-instant', 'bingbot']) {
    if (blocksAll(agent)) fail(`robots.txt blocks ${agent} from the whole site`);
  }

  // Everything search/AdSense needs to render a page must stay crawlable.
  const effective = (agent) => groups.find((item) => item.agents.includes(agent)) || groups.find((item) => item.agents.includes('*'));
  const mustCrawl = ['/', '/games', '/guides', '/editorial', '/game/xfps/', '/css/styles.css', '/js/script.js', '/assets/social/og-glitchrealm.png', '/ads.txt', '/sitemap.xml'];
  for (const agent of ['googlebot', 'mediapartners-google', '*']) {
    const group = effective(agent);
    if (!group) continue;
    for (const target of mustCrawl) {
      const matches = group.rules
        .filter((rule) => rule.key !== 'crawl-delay' && rule.value && target.startsWith(rule.value.replace(/\*$/, '')))
        .sort((a, b) => b.value.length - a.value.length);
      if (matches[0] && matches[0].key === 'disallow') fail(`robots.txt (${agent}) disallows ${target} via "${matches[0].value}"`);
    }
  }
}

// -- ads.txt --------------------------------------------------------------------
const ads = read('ads.txt');
if (ads) {
  const records = ads.split(/\r?\n/).map((line) => line.replace(/#.*$/, '').trim()).filter(Boolean);
  const pub = ADSENSE_CLIENT.replace('ca-', '');
  if (!records.some((line) => /^google\.com,\s*pub-\d+,\s*(DIRECT|RESELLER)(,\s*[0-9a-f]{16})?$/i.test(line) && line.includes(pub))) {
    fail(`ads.txt has no valid Google record for ${pub}`);
  }
  for (const line of records) if (!/^[a-z0-9.-]+,\s*[^,\s]+,\s*(DIRECT|RESELLER)(,\s*[0-9a-f]+)?$/i.test(line)) fail(`ads.txt has an invalid record: "${line}"`);
  if (new Set(records).size !== records.length) fail('ads.txt has duplicate records');
}

if (errors.length) {
  console.error(`[crawler-files] ${errors.length} problem(s):`);
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}
console.log('[crawler-files] robots.txt and ads.txt are present, valid and do not block Google or AdSense');
