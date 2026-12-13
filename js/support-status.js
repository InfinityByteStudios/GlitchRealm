/**
 * Support Center staff status — progressive enhancement.
 *
 * Reads the staff-controlled document system/status (public read, written from
 * the admin console) and reveals the panel rendered by scripts/lib/support.mjs.
 * The panel stays hidden when there is no valid status, so a missing or
 * malformed document never shows a misleading "operational" message.
 */
(function () {
  'use strict';

  var panel = document.querySelector('[data-staff-status]');
  if (!panel) return;

  var FIREBASE_APP = 'https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js';
  var FIREBASE_FIRESTORE = 'https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js';
  var LABELS = { operational: 'Operational', degraded: 'Degraded', down: 'Down' };

  var dot = panel.querySelector('[data-status-dot]');
  var message = panel.querySelector('[data-status-message]');
  var details = panel.querySelector('[data-status-details]');
  var description = panel.querySelector('[data-status-description]');
  var updated = panel.querySelector('[data-status-updated]');

  function show(data) {
    var state = data && Object.prototype.hasOwnProperty.call(LABELS, data.status) ? data.status : '';
    var text = data && typeof data.message === 'string' ? data.message.trim().slice(0, 100) : '';
    if (!state || !text) {
      panel.hidden = true;
      return;
    }

    panel.setAttribute('data-state', state);
    dot.title = LABELS[state];
    message.textContent = text;

    var detail = typeof data.description === 'string' ? data.description.trim().slice(0, 1000) : '';
    description.textContent = detail;
    details.hidden = !detail;

    var when = Date.parse(data.updatedAt);
    if (isNaN(when)) {
      updated.removeAttribute('datetime');
      updated.textContent = 'recently';
    } else {
      updated.setAttribute('datetime', new Date(when).toISOString());
      updated.textContent = new Date(when).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    }
    panel.hidden = false;
  }

  Promise.all([
    import(FIREBASE_APP),
    import(FIREBASE_FIRESTORE),
    import('/js/firebase-config-glitchrealm.js')
  ]).then(function (modules) {
    var appMod = modules[0];
    var fsMod = modules[1];
    var config = modules[2].glitchRealmFirebaseConfig;
    var app = appMod.initializeApp(config, 'support-status');
    var db = fsMod.getFirestore(app);
    fsMod.onSnapshot(
      fsMod.doc(db, 'system', 'status'),
      function (snap) { show(snap.exists() ? snap.data() : null); },
      function (error) {
        panel.hidden = true;
        console.warn('[support] staff status unavailable:', error && error.code);
      }
    );
  }).catch(function (error) {
    panel.hidden = true;
    console.warn('[support] staff status failed to load:', error);
  });
})();
