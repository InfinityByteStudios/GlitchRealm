import { submitGiveawayRequest } from './giveaway-form.js';

const token = window.giveawayClaimToken;
delete window.giveawayClaimToken;
const element = (id) => document.getElementById(id);
const state = element('claim-state');
const form = element('claim-form');
const requestForm = element('claim-access-request');
const codeForm = element('claim-access-code');
const gate = element('claim-access');
const codeInput = element('claim-access-input');
let pending = false;
let challengeId;
let verificationToken;
let verificationExpiresAt = 0;
let expiryTimer;
let cooldownUntil = 0;
let epoch = 0;
const prizeTypes = { gift_card: 'Gift card', license_key: 'Game / software key',
  redemption_link: 'Redemption link', other: 'Digital prize' };
const hasAccess = () => Boolean(verificationToken) && Date.now() < verificationExpiresAt;

function clearPrizeDetails() {
  element('claim-reward-details').textContent = '';
  element('claim-reward-delivery').hidden = true;
  element('claim-reward-redeem').hidden = true;
  element('claim-reward-redeem').removeAttribute('href');
  element('claim-reward-state').textContent = '';
}

function controls() {
  for (const item of [form, requestForm, codeForm]) item.querySelector('fieldset').disabled = pending;
  const seconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
  const resend = element('claim-access-resend');
  const request = element('claim-access-send');
  resend.disabled = request.disabled = pending || Boolean(seconds);
  resend.textContent = seconds ? `Request a new code in ${seconds}s` : 'Request a new code';
  request.textContent = seconds ? `Request a code in ${seconds}s` : 'Send verification code';
}

function lock(message = 'Verify your winner email to continue. No account is required.') {
  epoch++;
  clearTimeout(expiryTimer);
  verificationToken = undefined;
  verificationExpiresAt = 0;
  challengeId = undefined;
  clearPrizeDetails();
  for (const id of ['claim-title', 'claim-prize', 'claim-deadline', 'claim-instructions', 'claim-reward-label', 'claim-reward-type']) {
    element(id).textContent = '';
  }
  element('claim-heading').textContent = 'Verify your email';
  element('claim-introduction').textContent = 'An invitation link alone cannot access or claim a prize.';
  element('claim-details').hidden = true;
  element('claim-reward').hidden = true;
  form.hidden = true;
  form.reset();
  requestForm.hidden = false;
  codeForm.hidden = true;
  codeForm.reset();
  gate.hidden = false;
  state.textContent = message;
  controls();
}

function render(info) {
  if (!hasAccess() || info?.emailVerified !== true) {
    lock('Email verification expired. Request a new code to continue.');
    return;
  }
  clearPrizeDetails();
  gate.hidden = true;
  for (const [id, field] of Object.entries({ 'claim-heading': 'heading', 'claim-introduction': 'introduction',
    'claim-title': 'title', 'claim-prize': 'prize', 'claim-instructions': 'instructions' })) {
    element(id).textContent = info[field];
  }
  element('claim-deadline').textContent = info.claimed
    ? `Claimed ${new Date(info.claimedAt).toLocaleString()}`
    : `Claim before ${new Date(info.expiresAt).toLocaleString()}`;
  element('claim-details').hidden = false;
  form.hidden = info.claimed;
  const reward = info.reward;
  element('claim-reward').hidden = !reward;
  if (reward) {
    element('claim-reward-label').textContent = reward.label;
    element('claim-reward-type').textContent = prizeTypes[reward.type] || 'Digital prize';
    element('claim-reward-help').textContent = info.claimed
      ? 'These prize details are private. Save them somewhere safe and do not share your claim link.'
      : 'Your private prize details will appear here after you confirm your claim.';
    if (info.claimed && typeof reward.details === 'string') {
      element('claim-reward-details').textContent = reward.details;
      element('claim-reward-delivery').hidden = false;
      if (reward.type === 'redemption_link') {
        try {
          const url = new URL(reward.details);
          if (url.protocol === 'https:' && !url.username && !url.password) {
            element('claim-reward-redeem').href = url.href;
            element('claim-reward-redeem').hidden = false;
          }
        } catch { /* Non-link prize details remain safely readable as text. */ }
      }
    }
  }
  state.textContent = info.claimed
    ? `${info.successMessage}${info.deliveryMode === 'email' ? ' Look for a separate prize email at your verified entry address.' : ''}`
    : 'Your email is verified. Review your prize and confirm below.';
}

function failure(error) {
  if (error.retryAfter) cooldownUntil = Date.now() + error.retryAfter * 1000;
  if (error.status === 403 && verificationToken) {
    lock('Email verification is no longer valid. Request a new code to continue.');
    return;
  }
  clearPrizeDetails();
  state.textContent = error.name === 'TimeoutError' || error instanceof TypeError
    ? 'The request could not finish. Check your connection and try again.' : error.message;
}

async function run(message, callback) {
  if (pending) return;
  pending = true;
  state.textContent = message;
  controls();
  try { await callback(); }
  catch (error) { failure(error); }
  finally { pending = false; controls(); }
}

async function privateRequest(action, extra = {}) {
  if (!hasAccess()) { lock('Email verification expired. Request a new code.'); return null; }
  const proof = verificationToken;
  const result = await submitGiveawayRequest({ action, token, verificationToken: proof, ...extra });
  if (!hasAccess()) { lock('Email verification expired. Request a new code.'); return null; }
  if (verificationToken !== proof) return null;
  return result;
}

async function requestCode() {
  const current = epoch;
  const result = await submitGiveawayRequest({ action: 'claim-request-code', token });
  if (current !== epoch) return;
  challengeId = result.challengeId;
  cooldownUntil = Date.now() + result.retryAfter * 1000;
  codeForm.reset();
  requestForm.hidden = true;
  codeForm.hidden = false;
  state.textContent = result.deliveryUncertain
    ? 'Delivery could not be confirmed. Check the winner email inbox and spam folder, or request a new code after the cooldown.'
    : 'A code was sent to the verified email used for the winning entry. It is valid for up to 10 minutes.';
  codeInput.focus();
}

requestForm.addEventListener('submit', (event) => {
  event.preventDefault();
  run('Sending your verification code…', requestCode);
});
element('claim-access-resend').addEventListener('click', () => run('Sending a new verification code…', requestCode));
codeForm.addEventListener('submit', (event) => {
  event.preventDefault();
  run('Verifying your winner email…', async () => {
    const current = epoch;
    const result = await submitGiveawayRequest({ action: 'claim-verify-code', token, challengeId, code: codeInput.value });
    if (current !== epoch) return;
    if (result.verified !== true || !/^[A-Za-z0-9_-]{43}$/.test(result.verificationToken || '')) {
      throw new Error('Verification could not finish. Request a new code.');
    }
    verificationToken = result.verificationToken;
    verificationExpiresAt = Date.parse(result.verificationExpiresAt);
    if (!hasAccess()) { lock('Email verification expired. Request a new code.'); return; }
    expiryTimer = setTimeout(() => lock('Email verification expired. Request a new code to continue.'), verificationExpiresAt - Date.now());
    codeForm.reset();
    challengeId = undefined;
    gate.hidden = true;
    const info = await privateRequest('claim-info');
    if (info) render(info);
  });
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  run('Confirming your claim…', async () => {
    const info = await privateRequest('claim', { accepted: element('claim-accepted').checked });
    if (info) render(info);
  });
});

element('claim-reward-copy').addEventListener('click', async () => {
  if (!hasAccess()) { lock('Email verification expired. Request a new code.'); return; }
  const details = element('claim-reward-details').textContent;
  if (!details) return;
  try {
    await navigator.clipboard.writeText(details);
    if (hasAccess()) element('claim-reward-state').textContent = 'Prize details copied.';
  } catch {
    if (hasAccess()) {
      element('claim-reward-state').textContent = 'Copy is unavailable. Select the prize details above and copy them.';
      element('claim-reward-details').focus();
    }
  }
});
window.addEventListener('pagehide', () => lock());
window.addEventListener('pageshow', (event) => { if (event.persisted) start(); });
document.addEventListener('visibilitychange', () => {
  if (verificationToken && !hasAccess()) lock('Email verification expired. Request a new code.');
});
setInterval(controls, 1000);

async function start() {
  lock();
  const current = epoch;
  gate.hidden = true;
  state.textContent = 'Checking your invitation…';
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) {
    state.textContent = 'Open the private claim link in your GlitchRealm winner email to continue.';
    return;
  }
  try {
    // Inspection with the link alone can only validate availability, not disclose details.
    await submitGiveawayRequest({ action: 'claim-info', token });
    if (current !== epoch) return;
    gate.hidden = false;
    state.textContent = 'Verify your winner email to continue. Request a one-time code below.';
  } catch (error) { failure(error); }
}
start();
