import { submitGiveawayRequest } from './giveaway-form.js';

const token = window.giveawayClaimToken;
delete window.giveawayClaimToken;
const element = (id) => document.getElementById(id);
const state = element('claim-state');
const form = element('claim-form');
let pending = false;

function render(info) {
  for (const [id, field] of Object.entries({ 'claim-heading': 'heading', 'claim-introduction': 'introduction',
    'claim-title': 'title', 'claim-prize': 'prize', 'claim-instructions': 'instructions' })) {
    element(id).textContent = info[field];
  }
  element('claim-deadline').textContent = info.claimed
    ? `Claimed ${new Date(info.claimedAt).toLocaleString()}`
    : `Claim before ${new Date(info.expiresAt).toLocaleString()}`;
  element('claim-details').hidden = false;
  form.hidden = info.claimed;
  state.textContent = info.claimed
    ? `${info.successMessage}${info.deliveryMode === 'email' ? ' Look for a separate prize email at your verified entry address.' : ''}`
    : 'Your invitation is valid. Review your prize and confirm below.';
}

function failure(error) {
  state.textContent = error.name === 'TimeoutError' || error instanceof TypeError
    ? 'The request could not finish. Reopen your original invitation email and try again.'
    : error.message;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (pending) return;
  pending = true;
  form.querySelector('fieldset').disabled = true;
  state.textContent = 'Confirming your claim…';
  try {
    render(await submitGiveawayRequest({ action: 'claim', token, accepted: element('claim-accepted').checked }));
  } catch (error) { failure(error); }
  finally { pending = false; form.querySelector('fieldset').disabled = false; }
});

async function start() {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token || '')) {
    state.textContent = 'Open the private claim link in your GlitchRealm winner email to continue.';
    return;
  }
  try {
    render(await submitGiveawayRequest({ action: 'claim-info', token }));
  } catch (error) { failure(error); }
}
start();
