/**
 * GlitchRealm Cookie Consent Banner & Preferences Modal
 * Self-contained — injects its own HTML + CSS, no external dependencies.
 * Stores consent in localStorage under key "gr_cookie_consent".
 *
 * On the main site, analytics and advertising are separate optional choices.
 * Keep the existing consent model on the other sites that share this script.
 *
 * Exposes:
 *   window.openConsentManager()  — open the full preferences modal
 *   window.getCookieConsent()    — returns stored consent object or null
 *   window.getEffectiveCookieConsent() — includes applicable defaults and GPC
 */
(function () {
  'use strict';

  /* guard against double-execution (footer.html + direct tag) */
  if (window.__grCookieConsentLoaded) return;
  window.__grCookieConsentLoaded = true;

  /* ── constants ─────────────────────────────────────────── */
  var STORAGE_KEY = 'gr_cookie_consent';
  var optionalAnalytics = location.origin === 'https://glitchrealm.ca';
  var CONSENT_VERSION = optionalAnalytics ? 2 : 1;
  // This script marker is only emitted in approved production GA4 builds.
  var analyticsBootstrap = optionalAnalytics ? document.querySelector('script[data-analytics-page]') : null;
  var regionalModel = Boolean(analyticsBootstrap);
  var navigation = regionalModel ? window.performance?.getEntriesByType?.('navigation')?.[0] : null;
  var timing = navigation?.serverTiming || [];
  var regionTiming = timing.find(function (entry) {
    return entry.name === 'gr-analytics-optin' || entry.name === 'gr-analytics-optout' || entry.name === 'gr-gpc';
  });
  var detectedRegion = regionTiming?.description || 'Not available';
  var regionalDefault = Boolean(analyticsBootstrap?.hasAttribute('data-analytics-regional-model') &&
    navigation?.transferSize > 0 && !navigation.workerStart &&
    navigation.deliveryType !== 'cache' && (!navigation.responseStatus || navigation.responseStatus === 200) &&
    !timing.some(function (entry) { return entry.name === 'gr-analytics-optin'; }) &&
    timing.filter(function (entry) { return entry.name === 'gr-analytics-optout'; }).length === 1);

  function gpcEnabled() {
    return optionalAnalytics && (navigator.globalPrivacyControl === true ||
      timing.some(function (entry) { return entry.name === 'gr-gpc'; }));
  }

  /* ── helpers ───────────────────────────────────────────── */
  function getConsent() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (obj && (obj.version === CONSENT_VERSION || (optionalAnalytics && obj.version === 1))) {
        // A former essential setting was not an explicit analytics choice.
        obj.analytics = !optionalAnalytics || (obj.version === 2 && obj.analytics === true);
        return obj;
      }
      return null;
    } catch (e) { return null; }
  }

  function getEffectiveConsent() {
    if (gpcEnabled()) return { analytics: false, advertising: false, source: 'gpc' };
    var choice = getConsent();
    if (choice?.version === CONSENT_VERSION) {
      return { analytics: choice.analytics, advertising: choice.advertising === true, source: 'selection' };
    }
    return {
      analytics: regionalDefault,
      advertising: choice?.advertising === true,
      source: regionalDefault ? 'regional-default' : 'opt-in-required'
    };
  }

  function saveConsent(advertising, analytics) {
    var obj = {
      version: CONSENT_VERSION,
      essential: true,
      analytics: !optionalAnalytics || analytics === true,
      advertising: !!advertising,
      timestamp: new Date().toISOString()
    };
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(obj)); } catch (e) { /* quota */ }
    try { window.dispatchEvent(new CustomEvent('gr:consentchange', { detail: obj })); } catch (e) { /* ignore */ }
    if (!optionalAnalytics && !googleCmpActive()) updateGoogleConsent(obj.advertising);
    return obj;
  }

  /* ── Google Consent Mode v2 bridge ─────────────────────── */
  /* Advertising storage stays denied until the visitor accepts. The default
     is declared inline in each page's <head>, before the AdSense loader. */
  function updateGoogleConsent(advertising) {
    var state = advertising ? 'granted' : 'denied';
    window.dataLayer = window.dataLayer || [];
    window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
    try {
      var preferences = {
        ad_storage: state,
        ad_user_data: state,
        ad_personalization: state
      };
      // The main site's GA4 sender owns its analytics_storage state.
      if (!optionalAnalytics) preferences.analytics_storage = 'granted';
      window.gtag('consent', 'update', preferences);
    } catch (e) { /* ignore */ }
  }

  /* ── expose global helpers ─────────────────────────────── */
  window.getCookieConsent = getConsent;
  window.getEffectiveCookieConsent = getEffectiveConsent;

  window.addEventListener('pageshow', function (event) {
    if (!event.persisted || !regionalDefault) return;
    // A restored page cannot establish the visitor's current region.
    regionalDefault = false;
    updateBannerNotice();
    window.dispatchEvent(new CustomEvent('gr:consentchange'));
  });

  var style = document.createElement('style');
  style.textContent = `
    .gr-consent-surface {
      --gr-consent-bg: #fff;
      --gr-consent-divider: #dadce0;
      --gr-consent-fg: #202124;
      --gr-consent-muted: #5f6368;
      --gr-consent-accent: #1967d2;
      box-sizing: border-box;
      color-scheme: light;
      color: var(--gr-consent-fg);
      background: var(--gr-consent-bg);
      font: 400 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      text-align: start;
      letter-spacing: normal;
      text-shadow: none;
    }
    .gr-consent-surface *, .gr-consent-surface *::before, .gr-consent-surface *::after { box-sizing: border-box; }
    .gr-consent-surface :focus-visible { outline: 2px solid var(--gr-consent-accent); outline-offset: 3px; }
    .gr-consent-surface a { color: var(--gr-consent-accent); text-decoration: underline; text-underline-offset: 3px; font-weight: 400; white-space: nowrap; }
    .gr-consent-surface button {
      min-block-size: 44px;
      border: 1px solid var(--gr-consent-accent);
      border-radius: 999px;
      padding: 10px 22px;
      background: transparent;
      color: var(--gr-consent-accent);
      font: inherit;
      font-weight: 600;
      line-height: 1.4;
      text-align: center;
      text-transform: none;
      letter-spacing: normal;
      box-shadow: none;
      cursor: pointer;
    }
    .gr-consent-surface button[hidden] { display: none; }
    .gr-consent-surface button:hover:not(:disabled) { background: #f0f5fc; }
    .gr-consent-surface button.gr-consent-primary { background: var(--gr-consent-accent); color: #fff; }
    .gr-consent-surface button.gr-consent-primary:hover:not(:disabled) { background: #1557b0; border-color: #1557b0; }
    .gr-consent-surface button:disabled { opacity: .5; cursor: not-allowed; }

    #gr-cookie-bar {
      position: fixed;
      z-index: 100000;
      inset-inline: 0;
      inset-block-end: 0;
      max-block-size: 100%;
      max-block-size: 100dvh;
      overflow: auto;
      border: 0;
      border-block-start: 1px solid var(--gr-consent-divider);
      border-radius: 0;
      padding: 24px max(32px, calc((100vw - 1200px) / 2));
      padding-block-end: max(24px, env(safe-area-inset-bottom));
      box-shadow: 0 -2px 12px #0000000a;
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 24px 48px;
    }
    #gr-cookie-bar.visible { display: flex; }
    #gr-cookie-bar:has(~ #gr-consent-overlay[open]) { visibility: hidden; }
    #gr-cookie-bar > div:first-child { flex: 1 1 480px; max-inline-size: 66ch; }
    #gr-cookie-bar h2, #gr-consent-modal h2 {
      margin: 0;
      color: var(--gr-consent-fg);
      font: 600 18px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      text-transform: none;
      letter-spacing: -.02em;
      text-shadow: none;
    }
    .gr-consent-copy { margin: 8px 0 0; color: var(--gr-consent-muted); }
    .gr-consent-region { margin: 12px 0 0; color: var(--gr-consent-muted); font-size: 12px; }
    .gr-consent-region strong { color: inherit; font-weight: 400; }
    #gr-cookie-bar .gr-consent-region { margin-block-start: 6px; }
    .gr-consent-actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
    #gr-cookie-bar .gr-consent-actions { flex: 0 0 auto; justify-content: end; }
    #gr-cb-accept, #gr-cb-reject { min-inline-size: 124px; }
    #gr-cookie-bar #gr-cb-prefs { border-color: transparent; padding-inline: 12px; }

    #gr-consent-overlay {
      inline-size: min(560px, calc(100% - 40px));
      max-inline-size: none;
      max-block-size: calc(100% - 40px);
      max-block-size: calc(100dvh - 40px);
      margin: auto;
      padding: 0;
      border: 1px solid var(--gr-consent-divider);
      border-radius: 20px;
      overflow: hidden;
      box-shadow: 0 16px 48px #00000026;
    }
    #gr-consent-overlay::backdrop { background: #20212466; }
    #gr-consent-modal { display: flex; flex-direction: column; max-block-size: calc(100vh - 42px); max-block-size: calc(100dvh - 42px); }
    #gr-consent-modal h2 { font-size: 24px; font-weight: 500; }
    .gr-consent-scroll { min-block-size: 0; overflow: auto; overscroll-behavior: contain; }
    .gr-consent-header { padding: 28px 32px 24px; }
    .gr-consent-heading { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
    .gr-consent-surface .gr-consent-close {
      flex: 0 0 44px;
      margin-inline-end: -12px;
      border-color: transparent;
      padding: 0;
      color: var(--gr-consent-muted);
      font-size: 28px;
      font-weight: 400;
      line-height: 1;
    }
    .gr-consent-categories { margin-inline: 32px; border-block-start: 1px solid var(--gr-consent-divider); }
    .gr-consent-row { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding-block: 22px; }
    .gr-consent-row + .gr-consent-row { border-block-start: 1px solid var(--gr-consent-divider); }
    .gr-consent-label { color: var(--gr-consent-fg); font-size: 15px; font-weight: 600; }
    .gr-consent-description { margin: 6px 0 0; color: var(--gr-consent-muted); }
    .gr-consent-required { flex: 0 0 auto; color: var(--gr-consent-muted); font-size: 12px; }
    .gr-consent-switch { position: relative; display: grid; flex: 0 0 48px; min-block-size: 44px; place-items: center; }
    .gr-consent-switch input { position: absolute; inset: 0; inline-size: 100%; block-size: 100%; opacity: 0; margin: 0; cursor: pointer; }
    .gr-consent-switch input:disabled { cursor: not-allowed; }
    .gr-consent-track { display: block; position: relative; inline-size: 44px; block-size: 26px; border: 1px solid #80868b; border-radius: 999px; background: #80868b; pointer-events: none; }
    .gr-consent-track::after { content: ""; position: absolute; inset-block-start: 2px; inset-inline-start: 2px; inline-size: 20px; block-size: 20px; border-radius: 50%; background: #fff; }
    .gr-consent-switch input:checked + .gr-consent-track { border-color: var(--gr-consent-accent); background: var(--gr-consent-accent); }
    .gr-consent-switch input:checked + .gr-consent-track::after { inset-inline-start: 20px; }
    .gr-consent-switch input:focus-visible + .gr-consent-track { outline: 2px solid var(--gr-consent-accent); outline-offset: 3px; }
    .gr-consent-switch input:disabled + .gr-consent-track { opacity: .5; }
    @media (forced-colors: active) {
      .gr-consent-track { forced-color-adjust: none; background: Canvas; border-color: ButtonText; }
      .gr-consent-track::after { background: ButtonText; }
      .gr-consent-switch input:checked + .gr-consent-track { background: Highlight; border-color: Highlight; }
      .gr-consent-switch input:checked + .gr-consent-track::after { background: HighlightText; }
    }
    #gr-consent-modal .gr-consent-actions { padding: 20px 32px; border-block-start: 1px solid var(--gr-consent-divider); gap: 8px; }
    #gr-consent-modal .gr-consent-actions button { padding-inline: 16px; }
    #gr-cc-save { margin-inline-start: auto; }

    @media (max-width: 1100px) {
      #gr-cookie-bar.visible { flex-wrap: wrap; gap: 20px; }
      #gr-cookie-bar > div:first-child { flex-basis: 100%; max-inline-size: 80ch; }
      #gr-cookie-bar .gr-consent-actions { justify-content: start; }
    }
    @media (max-width: 540px) {
      #gr-cookie-bar { padding: 20px; padding-block-end: max(20px, env(safe-area-inset-bottom)); }
      #gr-cookie-bar .gr-consent-actions { inline-size: 100%; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
      #gr-cookie-bar .gr-consent-actions button { min-inline-size: 0; padding-inline: 12px; }
      #gr-cookie-bar #gr-cb-prefs { grid-column: 1 / -1; }
      #gr-consent-overlay { inline-size: calc(100% - 24px); max-block-size: calc(100dvh - 24px); border-radius: 16px; }
      #gr-consent-modal { max-block-size: calc(100dvh - 26px); }
      .gr-consent-header { padding: 20px 24px; }
      .gr-consent-categories { margin-inline: 24px; }
      .gr-consent-row { gap: 16px; padding-block: 20px; }
      #gr-consent-modal .gr-consent-actions { padding: 16px 24px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      #gr-consent-modal .gr-consent-actions button { padding-inline: 8px; }
      #gr-cc-save { grid-column: 1 / -1; margin-inline-start: 0; }
    }
    @media (max-height: 340px) {
      #gr-consent-overlay { overflow: auto; }
      #gr-consent-modal { max-block-size: none; }
    }
  `;
  document.head.appendChild(style);

  var legalLink = optionalAnalytics
    ? '<a href="https://legal.glitchrealm.ca/">Legal Center</a>'
    : '<a href="https://legal.glitchrealm.ca/cookie-policy">Learn more</a>';
  var regionNotice = optionalAnalytics
    ? '<p class="gr-consent-region">Detected region: <strong data-gr-consent-region></strong></p>'
    : '';
  var rejectLabel = optionalAnalytics ? 'Reject optional' : 'Reject ads';
  var analyticsDescription = 'Helps us understand how people discover and play games.';
  var advertisingDescription = optionalAnalytics
    ? 'Saves a choice for future ads. No ads run today.'
    : 'Personalized ads that help fund GlitchRealm (e.g., Google AdSense).';
  var wrapper = document.createElement('div');
  wrapper.innerHTML = `
    <section id="gr-cookie-bar" class="gr-consent-surface" aria-labelledby="gr-cookie-heading">
      <div>
        <h2 id="gr-cookie-heading">Your privacy choices</h2>
        <p class="gr-consent-copy"><span id="gr-cookie-notice">${optionalAnalytics
          ? 'Choose whether to allow optional analytics. You can change your choice anytime.'
          : 'We use cookies to keep the site running and improve your experience.'}</span> ${legalLink}</p>
        ${regionNotice}
      </div>
      <div class="gr-consent-actions">
        <button type="button" id="gr-cb-accept">Accept all</button>
        <button type="button" id="gr-cb-reject">${rejectLabel}</button>
        <button type="button" id="gr-cb-prefs">Manage preferences</button>
      </div>
    </section>

    <dialog id="gr-consent-overlay" class="gr-consent-surface" aria-labelledby="gr-consent-title">
      <div id="gr-consent-modal">
        <div class="gr-consent-scroll">
          <header class="gr-consent-header">
            <div class="gr-consent-heading">
              <h2 id="gr-consent-title" tabindex="-1">Cookie preferences</h2>
              <button type="button" id="gr-cc-close" class="gr-consent-close" aria-label="Close preferences"><span aria-hidden="true">&times;</span></button>
            </div>
            <p class="gr-consent-copy">Choose what to allow on this device. ${legalLink}</p>
            ${regionNotice}
          </header>
          <div class="gr-consent-categories">
            <div class="gr-consent-row">
              <div>
                <div class="gr-consent-label">Essential</div>
                <p class="gr-consent-description">Required for sign-in, security, and site settings${optionalAnalytics ? '.' : ', plus first-party usage analytics.'}</p>
              </div>
              <span class="gr-consent-required">Always on</span>
            </div>
            ${optionalAnalytics ? `
              <div class="gr-consent-row">
                <div>
                  <label class="gr-consent-label" for="gr-cc-analytics">Analytics</label>
                  <p class="gr-consent-description" id="gr-cc-analytics-help">${analyticsDescription}</p>
                </div>
                <div class="gr-consent-switch">
                  <input type="checkbox" role="switch" id="gr-cc-analytics" aria-describedby="gr-cc-analytics-help">
                  <span class="gr-consent-track" aria-hidden="true"></span>
                </div>
              </div>` : ''}
            <div class="gr-consent-row">
              <div>
                <label class="gr-consent-label" for="gr-cc-advertising">Advertising</label>
                <p class="gr-consent-description" id="gr-cc-advertising-help">${advertisingDescription}</p>
              </div>
              <div class="gr-consent-switch">
                <input type="checkbox" role="switch" id="gr-cc-advertising" aria-describedby="gr-cc-advertising-help">
                <span class="gr-consent-track" aria-hidden="true"></span>
              </div>
            </div>
          </div>
        </div>
        <div class="gr-consent-actions">
          <button type="button" id="gr-cc-reject-all">${rejectLabel}</button>
          <button type="button" id="gr-cc-accept-all">Accept all</button>
          <button type="button" id="gr-cc-save" class="gr-consent-primary">Save preferences</button>
        </div>
      </div>
    </dialog>
  `;

  document.body.appendChild(wrapper);

  var bar = document.getElementById('gr-cookie-bar');
  var dialog = document.getElementById('gr-consent-overlay');
  var chkAds = document.getElementById('gr-cc-advertising');
  var chkAnalytics = document.getElementById('gr-cc-analytics');
  var returnFocus;

  // The game player reserves room for the notice without guessing its wrapped height.
  if (window.ResizeObserver && document.querySelector('.gr-player, .tester-player-stack')) {
    new ResizeObserver(function () {
      var top = bar.getBoundingClientRect().top;
      if (bar.classList.contains('visible')) {
        document.documentElement.style.setProperty('--gr-consent-clearance', (window.innerHeight - top) + 'px');
      }
    }).observe(bar);
  }

  function updateRegionDisplay() {
    if (!optionalAnalytics) return;
    var code = detectedRegion;
    var region = 'Not available';
    if (/^[A-Z]{2}(?:-[A-Z0-9]{1,3})?$/.test(code) && !code.startsWith('ZZ')) {
      var country = Intl.DisplayNames && new Intl.DisplayNames(['en'], {
        type: 'region', fallback: 'none'
      }).of(code.slice(0, 2));
      region = country && country !== code ? country + ' (' + code + ')' : code;
    }
    wrapper.querySelectorAll('[data-gr-consent-region]').forEach(function (element) {
      element.textContent = region;
    });
  }
  updateRegionDisplay();

  function updateBannerNotice() {
    if (!optionalAnalytics) return;
    var effective = getEffectiveConsent();
    if (!regionalModel && effective.source !== 'gpc') return;
    document.getElementById('gr-cookie-notice').textContent = effective.source === 'gpc'
      ? 'Your browser’s Global Privacy Control keeps optional tracking off.'
      : effective.source === 'regional-default'
        ? 'Analytics is on by default. You can turn it off anytime.'
        : 'Allow optional analytics to help us improve GlitchRealm.';
    document.getElementById('gr-cb-reject').hidden = effective.source === 'regional-default';
    document.getElementById('gr-cb-accept').disabled = effective.source === 'gpc';
  }
  updateBannerNotice();

  /* ── actions ───────────────────────────────────────────── */
  function markConsentUiReady() {
    window.__grConsentUiReady = true;
    window.dispatchEvent(new CustomEvent('gr:consentready'));
  }
  function hideBar() { bar.classList.remove('visible'); }
  function showBar() {
    requestAnimationFrame(function () {
      bar.classList.add('visible');
      // Let the notice reach a rendered frame before the Analytics sender may
      // act on a regional default. Explicit saved choices do not need a prompt.
      requestAnimationFrame(markConsentUiReady);
    });
  }
  function openModal() {
    if (dialog.open) return;
    returnFocus = document.activeElement;
    var c = optionalAnalytics ? getEffectiveConsent() : getConsent();
    chkAds.checked = c?.advertising === true;
    chkAds.disabled = gpcEnabled();
    if (chkAnalytics) {
      document.getElementById('gr-cc-accept-all').disabled = chkAds.disabled;
      chkAnalytics.checked = c?.analytics === true;
      chkAnalytics.disabled = gpcEnabled();
      document.getElementById('gr-cc-analytics-help').textContent = chkAnalytics.disabled
        ? 'Your browser’s Global Privacy Control keeps analytics off.'
        : analyticsDescription;
      document.getElementById('gr-cc-advertising-help').textContent = chkAds.disabled
        ? 'Your browser’s Global Privacy Control keeps advertising off.'
        : advertisingDescription;
    }
    dialog.showModal();
    document.getElementById('gr-consent-title').focus();
  }
  function closeModal() {
    if (dialog.open) dialog.close();
  }
  dialog.addEventListener('close', function () {
    if (returnFocus?.offsetWidth && (!bar.contains(returnFocus) || bar.classList.contains('visible'))) {
      returnFocus.focus({ preventScroll: true });
    } else {
      document.querySelector('[onclick*="openConsentManager"]')?.focus({ preventScroll: true });
    }
  });

  function accept(advertising, analytics) {
    if (gpcEnabled()) advertising = analytics = false;
    saveConsent(advertising, analytics);
    hideBar();
    closeModal();
  }

  /* ── event listeners ───────────────────────────────────── */
  document.getElementById('gr-cb-accept').addEventListener('click', function () { accept(true, true); });
  document.getElementById('gr-cb-reject').addEventListener('click', function () { accept(false, false); });
  document.getElementById('gr-cb-prefs').addEventListener('click', function () { openModal(); });

  document.getElementById('gr-cc-save').addEventListener('click', function () {
    accept(chkAds.checked, chkAnalytics?.checked);
  });
  document.getElementById('gr-cc-accept-all').addEventListener('click', function () {
    chkAds.checked = true;
    accept(true, true);
  });
  document.getElementById('gr-cc-reject-all').addEventListener('click', function () {
    chkAds.checked = false;
    accept(false, false);
  });

  document.getElementById('gr-cc-close').addEventListener('click', closeModal);
  dialog.addEventListener('cancel', function (event) {
    event.preventDefault();
    closeModal();
  });
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) closeModal();
  });
  dialog.addEventListener('keydown', function (event) {
    if (event.key !== 'Tab') return;
    var first = document.getElementById('gr-cc-close');
    var last = document.getElementById('gr-cc-save');
    if (event.shiftKey && (event.target === first || event.target.id === 'gr-consent-title')) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first.focus();
    }
  });

  /* ── expose global open function (footer "Manage Consent" link) ── */
  window.openConsentManager = function () {
    openModal();
  };

  /* ── Google CMP (Funding Choices) detection ───────────── */
  /* Google's own consent message covers the EEA, UK and Switzerland. When it
     is active it must be the only prompt on the page: a second first-party
     banner would ask twice and look broken to a reviewer. Funding Choices
     injects #googlefcPresent when it renders a message, so we step aside
     there and let Google collect the choice directly. */
  function googleCmpActive() {
    if (optionalAnalytics) return false;
    if (document.getElementById('googlefcPresent')) return true;
    return !!(window.googlefc && typeof window.googlefc.getConsentData === 'function');
  }

  /* If our bar is already visible when the Google message loads (it can arrive
     a moment later on slow connections), drop ours immediately. */
  function watchForGoogleCmp() {
    if (googleCmpActive()) {
      hideBar();
      // The footer must remain usable for the separate Analytics choice.
      if (!optionalAnalytics) closeModal();
      return true;
    }
    return false;
  }

  /* ── boot: show bar if no consent stored ──────────────── */
  var storedConsent = getConsent();
  if (storedConsent && !optionalAnalytics && !googleCmpActive()) {
    updateGoogleConsent(!!storedConsent.advertising);
  }
  if (optionalAnalytics) {
    if (storedConsent?.version !== CONSENT_VERSION) showBar();
    else markConsentUiReady();
    return;
  }
  if (watchForGoogleCmp() || storedConsent?.version === CONSENT_VERSION) {
    /* Google's CMP owns this visitor's choice; nothing to do. */
  } else {
    /* Give a slow CMP a moment to appear before we claim the screen. */
    var tries = 0;
    var timer = setInterval(function () {
      if (watchForGoogleCmp()) {
        clearInterval(timer);
        return;
      }
      tries += 1;
      if (tries >= 8) {
        clearInterval(timer);
        showBar();
      }
    }, 150);
  }

  /* Late-arriving Google message: hide our bar whenever it shows up. */
  try {
    var observer = new MutationObserver(function () {
      if (watchForGoogleCmp()) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(function () { observer.disconnect(); }, 15000);
  } catch (e) { /* no MutationObserver */ }
})();
