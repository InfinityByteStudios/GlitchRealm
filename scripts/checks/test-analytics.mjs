import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { consentTiming } from '../../netlify/edge-lib/consent-region.mjs';

const script = readFileSync(new URL('../../js/analytics.js', import.meta.url), 'utf8');
const origin = 'https://glitchrealm.ca';
const measurementId = 'G-736NXB5SK6';

function loadTag({
  url = origin + '/',
  page = '/',
  canonical = url,
  referrer = '',
  optedOut = false,
  automation = false,
  webdriver = false,
  gpc = false,
  effectiveConsent,
  storageBlocked = false,
  consent = { version: 2, analytics: true },
  details,
  discovery = new Map(),
} = {}) {
  const calls = [];
  const scripts = [];
  const listeners = new Map();
  const windowListeners = new Map();
  const window = {
    GLITCHREALM_ANALYTICS_DISABLED: automation,
    gtag: (...args) => calls.push(args),
    addEventListener: (name, listener) => windowListeners.set(name, listener),
    getEffectiveCookieConsent: effectiveConsent,
  };
  const document = {
    currentScript: { dataset: { analyticsPage: page } },
    referrer,
    head: { appendChild: (item) => scripts.push(item) },
    createElement: () => ({}),
    addEventListener: (name, listener) => listeners.set(name, listener),
    getElementById: () => null,
    querySelector: (selector) => selector === 'link[rel=canonical]' ? { href: canonical } : details,
  };
  const sandbox = {
    window, document, location: new URL(url), navigator: { webdriver, globalPrivacyControl: gpc }, URL,
    localStorage: {
      getItem(key) {
        if (storageBlocked) throw new Error('Storage not permitted');
        if (key === 'gr_cookie_consent') return JSON.stringify(consent);
        return optedOut ? '1' : null;
      },
    },
    sessionStorage: {
      getItem: (key) => discovery.get(key) ?? null,
      setItem: (key, value) => discovery.set(key, value),
      removeItem: (key) => discovery.delete(key),
    },
  };
  runInNewContext(script, sandbox);
  return {
    window, calls, scripts, listeners,
    run: () => runInNewContext(script, sandbox),
    setConsent(value, notify = 'gr:consentchange') {
      consent = value;
      windowListeners.get(notify)({ key: 'gr_cookie_consent' });
    },
  };
}

test('unapproved routes, development origins and tester browsers never load Google', () => {
  const cases = [
    { url: 'https://preview.test.glitchrealm.ca/' },
    { url: 'https://admin.glitchrealm.ca/' },
    { url: 'https://auth.glitchrealm.ca/' },
    { url: 'http://localhost:5000/' },
    { url: 'http://glitchrealm.ca/' },
    { url: origin + '/games/old-alias/', page: '/game/title/' },
    { url: origin + '/giveaways/missing', canonical: origin + '/giveaways', page: 'giveaway' },
    { optedOut: true },
    { automation: true },
    { webdriver: true },
    { storageBlocked: true },
  ];
  for (const options of cases) {
    const { scripts, calls, window } = loadTag(options);
    assert.deepEqual(scripts, [], JSON.stringify(options));
    assert.deepEqual(calls, [], JSON.stringify(options));
    assert.equal(window.GRAnalytics, undefined);
  }
});

test('one approved destination with a sanitized page context', () => {
  const tag = loadTag({
    url: origin + '/editorial/articles/example?token=private#private',
    page: '/editorial/articles/example',
    referrer: 'https://example.org/private?token=secret',
  });
  tag.run();
  assert.equal(tag.scripts.length, 1);
  assert.equal(tag.scripts[0].src, 'https://www.googletagmanager.com/gtag/js?id=' + measurementId);
  assert.equal(tag.scripts[0].referrerPolicy, 'no-referrer');
  const [, destination, config] = tag.calls.find(([command]) => command === 'config');
  assert.equal(destination, measurementId);
  assert.equal(config.content_type, 'article');
  assert.equal(config.page_location, origin + '/editorial/articles/example');
  assert.equal(config.page_referrer, 'https://example.org');
  assert.equal(config.allow_google_signals, false);
});

test('regional signals use an explicit allowlist and yield to GPC', () => {
  assert.equal(consentTiming('US', 'OR', false, ['US-OR']), 'gr-analytics-optout');
  assert.equal(consentTiming('US', 'WA', false, ['US-OR']), 'gr-analytics-optout');
  assert.equal(consentTiming('US', undefined, false, ['US-OR']), 'gr-analytics-optout');
  assert.equal(consentTiming(undefined, undefined, false, ['US']), 'gr-analytics-optout');
  assert.equal(consentTiming('CH', 'ZH', false, ['CH']), 'gr-analytics-optin');
  assert.equal(consentTiming('US', 'OR', true, ['US-OR']), 'gr-gpc');
  assert.equal(consentTiming('GB', undefined, false, ['US-OR']), 'gr-analytics-optin');
  assert.equal(consentTiming('ZZ', undefined, false, ['US-OR']), 'gr-analytics-optout');
  assert.equal(consentTiming('US', 'OR', false), 'gr-analytics-optout', 'US is explicitly allowlisted by LC-2026.9');
  assert.equal(loadTag({ gpc: true }).scripts.length, 0);
});

test('the sender acts on an effective regional default without requiring stored consent', () => {
  let allowed = true;
  const tag = loadTag({
    consent: null,
    effectiveConsent: () => ({ analytics: allowed, source: 'regional-default' }),
  });
  assert.equal(tag.scripts.length, 1);
  assert.equal(tag.window.GRAnalytics.track('game_search'), true);
  allowed = false;
  tag.setConsent(null);
  assert.equal(tag.window.GRAnalytics.track('game_search'), false);
  assert.equal(tag.window['ga-disable-' + measurementId], true);
});

test('analytics requires a stored explicit choice and honors revocation without adding another page view', () => {
  const discovery = new Map();
  const tag = loadTag({ consent: { version: 1, analytics: true, advertising: true }, discovery });
  const view = () => tag.window.GRAnalytics.track('game_search');
  assert.equal(view(), false, 'pre-consent events are not buffered');
  assert.equal(tag.scripts.length, 0);
  tag.setConsent({ version: 2, analytics: false, advertising: true });
  assert.equal(tag.scripts.length, 0, 'advertising consent alone is insufficient');
  tag.setConsent({ version: 2, analytics: true, advertising: false });
  assert.equal(tag.scripts.length, 1);
  assert.equal(view(), true);
  const firstGrant = tag.window.GRAnalytics.consentEpoch;
  discovery.set('gr_analytics_discovery', 'previously consented discovery');
  assert.equal(tag.calls[0][2].analytics_storage, 'granted');
  tag.setConsent({ version: 2, analytics: false, advertising: false }, 'storage');
  assert.equal(tag.window['ga-disable-' + measurementId], true);
  assert.equal(view(), false);
  assert.equal(discovery.size, 0);
  assert.equal(tag.calls.at(-1)[2].analytics_storage, 'denied');
  tag.setConsent({ version: 2, analytics: true });
  assert.equal(view(), true);
  assert.notEqual(tag.window.GRAnalytics.consentEpoch, firstGrant);
  assert.equal(tag.scripts.length, 1);
  assert.equal(tag.calls.filter(([command]) => command === 'config').length, 1);
});

test('a catalog click carries bounded discovery to the selected game only', () => {
  const discovery = new Map();
  const catalog = loadTag({ url: origin + '/games', page: '/games', discovery });
  catalog.listeners.get('click')({ target: { closest: () => ({
    href: origin + '/game/example/',
    closest: (selector) => selector === '.game-cards .game-card' ? {} : null,
    matches: () => true,
  }) } });
  const player = loadTag({
    url: origin + '/game/example/', page: '/game/example/', discovery,
    details: { dataset: { gaGameId: 'GameID', gaGameTags: 'unreviewed|puzzle', gaGameHosting: 'third_party' } },
  });
  assert.equal(player.window.GRAnalytics.initialPlayIntent, true);
  assert.equal(player.window.GRAnalytics.launchSource, 'library');
  player.listeners.get('DOMContentLoaded')();
  const [, name, fields] = player.calls.find(([command]) => command === 'event');
  assert.equal(name, 'game_view');
  assert.equal(fields.game_id, 'GameID');
  assert.equal(fields.game_category, 'puzzle');
  assert.equal(fields.launch_source, 'library');
  assert.equal(discovery.size, 0);
});

test('custom events drop private fields, raw searches and unsupported gameplay claims', () => {
  const tag = loadTag({ url: origin + '/giveaways/summer', page: 'giveaway' });
  const { track } = tag.window.GRAnalytics;
  track('giveaway_entry_confirmed', { giveaway_id: 'summer', email: 'private@example.org', code: '123456' });
  track('game_search', { search_term: 'private@example.org' });
  track('game_external_visit', {
    game_id: '12345', game_player_type: 'external', link_url: 'https://example.net/?secret=1',
  });
  track('game_load_error', { game_id: 'valid-game', error_type: 'arbitrary exception' });
  track('game_play_qualified', { game_id: 'valid-game' });
  track('giveaway_entry_confirmed', { giveaway_id: 'private@example.org' });

  const events = tag.calls.filter(([command]) => command === 'event');
  assert.equal(events.length, 4);
  assert.equal(events[0][2].giveaway_id, 'summer');
  assert.equal(events[2][2].game_id, 'game_12345');
  assert.ok(events.every(([, , params]) => params.send_to === measurementId));
  assert.doesNotMatch(JSON.stringify(events), /private|123456|secret|arbitrary|example\.net/);
});
