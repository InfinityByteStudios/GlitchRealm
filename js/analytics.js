/* The only Google Analytics sender on the public main site. No collection
 * before the hostname, page and tester opt-out checks. */
(function () {
  'use strict';

  const measurementId = 'G-736NXB5SK6';
  const origin = 'https://glitchrealm.ca';
  const optOut = 'gr_analytics_opt_out';
  const consentKey = 'gr_cookie_consent';
  const disableGoogle = 'ga-disable-' + measurementId;
  const discoveryKey = 'gr_analytics_discovery';
  const gamePath = /^\/game\/[a-z0-9-]+\/?$/;
  const giveawayPath = /^\/giveaways\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/;
  const normalizePath = (path) => path.replace(/(?:\/index)?\.html$|\/$/g, '') || '/';
  const page = document.currentScript?.dataset.analyticsPage;
  const pathname = location.pathname;
  const isGiveaway = page === 'giveaway' && giveawayPath.test(pathname) && pathname.length <= 108 &&
    document.querySelector('link[rel=canonical]')?.href === origin + pathname;
  if (window.GRAnalytics || location.origin !== origin || !page ||
      (!isGiveaway && normalizePath(pathname) !== normalizePath(page))) return;

  function testerDisabled() {
    if (window.GLITCHREALM_ANALYTICS_DISABLED === true || navigator.webdriver) return true;
    try {
      return localStorage.getItem(optOut) === '1';
    } catch {
      // If the browser denies access to preferences, do not start collection.
      return true;
    }
  }
  if (testerDisabled() || window[disableGoogle]) return;
  let started = false;
  let consentGranted = false;
  let consentEpoch = 0;

  function hasConsent() {
    // The preference UI and sender share the same regional defaults and GPC
    // decision. Missing UI support never bypasses explicit opt-in or GPC.
    if (typeof window.getEffectiveCookieConsent === 'function') {
      return window.getEffectiveCookieConsent().analytics === true;
    }
    if (navigator.globalPrivacyControl === true || window.performance?.getEntriesByType?.('navigation')?.[0]
      ?.serverTiming?.some((entry) => entry.name === 'gr-gpc')) return false;
    try {
      const choice = JSON.parse(localStorage.getItem(consentKey));
      return choice?.version === 2 && choice.analytics === true;
    } catch {
      return false;
    }
  }

  const enums = {
    game_player_type: ['embedded', 'external'],
    game_hosting_type: ['first_party', 'third_party'],
    launch_source: ['home_recommendation', 'featured', 'library', 'category', 'search', 'related', 'direct_game_page', 'external_referral'],
    error_type: ['timeout', 'blocked', 'unavailable', 'other'],
    entry_source: ['home', 'directory', 'detail', 'promotion'],
    content_type: ['article', 'review', 'announcement', 'guide', 'collection', 'promotion'],
  };
  const genres = new Set(['action', 'adventure', 'arcade', 'horror', 'multiplayer', 'platformer',
    'puzzle', 'racing', 'rhythm', 'rpg', 'shooter', 'simulation', 'sports', 'strategy', 'survival']);
  const game = ['game_id', 'game_category', 'game_hosting_type', 'game_player_type', 'launch_source'];
  const fields = {
    game_view: game,
    game_launch: game,
    game_player_open: game,
    game_player_exit: [...game, 'player_duration_seconds'],
    game_fullscreen: game,
    game_external_visit: game,
    game_load_error: [...game, 'error_type'],
    game_share: game,
    game_search: [],
    game_category_select: ['category_name', 'game_category'],
    game_featured_click: game,
    giveaway_view: ['giveaway_id'],
    giveaway_entry_start: ['giveaway_id', 'entry_source'],
    giveaway_verification_requested: ['giveaway_id'],
    giveaway_entry_confirmed: ['giveaway_id'],
    giveaway_share: ['giveaway_id'],
    select_content: ['content_type'],
  };

  function parameter(name, value) {
    if (Object.hasOwn(enums, name)) return enums[name].includes(value) ? value : undefined;
    if (name === 'game_category' || name === 'category_name') return genres.has(value) ? value : undefined;
    if (name === 'player_duration_seconds') {
      return Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
    }
    // Public IDs and catalog category slugs only. Never pass form text,
    // raw URLs, search terms, or private identifiers to this interface.
    if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(value)) return undefined;
    return name === 'game_id' && /^\d+$/.test(value) ? 'game_' + value : value;
  }

  function category(tags) {
    return (tags || '').split('|').map((tag) => tag.trim().toLowerCase()).find((tag) => genres.has(tag));
  }

  function track(name, values = {}) {
    if (!started || window[disableGoogle] || testerDisabled() || !hasConsent() ||
        !Object.hasOwn(fields, name)) return false;
    try {
      if (name !== 'game_view' && name.startsWith('game_')) recordGameView();
      const params = { send_to: measurementId };
      for (const key of fields[name]) {
        const value = parameter(key, values[key]);
        if (value !== undefined) params[key] = value;
      }
      if (fields[name].includes('game_id') && !params.game_id) return false;
      if (fields[name].includes('giveaway_id') && !params.giveaway_id) return false;
      window.gtag('event', name, params);
      return true;
    } catch {
      // Collection must never affect the product interaction.
      return false;
    }
  }

  function referrerOrigin() {
    try {
      const url = new URL(document.referrer);
      return ['https:', 'http:'].includes(url.protocol) ? url.origin : '';
    } catch {
      return '';
    }
  }

  function discoverySource() {
    try {
      const prior = JSON.parse(sessionStorage.getItem(discoveryKey));
      sessionStorage.removeItem(discoveryKey);
      if (prior?.path === normalizePath(pathname) && Date.now() - prior.time < 60_000 &&
          enums.launch_source.includes(prior.source)) return prior;
    } catch { /* optional attribution */ }
    const referrer = referrerOrigin();
    return { source: !referrer ? 'direct_game_page' : referrer !== origin ? 'external_referral' : undefined };
  }

  function contentType(path) {
    if (path.startsWith('/editorial/articles/')) return 'article';
    if (path.startsWith('/editorial/reviews/')) return 'review';
    if (path.startsWith('/guides/')) return 'guide';
    if (path.startsWith('/editorial/collections/')) return 'collection';
    if (path.startsWith('/announcements/')) return 'announcement';
  }

  // Precedence is explicit: a filtered library click belongs to search or
  // category, not both. Scope the cached choice to the selected game path.
  function recordSelection(event) {
    if (!consentGranted || testerDisabled() || !hasConsent()) return;
    const link = event.target.closest?.('a[href]');
    if (!link) return;
    let target;
    try {
      target = new URL(link.href, origin);
    } catch {
      return;
    }
    if (link.closest('#gr-banner-container')) {
      track('select_content', { content_type: 'promotion' });
    } else if (target.origin === origin && link.closest('#editorial-desk, #featured')) {
      const type = contentType(target.pathname);
      if (type) track('select_content', { content_type: type });
    }
    if (target.origin !== origin || !gamePath.test(target.pathname)) return;

    const homeCard = link.closest('#newest-game-card');
    const libraryCard = link.closest('.game-cards .game-card');
    let source;
    if (homeCard) source = homeCard.dataset.slot === 'featured' ? 'featured' : 'home_recommendation';
    else if (link.closest('#relatedGames, .related-games-list')) source = 'related';
    else if (libraryCard) {
      const term = document.querySelector('[data-catalog-filter] input[type=search]')?.value.trim();
      const category = document.querySelector('[data-catalog-filter] [data-genre].is-active')?.dataset.genre ||
        document.getElementById('catalogTagFilter')?.value;
      source = term ? 'search' : category ? 'category' : 'library';
    } else if (pathname === '/' && link.closest('main')) source = 'home_recommendation';
    if (!source) return;
    try {
      sessionStorage.setItem(discoveryKey, JSON.stringify({
        path: normalizePath(target.pathname),
        time: Date.now(),
        source,
        play: link.matches('.play-now-btn, .featured-play-btn'),
      }));
    } catch { /* optional attribution */ }
    if (source === 'featured') {
      track('game_featured_click', { game_id: homeCard.dataset.bakedId, launch_source: source });
    }
  }

  const discovery = hasConsent() && gamePath.test(normalizePath(pathname)) ? discoverySource() : {};
  window.GRAnalytics = Object.freeze({
    track, category, launchSource: discovery.source, initialPlayIntent: discovery.play === true,
    get consentEpoch() { return consentEpoch; },
  });
  const canonicalPath = isGiveaway ? pathname : page;
  const config = {
    page_location: origin + canonicalPath,
    page_referrer: referrerOrigin(),
    page_title: canonicalPath === '/' ? 'GlitchRealm' : canonicalPath,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
  };
  const type = contentType(canonicalPath);
  if (type) config.content_type = type;
  let gameViewSent = false;
  function recordGameView() {
    if (!started || gameViewSent) return;
    const detail = document.querySelector('[data-ga-game-id]');
    if (detail) gameViewSent = track('game_view', {
      game_id: detail.dataset.gaGameId,
      game_category: category(detail.dataset.gaGameTags),
      game_hosting_type: detail.dataset.gaGameHosting,
      launch_source: window.GRAnalytics.launchSource,
    });
  }

  function syncConsent() {
    const allowed = !testerDisabled() && hasConsent();
    window[disableGoogle] = !allowed;
    if (consentGranted === allowed) return;
    consentGranted = allowed;
    consentEpoch += 1;
    if (!allowed) {
      try {
        sessionStorage.removeItem(discoveryKey);
      } catch { /* optional attribution */ }
    }
    window.gtag('consent', 'update', { analytics_storage: allowed ? 'granted' : 'denied' });
    if (!allowed || started) return;
    started = true;
    window.gtag('js', new Date());
    window.gtag('config', measurementId, config);
    const google = document.createElement('script');
    google.async = true;
    google.referrerPolicy = 'no-referrer';
    google.src = 'https://www.googletagmanager.com/gtag/js?id=' + measurementId;
    document.head.appendChild(google);
    recordGameView();
  }

  document.addEventListener('click', recordSelection, { capture: true });
  document.addEventListener('DOMContentLoaded', () => {
    recordGameView();
  }, { once: true });
  window.addEventListener('gr:consentchange', syncConsent);
  window.addEventListener('pageshow', syncConsent);
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key === consentKey || event.key === optOut) syncConsent();
  });
  // The consent UI is injected before this sender by the production build.
  // Wait until an unrecorded visitor has actually been shown the regional
  // notice; saved choices can proceed as soon as the UI reports ready.
  if (window.__grConsentUiReady) syncConsent();
  else window.addEventListener('gr:consentready', syncConsent, { once: true });
})();
