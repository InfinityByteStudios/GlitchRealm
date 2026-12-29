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
    if (!googleCmpActive()) updateGoogleConsent(obj.advertising);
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

  /* ── inject styles ─────────────────────────────────────── */
  var style = document.createElement('style');
  style.textContent = [
    /* -- banner bar ------------------------------------------------- */
    '#gr-cookie-bar{',
      'position:fixed;bottom:0;left:0;right:0;z-index:100000;',
      'background:rgba(10,10,10,.97);border-top:1px solid rgba(0,255,249,.25);',
      'padding:14px 24px;display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;',
      'font-family:Rajdhani,sans-serif;font-size:.95rem;color:#ccc;',
      'backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);',
      'transform:translateY(100%);opacity:0;transition:transform .2s ease,opacity .2s ease,visibility .2s;visibility:hidden;',
    '}',
    '#gr-cookie-bar.visible{transform:translateY(0);opacity:1;visibility:visible;}',
    '#gr-cookie-bar a{color:#00fff9;text-decoration:underline;}',
    '#gr-cookie-bar button{',
      'border:none;border-radius:6px;padding:8px 18px;cursor:pointer;font-family:inherit;font-weight:600;font-size:.9rem;transition:background .2s,box-shadow .2s;',
    '}',
    '#gr-cb-accept{background:#00fff9;color:#0a0a0a;}',
    '#gr-cb-accept:hover{box-shadow:0 0 12px rgba(0,255,249,.5);}',
    '#gr-cb-reject{background:transparent;color:#00fff9;border:1px solid #00fff9;}',
    '#gr-cb-reject:hover{background:rgba(0,255,249,.1);}',
    '#gr-cb-prefs{background:transparent;color:#aaa;border:1px solid #444;}',
    '#gr-cb-prefs:hover{border-color:#00fff9;color:#00fff9;}',

    /* -- modal overlay ---------------------------------------------- */
    '#gr-consent-overlay{',
      'position:fixed;inset:0;z-index:100001;background:rgba(0,0,0,.75);',
      'display:none;align-items:center;justify-content:center;padding:20px;',
      'backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);',
    '}',
    '#gr-consent-overlay.open{display:flex;}',

    /* -- modal ------------------------------------------------------ */
    '#gr-consent-modal{',
      'background:#0e1117;border:1px solid rgba(0,255,249,.3);border-radius:14px;',
      'max-width:480px;width:100%;padding:28px 26px;color:#ddd;font-family:Rajdhani,sans-serif;',
      'box-shadow:0 0 40px rgba(0,255,249,.08);max-height:90vh;overflow-y:auto;',
    '}',
    '#gr-consent-modal h2{',
      'margin:0 0 6px;font-size:1.35rem;color:#00fff9;font-family:Orbitron,monospace;letter-spacing:1px;',
    '}',
    '#gr-consent-modal p.subtitle{margin:0 0 18px;font-size:.88rem;color:#999;}',

    /* category rows */
    '.gr-cc-row{',
      'display:flex;align-items:center;justify-content:space-between;',
      'padding:12px 0;border-bottom:1px solid rgba(255,255,255,.06);',
    '}',
    '.gr-cc-row:last-of-type{border-bottom:none;}',
    '.gr-cc-label{font-weight:600;font-size:.98rem;}',
    '.gr-cc-desc{font-size:.82rem;color:#888;margin-top:2px;}',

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
    '.gr-cc-actions{display:flex;gap:10px;margin-top:20px;flex-wrap:wrap;}',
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
      '#gr-cookie-bar button{flex:1 1 0;padding:6px 4px;font-size:.78rem;}',
      '.gr-cc-actions{flex-direction:column;}',
    '}'
  ].join('');
  document.head.appendChild(style);

  /* ── inject HTML ───────────────────────────────────────── */
  var wrapper = document.createElement('div');
  wrapper.innerHTML = [
    /* ---- bottom bar ---- */
    '<div id="gr-cookie-bar">',
      '<span>' + (optionalAnalytics
        ? 'Choose whether to allow optional analytics and advertising cookies.'
        : 'We use cookies to keep the site running and improve your experience.') +
        ' <a href="https://legal.glitchrealm.ca/cookie-policy">Learn more</a></span>',
      '<button id="gr-cb-accept">Accept All</button>',
      '<button id="gr-cb-reject">' + (optionalAnalytics ? 'Reject optional' : 'Reject Ads') + '</button>',
      '<button id="gr-cb-prefs">Preferences</button>',
    '</div>',

    /* ---- modal overlay ---- */
    '<div id="gr-consent-overlay" role="dialog" aria-label="Cookie preferences">',
      '<div id="gr-consent-modal">',
        '<h2>Cookie Preferences</h2>',
        '<p class="subtitle">Choose which cookies you allow. Essential cookies cannot be disabled.</p>',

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
            '<div class="gr-cc-desc" id="gr-cc-advertising-help">Personalized ads that help fund GlitchRealm (e.g., Google AdSense).</div>',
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

  /* ── actions ───────────────────────────────────────────── */
  function hideBar() { bar.classList.remove('visible'); }
  function showBar() { requestAnimationFrame(function () { bar.classList.add('visible'); }); }
  function openModal() {
    var c = getConsent();
    chkAds.checked = c?.advertising === true;
    chkAds.disabled = optionalAnalytics && googleCmpActive();
    document.getElementById('gr-cc-advertising-help').textContent = chkAds.disabled
      ? 'Manage personalized ads in the Google consent prompt.'
      : 'Personalized ads that help fund GlitchRealm (e.g., Google AdSense).';
    if (chkAnalytics) chkAnalytics.checked = c?.analytics === true;
    overlay.classList.add('open');
  }
  function closeModal() { overlay.classList.remove('open'); }

  function accept(advertising, analytics) {
    if (optionalAnalytics && googleCmpActive()) advertising = getConsent()?.advertising === true;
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
    if (e.key === 'Escape' && overlay.classList.contains('open')) closeModal();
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
  if (storedConsent && !googleCmpActive()) {
    updateGoogleConsent(!!storedConsent.advertising);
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
