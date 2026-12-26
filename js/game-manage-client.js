// Shared client for the "Manage This Game" developer flow. Used by the
// verification modal on the game detail page and by the editing page at
// /manage-game. Talks to the game-manage-* Netlify Functions only — no
// Firebase Auth, no Netlify Identity.
(function (global) {
  'use strict';

  function sessionKey(gameId) {
    return `gr_manage_session:${gameId}`;
  }

  function saveSession(gameId, sessionToken, expiresAt) {
    try {
      localStorage.setItem(sessionKey(gameId), JSON.stringify({ sessionToken, expiresAt }));
    } catch {
      /* storage may be unavailable (private mode); the session still works for this page load */
    }
  }

  function loadSession(gameId) {
    try {
      const raw = localStorage.getItem(sessionKey(gameId));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.sessionToken) return null;
      if (parsed.expiresAt && new Date(parsed.expiresAt).getTime() <= Date.now()) {
        clearSession(gameId);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  function clearSession(gameId) {
    try { localStorage.removeItem(sessionKey(gameId)); } catch { /* ignore */ }
  }

  async function postJson(path, body) {
    const res = await fetch(`/.netlify/functions/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) {
      const message = (data && data.error) || `Request failed (${res.status})`;
      const err = new Error(message);
      err.status = res.status;
      err.details = data && data.details;
      throw err;
    }
    return data;
  }

  function startVerification(gameId, email) {
    return postJson('game-manage-start-verification', { gameId, email });
  }

  function verifyCode(gameId, email, code) {
    return postJson('game-manage-verify-code', { gameId, email, code }).then((data) => {
      if (data && data.sessionToken) saveSession(gameId, data.sessionToken, data.expiresAt);
      return data;
    });
  }

  async function getSession(gameId) {
    const stored = loadSession(gameId);
    if (!stored) return null;
    try {
      return await postJson('game-manage-session', { gameId, sessionToken: stored.sessionToken });
    } catch (err) {
      if (err.status === 401) clearSession(gameId);
      throw err;
    }
  }

  function submitUpdate(gameId, changes) {
    const stored = loadSession(gameId);
    if (!stored) return Promise.reject(new Error('Not verified'));
    return postJson('game-manage-submit-update', { gameId, sessionToken: stored.sessionToken, changes });
  }

  function uploadImage(gameId, dataUrl) {
    const stored = loadSession(gameId);
    if (!stored) return Promise.reject(new Error('Not verified'));
    return postJson('game-manage-upload-image', { gameId, sessionToken: stored.sessionToken, dataUrl });
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Could not read file'));
      reader.readAsDataURL(file);
    });
  }

  global.GRManage = {
    startVerification, verifyCode, getSession, submitUpdate, uploadImage, fileToDataUrl,
    loadSession, clearSession,
  };
})(window);
