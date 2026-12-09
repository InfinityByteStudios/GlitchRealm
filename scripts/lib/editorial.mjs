/**
 * GlitchRealm — editorial content loader.
 *
 * Reads Markdown files from `content/editorial/**`, validates their metadata,
 * resolves related games against the real catalog and returns plain objects
 * that the renderer (`editorial-render.mjs`), the sitemap and llms.txt all
 * share. Malformed content throws — a broken entry fails the build instead of
 * publishing half a page. Drafts, `index: false` entries and entries whose
 * game is not in the catalog are handled explicitly (see `loadEditorial`).
 *
 * Content types and their public URLs:
 *   guide       /guides/<slug>                    (joins the existing guides)
 *   article     /editorial/articles/<slug>
 *   review      /editorial/reviews/<slug>
 *   collection  /editorial/collections/<slug>
 *   page        /editorial/<slug>                 (policies, methodology)
 *   author      /editorial/authors/<slug>
 */

import fs from 'node:fs';
import path from 'node:path';

import { ORIGIN, PUBLIC_PAGES } from './site.mjs';

export const CONTENT_DIR = path.join('content', 'editorial');

const FOLDERS = {
  article: 'articles',
  guide: 'guides',
  review: 'reviews',
  collection: 'collections',
  page: 'pages',
  author: 'authors',
};

export const CATEGORIES = [
  'Browser Gaming Technology',
  'Game Design',
  'Accessibility',
  'Privacy',
  'Playing Well',
  'Game Guides',
  'Collections',
  'Editorial Policy',
];

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const MIN_WORDS = { article: 450, guide: 350, review: 600, collection: 90, page: 250 };

// ---------------------------------------------------------------------------
// Front matter
// ---------------------------------------------------------------------------

function parseScalar(raw) {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^".*"$/.test(value)) return value.slice(1, -1).replace(/\\"/g, '"');
  if (/^'.*'$/.test(value)) return value.slice(1, -1).replace(/''/g, "'");
  if (/^\[.*\]$/.test(value)) {
    const inner = value.slice(1, -1).trim();
    return inner ? inner.split(',').map((item) => parseScalar(item)) : [];
  }
  return value;
}

/** A deliberately small YAML subset: `key: value`, inline lists and `- item` lists. */
export function parseFrontMatter(source, label) {
  const text = source.replace(/\r\n/g, '\n');
  const match = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) throw new Error(`${label}: missing front matter block`);

  const meta = {};
  let listKey = null;
  for (const raw of match[1].split('\n')) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const item = raw.match(/^\s+-\s+(.*)$/);
    if (item) {
      if (!listKey) throw new Error(`${label}: list item without a key: "${raw.trim()}"`);
      meta[listKey].push(parseScalar(item[1]));
      continue;
    }
    const pair = raw.match(/^([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/);
    if (!pair) throw new Error(`${label}: cannot parse front matter line "${raw}"`);
    if (pair[2] === '') {
      meta[pair[1]] = [];
      listKey = pair[1];
    } else {
      meta[pair[1]] = parseScalar(pair[2]);
      listKey = null;
    }
  }
  return { meta, body: match[2].trim() };
}

// ---------------------------------------------------------------------------
// Markdown (safe subset: everything is escaped before inline markup is applied)
// ---------------------------------------------------------------------------

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function headingId(text) {
  return String(text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
}

function safeHref(url) {
  const value = url.trim();
  if (/^\/(?!\/)/.test(value) || /^#/.test(value)) return value;
  if (/^https:\/\//i.test(value) || /^mailto:[^\s]+$/i.test(value)) return value;
  return null;
}

function renderInline(text, links) {
  let out = escapeHtml(text);
  const codes = [];
  out = out.replace(/`([^`]+)`/g, (m, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
    const href = safeHref(url.replace(/&amp;/g, '&'));
    if (!href) throw new Error(`unsafe or unsupported link target "${url}"`);
    links.push(href);
    const external = /^https:\/\//i.test(href);
    const attrs = external ? ' target="_blank" rel="noopener noreferrer"' : '';
    return `<a href="${escapeHtml(href)}"${attrs}>${label}</a>`;
  });
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, '$1<em>$2</em>');
  return out.replace(/\u0000(\d+)\u0000/g, (m, index) => codes[Number(index)]);
}

/**
 * Renders the Markdown body. `##` becomes <h2> and `###` <h3>: the page title
 * is the only <h1>. Returns the HTML, the table of contents and every link.
 */
export function renderBody(markdown, label) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const html = [];
  const toc = [];
  const links = [];
  const usedIds = new Set();
  let paragraph = [];
  let list = null;
  let quote = [];
  let table = null;

  const inline = (text) => {
    try {
      return renderInline(text, links);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
  };
  const flushParagraph = () => {
    if (paragraph.length) html.push(`<p>${inline(paragraph.join(' '))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (list) html.push(`</${list}>`);
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) html.push(`<div class="guide-callout"><p>${inline(quote.join(' '))}</p></div>`);
    quote = [];
  };
  const flushTable = () => {
    if (!table) return;
    const [head, ...rows] = table;
    const cells = (row, tag) => row.map((cell) => `<${tag}${tag === 'th' ? ' scope="col"' : ''}>${inline(cell)}</${tag}>`).join('');
    html.push(
      `<div class="editorial-table-wrap"><table class="editorial-table"><thead><tr>${cells(head, 'th')}</tr></thead><tbody>${rows
        .map((row) => `<tr>${cells(row, 'td')}</tr>`)
        .join('')}</tbody></table></div>`
    );
    table = null;
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
    flushTable();
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushAll();
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushAll();
      const level = heading[1].length;
      if (level === 1) throw new Error(`${label}: body must not contain an H1 (the title is the H1)`);
      if (level > 3) throw new Error(`${label}: headings deeper than ### are not supported`);
      let id = headingId(heading[2]);
      let n = 2;
      while (usedIds.has(id)) id = `${headingId(heading[2])}-${n++}`;
      usedIds.add(id);
      if (level === 2) toc.push({ id, text: heading[2].replace(/[*`]/g, '') });
      html.push(`<h${level} id="${id}">${inline(heading[2])}</h${level}>`);
      continue;
    }

    if (/^\|.*\|$/.test(line.trim())) {
      flushParagraph();
      flushList();
      flushQuote();
      const cells = line.trim().slice(1, -1).split('|').map((cell) => cell.trim());
      if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
      table = table || [];
      table.push(cells);
      continue;
    }

    const quoted = line.match(/^>\s?(.*)$/);
    if (quoted) {
      flushParagraph();
      flushList();
      flushTable();
      quote.push(quoted[1]);
      continue;
    }

    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || ordered) {
      flushParagraph();
      flushQuote();
      flushTable();
      const kind = bullet ? 'ul' : 'ol';
      if (list !== kind) {
        flushList();
        html.push(`<${kind}>`);
        list = kind;
      }
      html.push(`<li>${inline((bullet || ordered)[1])}</li>`);
      continue;
    }

    flushList();
    flushQuote();
    flushTable();
    paragraph.push(line.trim());
  }
  flushAll();

  return { html: html.join('\n'), toc, links };
}

export function countWords(markdown) {
  return markdown
    .replace(/[#>*`|_-]/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .split(/\s+/)
    .filter(Boolean).length;
}

// ---------------------------------------------------------------------------
// Loading and validation
// ---------------------------------------------------------------------------

export function editorialPath(type, slug) {
  switch (type) {
    case 'guide': return `/guides/${slug}`;
    case 'article': return `/editorial/articles/${slug}`;
    case 'review': return `/editorial/reviews/${slug}`;
    case 'collection': return `/editorial/collections/${slug}`;
    case 'page': return `/editorial/${slug}`;
    case 'author': return `/editorial/authors/${slug}`;
    default: throw new Error(`unknown content type ${type}`);
  }
}

function readEntries(root, type) {
  const dir = path.join(root, CONTENT_DIR, FOLDERS[type]);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => {
      const label = `${path.join(CONTENT_DIR, FOLDERS[type], file)}`;
      const { meta, body } = parseFrontMatter(fs.readFileSync(path.join(dir, file), 'utf8'), label);
      return { file, label, meta, body, type };
    });
}

const asList = (value) => (Array.isArray(value) ? value : value ? [value] : []);

/**
 * Loads, validates and links all editorial content.
 *
 * @param {string} root repository root
 * @param {Array}  games the loaded catalog (see `loadGames`)
 * @returns {{authors, guides, articles, reviews, collections, pages, all, sitemap, warnings}}
 */
export function loadEditorial(root, games = []) {
  const errors = [];
  const warnings = [];
  const fail = (label, message) => errors.push(`${label}: ${message}`);
  const gameBySlug = new Map(games.map((game) => [game.slug, game]));

  // ---- authors -----------------------------------------------------------
  const authors = new Map();
  for (const entry of readEntries(root, 'author')) {
    const { meta, label } = entry;
    const slug = String(meta.slug || '');
    if (!SLUG.test(slug) || `${slug}.md` !== entry.file) fail(label, 'slug must match the file name');
    for (const key of ['name', 'description', 'role']) if (!meta[key]) fail(label, `missing "${key}"`);
    const bodyHtml = renderBody(entry.body, label);
    authors.set(slug, {
      type: 'author',
      slug,
      name: meta.name,
      role: meta.role,
      description: meta.description,
      title: `${meta.name} - GlitchRealm Editorial`,
      organization: meta.organization || '',
      html: bodyHtml.html,
      links: bodyHtml.links,
      path: editorialPath('author', slug),
      url: `${ORIGIN}${editorialPath('author', slug)}`,
      index: meta.index !== false,
    });
  }

  // ---- content entries ---------------------------------------------------
  const handWrittenGuides = new Set(
    (() => {
      try {
        return fs
          .readdirSync(path.join(root, 'sites', 'main', 'pages', 'guides'))
          .filter((file) => file.endsWith('.html'))
          .map((file) => file.replace(/\.html$/, ''));
      } catch {
        return [];
      }
    })()
  );

  const seen = new Set();
  const entries = [];
  for (const type of ['guide', 'article', 'review', 'collection', 'page']) {
    for (const raw of readEntries(root, type)) {
      const { meta, label } = raw;
      const slug = String(meta.slug || '');
      if (!SLUG.test(slug)) fail(label, `invalid slug "${slug}"`);
      if (`${slug}.md` !== raw.file) fail(label, `slug "${slug}" must match the file name`);
      const key = `${type}:${slug}`;
      if (seen.has(key)) fail(label, 'duplicate slug');
      seen.add(key);
      if (type === 'guide' && handWrittenGuides.has(slug)) fail(label, `slug collides with the hand-written guide /guides/${slug}`);
      if (type === 'guide' && slug === 'index') fail(label, 'slug "index" is reserved');

      if (meta.type && meta.type !== type) fail(label, `type "${meta.type}" does not match its folder (${type})`);
      if (meta.draft === true) {
        warnings.push(`${label}: draft — not published`);
        continue;
      }

      const title = String(meta.title || '').trim();
      const description = String(meta.description || '').trim();
      if (title.length < 10 || title.length > 90) fail(label, 'title must be 10–90 characters');
      if (description.length < 70 || description.length > 200) fail(label, 'description must be 70–200 characters');

      const authorSlug = String(meta.author || '');
      if (!authors.has(authorSlug)) fail(label, `unknown author "${authorSlug}"`);

      for (const field of ['published', 'updated']) {
        if (meta[field] && !ISO_DATE.test(String(meta[field]))) fail(label, `${field} must be YYYY-MM-DD`);
      }
      if (!meta.published) fail(label, 'missing "published"');
      const published = String(meta.published || '');
      const updated = String(meta.updated || meta.published || '');
      if (updated < published) fail(label, 'updated is earlier than published');

      if (!CATEGORIES.includes(meta.category)) fail(label, `category must be one of: ${CATEGORIES.join(', ')}`);
      const tags = asList(meta.tags).map(String);
      if (type !== 'page' && !tags.length) fail(label, 'at least one tag is required');

      const url = `${ORIGIN}${editorialPath(type, slug)}`;
      const canonical = String(meta.canonical || url);
      if (canonical !== url) fail(label, `canonical must equal ${url} (cross-domain canonicals are not supported)`);

      let image = String(meta.image || '');
      if (image) {
        if (!/^\/assets\//.test(image)) fail(label, 'image must be a /assets/... path');
        else if (!fs.existsSync(path.join(root, decodeURIComponent(image)))) fail(label, `image not found: ${image}`);
      }

      const words = countWords(raw.body);
      if (words < MIN_WORDS[type]) fail(label, `only ${words} words (minimum ${MIN_WORDS[type]} for a ${type})`);

      let body;
      try {
        body = renderBody(raw.body, label);
      } catch (error) {
        fail(label, error.message.replace(`${label}: `, ''));
        continue;
      }
      if (type !== 'collection' && body.toc.length < 2 && words > 600) fail(label, 'long content needs at least two ## sections');

      const entry = {
        type,
        slug,
        title,
        description,
        author: authors.get(authorSlug),
        published,
        updated,
        category: meta.category,
        tags,
        image,
        canonical,
        index: meta.index !== false,
        featured: meta.featured === true,
        path: editorialPath(type, slug),
        url,
        html: body.html,
        toc: body.toc,
        links: body.links,
        words,
        readingMinutes: Math.max(1, Math.round(words / 220)),
        gameSlug: String(meta.game || ''),
        relatedGameSlugs: asList(meta.relatedGames).map(String),
        relatedArticleSlugs: asList(meta.relatedArticles).map(String),
        collectionItems: [],
        reviewMeta: null,
        label,
      };

      if (type === 'collection') {
        entry.collectionItems = asList(meta.games).map((item) => {
          const [gameSlug, ...note] = String(item).split('|');
          return { slug: gameSlug.trim(), note: note.join('|').trim() };
        });
        for (const item of entry.collectionItems) {
          if (!SLUG.test(item.slug) || !item.note) fail(label, `collection game entries need "slug | note" (got "${item.slug}")`);
        }
      }

      if (type === 'review') {
        if (!entry.gameSlug) fail(label, 'a review needs "game"');
        entry.reviewMeta = {
          basis: String(meta.reviewBasis || ''),
          strengths: asList(meta.strengths).map(String),
          weaknesses: asList(meta.weaknesses).map(String),
          audience: String(meta.audience || ''),
        };
        if (!entry.reviewMeta.basis) fail(label, 'a review must state its "reviewBasis" (how the game was evaluated)');
        if (!entry.reviewMeta.strengths.length || !entry.reviewMeta.weaknesses.length) {
          fail(label, 'a review needs at least one strength and one weakness');
        }
      }

      entries.push(entry);
    }
  }

  if (errors.length) {
    throw new Error(`[editorial] ${errors.length} problem(s) in editorial content:\n  - ${errors.join('\n  - ')}`);
  }

  // ---- resolve games and links ---------------------------------------------
  const published = [];
  for (const entry of entries) {
    if ((entry.type === 'guide' || entry.type === 'review') && entry.gameSlug) {
      entry.game = gameBySlug.get(entry.gameSlug) || null;
      if (!entry.game) {
        warnings.push(`${entry.label}: game "${entry.gameSlug}" is not in the catalog — not published`);
        continue;
      }
    }
    entry.relatedGames = entry.relatedGameSlugs.map((slug) => gameBySlug.get(slug)).filter(Boolean);
    if (entry.game && !entry.relatedGames.includes(entry.game)) entry.relatedGames.unshift(entry.game);

    if (entry.type === 'collection') {
      entry.items = entry.collectionItems
        .map((item) => ({ game: gameBySlug.get(item.slug), note: item.note }))
        .filter((item) => item.game);
      const dropped = entry.collectionItems.length - entry.items.length;
      if (dropped) warnings.push(`${entry.label}: ${dropped} game(s) not in the catalog were left out`);
      if (entry.items.length < 3) {
        warnings.push(`${entry.label}: fewer than 3 catalog games — collection not published`);
        continue;
      }
      entry.relatedGames = entry.items.map((item) => item.game);
    }
    published.push(entry);
  }

  const byKey = new Map(published.map((entry) => [`${entry.type}:${entry.slug}`, entry]));
  const articleLike = published.filter((entry) => ['article', 'guide', 'review'].includes(entry.type));
  for (const entry of published) {
    entry.relatedArticles = entry.relatedArticleSlugs.map((slug) => {
      const found = ['article', 'guide', 'review'].map((type) => byKey.get(`${type}:${slug}`)).find(Boolean);
      if (!found) throw new Error(`[editorial] ${entry.label}: relatedArticles references unknown or unpublished "${slug}"`);
      return found;
    });
    if (entry.type !== 'page') {
      // Fill with same-category, then same-tag items so every page links onward.
      const extra = articleLike
        .filter((other) => other !== entry && !entry.relatedArticles.includes(other))
        .map((other) => ({
          other,
          score: (other.category === entry.category ? 2 : 0) + other.tags.filter((tag) => entry.tags.includes(tag)).length,
        }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || b.other.published.localeCompare(a.other.published))
        .map((item) => item.other);
      entry.relatedArticles = [...entry.relatedArticles, ...extra].slice(0, 4);
    }
  }

  // Inline links must point at something that exists.
  const known = new Set(['/', '/editorial', '/editorial/collections', ...PUBLIC_PAGES.map((page) => page.path)]);
  for (const entry of published) known.add(entry.path);
  for (const author of authors.values()) known.add(author.path);
  for (const slug of handWrittenGuides) if (slug !== 'index') known.add(`/guides/${slug}`);
  for (const game of games) known.add(game.detailPath.replace(/\/$/, ''));
  const linkErrors = [];
  for (const entry of [...published, ...authors.values()]) {
    for (const href of entry.links || []) {
      if (!href.startsWith('/')) continue;
      const clean = href.split(/[?#]/)[0].replace(/\/$/, '') || '/';
      if (!known.has(clean)) {
        linkErrors.push(`${entry.label || entry.path}: internal link to unknown page ${href}`);
      }
    }
  }
  if (linkErrors.length) throw new Error(`[editorial] broken internal links:\n  - ${linkErrors.join('\n  - ')}`);

  const order = (a, b) => b.published.localeCompare(a.published) || a.title.localeCompare(b.title);
  const pick = (type) => published.filter((entry) => entry.type === type).sort(order);

  const result = {
    authors: [...authors.values()],
    guides: pick('guide'),
    articles: pick('article'),
    reviews: pick('review'),
    collections: pick('collection'),
    pages: published.filter((entry) => entry.type === 'page').sort((a, b) => a.title.localeCompare(b.title)),
    warnings,
  };
  result.all = [...result.guides, ...result.articles, ...result.reviews, ...result.collections, ...result.pages];
  return result;
}

/** Entries that mention a game (guides, reviews, articles, collections). */
export function editorialForGame(editorial, game) {
  if (!editorial) return [];
  return [...editorial.reviews, ...editorial.guides, ...editorial.articles, ...editorial.collections].filter(
    (entry) => entry.index && (entry.relatedGames || []).some((related) => related.slug === game.slug)
  );
}

/**
 * Every indexable editorial URL for the sitemap and llms.txt: entries, author
 * pages, the hub and the collections index (only when it has content).
 */
export function editorialSitemapPages(editorial) {
  if (!editorial || !editorial.all.length) return [];
  const pages = [];
  const dates = editorial.all.map((entry) => entry.updated).sort();
  const latest = dates[dates.length - 1];
  pages.push({
    url: `${ORIGIN}/editorial`,
    title: 'GlitchRealm Editorial',
    description: 'Guides, articles and curated collections about browser games, from the GlitchRealm team.',
    lastmod: latest,
    changefreq: 'weekly',
    priority: '0.8',
  });
  if (editorial.collections.length >= 2) {
    pages.push({
      url: `${ORIGIN}/editorial/collections`,
      title: 'Curated Game Collections',
      description: 'Hand-picked groups of GlitchRealm games for short sessions, keyboard play, touch screens and more.',
      lastmod: latest,
      changefreq: 'weekly',
      priority: '0.7',
    });
  }
  for (const entry of editorial.all) {
    if (!entry.index) continue;
    pages.push({
      url: entry.url,
      title: entry.title,
      description: entry.description,
      lastmod: entry.updated,
      changefreq: entry.type === 'page' ? 'yearly' : 'monthly',
      priority: entry.type === 'page' ? '0.4' : entry.type === 'collection' ? '0.6' : '0.7',
    });
  }
  for (const author of editorial.authors) {
    if (!author.index) continue;
    pages.push({
      url: author.url,
      title: author.name,
      description: author.description,
      lastmod: latest,
      changefreq: 'yearly',
      priority: '0.3',
    });
  }
  return pages;
}
