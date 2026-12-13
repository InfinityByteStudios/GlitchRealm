/*
 * Game artwork fallback: an <img data-fallback-src="..."> that fails to load
 * switches to its placeholder once. Delegated, so it covers cards that are
 * baked into the HTML as well as cards rendered by script. No inline handlers.
 */
(function () {
    'use strict';

    document.addEventListener('error', function (event) {
        var img = event.target;
        if (!(img instanceof HTMLImageElement)) return;
        var fallback = img.getAttribute('data-fallback-src');
        if (!fallback || img.dataset.fallbackApplied === '1') return;
        img.dataset.fallbackApplied = '1';
        img.removeAttribute('srcset');
        img.src = fallback;
    }, true);
})();
