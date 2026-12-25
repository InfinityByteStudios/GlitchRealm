/**
 * Support Center staff status — progressive enhancement.
 *
 * Reads the staff-controlled document system/status (public read, written from
 * the admin console) and fills the panel rendered by scripts/lib/support.mjs.
 * The panel is always visible. With no valid status, or when the document can't
 * be read, it shows a neutral grey state, never a misleading "operational".
 */
(function () {
  'use strict';

  var panel = document.querySelector('[data-staff-status]');
  if (!panel) return;

  var FIREBASE_APP = 'https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js';
  var FIREBASE_FIRESTORE = 'https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js';
  // The same project the admin console writes system/status to, and the one the
  // rest of the site reads (see js/firebase-core.js). Firebase client config is public.
  var FIREBASE_CONFIG = {
    apiKey: 'AIzaSyCo5hr7ULHLL_0UAAst74g8ePZxkB7OHFQ',
    authDomain: 'shared-sign-in.firebaseapp.com',
    projectId: 'shared-sign-in',
    storageBucket: 'shared-sign-in.appspot.com',
    messagingSenderId: '332039027753',
    appId: '1:332039027753:web:aa7c6877d543bb90363038'
  };
  var LABELS = { operational: 'Operational', degraded: 'Degraded', down: 'Down' };

  var dot = panel.querySelector('[data-status-dot]');
  var message = panel.querySelector('[data-status-message]');
  var details = panel.querySelector('[data-status-details]');
  var description = panel.querySelector('[data-status-description]');
  var updated = panel.querySelector('[data-status-updated]');
  var updatedWrap = panel.querySelector('[data-status-updated-wrap]');

  // Neutral state: no status posted, or the status could not be read.
  function showNeutral(text) {
    panel.setAttribute('data-state', 'unknown');
    dot.title = 'No status';
    message.textContent = text;
    details.hidden = true;
    description.textContent = '';
    updated.removeAttribute('datetime');
    updated.textContent = '';
    updatedWrap.hidden = true;
  }

  function show(data) {
    var state = data && Object.prototype.hasOwnProperty.call(LABELS, data.status) ? data.status : '';
    var text = data && typeof data.message === 'string' ? data.message.trim().slice(0, 100) : '';
    if (!state || !text) {
      showNeutral('No service update has been posted.');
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
    updatedWrap.hidden = false;
  }

  Promise.all([
    import(FIREBASE_APP),
    import(FIREBASE_FIRESTORE)
  ]).then(function (modules) {
    var appMod = modules[0];
    var fsMod = modules[1];
    var app = appMod.initializeApp(FIREBASE_CONFIG, 'support-status');
    var db = fsMod.getFirestore(app);
    fsMod.onSnapshot(
      fsMod.doc(db, 'system', 'status'),
      function (snap) { show(snap.exists() ? snap.data() : null); },
      function (error) {
        showNeutral('Service status is unavailable right now.');
        console.warn('[support] staff status unavailable:', error && error.code);
      }
    );
  }).catch(function (error) {
    showNeutral('Service status is unavailable right now.');
    console.warn('[support] staff status failed to load:', error);
  });
})();
