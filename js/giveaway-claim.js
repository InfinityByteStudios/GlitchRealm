import { submitGiveawayRequest } from './giveaway-form.js';

const token = window.giveawayClaimToken;
delete window.giveawayClaimToken;
const element = (id) => document.getElementById(id);
const state = element('claim-state');
const form = element('claim-form');
let pending = false;
const prizeTypes = { gift_card: 'Gift card', license_key: 'Game / software key',
  redemption_link: 'Redemption link', other: 'Digital prize' };

function clearPrizeDetails() {
  element('claim-reward-details').textContent = '';
  element('claim-reward-delivery').hidden = true;
  element('claim-reward-redeem').hidden = true;
  element('claim-reward-redeem').removeAttribute('href');
  element('claim-reward-state').textContent = '';
}

function render(info) {
  clearPrizeDetails();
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
    : 'Your invitation is valid. Review your prize and confirm below.';
}

function failure(error) {
  clearPrizeDetails();
  state.textContent = error.name === 'TimeoutError' || error instanceof TypeError
    ? 'The request could not finish. Reopen your original invitation email and try again.'
    : error.message;
}

element('claim-reward-copy').addEventListener('click', async () => {
  const details = element('claim-reward-details').textContent;
  if (!details) return;
  try {
    await navigator.clipboard.writeText(details);
    element('claim-reward-state').textContent = 'Prize details copied.';
  } catch {
    element('claim-reward-state').textContent = 'Copy is unavailable. Select the prize details above and copy them.';
    element('claim-reward-details').focus();
  }
});
window.addEventListener('pagehide', clearPrizeDetails);
window.addEventListener('pageshow', (event) => { if (event.persisted) start(); });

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
