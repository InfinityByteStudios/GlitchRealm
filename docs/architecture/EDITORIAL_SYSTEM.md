# GlitchRealm Editorial System

Static, Markdown-driven editorial content built by the existing pipeline
(`scripts/build/build.mjs` → `scripts/build/build-content.mjs`). No CMS, database or new
service.

## Where things live

| Path | Purpose |
| --- | --- |
| `content/editorial/guides/*.md` | Game guides → `/guides/<slug>` (join the four hand-written guides) |
| `content/editorial/articles/*.md` | Articles → `/editorial/articles/<slug>` |
| `content/editorial/reviews/*.md` | Reviews → `/editorial/reviews/<slug>` (none published yet) |
| `content/editorial/collections/*.md` | Curated collections → `/editorial/collections/<slug>` |
| `content/editorial/pages/*.md` | Editorial policies → `/editorial/<slug>` |
| `content/editorial/authors/*.md` | Bylines → `/editorial/authors/<slug>` |
| `scripts/lib/editorial.mjs` | Parse, validate, link and render Markdown |
| `scripts/lib/editorial-render.mjs` | HTML templates, JSON-LD, homepage/catalog fragments |
| `scripts/build/build-editorial.mjs` | Writes pages into `dist/` and fills page markers |
| `css/editorial.css`, `js/editorial.js` | Styling and optional filtering (progressive enhancement) |

`/editorial` is the hub. `/editorial/collections` is generated only when at
least two collections are published. The old `/reviews` route stays retired.

## Front matter

```
---
slug: file-name-without-md
type: article            # optional; must match the folder
title: 10–90 characters
description: 70–200 characters
author: glitchrealm-editorial
published: 2026-12-09
updated: 2026-12-09      # optional, never earlier than published
category: Game Guides    # see CATEGORIES in scripts/lib/editorial.mjs
tags: [one, or, more]
image: /assets/...       # optional; guides/reviews fall back to the game cover
canonical: ...           # optional; must equal the computed URL
index: false             # optional; removes it from the sitemap and adds noindex
draft: true              # optional; excluded from the build
featured: true           # optional; shown first on the hub
relatedGames: [game-slug]
relatedArticles: [slug]
game: game-slug          # guides and reviews: the game it is about
games:                   # collections only
  - game-slug | why it belongs, from the game's own page
---
```

Reviews additionally require `reviewBasis`, `strengths`, `weaknesses` and
optionally `audience`.

## Build behaviour

- Malformed content **fails the build** with a list of every problem (bad
  slug, short description, unknown author, missing image, H1 in the body,
  unsafe link, thin content, broken internal link, …).
- A guide or review whose `game` is not in the catalog is skipped with a
  warning. A collection with fewer than three catalog games is skipped.
  Games are matched by slug (`/game/<slug>/`).
- Markdown is escaped before inline markup is applied; only `/`, `#`,
  `https:` and `mailto:` links are accepted. No raw HTML.
- Sitemap, `llms.txt` and `llms-full.txt` include every indexable entry;
  `check-seo` and `check-content-quality` verify canonicals, one H1, JSON-LD,
  descriptions and that no editorial page carries an AdSense loader while
  `EDITORIAL_ADS_ENABLED` is false.

## Honesty rules (also in the published guidelines)

Only write what a game's own page documents. Do not invent ratings, rankings,
player counts, difficulty, multiplayer or controller support, or claims of
hands-on play. A review must state its `reviewBasis`.
