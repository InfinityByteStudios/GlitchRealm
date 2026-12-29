/**
 * GlitchRealm — editorial and catalog filtering (progressive enhancement).
 *
 * All content is already in the HTML. This script only reveals the filter
 * controls (hidden without JS, so there are no dead controls) and hides or
 * shows items that are already on the page. It never creates URLs or content,
 * so filter states cannot be indexed and nothing depends on it to read a page.
 */
(function () {
  'use strict';

  function norm(value) {
    return String(value || '').toLowerCase().trim();
  }

  // ---- editorial hub ------------------------------------------------------
  var hub = document.querySelector('[data-editorial-filter]');
  if (hub) {
    var items = Array.prototype.slice.call(document.querySelectorAll('[data-editorial-item]'));
    var sections = Array.prototype.slice.call(document.querySelectorAll('.editorial-section'));
    var search = hub.querySelector('input[type="search"]');
    var chips = Array.prototype.slice.call(hub.querySelectorAll('.editorial-chip'));
    var empty = hub.querySelector('[data-editorial-empty]');
    var category = '';

    var applyHub = function () {
      var query = norm(search && search.value);
      var shown = 0;
      items.forEach(function (item) {
        var okCategory = !category || item.getAttribute('data-category') === category;
        var okQuery = !query || (item.getAttribute('data-search') || '').indexOf(query) !== -1;
        var visible = okCategory && okQuery;
        item.hidden = !visible;
        if (visible) shown += 1;
      });
      sections.forEach(function (section) {
        var cards = section.querySelectorAll('[data-editorial-item]');
        if (!cards.length) return;
        section.hidden = !Array.prototype.some.call(cards, function (card) { return !card.hidden; });
      });
      if (empty) empty.hidden = shown !== 0;
    };

    hub.hidden = false;
    if (search) search.addEventListener('input', applyHub);
    chips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        category = chip.getAttribute('data-category') || '';
        chips.forEach(function (other) {
          var active = other === chip;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        applyHub();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-jump-category]'), function (link) {
      link.addEventListener('click', function () {
        var target = link.getAttribute('data-jump-category');
        chips.forEach(function (chip) {
          if ((chip.getAttribute('data-category') || '') === target) chip.click();
        });
      });
    });
  }

  // ---- games catalog -------------------------------------------------------
  var catalog = document.querySelector('[data-catalog-filter]');
  if (catalog) {
    var cards = function () {
      return Array.prototype.slice.call(document.querySelectorAll('.game-cards .game-card[data-game]'));
    };
    var cSearch = catalog.querySelector('input[type="search"]');
    var cChips = Array.prototype.slice.call(catalog.querySelectorAll('.editorial-chip'));
    var cEmpty = catalog.querySelector('[data-catalog-empty]');
    var status = catalog.querySelector('[data-catalog-status]');
    var reset = catalog.querySelector('[data-catalog-reset]');
    var genre = '';

    var textOf = function (card) {
      // Baked cards carry data-*; any card without them falls back to its text.
      var data = [card.getAttribute('data-title'), card.getAttribute('data-tags'), card.getAttribute('data-developer')].filter(Boolean).join(' ');
      return norm(data || card.textContent);
    };

    var applyCatalog = function () {
      var query = norm(cSearch && cSearch.value);
      var all = cards();
      var shown = 0;
      all.forEach(function (card) {
        var tags = (card.getAttribute('data-tags') || '').split('|');
        var okGenre = !genre || tags.indexOf(genre) !== -1;
        var okQuery = !query || textOf(card).indexOf(query) !== -1;
        card.hidden = !(okGenre && okQuery);
        if (!card.hidden) shown += 1;
      });
      if (cEmpty) cEmpty.hidden = shown !== 0;
      if (status) {
        status.textContent = (query || genre)
          ? 'Showing ' + shown + ' of ' + all.length + ' games'
          : '';
      }
    };

    var setGenre = function (value) {
      genre = value;
      cChips.forEach(function (chip) {
        var active = (chip.getAttribute('data-genre') || '') === value;
        chip.classList.toggle('is-active', active);
        chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      applyCatalog();
    };

    catalog.hidden = false;
    if (cSearch) {
      var lastSearch = norm(cSearch.value);
      var recordSearch = function () {
        var query = norm(cSearch.value);
        if (query === lastSearch) return;
        lastSearch = query;
        if (query) window.GRAnalytics?.track('game_search');
      };
      cSearch.addEventListener('input', applyCatalog);
      cSearch.addEventListener('change', recordSearch);
      cSearch.addEventListener('keydown', function (event) {
        if (event.key === 'Enter' && !event.isComposing) recordSearch();
      });
    }
    cChips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        var selected = chip.dataset.genre || '';
        if (selected && selected !== genre) {
          window.GRAnalytics?.track('game_category_select', { category_name: selected, game_category: selected });
        }
        setGenre(selected);
      });
    });
    if (reset) {
      reset.addEventListener('click', function () {
        if (cSearch) {
          cSearch.value = '';
          lastSearch = '';
        }
        setGenre('');
      });
    }

    // Deep links such as /games?genre=Puzzle or /games?q=racing (the WebSite
    // search action). The canonical URL stays /games.
    try {
      var params = new URLSearchParams(window.location.search);
      var q = params.get('q');
      var g = params.get('genre');
      if (q && cSearch) {
        cSearch.value = q;
        lastSearch = norm(q);
      }
      if (g) setGenre(norm(g)); else applyCatalog();
    } catch (e) { applyCatalog(); }
  }
})();
