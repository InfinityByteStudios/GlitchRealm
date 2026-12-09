/**
 * Support Center search — progressive enhancement.
 * Every article card is already in the HTML; this only hides cards that do not
 * match, and announces the result count to screen readers.
 */
(function () {
  'use strict';
  var input = document.querySelector('[data-support-input]');
  if (!input) return;

  var cards = Array.prototype.slice.call(document.querySelectorAll('[data-support-item]'));
  var sections = Array.prototype.slice.call(document.querySelectorAll('[data-support-section]'));
  var status = document.querySelector('[data-support-status]');
  var empty = document.querySelector('[data-support-empty]');
  var popular = document.getElementById('h-popular');
  popular = popular && popular.closest('[data-support-section]');

  function apply() {
    var terms = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    var unique = {};
    var shown = 0;
    cards.forEach(function (card) {
      var hay = card.getAttribute('data-search') || '';
      var ok = terms.every(function (t) { return hay.indexOf(t) !== -1; });
      card.hidden = !ok;
      if (ok) unique[card.getAttribute('href')] = true;
    });
    shown = Object.keys(unique).length;
    sections.forEach(function (section) {
      var any = section.querySelectorAll('[data-support-item]:not([hidden])').length > 0;
      section.hidden = !any;
    });
    // While searching, the "popular" copies would only duplicate results.
    if (terms.length && popular) popular.hidden = true;
    if (empty) empty.hidden = shown > 0;
    if (status) status.textContent = terms.length ? shown + (shown === 1 ? ' article found' : ' articles found') : '';
  }

  input.addEventListener('input', apply);
})();
