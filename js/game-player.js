/**
 * GlitchRealm Player — embeds a developer-hosted game on its game page.
 *
 *   <div data-gr-player data-gr-id="…" data-gr-title="…"
 *        data-gr-developer="…" data-gr-url="https://…"
 *        data-gr-embed-url="https://…"></div>
 *
 * Elements present at load are mounted automatically; pages that render later
 * call GRPlayer.mount(element, { id, title, developer, url, embedUrl }).
 *
 * `url` is the game's public address (playUrl) and is what every outgoing link
 * uses. `embedUrl` (gameEmbedUrl) is optional and only ever loads in the frame.
 * Styles: /css/game-player.css
 */
(function () {
  'use strict';

  var LOAD_TIMEOUT_MS = 20000;
  var CHECK_TIMEOUT_MS = 6000;
  var SANDBOX = 'allow-scripts allow-pointer-lock';
  var ALLOW = 'fullscreen; gamepad';

  function gameSandbox(frameUrl) {
    var url = new URL(frameUrl, window.location.href);
    var trustedGodot = url.origin === window.location.origin &&
      /^\/Games\/UnderYourSkin\/(?:index\.html)?$/.test(url.pathname);
    return url.origin !== window.location.origin || trustedGodot
      ? SANDBOX + ' allow-same-origin'
      : SANDBOX;
  }

  var ICONS = {
    gamepad: '<path d="M6 12h4M8 10v4M15 13h.01M18 11h.01"/><rect x="2" y="6" width="20" height="12" rx="6"/>',
    reload: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
    fullscreen: '<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M8 21H5a2 2 0 0 1-2-2v-3M16 21h3a2 2 0 0 0 2-2v-3"/>',
    external: '<path d="M7 17 17 7M8 7h9v9"/>',
    controls: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
    up: '<path d="M7 10v11H3V10h4Zm0 0 4-8c2 0 3 1.3 3 3v4h5a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 17.600 21H7"/>',
    down: '<path d="M17 14V3h4v11h-4Zm0 0-4 8c-2 0-3-1.3-3-3v-4H5a2 2 0 0 1-2-2.3l1.400-8A2 2 0 0 1 6.400 3H17"/>',
    heart: '<path d="M12 20.500 4.200 13a5 5 0 0 1 7.100-7.100l.700.700.700-.700A5 5 0 0 1 19.800 13L12 20.500Z"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.600 13.500 6.800 4M15.400 6.500l-6.800 4"/>',
    warning: '<path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4M12 17h.01"/>'
  };

  function icon(name) {
    return '<svg class="gr-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
      + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[name] + '</svg>';
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  // Play inside a desktop-sized viewport even when the player is smaller, so
  // games do not get scrollbars or cut off on shorter screens.
  var VIRTUAL_WIDTH = 1280;
  var VIRTUAL_HEIGHT = 720;

  function fitFrame(stage, frame) {
    var scale = stage.clientWidth / VIRTUAL_WIDTH;
    var shrink = scale > 0 && scale < 1 && window.matchMedia('(min-width: 900px)').matches;
    frame.style.width = shrink ? VIRTUAL_WIDTH + 'px' : '';
    frame.style.height = shrink ? VIRTUAL_HEIGHT + 'px' : '';
    frame.style.transform = shrink ? 'scale(' + scale + ')' : '';
  }

  // Votes and favourites stay in this browser. Storage can be unavailable
  // (private mode, blocked cookies), in which case they last for this visit.
  function readStore(key) {
    try { return JSON.parse(window.localStorage.getItem(key)) || {}; } catch (error) { return {}; }
  }

  function writeStore(key, value) {
    try { window.localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* ignore */ }
  }

  /** Rows of the page's Controls table, when it has one. */
  function pageControls() {
    return Array.from(document.querySelectorAll('#controlsSection tr')).map(function (row) {
      return { action: row.cells[0].textContent.trim(), keys: row.cells[1].textContent.trim() };
    });
  }

  function measure(game, name, mode, url, extra) {
    var analytics = window.GRAnalytics;
    if (!analytics) return false;
    try {
      return analytics.track(name, {
        game_id: game.id,
        game_category: analytics.category(document.getElementById('gameContent')?.dataset.gaGameTags),
        game_player_type: mode,
        game_hosting_type: new URL(url, window.location.href).origin === window.location.origin ? 'first_party' : 'third_party',
        launch_source: analytics.launchSource,
        ...extra
      });
    } catch (error) {
      // Analytics must never block a game.
      return false;
    }
  }

  function hasNotice(game) {
    return Boolean(window.GRPlayNotices && window.GRPlayNotices.hasNotice(game.id));
  }

  /** A link to the game's own site: keeps play notices and attribution. */
  function bindLaunchLink(link, game) {
    link.href = game.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.onclick = function (event) {
      function measureExternal() {
        measure(game, 'game_launch', 'external', game.url);
        measure(game, 'game_external_visit', 'external', game.url);
      }
      if (hasNotice(game)) {
        event.preventDefault();
        window.GRPlayNotices.showNotice(game.id, function () {
          measureExternal();
          window.open(game.url, '_blank', 'noopener');
        });
        return;
      }
      measureExternal();
    };
  }

  function mount(root, game) {
    if (!root || root.dataset.grMounted || !/^https:\/\/[^\s]+$/i.test(game.url || '')) return;
    root.dataset.grMounted = '1';
    root.classList.add('gr-player');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'GlitchRealm Player: ' + game.title);
    root.textContent = '';

    var embedUrl = String(game.embedUrl || '').trim();
    var source = /^https:\/\/[^\s]+$/i.test(embedUrl) ? 'embed' : 'play';
    var frameUrl = source === 'embed' ? embedUrl : game.url;

    var frame = null;
    var timer = 0;
    var attempt = 0;
    var openedAt = null;
    var priorOpenMs = 0;
    var playerOpen = false;
    var openConsentEpoch = null;
    var reportedError = -1;

    function stopOpenClock() {
      if (openedAt === null) return;
      priorOpenMs += performance.now() - openedAt;
      openedAt = null;
    }

    function measureExit() {
      if (!playerOpen) return;
      playerOpen = false;
      stopOpenClock();
      // Only report the duration of an open that was continuously consented.
      if (openConsentEpoch !== null && openConsentEpoch === window.GRAnalytics?.consentEpoch) {
        measure(game, 'game_player_exit', 'embedded', frameUrl, { player_duration_seconds: priorOpenMs / 1000 });
      }
      priorOpenMs = 0;
      openConsentEpoch = null;
    }

    // Stage
    var stage = el('div', 'gr-player-stage');
    var overlay = el('div', 'gr-player-overlay');
    stage.appendChild(overlay);

    // Bottom bar
    var bar = el('div', 'gr-player-bar');
    var revealZone = el('div', 'gr-player-reveal-zone');
    revealZone.setAttribute('aria-hidden', 'true');
    var label = el('div', 'gr-player-label');
    var brand = el('span', 'gr-player-brand');
    brand.title = 'GlitchRealm Player';
    brand.innerHTML = icon('gamepad');
    var status = el('span', 'gr-player-status');
    status.setAttribute('role', 'status');
    label.append(brand, el('strong', '', game.title),
      el('span', 'gr-player-developer', game.developer ? 'by ' + game.developer : ''), status);
    var controls = el('div', 'gr-player-controls');

    function control(tag, name, title, parent) {
      var node = el(tag, 'gr-player-control');
      if (tag === 'button') node.type = 'button';
      node.title = title;
      node.setAttribute('aria-label', title);
      node.innerHTML = icon(name);
      (parent || controls).appendChild(node);
      return node;
    }

    // Controls: opens on hover or focus (CSS), and on click for touch screens.
    var help = el('div', 'gr-player-help');
    var helpButton = control('button', 'controls', 'Controls', help);
    helpButton.removeAttribute('title');
    helpButton.setAttribute('aria-expanded', 'false');
    var panel = el('div', 'gr-player-popover');
    panel.id = 'gr-controls-' + game.id;
    helpButton.setAttribute('aria-describedby', panel.id);
    panel.appendChild(el('strong', '', 'Controls'));
    if (game.controls && game.controls.length) {
      var list = el('dl');
      game.controls.forEach(function (row) {
        list.append(el('dt', '', row.action), el('dd', '', row.keys));
      });
      panel.appendChild(list);
    } else {
      panel.appendChild(el('p', '', 'No control list for this game yet. Check How to Play below.'));
    }
    help.appendChild(panel);
    controls.appendChild(help);

    function setHelp(open) {
      help.classList.toggle('is-open', open);
      help.classList.remove('is-dismissed');
      helpButton.setAttribute('aria-expanded', String(open));
    }
    helpButton.addEventListener('click', function () { setHelp(!help.classList.contains('is-open')); });
    help.addEventListener('focusout', function (event) { if (!help.contains(event.relatedTarget)) setHelp(false); });
    help.addEventListener('mouseleave', function () { help.classList.remove('is-dismissed'); });
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      setHelp(false);
      help.classList.add('is-dismissed');
    });

    controls.appendChild(el('span', 'gr-player-divider'));

    var up = control('button', 'up', 'I like this game');
    var down = control('button', 'down', 'I do not like this game');
    var favorite = control('button', 'heart', 'Favorite');
    favorite.classList.add('gr-favorite');
    var share = control('button', 'share', 'Share');

    function showChoices() {
      var vote = readStore('gr_game_votes')[game.id];
      up.setAttribute('aria-pressed', String(vote === 'up'));
      down.setAttribute('aria-pressed', String(vote === 'down'));
      var saved = Boolean(readStore('gr_favorites')[game.id]);
      favorite.setAttribute('aria-pressed', String(saved));
      favorite.title = saved ? 'Remove from favorites' : 'Add to favorites';
    }
    function toggle(key, value) {
      var store = readStore(key);
      if (store[game.id] === value) delete store[game.id];
      else store[game.id] = value;
      writeStore(key, store);
      showChoices();
    }
    up.addEventListener('click', function () { toggle('gr_game_votes', 'up'); });
    down.addEventListener('click', function () { toggle('gr_game_votes', 'down'); });
    favorite.addEventListener('click', function () { toggle('gr_favorites', true); });
    window.addEventListener('storage', showChoices);
    showChoices();

    var toast = el('span', 'gr-player-toast');
    toast.setAttribute('role', 'status');
    var toastTimer = 0;
    var barHideTimer = 0;
    function scheduleBarHide() {
      if (!root.classList.contains('is-fullscreen')) return;
      clearTimeout(barHideTimer);
      barHideTimer = setTimeout(function () {
        if (bar.matches(':hover') || bar.contains(document.activeElement)) {
          scheduleBarHide();
          return;
        }
        root.classList.remove('gr-player-bar-visible');
      }, 1800);
    }
    function revealBar() {
      if (!root.classList.contains('is-fullscreen')) return;
      root.classList.add('gr-player-bar-visible');
      scheduleBarHide();
    }
    revealZone.addEventListener('pointermove', revealBar);
    bar.addEventListener('pointermove', revealBar);
    bar.addEventListener('pointerleave', scheduleBarHide);
    bar.addEventListener('focusin', revealBar);
    bar.addEventListener('focusout', scheduleBarHide);

    function notify(message) {
      toast.textContent = message;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toast.textContent = ''; }, 2500);
    }
    share.addEventListener('click', function () {
      var canonical = document.querySelector('link[rel="canonical"]');
      var url = canonical ? canonical.href : window.location.href;
      function copy() {
        if (!navigator.clipboard?.writeText) return window.prompt('Copy this link', url);
        return navigator.clipboard.writeText(url)
          .then(function () {
            measure(game, 'game_share', undefined, game.url);
            notify('Link copied');
          })
          .catch(function () { window.prompt('Copy this link', url); });
      }
      if (!navigator.share) return copy();
      navigator.share({ title: game.title, url: url })
        .then(function () { measure(game, 'game_share', undefined, game.url); })
        .catch(function (error) { if (error.name !== 'AbortError') copy(); });
    });

    controls.appendChild(el('span', 'gr-player-divider'));

    var reload = control('button', 'reload', 'Reload game');
    var external = control('a', 'external', 'Open game in a new tab');
    bindLaunchLink(external, game);
    var fullscreen = control('button', 'fullscreen', 'Fullscreen (press Esc to exit)');
    bar.append(label, controls, toast);
    root.append(stage, bar, revealZone);

    if (window.ResizeObserver) {
      new ResizeObserver(function () { if (frame) fitFrame(stage, frame); }).observe(stage);
    }

    function setStatus(state, text) {
      root.dataset.state = state;
      status.textContent = text;
    }

    function removeFrame() {
      clearTimeout(timer);
      measureExit();
      if (frame) frame.remove();
      frame = null;
      fullscreen.disabled = true;
    }

    function showOverlay(nodes) {
      overlay.replaceChildren.apply(overlay, nodes);
      overlay.hidden = false;
    }

    function actionButton(text, onClick) {
      var button = el('button', 'gr-player-action', text);
      button.type = 'button';
      button.addEventListener('click', onClick);
      return button;
    }

    function showLoading() {
      setStatus('loading', 'Loading');
      showOverlay([el('span', 'gr-player-spinner'), el('strong', '', game.title), el('p', '', 'Loading game...')]);
    }

    function showError(canRecover, errorType) {
      if (reportedError !== attempt) {
        reportedError = attempt;
        measure(game, 'game_load_error', 'embedded', frameUrl, { error_type: errorType });
      }
      setStatus('error', 'Error');
      var symbol = el('span', 'gr-player-warning');
      symbol.innerHTML = icon('warning');
      var open = el('a', 'gr-player-action gr-primary', 'Open Original Game ↗');
      bindLaunchLink(open, game);
      var actions = el('div', 'gr-player-actions');
      actions.appendChild(open);
      if (canRecover) actions.appendChild(actionButton('Try again', launch));
      showOverlay([
        symbol,
        el('strong', '', 'Unable to Load Game'),
        el('p', '', 'This game cannot currently be displayed inside the GlitchRealm Player.'),
        actions
      ]);
    }

    function checkEmbeddable() {
      var abort = new AbortController();
      var limit = setTimeout(function () { abort.abort(); }, CHECK_TIMEOUT_MS);
      return fetch('/.netlify/functions/game-embed-check?id=' + encodeURIComponent(game.id) + '&source=' + source, { signal: abort.signal })
        .then(function (response) { return response.ok ? response.json() : {}; })
        .then(function (data) { return data.embeddable; })
        .catch(function () { return null; })
        .finally(function () { clearTimeout(limit); });
    }

    function load() {
      var current = ++attempt;
      removeFrame();
      showLoading();

      var next = el('iframe', 'gr-player-frame');
      next.title = game.title;
      next.setAttribute('sandbox', gameSandbox(frameUrl));
      next.setAttribute('allow', ALLOW);
      next.referrerPolicy = 'strict-origin-when-cross-origin';

      var check = checkEmbeddable();
      next.addEventListener('load', function () {
        // A refused frame fires "load" too, so wait for the header check.
        check.then(function (embeddable) {
          if (current !== attempt || embeddable === false) return;
          clearTimeout(timer);
          overlay.hidden = true;
          setStatus('ready', 'Ready');
        });
      });
      check.then(function (embeddable) {
        if (current !== attempt || embeddable !== false) return;
        removeFrame();
        showError(true, 'blocked');
      });

      next.src = frameUrl;
      frame = next;
      stage.insertBefore(next, overlay);
      playerOpen = true;
      if (measure(game, 'game_player_open', 'embedded', frameUrl)) {
        openConsentEpoch = window.GRAnalytics.consentEpoch;
        openedAt = performance.now();
      }
      fitFrame(stage, next);
      fullscreen.disabled = !document.fullscreenEnabled;
      // The frame is kept, so a very slow game can still finish and show.
      timer = setTimeout(function () { showError(true, 'timeout'); }, LOAD_TIMEOUT_MS);
    }

    function launch() {
      measure(game, 'game_launch', 'embedded', frameUrl);
      load();
    }

    reload.addEventListener('click', function () {
      if (frame || root.dataset.state === 'error') launch();
      else start();
    });
    fullscreen.addEventListener('click', function () {
      if (!frame) return;
      if (document.fullscreenElement === root) {
        document.exitFullscreen().catch(function () {});
        return;
      }
      var request = root.requestFullscreen();
      if (request) {
        request.then(function () {
          frame.focus();
          if (isMobileGame) lockLandscape();
        }).catch(function () {});
      }
    });

    // Mobile-capable games rotate to landscape while fullscreen. Browsers that
    // cannot lock orientation (e.g. iOS Safari) simply leave the screen as is.
    var isMobileGame = game.platformSupport === 'both';
    // Only rotate for visitors on a touch-first device, never on desktop browsers.
    function isMobileVisitor() {
      return Boolean(window.matchMedia) && window.matchMedia('(pointer: coarse)').matches;
    }
    function lockLandscape() {
      if (!isMobileVisitor()) return;
      if (screen.orientation && screen.orientation.lock) {
        screen.orientation.lock('landscape').catch(function () {});
      }
    }
    document.addEventListener('fullscreenchange', function () {
      var isFullscreen = document.fullscreenElement === root;
      if (isFullscreen && !root.classList.contains('is-fullscreen')) {
        measure(game, 'game_fullscreen', 'embedded', frameUrl);
      }
      root.classList.toggle('is-fullscreen', isFullscreen);
      clearTimeout(barHideTimer);
      if (isFullscreen) revealBar();
      else root.classList.remove('gr-player-bar-visible');
      if (!document.fullscreenElement && screen.orientation && screen.orientation.unlock) {
        screen.orientation.unlock();
      }
    });

    window.addEventListener('pagehide', function (event) {
      if (event.persisted) stopOpenClock();
      else measureExit();
    });
    window.addEventListener('pageshow', function (event) {
      if (event.persisted && playerOpen && openConsentEpoch !== null && openedAt === null) {
        openedAt = performance.now();
      }
    });

    /** Flagged games show their notice before anything is loaded. */
    function start() {
      if (!hasNotice(game)) {
        if (attempt === 0 && window.GRAnalytics?.initialPlayIntent) return launch();
        return load();
      }
      checkEmbeddable().then(function (embeddable) {
        if (embeddable === false) return showError(false, 'blocked');
        setStatus('idle', 'Notice');
        showOverlay([
          el('strong', '', game.title),
          el('p', '', 'This game has a notice to read before you play.'),
          actionButton('Read notice and play', function () {
            window.GRPlayNotices.showNotice(game.id, launch);
          })
        ]);
      });
    }

    fullscreen.disabled = true;
    showLoading();
    start();
  }

  window.GRPlayer = { mount: mount, bindLaunchLink: bindLaunchLink };

  document.querySelectorAll('[data-gr-player]').forEach(function (root) {
    mount(root, {
      id: root.dataset.grId,
      title: root.dataset.grTitle,
      developer: root.dataset.grDeveloper,
      url: root.dataset.grUrl,
      embedUrl: root.dataset.grEmbedUrl,
      platformSupport: root.dataset.grPlatform,
      controls: pageControls()
    });
  });
  document.querySelectorAll('a[data-gr-launch]').forEach(function (link) {
    var root = document.querySelector('[data-gr-player]');
    if (root) bindLaunchLink(link, { id: root.dataset.grId, title: root.dataset.grTitle, url: root.dataset.grUrl });
  });
})();
