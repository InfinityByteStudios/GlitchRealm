import { DIRECTORY_STATUSES, SITE, giveawayStatus, giveawayUrl, httpsUrl, isPublished, validSlug } from './giveaway-model.mjs';
import { setupGiveawayForm } from './giveaway-form.js';

const byId = (id) => document.getElementById(id);
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' });
const labels = {
  scheduled: 'Scheduled', active: 'Active', closed: 'Closed', drawing: 'Drawing',
  completed: 'Completed', cancelled: 'Cancelled', archived: 'Archived',
};
const empty = {
  active: 'No giveaways are open right now. Check the upcoming section for scheduled draws.',
  upcoming: 'No new giveaways are scheduled. Check back for announcements.',
  past: 'Past giveaways and their results will appear here.',
};

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function badge(element, status) {
  element.textContent = labels[status] || '';
  element.dataset.status = status;
}

function date(timestamp) {
  const result = node('time');
  if (timestamp?.toDate) {
    const value = timestamp.toDate();
    result.dateTime = value.toISOString();
    result.textContent = `${dateFormat.format(value)} (local time)`;
  }
  return result;
}

function cover(img, data) {
  img.src = httpsUrl(data.coverUrl) || `${SITE}/assets/favicon-512.png`;
  img.alt = data.coverAlt || '';
}

function card(data, status) {
  const item = node('article', '', 'giveaway-card');
  const artwork = node('img', '', 'giveaway-cover');
  artwork.width = 960;
  artwork.height = 540;
  artwork.loading = 'lazy';
  artwork.decoding = 'async';
  cover(artwork, data);
  const body = node('div', '', 'giveaway-card-body');
  const indicator = node('p', '', 'giveaway-badge');
  badge(indicator, status);
  const closing = node('p', status === 'scheduled' ? 'Opens ' : 'Closes ', 'giveaway-card-date');
  closing.append(date(status === 'scheduled' ? data.opensAt : data.closesAt));
  const link = node('a', status === 'active' ? 'View giveaway' : 'View details', 'btn btn-secondary');
  link.href = `/giveaways/${data.slug}`;
  link.setAttribute('aria-label', `View giveaway: ${data.title}`);
  const meta = node('div', '', 'giveaway-card-meta');
  meta.append(node('p', `Provided by ${data.providerName}`),
    node('p', `${data.winnerCount} ${data.winnerCount === 1 ? 'winner' : 'winners'}`));
  body.append(indicator, node('h3', data.title), node('p', data.prizeName, 'giveaway-card-prize'), meta, closing, link);
  item.append(artwork, body);
  return item;
}

function startDirectory(db, home) {
  const directory = byId('giveaway-directory');
  const state = byId('giveaway-directory-state');
  const grids = home ? {}
    : Object.fromEntries([...directory.querySelectorAll('[data-group]')].map((el) => [el.dataset.group, el]));
  let rows = [];
  let lastLayout = '';
  function render(force = false) {
    const now = Date.now();
    const groups = { active: [], upcoming: [], past: [] };
    rows.forEach((row) => {
      const status = giveawayStatus(row, now);
      if (DIRECTORY_STATUSES.includes(status)) {
        const group = status === 'active' ? 'active' : status === 'scheduled' ? 'upcoming' : 'past';
        groups[group].push({ row, status });
      }
    });
    const layout = JSON.stringify(Object.entries(groups).map(([group, entries]) =>
      [group, entries.map(({ row, status }) => [row.slug, status])]));
    if (layout === lastLayout && !force) return;
    lastLayout = layout;
    if (home) {
      home.hidden = groups.active.length === 0;
      return;
    }
    for (const [group, grid] of Object.entries(grids)) {
      const byTime = group === 'upcoming' ? 'opensAt' : 'closesAt';
      groups[group].sort((a, b) => ((a.row[byTime]?.toMillis?.() ?? 0) - (b.row[byTime]?.toMillis?.() ?? 0))
        * (group === 'past' ? -1 : 1));
      const visible = groups[group];
      grid.replaceChildren(...visible.map(({ row, status }) => card(row, status)));
      if (!visible.length) grid.append(node('p', empty[group], 'giveaway-empty'));
    }
  }
  const { firestoreCollection, firestoreQuery, firestoreWhere, firestoreOnSnapshot } = window;
  const statuses = home ? ['scheduled', 'active'] : DIRECTORY_STATUSES;
  const query = firestoreQuery(firestoreCollection(db, 'giveaways'), firestoreWhere('status', 'in', statuses));
  firestoreOnSnapshot(query, (snapshot) => {
    rows = snapshot.docs.filter((doc) => validSlug(doc.id)).map((doc) => ({ ...doc.data(), slug: doc.id }));
    if (directory) directory.hidden = false;
    if (state) state.hidden = true;
    render(true);
  }, () => {
    rows = [];
    if (home) home.hidden = true;
    if (directory) directory.hidden = true;
    if (state) {
      state.hidden = false;
      state.textContent = 'Giveaways couldn’t load. Reload the page to try again.';
    }
  });
  setInterval(render, 1000);
}

function countdown(timestamp) {
  let seconds = Math.max(0, Math.ceil((timestamp.toMillis() - Date.now()) / 1000));
  const days = Math.floor(seconds / 86_400);
  seconds %= 86_400;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${days ? `${days}d ` : ''}${hours}h ${minutes}m ${seconds % 60}s`;
}

function startDetail(db) {
  const slug = location.pathname.match(/^\/giveaways\/([^/]+)\/?$/)?.[1];
  const intro = byId('giveaway-intro');
  const content = byId('giveaway-content');
  const state = byId('giveaway-detail-state');
  let giveaway;
  let form;
  let measuredView = false;
  const missing = () => {
    giveaway = null;
    document.title = 'Giveaway unavailable | GlitchRealm';
    intro.querySelector('h1').textContent = 'Giveaway';
    intro.querySelector('p').textContent = '';
    intro.hidden = true;
    content.hidden = true;
    state.hidden = false;
    state.textContent = 'This giveaway isn’t available. Browse the directory for other giveaways.';
  };
  if (!validSlug(slug)) {
    missing();
    return;
  }

  function refreshStatus() {
    if (!giveaway) return;
    const status = giveawayStatus(giveaway);
    badge(byId('giveaway-badge'), status);
    byId('giveaway-countdown').textContent = status === 'active' ? `Closes in ${countdown(giveaway.closesAt)}`
      : status === 'scheduled' ? `Opens in ${countdown(giveaway.opensAt)}` : '';
    form(status, giveaway);
  }

  const url = giveawayUrl(slug);
  byId('giveaway-share').addEventListener('click', async () => {
    const share = byId('giveaway-share-state');
    try {
      if (navigator.share) {
        await navigator.share({ title: giveaway.title, url });
      } else {
        await navigator.clipboard.writeText(url);
        share.textContent = 'Giveaway link copied.';
      }
      window.GRAnalytics?.track('giveaway_share', { giveaway_id: slug });
    } catch (error) {
      if (error.name === 'AbortError') return;
      const input = byId('giveaway-share-url');
      input.value = url;
      input.hidden = false;
      input.select();
      share.textContent = 'Copy the link to share this giveaway.';
    }
  });

  const { firestoreDoc, firestoreOnSnapshot } = window;
  firestoreOnSnapshot(firestoreDoc(db, 'giveaways', slug), (snapshot) => {
    const data = snapshot.data();
    if (!isPublished(data)) return missing();
    giveaway = data;
    form ??= setupGiveawayForm(slug);
    intro.querySelector('h1').textContent = data.title;
    intro.querySelector('p').textContent = data.description;
    document.title = `${data.title} | GlitchRealm Giveaways`;
    cover(byId('giveaway-cover'), data);
    const provider = httpsUrl(data.providerUrl);
    const providerLink = node(provider ? 'a' : 'span', data.providerName);
    if (provider) providerLink.href = provider;
    let retailValue = '';
    if (Number.isFinite(data.retailValue) && /^[A-Z]{3}$/.test(data.currency)) {
      retailValue = new Intl.NumberFormat('en', {
        style: 'currency', currency: data.currency, currencyDisplay: 'code',
      }).format(data.retailValue);
    }
    const facts = [
      ['Prize', data.prizeName], ['Provided by', providerLink],
      ['Approx. retail value', retailValue], ['Winners', String(data.winnerCount)],
      ['Opens', date(data.opensAt)], ['Closes', date(data.closesAt)],
    ];
    byId('giveaway-facts').replaceChildren(...facts.flatMap(([label, value]) => {
      const description = node('dd');
      description.append(value);
      return [node('dt', label), description];
    }));
    byId('giveaway-prize-copy').textContent = data.prizeDetails;
    byId('giveaway-eligibility-copy').textContent = data.eligibility;
    byId('giveaway-rules-copy').textContent = data.rules;
    const winners = ['completed', 'archived'].includes(data.status) && Array.isArray(data.winnerLabels)
      ? data.winnerLabels.filter((label) => typeof label === 'string') : [];
    byId('giveaway-winner-list').replaceChildren(...winners.map((label) => node('li', label)));
    byId('giveaway-winners').hidden = !winners.length;
    intro.hidden = false;
    content.hidden = false;
    state.hidden = true;
    if (!measuredView) {
      measuredView = true;
      window.GRAnalytics?.track('giveaway_view', { giveaway_id: slug });
    }
    refreshStatus();
  }, (error) => {
    missing();
    if (error.code !== 'permission-denied') {
      state.textContent = 'This giveaway couldn’t load. Reload the page to try again.';
    }
  });
  setInterval(refreshStatus, 1000);
}

async function initialize() {
  await window.firebaseReady;
  const db = window.firebaseFirestore;
  if (db) {
    const home = byId('homepage-giveaways');
    if (home || byId('giveaway-directory')) startDirectory(db, home);
    if (byId('giveaway-content')) startDetail(db);
    return;
  }
  const state = byId('giveaway-directory-state') || byId('giveaway-detail-state');
  if (state) state.textContent = 'Giveaways couldn’t load. Reload the page to try again.';
}

initialize();
