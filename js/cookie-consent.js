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
  var detectedRegion = (timing.find(function (entry) {
    return entry.name === 'gr-analytics-optin' || entry.name === 'gr-analytics-optout';
  }) || {}).description || 'Not available';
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

  /* ── inject styles ─────────────────────────────────────── */
  var style = document.createElement('style');
  style.textContent = [
    /* -- banner bar ------------------------------------------------- */
    '#gr-cookie-bar{',
      'position:fixed;bottom:0;left:0;right:0;z-index:100000;',
      'background:linear-gradient(135deg,rgba(10,17,27,.99),rgba(14,24,36,.98));border-top:1px solid rgba(0,255,249,.42);',
      'padding:13px clamp(16px,4vw,48px);display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;',
      'font-family:Rajdhani,sans-serif;font-size:.96rem;color:#e6f2f5;',
      'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);',
      'box-shadow:0 -14px 36px rgba(0,0,0,.32);',
      'transform:translateY(100%);opacity:0;transition:transform .2s ease,opacity .2s ease,visibility .2s;visibility:hidden;',
    '}',
    '#gr-cookie-bar.visible{transform:translateY(0);opacity:1;visibility:visible;}',
    '#gr-cookie-bar a{color:#00fff9;text-decoration:underline;}',
    '#gr-cookie-bar :focus-visible,#gr-consent-modal button:focus-visible{outline:2px solid #fff;outline-offset:3px;}',
    '#gr-cookie-bar button{',
      'border:none;border-radius:8px;padding:9px 19px;cursor:pointer;font-family:inherit;font-weight:700;font-size:.88rem;transition:background .2s,box-shadow .2s,transform .2s;',
    '}',
    '#gr-cb-accept{background:#00fff9;color:#0a0a0a;}',
    '#gr-cb-accept:hover{box-shadow:0 0 16px rgba(0,255,249,.45);transform:translateY(-1px);}',
    '#gr-cb-reject{background:transparent;color:#00fff9;border:1px solid #00fff9;}',
    '#gr-cb-reject:hover{background:rgba(0,255,249,.1);}',
    '#gr-cb-prefs{background:transparent;color:#aaa;border:1px solid #444;}',
    '#gr-cb-prefs:hover{border-color:#00fff9;color:#00fff9;}',

    /* -- modal overlay ---------------------------------------------- */
    '#gr-consent-overlay{',
      'position:fixed;inset:0;z-index:100001;background:rgba(2,6,12,.78);',
      'display:none;align-items:center;justify-content:center;padding:20px;',
      'backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);',
    '}',
    '#gr-consent-overlay.open{display:flex;}',

    /* -- modal ------------------------------------------------------ */
    '#gr-consent-modal{',
      'background:#0e1621;border:1px solid rgba(0,255,249,.35);border-radius:18px;',
      'max-width:520px;width:100%;padding:30px clamp(22px,5vw,34px);color:#e4eef1;font-family:Rajdhani,sans-serif;',
      'box-shadow:0 24px 80px rgba(0,0,0,.55),0 0 28px rgba(0,255,249,.08);max-height:90vh;overflow-y:auto;',
    '}',
    '#gr-consent-modal h2{',
      'margin:0 0 7px;font-size:1.42rem;color:#f4fbfc;font-family:Orbitron,monospace;letter-spacing:.04em;',
    '}',
    '#gr-consent-modal p.subtitle{margin:0 0 18px;font-size:.9rem;color:#aebfc7;line-height:1.45;}',
    '.gr-region{margin:0 0 16px;padding:10px 13px;border:1px solid rgba(0,255,249,.2);border-radius:9px;background:rgba(0,255,249,.065);color:#b9c7cd;font-size:.82rem;}',
    '.gr-region strong{color:#00fff9;font-weight:700;}',

    /* category rows */
    '.gr-cc-row{',
      'display:flex;align-items:center;justify-content:space-between;',
      'padding:14px 12px;border:1px solid rgba(255,255,255,.075);border-radius:10px;margin-top:9px;',
    '}',
    '.gr-cc-row:last-of-type{border-bottom:none;}',
    '.gr-cc-label{font-weight:700;font-size:1rem;color:#f2f7f8;}',
    '.gr-cc-desc{font-size:.84rem;color:#aebdc4;margin-top:3px;line-height:1.35;max-width:34rem;}',

    /* toggle switch */
    '.gr-toggle{position:relative;width:44px;height:24px;flex-shrink:0;cursor:pointer;}',
    '.gr-toggle input{opacity:0;width:0;height:0;}',
    '.gr-toggle .slider{',
      'position:absolute;inset:0;background:#333;border-radius:24px;transition:background .2s;',
    '}',
    '.gr-toggle .slider::after{',
      'content:"";position:absolute;left:3px;top:3px;width:18px;height:18px;',
      'background:#888;border-radius:50%;transition:transform .2s,background .2s;',
    '}',
    '.gr-toggle input:checked + .slider{background:rgba(0,255,249,.25);}',
    '.gr-toggle input:checked + .slider::after{transform:translateX(20px);background:#00fff9;}',
    '.gr-toggle input:focus-visible + .slider{outline:2px solid #00fff9;outline-offset:3px;}',
    '.gr-toggle input:disabled + .slider{opacity:.5;cursor:not-allowed;}',

    /* modal buttons */
    '.gr-cc-actions{display:flex;gap:10px;margin-top:22px;flex-wrap:wrap;border-top:1px solid rgba(255,255,255,.08);padding-top:18px;}',
    '.gr-cc-actions button{flex:1;min-width:110px;padding:10px 0;border:none;border-radius:8px;cursor:pointer;font-family:inherit;font-weight:700;font-size:.92rem;transition:background .2s,box-shadow .2s;}',
    '#gr-cc-save{background:#00fff9;color:#0a0a0a;}',
    '#gr-cc-save:hover{box-shadow:0 0 14px rgba(0,255,249,.45);}',
    '#gr-cc-accept-all{background:transparent;color:#00fff9;border:1px solid #00fff9;}',
    '#gr-cc-accept-all:hover{background:rgba(0,255,249,.1);}',
    '#gr-cc-reject-all{background:transparent;color:#aaa;border:1px solid #444;}',
    '#gr-cc-reject-all:hover{border-color:#00fff9;color:#00fff9;}',

    /* responsive */
    '@media (max-width:540px){',
      /* Compact bar on phones: one short line of text with the three buttons
         in a single row. A tall stacked bar covered half the first screen and
         appearing late hurt Lighthouse Speed Index on mobile. */
      '#gr-cookie-bar{gap:6px 8px;padding:8px 10px;font-size:.8rem;line-height:1.3;text-align:center;}',
      '#gr-cookie-bar>span{flex:1 1 100%;}',
      '#gr-cookie-bar button{flex:1 1 0;padding:6px 4px;font-size:.82rem;min-height:40px;}',
      '.gr-cc-actions{flex-direction:column;}',
    '}',
    '@media (prefers-reduced-motion:reduce){#gr-cookie-bar,.gr-toggle .slider,.gr-toggle .slider::after{transition:none;}}'
  ].join('');
  document.head.appendChild(style);

  /* ── inject HTML ───────────────────────────────────────── */
  var wrapper = document.createElement('div');
  wrapper.innerHTML = [
    /* ---- bottom bar ---- */
    '<div id="gr-cookie-bar" role="region" aria-label="Cookie choices">',
      '<span><span id="gr-cookie-notice">' + (optionalAnalytics
        ? 'Choose whether to allow optional analytics and advertising cookies.'
        : 'We use cookies to keep the site running and improve your experience.') +
        '</span> <a href="https://legal.glitchrealm.ca/' + (optionalAnalytics ? '' : 'cookie-policy') + '">' +
        (optionalAnalytics ? 'Legal Center' : 'Learn more') + '</a></span>',
      '<button id="gr-cb-accept">Accept All</button>',
      '<button id="gr-cb-reject">' + (optionalAnalytics ? 'Reject optional' : 'Reject Ads') + '</button>',
      '<button id="gr-cb-prefs">' + (optionalAnalytics ? 'Modify Preferences' : 'Preferences') + '</button>',
    '</div>',

    /* ---- modal overlay ---- */
    '<div id="gr-consent-overlay" role="dialog" aria-modal="true" aria-label="Cookie preferences">',
      '<div id="gr-consent-modal">',
        '<h2>Cookie Preferences</h2>',
        '<p class="subtitle">Choose which cookies you allow. Essential cookies cannot be disabled.</p>',
        optionalAnalytics ? '<p class="gr-region" aria-live="polite">Detected region: <strong>' + detectedRegion + '</strong></p>' : '',

        /* Essential */
        '<div class="gr-cc-row">',
          '<div>',
            '<div class="gr-cc-label">Essential</div>',
            '<div class="gr-cc-desc">Authentication, security, and site preferences' + (optionalAnalytics ? '.' : ', plus first-party usage analytics.') + '</div>',
          '</div>',
          '<label class="gr-toggle"><input type="checkbox" checked disabled><span class="slider"></span></label>',
        '</div>',

        optionalAnalytics ? [
          '<div class="gr-cc-row">',
            '<div>',
              '<div class="gr-cc-label" id="gr-cc-analytics-label">Analytics</div>',
              '<div class="gr-cc-desc" id="gr-cc-analytics-help">Helps us understand game discovery, player use, and giveaways.</div>',
            '</div>',
            '<label class="gr-toggle"><input type="checkbox" id="gr-cc-analytics" aria-labelledby="gr-cc-analytics-label" aria-describedby="gr-cc-analytics-help"><span class="slider"></span></label>',
          '</div>'
        ].join('') : '',

        /* Advertising */
        '<div class="gr-cc-row">',
          '<div>',
            '<div class="gr-cc-label">Advertising</div>',
            '<div class="gr-cc-desc" id="gr-cc-advertising-help">' + (optionalAnalytics
              ? 'Save a preference for future ads. GlitchRealm does not currently serve ads.'
              : 'Personalized ads that help fund GlitchRealm (e.g., Google AdSense).') + '</div>',
          '</div>',
          '<label class="gr-toggle"><input type="checkbox" id="gr-cc-advertising" aria-label="Advertising" aria-describedby="gr-cc-advertising-help"><span class="slider"></span></label>',
        '</div>',

        /* Actions */
        '<div class="gr-cc-actions">',
          '<button id="gr-cc-save">Save Preferences</button>',
          '<button id="gr-cc-accept-all">Accept All</button>',
          '<button id="gr-cc-reject-all">' + (optionalAnalytics ? 'Reject optional' : 'Reject Ads') + '</button>',
        '</div>',
      '</div>',
    '</div>'
  ].join('');

  document.body.appendChild(wrapper);

  /* ── DOM refs ──────────────────────────────────────────── */
  var bar          = document.getElementById('gr-cookie-bar');
  var overlay      = document.getElementById('gr-consent-overlay');
  var chkAds       = document.getElementById('gr-cc-advertising');
  var chkAnalytics = document.getElementById('gr-cc-analytics');
  var returnFocus;

  function updateBannerNotice() {
    if (!regionalModel) return;
    var effective = getEffectiveConsent();
    document.getElementById('gr-cookie-notice').textContent = effective.source === 'gpc'
      ? 'Your browser’s privacy signal keeps optional analytics off.'
      : effective.source === 'regional-default'
        ? 'GlitchRealm uses optional analytics to improve games. You can turn it off anytime.'
        : 'Allow optional analytics to help GlitchRealm improve games.';
    document.getElementById('gr-cb-reject').hidden = effective.source === 'regional-default';
    document.getElementById('gr-cb-accept').disabled = effective.source === 'gpc';
  }
  updateBannerNotice();

  /* ── actions ───────────────────────────────────────────── */
  function hideBar() { bar.classList.remove('visible'); }
  function showBar() { requestAnimationFrame(function () { bar.classList.add('visible'); }); }
  function openModal() {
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
        : 'Helps us understand game discovery, player use, and giveaways.';
      document.getElementById('gr-cc-advertising-help').textContent = chkAds.disabled
        ? 'Your browser’s Global Privacy Control keeps advertising off.'
        : 'Save a preference for future ads. GlitchRealm does not currently serve ads.';
    }
    overlay.classList.add('open');
    document.getElementById('gr-cc-save').focus();
  }
  function closeModal() {
    if (!overlay.classList.contains('open')) return;
    overlay.classList.remove('open');
    if (returnFocus?.offsetWidth && (!bar.contains(returnFocus) || bar.classList.contains('visible'))) returnFocus.focus();
    else document.querySelector('[onclick*="openConsentManager"]')?.focus();
  }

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

  /* close modal on overlay click */
  overlay.addEventListener('click', function (e) {
    if (e.target === overlay) closeModal();
  });

  /* Escape key closes modal */
  document.addEventListener('keydown', function (e) {
    if (!overlay.classList.contains('open')) return;
    if (e.key === 'Escape') closeModal();
    if (e.key !== 'Tab') return;
    var focusable = overlay.querySelectorAll('input:not(:disabled), button:not(:disabled)');
    var first = focusable[0];
    var last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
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
