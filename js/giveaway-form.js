import { COUNTRIES } from './giveaway-model.mjs';

const endpoint = '/.netlify/functions/giveaway-entry';
const element = (id) => document.getElementById(id);

let appCheckReady;
async function getAppCheck() {
  appCheckReady ??= (async () => {
    const [sdk, firebase, config] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/13.5.1/firebase-app-check.js'),
      import('https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js'),
      fetch(endpoint).then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        return data;
      }),
    ]);
    // Reuse the registered web app without changing the main site's provider
    // configuration or its signed-in Firebase clients.
    // Claims need only App Check: do not start Auth, banners, or profile enrichment.
    const options = window.firebaseApp?.options || {
      apiKey: 'AIzaSyCo5hr7ULHLL_0UAAst74g8ePZxkB7OHFQ',
      projectId: 'shared-sign-in',
      appId: '1:332039027753:web:aa7c6877d543bb90363038',
    };
    const app = firebase.initializeApp(options, 'giveaway-attestation');
    const appCheck = sdk.initializeAppCheck(app, {
      provider: new sdk.ReCaptchaEnterpriseProvider(config.siteKey),
    });
    return { sdk, appCheck };
  })().catch((error) => {
    appCheckReady = null;
    throw error;
  });
  return appCheckReady;
}

export async function submitGiveawayRequest(data) {
  const { sdk, appCheck } = await getAppCheck();
  let token;
  try {
    ({ token } = await sdk.getLimitedUseToken(appCheck));
  } catch {
    throw new Error('Browser verification could not load. Allow reCAPTCHA, then try again.');
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Firebase-AppCheck': token },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Unable to complete your request. Try again.');
    error.status = response.status;
    error.retryAfter = Number(response.headers.get('Retry-After'));
    throw error;
  }
  return result;
}
const submit = submitGiveawayRequest;

const STATUS_COPY = {
  scheduled: 'Entries open at the date shown above.',
  closed: 'Entries are closed.',
  drawing: 'Entries are closed. Winner selection is in progress.',
  completed: 'This giveaway has ended.',
  cancelled: 'This giveaway was cancelled. No further entries will be accepted.',
  archived: 'This giveaway is archived and no longer accepting entries.',
};

export function setupGiveawayForm(slug) {
  const entry = element('giveaway-entry-form');
  const verification = element('giveaway-code-form');
  const entryState = element('giveaway-entry-state');
  const country = element('giveaway-country');
  const code = element('giveaway-code');
  const resend = element('giveaway-resend');
  const names = new Intl.DisplayNames(['en'], { type: 'region' });
  const options = [...COUNTRIES].map((id) => new Option(names.of(id), id));
  options.sort((a, b) => a.label.localeCompare(b.label, 'en'));
  country.append(...options);

  let status;
  let snapshot;
  let payload;
  let challengeId;
  let pending = false;
  let confirmed = false;
  let cooldownUntil = 0;
  let entryStarted = false;

  function measureEntryStart() {
    if (entryStarted || status !== 'active' || confirmed) return;
    entryStarted = true;
    window.GRAnalytics?.track('giveaway_entry_start', { giveaway_id: slug, entry_source: 'detail' });
  }

  element('giveaway-enter-link').addEventListener('click', measureEntryStart);
  entry.addEventListener('input', measureEntryStart);

  function render() {
    const active = status === 'active' && Boolean(snapshot?.rulesVersion);
    element('giveaway-enter-link').hidden = !active || confirmed;
    entry.hidden = !active || confirmed || Boolean(challengeId);
    verification.hidden = !active || confirmed || !challengeId;
    entry.querySelector('fieldset').disabled = pending;
    verification.querySelector('fieldset').disabled = pending;
    const seconds = Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
    resend.disabled = Boolean(seconds);
    const label = seconds ? `Request a new code in ${seconds}s` : 'Request a new code';
    if (resend.textContent !== label) resend.textContent = label;
  }

  async function run(message, fn) {
    if (pending || confirmed || status !== 'active') return;
    pending = true;
    entryState.textContent = message;
    render();
    try {
      await fn();
    } catch (error) {
      if (error.retryAfter) cooldownUntil = Date.now() + error.retryAfter * 1000;
      if (status === 'active') {
        entryState.textContent = error.name === 'TimeoutError' || error instanceof TypeError || error instanceof SyntaxError
          ? 'The request could not finish. Check your connection and try again.'
          : error.message;
      }
    } finally {
      pending = false;
      render();
      if (!verification.hidden && !confirmed) code.focus();
    }
  }

  async function sendCode(details) {
    const result = await submit({ ...details, action: 'request' });
    if (details.rulesVersion !== snapshot?.rulesVersion || status !== 'active') return;
    window.GRAnalytics?.track('giveaway_verification_requested', { giveaway_id: slug });
    payload = details;
    challengeId = result.challengeId;
    cooldownUntil = Date.now() + result.retryAfter * 1000;
    verification.reset();
    element('giveaway-code-help').textContent = `Enter the latest code sent to ${details.email}. It expires after 10 minutes.`;
    entryState.textContent = result.deliveryUncertain
      ? 'We couldn’t confirm delivery. Check your inbox and spam folder, or request another code after the cooldown.'
      : 'Verification code requested. Check your email.';
  }

  entry.addEventListener('submit', (event) => {
    event.preventDefault();
    measureEntryStart();
    const fields = new FormData(entry);
    const details = {
      slug, rulesVersion: snapshot?.rulesVersion, email: String(fields.get('email')).trim(),
      displayName: fields.get('displayName'), country: fields.get('country'),
      eligible: fields.has('eligible'), acceptedRules: fields.has('acceptedRules'),
    };
    run('Requesting a verification code…', () => sendCode(details));
  });

  resend.addEventListener('click', () => run('Requesting a new code…', () => sendCode(payload)));
  element('giveaway-edit').addEventListener('click', () => {
    challengeId = null;
    payload = null;
    entryState.textContent = 'Update your details and request a new code.';
    render();
    element('giveaway-name').focus();
  });

  verification.addEventListener('submit', (event) => {
    event.preventDefault();
    const enteredCode = code.value;
    run('Verifying your email…', async () => {
      const result = await submit({
        slug, rulesVersion: payload.rulesVersion, email: payload.email, challengeId,
        action: 'verify', code: enteredCode,
      });
      confirmed = true;
      if (result.alreadyEntered === false) {
        window.GRAnalytics?.track('giveaway_entry_confirmed', { giveaway_id: slug });
      }
      verification.reset();
      entry.reset();
      payload = null;
      challengeId = null;
      entryState.textContent = result.alreadyEntered
        ? 'You already have a verified entry for this giveaway.'
        : 'Your entry is confirmed. Look for a confirmation email in your inbox.';
      entryState.tabIndex = -1;
      entryState.focus();
    });
  });

  return (nextStatus, nextSnapshot) => {
    const rulesChanged = snapshot && nextSnapshot?.rulesVersion !== snapshot.rulesVersion;
    if (rulesChanged) {
      challengeId = null;
      payload = null;
      entry.elements.eligible.checked = false;
      entry.elements.acceptedRules.checked = false;
    }
    if (!confirmed) {
      if (nextStatus === 'cancelled' && nextSnapshot?.cancellationNotice) {
        entryState.textContent = `This giveaway was cancelled. ${nextSnapshot.cancellationNotice}`;
      } else if (nextStatus !== 'active') {
        entryState.textContent = STATUS_COPY[nextStatus] ?? '';
      } else if (!nextSnapshot?.rulesVersion) {
        entryState.textContent = 'Entry is unavailable because the official rules have not been configured.';
      } else if (rulesChanged) {
        entryState.textContent = 'The rules changed. Review them before entering.';
      } else if (nextStatus !== status) {
        entryState.textContent = '';
      }
    }
    status = nextStatus;
    snapshot = nextSnapshot;
    render();
  };
}
