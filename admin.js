// GlitchRealm Admin Panel - Core Logic
// Requires Firebase globals set by index.html module script
// Note: the authoritative admin UID list lives on the SERVER
// (env GLITCHREALM_ADMIN_UIDS + the function's fallback list). The local
// list below is only a pre-check hint — the server is the authority.

const DEV_UIDS = new Set();
const FALLBACK_ADMIN_UIDS = [
    '6iZDTXC78aVwX22qrY43BOxDRLt1',
    'YR3c4TBw09aK7yYxd7vo0AmI6iG3',
    'g14MPDZzUzR9ELP7TD6IZgk3nzx2',
    '4oGjihtDjRPYI0LsTDhpXaQAJjk1',
    'ZEkqLM6rNTZv1Sun0QWcKYOIbon1'
];

function applyUidListToDevSet(list) {
    DEV_UIDS.clear();
    (Array.isArray(list) ? list : []).forEach((uid) => {
        const value = String(uid || '').trim();
        if (value) DEV_UIDS.add(value);
    });
    return DEV_UIDS;
}

function buildFallbackUidList() {
    const merged = [];

    if (window.__ADMIN_UIDS__ instanceof Set) {
        window.__ADMIN_UIDS__.forEach((uid) => merged.push(String(uid || '').trim()));
    }

    if (window.GlitchRealmDev && window.GlitchRealmDev.DEV_UIDS) {
        try {
            Array.from(window.GlitchRealmDev.DEV_UIDS).forEach((uid) => {
                merged.push(String(uid || '').trim());
            });
        } catch (e) {
            // ignore and continue
        }
    }

    FALLBACK_ADMIN_UIDS.forEach((uid) => merged.push(uid));
    return merged.filter(Boolean);
}

async function loadAdminUids() {
    try {
        if (window.__ADMIN_UIDS__ instanceof Set && window.__ADMIN_UIDS__.size > 0) {
            return applyUidListToDevSet(Array.from(window.__ADMIN_UIDS__));
        }

        if (typeof window.loadAdminUids === 'function') {
            const setFromInline = await window.loadAdminUids();
            return applyUidListToDevSet(Array.from(setFromInline || []));
        }

        const endpoints = [
            '/.netlify/functions/admin-auth-uids',
            'https://glitchrealm.ca/.netlify/functions/admin-auth-uids',
            '/.netlify/functions/admin-uids',
            'https://glitchrealm.ca/.netlify/functions/admin-uids'
        ];
        let data = null;

        for (const endpoint of endpoints) {
            try {
                const res = await fetch(endpoint, { credentials: 'omit' });
                if (!res.ok) continue;
                data = await res.json();
                break;
            } catch (e) {
                // Try next endpoint
            }
        }

        if (!data) throw new Error('Failed to load admin UIDs');
        const list = Array.isArray(data?.uids) ? data.uids.map(v => String(v || '').trim()).filter(Boolean) : [];
        if (!list.length) {
            const fallback = buildFallbackUidList();
            applyUidListToDevSet(fallback);
            window.__ADMIN_UIDS__ = new Set(fallback);
            return DEV_UIDS;
        }

        applyUidListToDevSet(list);
        window.__ADMIN_UIDS__ = new Set(list);
    } catch (e) {
        const fallback = buildFallbackUidList();
        applyUidListToDevSet(fallback);
        window.__ADMIN_UIDS__ = new Set(fallback);
    }

    return DEV_UIDS;
}

let currentUser = null;
let showSection = () => {};
let cachedData = {};
// Game titles seen in the Game Submissions and Catalog lists, so audit entries can name the game.
const gameTitles = new Map();
// Last known staff status, so a change can record what it replaced.
let staffLastLoaded = null;

// ================================================================
// INIT
// ================================================================
function waitForFirebase() {
    return new Promise(resolve => {
        if (window.firebaseDb) return resolve();
        window.addEventListener('firebaseReady', resolve, { once: true });
    });
}

async function init() {
    // Attach login handler only when inline onsubmit is not present.
    // The page currently uses an inline gate (UID pre-check) that calls handleLogin.
    const loginForm = document.getElementById('login-form');
    if (loginForm && !loginForm.hasAttribute('onsubmit')) {
        loginForm.addEventListener('submit', handleLogin);
    }
    setupLoginPasskey();
    const uidField = document.getElementById('login-uid');
    if (uidField) {
        uidField.addEventListener('input', syncEmailField);
        syncEmailField();
    }
    await loadAdminUids();
    await waitForFirebase();
}

// ----------------------------------------------------------------
// Remembered sign-in emails
// The UID -> email lookup in Firestore is blocked for signed-out visitors by
// security rules, so it can never work before login. Instead we remember the
// email on this device after the first successful sign-in.
// ----------------------------------------------------------------
const EMAIL_CACHE_PREFIX = 'gr_admin_email:';

function getRememberedEmail(uid) {
    try { return localStorage.getItem(EMAIL_CACHE_PREFIX + uid) || ''; } catch (e) { return ''; }
}

function rememberEmail(uid, email) {
    try { localStorage.setItem(EMAIL_CACHE_PREFIX + uid, email); } catch (e) { /* storage unavailable */ }
}

function forgetEmail(uid) {
    try { localStorage.removeItem(EMAIL_CACHE_PREFIX + uid); } catch (e) { /* storage unavailable */ }
}

// Show the email field only when this device doesn't know the email for the typed UID.
function syncEmailField() {
    const uidEl = document.getElementById('login-uid');
    const field = document.getElementById('login-email-field');
    if (!uidEl || !field) return;
    const uid = uidEl.value.trim();
    const known = uid && getRememberedEmail(uid);
    field.style.display = (uid.length >= 20 && !known) ? 'flex' : 'none';
}

function setLoginBusy(busy) {
    const btn = document.getElementById('login-btn');
    if (!btn) return;
    btn.disabled = busy;
    btn.textContent = busy ? 'Signing in…' : 'Sign in';
}

function handleLogin(e) {
    e.preventDefault();
    const uidInput = document.getElementById('login-uid').value.trim();
    const password = (document.getElementById('login-password') && document.getElementById('login-password').value) || '';
    const errorEl = document.getElementById('login-error');

    errorEl.style.display = 'none';

    if (!DEV_UIDS.has(uidInput)) {
        errorEl.textContent = 'Invalid admin UID.';
        errorEl.style.display = 'block';
        return;
    }

    // Require a password so we can create a Firebase auth session (needed for Firestore permissions)
    if (!password) {
        errorEl.textContent = 'Please enter your password.';
        errorEl.style.display = 'block';
        return;
    }

    setLoginBusy(true);

    (async () => {
        try {
            // Ensure Firebase helpers are ready
            await waitForFirebase();

            // Email priority: typed in the form > remembered on this device > Firestore lookup
            const typedEmail = (document.getElementById('login-email') && document.getElementById('login-email').value.trim()) || '';
            let email = typedEmail || getRememberedEmail(uidInput);

            if (!email) {
                try {
                    const userDocSnap = await window.firestoreGetDoc(docRef('users', uidInput));
                    if (userDocSnap && userDocSnap.exists && userDocSnap.exists()) {
                        const userData = userDocSnap.data();
                        email = userData && (userData.email || userData.emailAddress || userData.email_address);
                    }
                } catch (lookupErr) {
                    // Expected while signed out: Firestore rules block the read.
                    email = null;
                }
            }

            if (!email) {
                const field = document.getElementById('login-email-field');
                if (field) field.style.display = 'flex';
                const emailInput = document.getElementById('login-email');
                if (emailInput) emailInput.focus();
                errorEl.textContent = 'First time on this device: enter your admin email once. It will be remembered for next time.';
                errorEl.style.display = 'block';
                return;
            }

            // Import signInWithEmailAndPassword dynamically (Firebase auth helper)
            const authMod = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
            const { signInWithEmailAndPassword, signOut } = authMod;

            // Attempt sign-in to establish Firebase auth session
            await signInWithEmailAndPassword(window.firebaseAuth, email, password);

            // Ensure current user is the expected admin
            const activeUser = window.currentFirebaseUser || (window.firebaseAuth && window.firebaseAuth.currentUser);
            if (!activeUser || !DEV_UIDS.has(activeUser.uid)) {
                // Unexpected: sign-in succeeded but user isn't in DEV_UIDS
                try { await signOut(window.firebaseAuth); } catch(e){}
                forgetEmail(uidInput);
                errorEl.textContent = 'Signed in but not authorized as admin.';
                errorEl.style.display = 'block';
                return;
            }

            // Only remember the email once it is proven to belong to this admin UID
            if (activeUser.uid === uidInput) rememberEmail(uidInput, email);

            // Authenticated and authorized — show admin UI
            completeLogin(activeUser, email);

        } catch (err) {
            console.error('Login error:', err);
            const code = err && err.code;
            if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found' || code === 'auth/invalid-email') {
                // Firebase reports a wrong password and a wrong email with the same code, so the
                // remembered email may still be right. Keep it (only a successful sign-in changes it)
                // and show the field prefilled so it can be corrected without retyping it.
                errorEl.textContent = 'Email or password is incorrect. Check the email below and try again.';
                const field = document.getElementById('login-email-field');
                if (field) field.style.display = 'flex';
                const emailInput = document.getElementById('login-email');
                if (emailInput && !emailInput.value) emailInput.value = getRememberedEmail(uidInput);
            } else {
                errorEl.textContent = err && err.message ? err.message : 'Authentication failed.';
            }
            errorEl.style.display = 'block';
        } finally {
            setLoginBusy(false);
        }
    })();
}

// ----------------------------------------------------------------
// Post-login: shared by password sign-in and passkey sign-in
// ----------------------------------------------------------------
let appStarted = false;

function completeLogin(activeUser, knownEmail) {
    currentUser = { uid: activeUser.uid, email: activeUser.email || knownEmail || getRememberedEmail(activeUser.uid) || '' };
    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('access-denied').style.display = 'none';
    document.getElementById('admin-panel').style.display = 'flex';
    setAdminIdentity(activeUser.displayName || (currentUser.email ? currentUser.email.split('@')[0] : 'Admin'));

    if (!appStarted) {
        appStarted = true;
        setupNavigation();
        setupUserMenu();
        setupSettings();
        setupCatalogAndAudit();
        setupDeploys();
        setupFormsSubmissions();
        setupGiveaways();
        setupRecords();
        setupCommandPalette();
    }
    loadDashboard();

    const start = getPref('gr_admin_start', 'dashboard');
    if (start && start !== 'dashboard') {
        const nav = document.querySelector(`.nav-item[data-section="${start}"]`);
        if (nav) nav.click();
    }

    // Passkey sessions have no email/display name on the token, so fill them in from the profile.
    if (!activeUser.displayName) loadAdminProfile(activeUser.uid);

    handleRecordDeepLink();
}

function setAdminIdentity(name) {
    const display = name || 'Admin';
    document.getElementById('admin-name').textContent = display;
    document.getElementById('admin-avatar').textContent = display.charAt(0).toUpperCase();
    const menuName = document.getElementById('user-menu-name');
    if (menuName) menuName.textContent = display;
    const menuEmail = document.getElementById('user-menu-email');
    if (menuEmail) menuEmail.textContent = (currentUser && currentUser.email) || '';
}

async function loadAdminProfile(uid) {
    try {
        const snap = await window.firestoreGetDoc(docRef('users', uid));
        if (!snap || !snap.exists || !snap.exists()) return;
        const d = snap.data() || {};
        const name = d.displayName || d.username || d.name;
        if (d.email && currentUser && !currentUser.email) currentUser.email = d.email;
        if (name) setAdminIdentity(String(name));
        else setAdminIdentity(document.getElementById('admin-name').textContent);
        fillAccountFacts();
    } catch (e) {
        // Profile is optional; keep the generic name.
    }
}

// ================================================================
// HELPERS
// ================================================================
const db = () => window.firebaseDb;
const col = (...args) => window.firestoreCollection(db(), ...args);
const docRef = (...args) => window.firestoreDoc(db(), ...args);

function normalizePathSegments(path) {
    return String(path || '').split('/').map(s => s.trim()).filter(Boolean);
}

function colPath(path) {
    const segments = normalizePathSegments(path);
    if (segments.length === 0 || segments.length % 2 === 0) {
        throw new Error('Collection path must have an odd number of segments.');
    }
    return window.firestoreCollection(db(), ...segments);
}

function docPath(path, id) {
    const segments = normalizePathSegments(path);
    if (segments.length === 0 || segments.length % 2 === 0) {
        throw new Error('Collection path must have an odd number of segments before document ID.');
    }
    return window.firestoreDoc(db(), ...segments, id);
}

function escapeHTML(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
}

function escapeAttr(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function formatDate(ts) {
    if (!ts) return 'N/A';
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function truncate(str, max = 80) {
    if (!str) return '';
    return str.length > max ? str.slice(0, max) + '...' : str;
}

function showToast(message, type = 'success') {
    const toast = document.getElementById('toast');
    toast.textContent = message;
    toast.className = `toast ${type} show`;
    setTimeout(() => toast.classList.remove('show'), 3500);
}

// ================================================================
// NAVIGATION
// ================================================================
function setupNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    const sections = document.querySelectorAll('.content-section');
    const sectionTitle = document.getElementById('section-title');

    const sectionNames = {
        dashboard: 'Dashboard',
        games: 'Game Submissions',
        'forms-submissions': 'Forms Submissions',
        'developer-emails': 'Developer Emails',
        catalog: 'Live Game Catalog',
        news: 'News Articles',
        community: 'Community Posts',
        giveaways: 'Giveaways',
        banners: 'Site Banners',
        reports: 'Reports',
        reviews: 'Reviews',
        'staff-status': 'Staff Status',
        maintenance: 'Maintenance',
        database: 'Database Browser',
        effects: 'Seasonal Effects',
        audit: 'Audit Log',
        records: 'Change Records',
        deploys: 'Deploys',
        settings: 'Settings'
    };

    const sectionDescs = {
        dashboard: 'A quick look at what needs your attention.',
        games: 'Review, publish and manage submitted games.',
        'forms-submissions': 'Manage every game submission: read the whole record, publish, edit or delete it, or push a change to forms.glitchrealm.ca through the signed server proxy.',
        'developer-emails': 'Every submission with its developer contact address, game status and submission ID.',
        catalog: 'Edit live games, tags, age ratings and featured status. Delist or unpublish with a reason.',
        news: 'Publish, unpublish and edit news articles.',
        community: 'Moderate, pin and edit community posts.',
        giveaways: 'Author giveaways, publish them to the site and keep the public page up to date.',
        banners: 'Announcements shown at the top of every page.',
        reports: 'User reports on games and community posts.',
        reviews: 'Moderate game reviews, tune the content filter and track review activity.',
        'staff-status': 'The system status shown on the Support page.',
        maintenance: 'Temporarily redirect visitors to a maintenance page.',
        database: 'Browse and edit raw Firestore documents.',
        effects: 'Falling particle effects shown across the site.',
        audit: 'A read-only record of who changed what in the admin console, and when.',
        records: 'Uploaded change reports (.html), who stored them and when.',
        deploys: 'Start a production build of the live site and check its status.',
        settings: 'Your account, passkeys and personal preferences.'
    };
    const sectionDesc = document.getElementById('section-desc');
    const sidebar = document.querySelector('.sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');

    // ---------------------------------------------------------------- nav groups
    // The header used to be one long strip that scrolled sideways. It is now a short row of
    // groups; each one opens a dropdown with the sections inside it.
    const navGroups = Array.from(document.querySelectorAll('.nav-group'));

    function closeAllNavGroups(except) {
        navGroups.forEach(group => {
            if (group === except) return;
            group.classList.remove('open');
            const menu = group.querySelector('.nav-group-menu');
            const trigger = group.querySelector('.nav-group-trigger');
            if (menu) menu.hidden = true;
            if (trigger) trigger.setAttribute('aria-expanded', 'false');
        });
    }

    function toggleNavGroup(group) {
        const menu = group.querySelector('.nav-group-menu');
        const trigger = group.querySelector('.nav-group-trigger');
        if (!menu || !trigger) return;
        const willOpen = menu.hidden;
        closeAllNavGroups(group);
        menu.hidden = !willOpen;
        group.classList.toggle('open', willOpen);
        trigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }

    function markActiveNavGroup(target) {
        navGroups.forEach(group => {
            const owns = !!group.querySelector(`.nav-item[data-section="${target}"]`);
            group.classList.toggle('active', owns);
        });
    }

    navGroups.forEach(group => {
        const trigger = group.querySelector('.nav-group-trigger');
        if (!trigger) return;
        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleNavGroup(group);
        });
        const menu = group.querySelector('.nav-group-menu');
        if (!menu) return;
        menu.addEventListener('click', (e) => {
            // The item itself switches the section; the menu only needs to close.
            if (e.target.closest('.nav-item')) closeAllNavGroups();
        });
    });

    const externalTrigger = document.getElementById('external-menu-trigger');
    const externalMenu = document.getElementById('external-menu');

    function closeExternalMenu() {
        if (!externalTrigger || !externalMenu) return;
        externalMenu.hidden = true;
        externalTrigger.classList.remove('open');
        externalTrigger.setAttribute('aria-expanded', 'false');
    }

    if (externalTrigger && externalMenu) {
        externalTrigger.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = externalMenu.hidden;
            closeExternalMenu();
            externalMenu.hidden = !willOpen;
            externalTrigger.classList.toggle('open', willOpen);
            externalTrigger.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
        externalMenu.addEventListener('click', (e) => {
            if (e.target.closest('a')) closeExternalMenu();
        });
        document.addEventListener('click', (e) => {
            if (!e.target.closest('.topbar-external')) closeExternalMenu();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') closeExternalMenu();
        });
    }

    document.addEventListener('click', (e) => {
        if (e.target.closest && e.target.closest('.nav-group')) return;
        closeAllNavGroups();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') closeAllNavGroups();
    });

    function activate(target) {
        const nav = document.querySelector(`.nav-item[data-section="${target}"]`);
        navItems.forEach(n => n.classList.remove('active'));
        if (nav) nav.classList.add('active');
        sections.forEach(s => s.classList.remove('active'));
        document.getElementById(`sec-${target}`).classList.add('active');
        sectionTitle.textContent = sectionNames[target] || target;
        if (sectionDesc) sectionDesc.textContent = sectionDescs[target] || '';

        // Keep the group menus in step with the section that is open.
        closeAllNavGroups();
        markActiveNavGroup(target);

        // Close mobile sidebar
        sidebar.classList.remove('open');
        window.scrollTo(0, 0);

        // Load section data
        loadSection(target);
    }
    showSection = activate;

    navItems.forEach(item => {
        item.addEventListener('click', () => {
            // External links carry no section and simply leave the console.
            if (!item.dataset.section) return;
            activate(item.dataset.section);
        });
    });

    // Mobile toggle
    document.getElementById('mobile-toggle').addEventListener('click', () => {
        sidebar.classList.toggle('open');
    });
    if (backdrop) backdrop.addEventListener('click', () => sidebar.classList.remove('open'));

    // Dashboard shortcuts (stat cards / "View all" links)
    document.querySelectorAll('[data-goto]').forEach(el => {
        el.addEventListener('click', () => {
            const nav = document.querySelector(`.nav-item[data-section="${el.dataset.goto}"]`);
            if (nav) nav.click();
        });
    });

    // Close the document editor with Escape or by clicking outside it
    const docModal = document.getElementById('doc-editor-modal');
    docModal.addEventListener('click', (e) => { if (e.target === docModal) closeDocEditor(); });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && docModal.style.display !== 'none') closeDocEditor();
    });

    // Refresh
    document.getElementById('refresh-btn').addEventListener('click', () => {
        cachedData = {};
        giveawayState.loaded = false;
        const activeNav = document.querySelector('.nav-item.active');
        if (activeNav) loadSection(activeNav.dataset.section);
        else if (document.getElementById('sec-settings').classList.contains('active')) loadSettings();
        showToast('Data refreshed', 'info');
    });

    // Filters & search
    document.getElementById('games-filter').addEventListener('change', () => loadGames());
    document.getElementById('games-search').addEventListener('input', debounce(() => loadGames(), 300));
    document.getElementById('devemails-status').addEventListener('change', () => loadDeveloperEmails());
    document.getElementById('devemails-contact').addEventListener('change', () => loadDeveloperEmails());
    document.getElementById('devemails-search').addEventListener('input', debounce(() => loadDeveloperEmails(), 300));
    document.getElementById('news-filter').addEventListener('change', () => loadNews());
    document.getElementById('news-search').addEventListener('input', debounce(() => loadNews(), 300));
    document.getElementById('community-filter').addEventListener('change', () => loadCommunity());
    document.getElementById('community-search').addEventListener('input', debounce(() => loadCommunity(), 300));
    document.getElementById('reports-type-filter').addEventListener('change', () => loadReports());
    document.getElementById('reports-status-filter').addEventListener('change', () => loadReports());

    // Reviews section
    document.querySelectorAll('#reviews-subtabs .subtab').forEach(btn => {
        btn.addEventListener('click', () => switchReviewsSubtab(btn.dataset.subtab));
    });
    document.querySelectorAll('#reviews-status-tabs .filter-tab').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#reviews-status-tabs .filter-tab').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            renderReviewsQueue();
        });
    });
    document.getElementById('reviews-search').addEventListener('input', debounce(() => renderReviewsQueue(), 300));
    document.getElementById('reviews-reload-btn').addEventListener('click', async () => {
        reviewsState.loaded = false;
        await loadReviewsData(true);
        renderReviewsQueue();
        showToast('Reviews refreshed', 'info');
    });
    document.getElementById('mod-save-btn').addEventListener('click', saveModerationConfig);
    document.getElementById('mod-test-btn').addEventListener('click', runFilterTest);
    bindModerationListEditors();

    // DB browser
    document.getElementById('db-load-btn').addEventListener('click', () => loadDbCollection());
    const customCollectionInput = document.getElementById('db-collection-custom');
    if (customCollectionInput) {
        customCollectionInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                loadDbCollection();
            }
        });
    }

    // Banner form
    document.getElementById('banner-form').addEventListener('submit', handleBannerSubmit);

    // Doc editor modal
    document.getElementById('doc-editor-close').addEventListener('click', closeDocEditor);
    document.getElementById('doc-editor-cancel').addEventListener('click', closeDocEditor);
    document.getElementById('doc-editor-save').addEventListener('click', saveDocEdit);
    document.getElementById('doc-editor-delete').addEventListener('click', deleteDocFromEditor);

    // Staff status
    document.getElementById('staff-status-save-btn').addEventListener('click', saveStaffStatus);
    document.getElementById('staff-status-reset-btn').addEventListener('click', resetStaffStatus);
}

function loadSection(name) {
    switch (name) {
        case 'dashboard': loadDashboard(); break;
        case 'games': loadGames(); break;
        case 'forms-submissions': loadFormsSubmissions(); break;
        case 'developer-emails': loadDeveloperEmails(); break;
        case 'catalog': loadCatalog(); break;
        case 'audit': loadAudit(true); break;
        case 'news': loadNews(); break;
        case 'community': loadCommunity(); break;
        case 'giveaways': loadGiveaways(); break;
        case 'banners': loadBanners(); break;
        case 'reports': loadReports(); break;
        case 'reviews': loadReviewsSection(); break;
        case 'staff-status': loadStaffStatus(); break;
        case 'maintenance': loadMaintenance(); break;
        case 'effects': loadEffects(); break;
        case 'records': loadRecords(); break;
        case 'settings': loadSettings(); break;
    }
}

function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

// ================================================================
// DASHBOARD
// ================================================================
async function loadDashboard() {
    try {
        const [gamesSnap, newsSnap, communitySnap, gameReportsSnap, communityReportsSnap, bannersSnap] = await Promise.all([
            window.firestoreGetDocs(col('game_submissions')),
            window.firestoreGetDocs(col('news_articles')),
            window.firestoreGetDocs(col('community_posts')),
            window.firestoreGetDocs(window.firestoreQuery(col('game_reports'), window.firestoreWhere('status', '==', 'open'))),
            window.firestoreGetDocs(window.firestoreQuery(col('community_post_reports'), window.firestoreWhere('status', '==', 'open'))),
            window.firestoreGetDocs(window.firestoreQuery(col('site_banners'), window.firestoreWhere('active', '==', true)))
        ]);

        const totalReports = gameReportsSnap.size + communityReportsSnap.size;

        document.getElementById('stat-games').textContent = gamesSnap.size;
        document.getElementById('stat-news').textContent = newsSnap.size;
        document.getElementById('stat-community').textContent = communitySnap.size;
        document.getElementById('stat-reports').textContent = totalReports;
        document.getElementById('stat-banners').textContent = bannersSnap.size;

        // Pending games
        const pendingGames = [];
        let developerEmails = 0;
        gamesSnap.forEach(d => {
            const data = d.data();
            if (data.status === 'draft') pendingGames.push({ id: d.id, ...data });
            if (developerEmailDetails(data).email) developerEmails++;
        });

        setNavCount('nav-count-games', pendingGames.length);
        setNavCount('nav-count-dev-emails', developerEmails);
        setNavCount('nav-count-reports', totalReports);

        const pendingEl = document.getElementById('dash-pending-games');
        if (pendingGames.length === 0) {
            pendingEl.innerHTML = '<div class="empty-state"><p>No pending games</p></div>';
        } else {
            pendingEl.innerHTML = pendingGames.slice(0, 5).map(g => `
                <div class="recent-item">
                    <span class="recent-item-title">${escapeHTML(g.title)}</span>
                    <span class="recent-item-meta">${formatDate(g.createdAt)}</span>
                </div>
            `).join('');
        }

        // Recent reports
        const allReports = [];
        gameReportsSnap.forEach(d => allReports.push({ id: d.id, type: 'game', ...d.data() }));
        communityReportsSnap.forEach(d => allReports.push({ id: d.id, type: 'community', ...d.data() }));
        allReports.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

        const reportsEl = document.getElementById('dash-recent-reports');
        if (allReports.length === 0) {
            reportsEl.innerHTML = '<div class="empty-state"><p>No open reports</p></div>';
        } else {
            reportsEl.innerHTML = allReports.slice(0, 5).map(r => `
                <div class="recent-item">
                    <span class="recent-item-title">${escapeHTML(r.reason || 'No reason')}</span>
                    <span class="recent-item-meta">${r.type === 'game' ? 'Game' : 'Community'}</span>
                </div>
            `).join('');
        }
    } catch (err) {
        console.error('Dashboard load error:', err);
        showToast('Failed to load dashboard: ' + err.message, 'error');
    }
}

function setNavCount(id, count) {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = count > 99 ? '99+' : String(count);
    el.hidden = !count;
}

// ================================================================
// GAME SUBMISSIONS
// ================================================================
// The status field on a submission document. The raw value drives the filter
// and the badge colour, the label is what staff read.
const SUBMISSION_STATUS_LABELS = {
    draft: 'Pending review',
    published: 'Published',
    delisted: 'Delisted'
};

function submissionStatus(g) {
    const value = String(g?.status || '').trim() || 'draft';
    return { value, label: SUBMISSION_STATUS_LABELS[value] || value };
}

// A submission carries the developer's contact address. Current submissions
// store it in developerEmail; older ones kept it in contactEmail. Where an
// owner put an address straight into the owner name, that counts too.
const DEVELOPER_EMAIL_FIELDS = [
    { field: 'developerEmail', label: 'Developer email' },
    { field: 'contactEmail', label: 'Legacy contact field' }
];
const OWNER_NAME_FIELDS = [
    { field: 'ownerUsername', label: 'Owner name' },
    { field: 'ownerId', label: 'Owner ID' }
];
// An address hiding inside a name: someone@domain.tld
const EMAIL_LIKE_PATTERN = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

function emailFromOwnerName(g) {
    for (const { field, label } of OWNER_NAME_FIELDS) {
        const raw = String(g?.[field] ?? '').trim();
        if (!raw) continue;
        const match = raw.match(EMAIL_LIKE_PATTERN);
        if (match) return { email: match[0], source: label };
    }
    return null;
}

// The developer's contact address for a submission, and where it came from.
function developerEmailDetails(g) {
    let fromField = null;
    for (const { field, label } of DEVELOPER_EMAIL_FIELDS) {
        const value = String(g?.[field] ?? '').trim();
        if (value) {
            fromField = { email: value, source: label };
            break;
        }
    }

    const fromOwner = emailFromOwnerName(g);
    const primary = fromField || fromOwner;

    return {
        email: primary ? primary.email : '',
        source: primary ? primary.source : 'Not found',
        alsoInOwner: fromField && fromOwner && fromOwner.email !== fromField.email ? fromOwner.email : ''
    };
}

async function loadGames() {
    const container = document.getElementById('games-list');
    const filter = document.getElementById('games-filter').value;
    const search = document.getElementById('games-search').value.toLowerCase().trim();

    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        let q = col('game_submissions');
        if (filter !== 'all') {
            q = window.firestoreQuery(q, window.firestoreWhere('status', '==', filter));
        }

        const snap = await window.firestoreGetDocs(q);
        let items = [];
        snap.forEach(d => items.push({ id: d.id, ...d.data() }));

        if (search) {
            items = items.filter(g =>
                (g.title || '').toLowerCase().includes(search) ||
                (g.description || '').toLowerCase().includes(search) ||
                (g.ownerId || '').toLowerCase().includes(search) ||
                (g.id || '').toLowerCase().includes(search) ||
                developerEmailDetails(g).email.toLowerCase().includes(search)
            );
        }

        if (items.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>No games found</h3><p>Try changing your filters</p></div>';
            return;
        }

        container.innerHTML = items.map(g => {
            gameTitles.set(g.id, g.title || g.id);
            return `
            <div class="item-card" data-id="${escapeAttr(g.id)}">
                <div class="item-card-header">
                    <span class="item-card-title">${escapeHTML(g.title || 'Untitled')}</span>
                    <span class="status-badge status-${escapeAttr(submissionStatus(g).value)}">${escapeHTML(submissionStatus(g).label)}</span>
                </div>
                <div class="item-card-desc">${escapeHTML(g.description || '')}</div>
                <div class="item-card-meta">
                    Owner: ${escapeHTML(g.ownerUsername || g.ownerId || 'Unknown')} · ${formatDate(g.createdAt)}
                    ${g.playUrl ? ' · <a href="' + escapeHTML(g.playUrl) + '" target="_blank" rel="noopener" class="inline-link">Play ↗</a>' : ''}
                </div>
                <div class="item-card-actions">
                    ${g.status === 'draft' ? `<button class="btn-success" onclick="approveGame('${g.id}')">Publish</button>` : ''}
                    ${g.status === 'published' ? `<button class="btn-warn" onclick="unpublishGame('${g.id}')">Unpublish</button>` : ''}
                    <button class="btn-secondary btn-sm" onclick="editDoc('game_submissions','${g.id}')">Edit</button>
                    <button class="btn-secondary btn-sm" data-forms-action="edit-forms">Edit on forms site</button>
                    <button class="btn-danger btn-sm" onclick="deleteItem('game_submissions','${g.id}','${escapeHTML(g.title)}')">Delete</button>
                </div>
            </div>
        `;
        }).join('');
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

// The two submission lists show the same records, so a change made in one has to
// refresh whichever of them is open.
function refreshSubmissionLists() {
    const activeNav = document.querySelector('.nav-item.active');
    const section = activeNav ? activeNav.dataset.section : '';
    if (section === 'forms-submissions') loadFormsSubmissions();
    else loadGames();
}

window.approveGame = async function(id) {
    if (!confirm('Publish this game submission? It will be visible on the Games page.')) return;
    try {
        await window.firestoreUpdateDoc(docRef('game_submissions', id), {
            status: 'published',
            updatedAt: window.firestoreServerTimestamp()
        });
        await recordAudit({
            action: 'game.publish', targetType: 'game', targetId: id, targetLabel: gameLabel(id),
            summary: 'Published the game submission',
            changes: [{ field: 'status', from: 'draft', to: 'published' }]
        });
        showToast('Game published successfully', 'success');
        refreshSubmissionLists();
        loadDashboard();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

window.unpublishGame = async function(id) {
    if (!confirm('Unpublish this game? It will be hidden from the Games page.')) return;
    try {
        await window.firestoreUpdateDoc(docRef('game_submissions', id), {
            status: 'draft',
            updatedAt: window.firestoreServerTimestamp()
        });
        await recordAudit({
            action: 'game.unpublish', targetType: 'game', targetId: id, targetLabel: gameLabel(id),
            summary: 'Unpublished the game submission',
            changes: [{ field: 'status', from: 'published', to: 'draft' }]
        });
        showToast('Game unpublished', 'info');
        refreshSubmissionLists();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

// ================================================================
// FORMS SUBMISSIONS (forms.glitchrealm.ca)
// The forms site owns these records. The browser never talks to it directly:
// every write goes through the server-side proxy, which signs the request with
// the shared secret and forwards it to forms.glitchrealm.ca. Only the fields
// that really changed are sent, and the proxy rejects anything outside its
// allowlist before the request leaves the server.
// ================================================================
const FORMS_TEXT_LIMITS = {
    title: 200,
    shortDescription: 1000,
    extendedDescription: 10000,
    howToPlay: 5000,
    inGamePurchaseDetails: 1000
};
const FORMS_ENUM_VALUES = {
    badge: ['none', 'NEW', 'UPDATED', 'BETA'],
    platformSupport: ['desktop', 'mobile', 'both'],
    inGamePurchases: ['no', 'yes', 'planned']
};
const FORMS_ENUM_DEFAULTS = {
    badge: 'none',
    platformSupport: 'desktop',
    inGamePurchases: 'no'
};
const FORMS_URL_FIELDS = ['coverImageUrl', 'playUrl', 'gameEmbedUrl', 'videoTrailerUrl'];
const FORMS_LIST_FIELDS = ['tags', 'screenshots'];
const FORMS_LIST_MAX = 10;
const formsState = { items: [], editing: null };

// The console keeps its own copy of a submission; the forms service owns the
// record the proxy writes to. The document id is the submission id sent upstream.
function formsOriginalValue(doc, field) {
    if (FORMS_LIST_FIELDS.includes(field)) return Array.isArray(doc[field]) ? doc[field].map(String) : [];
    if (field === 'shortDescription') return String(doc.shortDescription ?? doc.description ?? '');
    const value = doc[field];
    if (value === undefined || value === null) return '';
    return String(value);
}

function formsListValue(text) {
    return String(text || '').split(',').map(part => part.trim()).filter(Boolean);
}

function formsUrlError(field, value) {
    if (!value) return null;
    let url;
    try {
        url = new URL(value);
    } catch {
        return `"${field}" must be a valid link.`;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return `"${field}" must be an HTTP or HTTPS link.`;
    if (field === 'gameEmbedUrl' && url.protocol !== 'https:') return '"gameEmbedUrl" must use HTTPS.';
    return null;
}

// One signed request to our own function. The proxy signs it upstream; the
// browser never sees the shared secret.
async function formsProxyUpdate(id, changes) {
    const user = window.firebaseAuth && window.firebaseAuth.currentUser;
    if (!user) throw new Error('Sign in again to continue.');
    const res = await fetch('/api/admin/forms/submissions/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await user.getIdToken() },
        body: JSON.stringify({ changes })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ').');
    return data;
}

async function loadFormsSubmissions() {
    const container = document.getElementById('forms-list');
    if (!container) return;
    const status = document.getElementById('forms-status').value;
    const search = document.getElementById('forms-search').value.toLowerCase().trim();

    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        let q = col('game_submissions');
        if (status !== 'all') {
            q = window.firestoreQuery(q, window.firestoreWhere('status', '==', status));
        }
        const snap = await window.firestoreGetDocs(q);
        let items = [];
        snap.forEach(d => items.push({ id: d.id, ...d.data() }));

        if (search) {
            items = items.filter(g =>
                (g.title || '').toLowerCase().includes(search) ||
                (g.ownerUsername || g.ownerId || '').toLowerCase().includes(search) ||
                g.id.toLowerCase().includes(search)
            );
        }

        formsState.items = items;

        if (items.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>No submissions found</h3><p>Try changing your filters</p></div>';
            return;
        }

        container.innerHTML = items.map(g => {
            const badge = submissionStatus(g);
            return `
            <div class="item-card" data-id="${escapeAttr(g.id)}">
                <div class="item-card-header">
                    <span class="item-card-title">${escapeHTML(g.title || 'Untitled')}</span>
                    <span class="status-badge status-${escapeAttr(badge.value)}">${escapeHTML(badge.label)}</span>
                </div>
                <div class="item-card-desc">${escapeHTML(g.description || '')}</div>
                <div class="item-card-meta">
                    Submission ID: ${escapeHTML(g.id)} · Owner: ${escapeHTML(g.ownerUsername || g.ownerId || 'Unknown')}
                    · Submitted ${escapeHTML(formatDate(g.createdAt))}
                </div>
                ${formsDetailsHtml(g)}
                <div class="item-card-actions">
                    ${g.status === 'draft' ? `<button class="btn-success btn-sm" data-forms-action="publish">Publish</button>` : ''}
                    ${g.status === 'published' ? `<button class="btn-warn btn-sm" data-forms-action="unpublish">Unpublish</button>` : ''}
                    <button class="btn-secondary btn-sm" data-forms-action="edit-doc">Edit</button>
                    <button class="btn-secondary btn-sm" data-forms-action="edit-forms">Edit on forms site</button>
                    <button class="btn-danger btn-sm" data-forms-action="delete">Delete</button>
                </div>
            </div>
        `;
        }).join('');
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

// Everything a submission carries, so the whole record can be read without leaving this page.
function formsDetailsHtml(g) {
    const email = developerEmailDetails(g).email;
    const fields = [
        { label: 'Developer email', value: email },
        { label: 'Status', value: submissionStatus(g).label },
        { label: 'Badge', value: g.badge },
        { label: 'Platform support', value: g.platformSupport },
        { label: 'In-game purchases', value: g.inGamePurchases },
        { label: 'Tags', value: Array.isArray(g.tags) && g.tags.length ? g.tags.join(', ') : '' },
        { label: 'Submitted', value: formatDate(g.createdAt) },
        { label: 'Last updated', value: formatDate(g.updatedAt) },
        { label: 'Play link', value: g.playUrl, link: true },
        { label: 'Game embed link', value: g.gameEmbedUrl, link: true },
        { label: 'Cover image link', value: g.coverImageUrl || g.thumbnailUrl, link: true },
        { label: 'Trailer link', value: g.videoTrailerUrl, link: true },
        { label: 'Short description', value: g.shortDescription, wide: true },
        { label: 'Extended description', value: g.extendedDescription, wide: true },
        { label: 'How to play', value: g.howToPlay, wide: true },
        { label: 'In-game purchase details', value: g.inGamePurchaseDetails, wide: true }
    ].filter(f => f.value);

    const screenshots = Array.isArray(g.screenshots) ? g.screenshots.filter(Boolean) : [];
    const links = fields.map(f => `
        <div class="item-details-field${f.wide ? ' wide' : ''}">
            <div class="item-details-label">${escapeHTML(f.label)}</div>
            <div class="item-details-value">${f.link
                ? `<a class="inline-link" href="${escapeAttr(f.value)}" target="_blank" rel="noopener noreferrer">${escapeHTML(f.value)}</a>`
                : escapeHTML(f.value)}</div>
        </div>
    `).join('');

    const shots = screenshots.length ? `
        <div class="item-details-field wide">
            <div class="item-details-label">Screenshots</div>
            <div class="item-details-value">${screenshots.map(s =>
                `<a class="inline-link" href="${escapeAttr(s)}" target="_blank" rel="noopener noreferrer">${escapeHTML(s)}</a>`
            ).join('<br>')}</div>
        </div>
    ` : '';

    return `
        <details class="item-details">
            <summary>Submission details</summary>
            <div class="item-details-grid">${links}${shots}</div>
        </details>
    `;
}

function onFormsListClick(e) {
    const btn = e.target.closest('[data-forms-action]');
    if (!btn) return;
    const card = btn.closest('.item-card');
    if (!card) return;
    const id = card.dataset.id;
    switch (btn.dataset.formsAction) {
        case 'publish': return approveGame(id);
        case 'unpublish': return unpublishGame(id);
        case 'edit-doc': return editDoc('game_submissions', id);
        case 'edit-forms': return openFormsEditor(id);
        case 'delete': return deleteItem('game_submissions', id, (formsState.items.find(i => i.id === id) || {}).title || id);
    }
}

// The Game Submissions list offers the same forms-site edit.
function onGamesListFormsClick(e) {
    const btn = e.target.closest('[data-forms-action="edit-forms"]');
    if (!btn) return;
    const card = btn.closest('.item-card');
    if (!card) return;
    openFormsEditor(card.dataset.id);
}

async function openFormsEditor(id) {
    try {
        const snap = await window.firestoreGetDoc(docRef('game_submissions', id));
        if (!snap.exists()) return showToast('Submission not found', 'error');
        const doc = snap.data();

        const original = {};
        Object.keys(FORMS_TEXT_LIMITS).forEach(f => { original[f] = formsOriginalValue(doc, f); });
        FORMS_URL_FIELDS.forEach(f => { original[f] = formsOriginalValue(doc, f); });
        Object.keys(FORMS_ENUM_VALUES).forEach(f => {
            const raw = formsOriginalValue(doc, f);
            original[f] = FORMS_ENUM_VALUES[f].includes(raw) ? raw : FORMS_ENUM_DEFAULTS[f];
        });
        FORMS_LIST_FIELDS.forEach(f => { original[f] = formsOriginalValue(doc, f); });

        formsState.editing = { id, original, title: doc.title || id };

        document.getElementById('forms-editor-title').textContent = `Edit on forms site · ${doc.title || id}`;
        document.getElementById('fs-title').value = original.title;
        document.getElementById('fs-short-description').value = original.shortDescription;
        document.getElementById('fs-extended-description').value = original.extendedDescription;
        document.getElementById('fs-how-to-play').value = original.howToPlay;
        document.getElementById('fs-purchase-details').value = original.inGamePurchaseDetails;
        document.getElementById('fs-cover-image-url').value = original.coverImageUrl;
        document.getElementById('fs-play-url').value = original.playUrl;
        document.getElementById('fs-embed-url').value = original.gameEmbedUrl;
        document.getElementById('fs-trailer-url').value = original.videoTrailerUrl;
        document.getElementById('fs-badge').value = original.badge;
        document.getElementById('fs-platform').value = original.platformSupport;
        document.getElementById('fs-purchases').value = original.inGamePurchases;
        document.getElementById('fs-tags').value = original.tags.join(', ');
        document.getElementById('fs-screenshots').value = original.screenshots.join(', ');
        document.getElementById('forms-error').textContent = '';
        document.getElementById('forms-editor-modal').style.display = 'flex';
    } catch (err) {
        showToast('Failed to load submission: ' + err.message, 'error');
    }
}

function closeFormsEditor() {
    formsState.editing = null;
    document.getElementById('forms-editor-modal').style.display = 'none';
}

async function saveFormsSubmission() {
    const ed = formsState.editing;
    if (!ed) return;
    const errorEl = document.getElementById('forms-error');
    const fail = (msg) => { errorEl.textContent = msg; };

    const next = {
        title: document.getElementById('fs-title').value.trim(),
        shortDescription: document.getElementById('fs-short-description').value.trim(),
        extendedDescription: document.getElementById('fs-extended-description').value.trim(),
        howToPlay: document.getElementById('fs-how-to-play').value.trim(),
        inGamePurchaseDetails: document.getElementById('fs-purchase-details').value.trim(),
        coverImageUrl: document.getElementById('fs-cover-image-url').value.trim(),
        playUrl: document.getElementById('fs-play-url').value.trim(),
        gameEmbedUrl: document.getElementById('fs-embed-url').value.trim(),
        videoTrailerUrl: document.getElementById('fs-trailer-url').value.trim(),
        badge: document.getElementById('fs-badge').value,
        platformSupport: document.getElementById('fs-platform').value,
        inGamePurchases: document.getElementById('fs-purchases').value,
        tags: formsListValue(document.getElementById('fs-tags').value),
        screenshots: formsListValue(document.getElementById('fs-screenshots').value)
    };

    // The same rules the proxy enforces, checked here so the admin sees the
    // problem before anything is sent.
    for (const [field, limit] of Object.entries(FORMS_TEXT_LIMITS)) {
        if (next[field].length > limit) return fail(`"${field}" must be ${limit} characters or fewer.`);
    }
    for (const field of FORMS_URL_FIELDS) {
        const urlError = formsUrlError(field, next[field]);
        if (urlError) return fail(urlError);
    }
    for (const [field, values] of Object.entries(FORMS_ENUM_VALUES)) {
        if (!values.includes(next[field])) return fail(`"${field}" has an unsupported value.`);
    }
    for (const field of FORMS_LIST_FIELDS) {
        if (next[field].length > FORMS_LIST_MAX) return fail(`"${field}" must have at most ${FORMS_LIST_MAX} entries.`);
    }
    for (const shot of next.screenshots) {
        const urlError = formsUrlError('screenshots', shot);
        if (urlError) return fail('Every screenshot must be an HTTP or HTTPS link.');
    }

    // Only the fields that changed are sent.
    const changes = {};
    const auditChanges = [];
    for (const field of Object.keys(next)) {
        const from = FORMS_LIST_FIELDS.includes(field) ? ed.original[field].join(', ') : ed.original[field];
        const to = FORMS_LIST_FIELDS.includes(field) ? next[field].join(', ') : next[field];
        if (from === to) continue;
        changes[field] = next[field];
        auditChanges.push({ field, from, to });
    }
    if (!auditChanges.length) {
        closeFormsEditor();
        return showToast('No changes to save', 'info');
    }

    const saveBtn = document.getElementById('forms-save');
    saveBtn.disabled = true;
    errorEl.textContent = '';
    try {
        const data = await formsProxyUpdate(ed.id, changes);
        closeFormsEditor();
        showToast('Saved on forms.glitchrealm.ca', 'success');
        await recordAudit({
            action: 'forms.update', targetType: 'game', targetId: ed.id, targetLabel: ed.title,
            summary: 'Updated the submission on forms.glitchrealm.ca',
            changes: auditChanges
        });
        if (data && data.requestId) console.log('Forms proxy request id:', data.requestId);
        loadFormsSubmissions();
    } catch (err) {
        fail(err.message);
    } finally {
        saveBtn.disabled = false;
    }
}

function setupFormsSubmissions() {
    const on = (id, evt, fn) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(evt, fn);
    };
    on('forms-status', 'change', () => loadFormsSubmissions());
    on('forms-search', 'input', debounce(() => loadFormsSubmissions(), 300));
    on('forms-list', 'click', onFormsListClick);
    on('games-list', 'click', onGamesListFormsClick);
    on('forms-save', 'click', saveFormsSubmission);
    bindModal('forms-editor-modal', ['forms-close', 'forms-cancel'], closeFormsEditor);
}

// ================================================================
// DEVELOPER EMAILS
// Every submission with the contact address of its developer, the game's
// status and the submission ID, so addresses can be tracked in one place.
// ================================================================
async function loadDeveloperEmails() {
    const container = document.getElementById('devemails-list');
    const countEl = document.getElementById('devemails-count');
    const statusFilter = document.getElementById('devemails-status').value;
    const contactFilter = document.getElementById('devemails-contact').value;
    const search = document.getElementById('devemails-search').value.toLowerCase().trim();

    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        const snap = await window.firestoreGetDocs(col('game_submissions'));
        const rows = [];
        snap.forEach(d => {
            const g = { id: d.id, ...d.data() };
            rows.push({
                id: g.id,
                title: g.title || 'Untitled',
                owner: g.ownerUsername || g.ownerId || 'Unknown',
                status: submissionStatus(g),
                contact: developerEmailDetails(g)
            });
        });

        const withEmail = rows.filter(r => r.contact.email);
        const fromOwnerName = rows.filter(r => r.contact.source === 'Owner name' || r.contact.source === 'Owner ID');
        const missing = rows.length - withEmail.length;

        let items = rows;
        if (statusFilter !== 'all') items = items.filter(r => r.status.value === statusFilter);
        if (contactFilter === 'with') items = items.filter(r => r.contact.email);
        else if (contactFilter === 'without') items = items.filter(r => !r.contact.email);
        if (search) {
            items = items.filter(r =>
                r.title.toLowerCase().includes(search) ||
                r.id.toLowerCase().includes(search) ||
                String(r.owner).toLowerCase().includes(search) ||
                r.contact.email.toLowerCase().includes(search)
            );
        }

        if (countEl) {
            countEl.textContent = rows.length
                ? `${rows.length} submission${rows.length === 1 ? '' : 's'} · ${withEmail.length} with a developer email · ${fromOwnerName.length} found in the owner name · ${missing} missing`
                : '';
        }

        if (items.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>No submissions found</h3><p>Try changing your filters</p></div>';
            return;
        }

        container.innerHTML = `
            <div class="db-table-wrap">
                <table class="db-table devemails-table">
                    <thead>
                        <tr>
                            <th>Game</th>
                            <th>Game status</th>
                            <th>Submission ID</th>
                            <th>Developer email</th>
                            <th>Email source</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${items.map(r => `
                            <tr>
                                <td class="devemails-game">${escapeHTML(r.title)}<span class="devemails-owner">${escapeHTML(r.owner)}</span></td>
                                <td><span class="status-badge status-${escapeAttr(r.status.value)}">${escapeHTML(r.status.label)}</span></td>
                                <td class="devemails-id" title="${escapeAttr(r.id)}" onclick="editDoc('game_submissions','${r.id}')">${escapeHTML(r.id)}</td>
                                <td class="devemails-email">${r.contact.email
                                    ? `<a class="inline-link" href="mailto:${escapeAttr(r.contact.email)}">${escapeHTML(r.contact.email)}</a>${r.contact.alsoInOwner ? `<span class="devemails-also">Also listed as owner: ${escapeHTML(r.contact.alsoInOwner)}</span>` : ''}`
                                    : '<span class="devemails-missing">Not provided</span>'}</td>
                                <td class="devemails-source">${escapeHTML(r.contact.source)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>`;
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

// ================================================================
// NEWS ARTICLES  
// ================================================================
async function loadNews() {
    const container = document.getElementById('news-list');
    const filter = document.getElementById('news-filter').value;
    const search = document.getElementById('news-search').value.toLowerCase().trim();

    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        const snap = await window.firestoreGetDocs(col('news_articles'));
        let items = [];
        snap.forEach(d => items.push({ id: d.id, ...d.data() }));

        // Filter by status
        if (filter === 'draft') items = items.filter(a => a.draft === true);
        else if (filter === 'published') items = items.filter(a => a.draft === false);

        if (search) {
            items = items.filter(a =>
                (a.title || '').toLowerCase().includes(search) ||
                (a.summary || '').toLowerCase().includes(search)
            );
        }

        items.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

        if (items.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>No articles found</h3></div>';
            return;
        }

        container.innerHTML = items.map(a => `
            <div class="item-card" data-id="${a.id}">
                <div class="item-card-header">
                    <span class="item-card-title">${escapeHTML(a.title)}</span>
                    <span class="status-badge ${a.draft ? 'status-draft' : 'status-published'}">${a.draft ? 'Draft' : 'Published'}</span>
                </div>
                <div class="item-card-desc">${escapeHTML(a.summary || '')}</div>
                <div class="item-card-meta">
                    Author: ${escapeHTML(a.authorUsername || a.authorUid || 'Unknown')} · ${formatDate(a.createdAt)}
                </div>
                <div class="item-card-actions">
                    ${a.draft ? `<button class="btn-success" onclick="publishArticle('${a.id}')">Publish</button>` : `<button class="btn-warn" onclick="unpublishArticle('${a.id}')">Unpublish</button>`}
                    <button class="btn-secondary btn-sm" onclick="editDoc('news_articles','${a.id}')">Edit</button>
                    <button class="btn-danger btn-sm" onclick="deleteItem('news_articles','${a.id}','${escapeHTML(a.title)}')">Delete</button>
                </div>
            </div>
        `).join('');
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

window.publishArticle = async function(id) {
    if (!confirm('Publish this article?')) return;
    try {
        await window.firestoreUpdateDoc(docRef('news_articles', id), {
            draft: false,
            publishedAt: window.firestoreServerTimestamp(),
            updatedAt: window.firestoreServerTimestamp()
        });
        await recordAudit({
            action: 'news.publish', targetType: 'news_article', targetId: id,
            summary: 'Published the article', changes: [{ field: 'draft', from: true, to: false }]
        });
        showToast('Article published', 'success');
        loadNews();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

window.unpublishArticle = async function(id) {
    if (!confirm('Unpublish this article?')) return;
    try {
        await window.firestoreUpdateDoc(docRef('news_articles', id), {
            draft: true,
            updatedAt: window.firestoreServerTimestamp()
        });
        await recordAudit({
            action: 'news.unpublish', targetType: 'news_article', targetId: id,
            summary: 'Unpublished the article', changes: [{ field: 'draft', from: false, to: true }]
        });
        showToast('Article unpublished', 'info');
        loadNews();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

// ================================================================
// COMMUNITY POSTS
// ================================================================
async function loadCommunity() {
    const container = document.getElementById('community-list');
    const filter = document.getElementById('community-filter').value;
    const search = document.getElementById('community-search').value.toLowerCase().trim();

    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        let q = col('community_posts');
        if (filter !== 'all') {
            q = window.firestoreQuery(q, window.firestoreWhere('status', '==', filter));
        }

        const snap = await window.firestoreGetDocs(q);
        let items = [];
        snap.forEach(d => items.push({ id: d.id, ...d.data() }));

        if (search) {
            items = items.filter(p =>
                (p.title || '').toLowerCase().includes(search) ||
                (p.body || '').toLowerCase().includes(search)
            );
        }

        items.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

        if (items.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>No posts found</h3></div>';
            return;
        }

        container.innerHTML = items.map(p => `
            <div class="item-card" data-id="${p.id}">
                <div class="item-card-header">
                    <span class="item-card-title">${escapeHTML(p.title)}</span>
                    <span class="status-badge status-${p.status || 'published'}">${p.status || 'published'}</span>
                </div>
                <div class="item-card-desc">${escapeHTML(truncate(p.body, 120))}</div>
                <div class="item-card-meta">
                    By: ${escapeHTML(p.authorName || p.userId || 'Anonymous')} · ${formatDate(p.createdAt)}
                    ${p.likesCount ? ` · ${p.likesCount} likes` : ''} ${p.commentsCount ? ` · ${p.commentsCount} comments` : ''}
                </div>
                <div class="item-card-actions">
                    ${p.pinned ? `<button class="btn-warn btn-sm" onclick="togglePin('${p.id}', false)">Unpin</button>` : `<button class="btn-secondary btn-sm" onclick="togglePin('${p.id}', true)">Pin</button>`}
                    <button class="btn-secondary btn-sm" onclick="editDoc('community_posts','${p.id}')">Edit</button>
                    <button class="btn-danger btn-sm" onclick="deleteItem('community_posts','${p.id}','${escapeHTML(p.title)}')">Delete</button>
                </div>
            </div>
        `).join('');
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

window.togglePin = async function(id, pinned) {
    try {
        await window.firestoreUpdateDoc(docRef('community_posts', id), { pinned });
        await recordAudit({
            action: pinned ? 'community.pin' : 'community.unpin', targetType: 'community_post', targetId: id,
            summary: pinned ? 'Pinned the post' : 'Unpinned the post', changes: [{ field: 'pinned', from: !pinned, to: pinned }]
        });
        showToast(pinned ? 'Post pinned' : 'Post unpinned', 'success');
        loadCommunity();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

// ================================================================
// GIVEAWAYS
// Authoring, publishing and announcing giveaways.
//
// The giveaway collections are closed to browser clients by the Firestore security rules, so every
// read and write goes through the server (/api/giveaways). The server checks the admin's Firebase
// ID token and the administrator role before it touches anything.
// ================================================================
const GIVEAWAY_STATUS_LABELS = {
    draft: 'Draft',
    scheduled: 'Scheduled',
    active: 'Active',
    closed: 'Closed',
    drawing: 'Drawing',
    completed: 'Completed',
    cancelled: 'Cancelled',
    archived: 'Archived'
};
const GIVEAWAY_PILL_CLASS = {
    draft: 'pill-muted',
    scheduled: '',
    active: 'pill-success',
    closed: 'pill-muted',
    drawing: 'pill-warning',
    completed: 'pill-success',
    cancelled: 'pill-danger',
    archived: 'pill-muted'
};
const giveawayState = { records: [], published: [], loaded: false, editing: null };

async function giveawayRequest(action, body) {
    const user = window.firebaseAuth && window.firebaseAuth.currentUser;
    if (!user) throw new Error('Sign in again to continue.');
    const res = await fetch('/api/giveaways/' + action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await user.getIdToken() },
        body: JSON.stringify(body || {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ').');
    return data;
}

function giveawayStatusPill(status) {
    const label = GIVEAWAY_STATUS_LABELS[status] || status || 'Draft';
    const cls = GIVEAWAY_PILL_CLASS[status] || 'pill-muted';
    return `<span class="pill ${cls}">${escapeHTML(label)}</span>`;
}

// Every giveaway the console knows about: the private authoring records, plus any public document
// that has no authoring record yet (for example after a manual change on the server).
function giveawayEntries() {
    const entries = giveawayState.records.map(r => ({ ...r, orphan: false }));
    const known = new Set(entries.filter(e => e.slug).map(e => e.slug));
    giveawayState.published.forEach(p => {
        if (!known.has(p.slug)) {
            entries.push({
                id: '',
                slug: p.slug,
                status: p.status,
                title: p.title,
                prizeName: p.prizeName,
                opensAt: p.opensAt,
                closesAt: p.closesAt,
                orphan: true
            });
        }
    });
    return entries;
}

function giveawayDate(value) {
    if (!value) return 'no dates';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return 'no dates';
    return d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function loadGiveaways(force) {
    if (giveawayState.loaded && !force) { renderGiveaways(); return; }
    const container = document.getElementById('giveaways-list');
    container.innerHTML = '<div class="loading-placeholder">Loading…</div>';
    try {
        const data = await giveawayRequest('list', {});
        giveawayState.records = Array.isArray(data.authoring) ? data.authoring : [];
        giveawayState.published = Array.isArray(data.published) ? data.published : [];
        giveawayState.loaded = true;
        renderGiveaways();
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

function renderGiveaways() {
    const container = document.getElementById('giveaways-list');
    const countLine = document.getElementById('giveaways-count');
    const filter = document.getElementById('giveaways-filter').value;
    const search = document.getElementById('giveaways-search').value.trim().toLowerCase();

    let entries = giveawayEntries();
    if (filter !== 'all') entries = entries.filter(e => (e.status || 'draft') === filter);
    if (search) {
        entries = entries.filter(e => [e.title, e.prizeName, e.slug]
            .some(v => String(v || '').toLowerCase().includes(search)));
    }

    const live = giveawayState.records.filter(r => r.slug && r.status !== 'draft').length;
    const drafts = giveawayState.records.filter(r => !r.slug || r.status === 'draft').length;
    countLine.textContent = `${entries.length} shown · ${live} published · ${drafts} draft`;
    setNavCount('nav-count-giveaways', live);

    if (entries.length === 0) {
        container.innerHTML = '<div class="empty-state"><h3>No giveaways</h3><p>Create one to get started. Drafts stay private until you publish.</p></div>';
        return;
    }

    container.innerHTML = entries.map(e => `
        <div class="list-item ${e.status === 'active' ? 'is-active' : ''} ${e.status === 'draft' ? 'is-inactive' : ''}">
            <div class="list-item-body">
                <div class="list-item-title">${escapeHTML(e.title || 'Untitled giveaway')}</div>
                <div class="list-item-sub">
                    ${giveawayStatusPill(e.status)}
                    ${e.prizeName ? ' · ' + escapeHTML(truncate(e.prizeName, 60)) : ''}
                    ${e.slug ? ' · /giveaways/' + escapeHTML(e.slug) : ''}
                    · Opens ${escapeHTML(giveawayDate(e.opensAt))}
                    · Closes ${escapeHTML(giveawayDate(e.closesAt))}
                    ${e.orphan ? ' · no authoring record' : ''}
                </div>
            </div>
            <div class="list-item-actions">
                ${e.orphan ? '' : `<button class="btn-secondary btn-sm" onclick="openGiveawayEditor('${escapeAttr(e.id)}')">Edit</button>`}
                ${e.slug ? `<button class="btn-ghost btn-sm" onclick="announceGiveaway('${escapeAttr(e.slug)}')">Announce</button>` : ''}
                ${e.slug ? `<button class="btn-ghost btn-sm" onclick="copyGiveawayLink('${escapeAttr(e.slug)}')">Copy link</button>` : ''}
                ${e.slug && e.status !== 'draft' ? `<button class="btn-warn btn-sm" onclick="setGiveawayStatus('${escapeAttr(e.id)}', 'draft')">Hide</button>` : ''}
                ${e.orphan ? '' : (e.slug ? '' : `<button class="btn-danger btn-sm" onclick="deleteGiveawayDraft('${escapeAttr(e.id)}')">Delete</button>`)}
            </div>
        </div>
    `).join('');
}

window.openGiveawayEditor = function(id) {
    const record = id ? giveawayState.records.find(r => r.id === id) : null;
    giveawayState.editing = record ? record.id : null;
    document.getElementById('giveaway-editor-title').textContent = record ? 'Edit giveaway' : 'New giveaway';
    document.getElementById('gw-error').textContent = '';

    const value = (elementId, fallback) => {
        const el = document.getElementById(elementId);
        return el ? (el.value || fallback) : fallback;
    };
    document.getElementById('gw-title').value = record ? record.title || '' : '';
    document.getElementById('gw-status').value = record ? (record.status || 'draft') : 'draft';
    document.getElementById('gw-description').value = record ? record.description || '' : '';
    document.getElementById('gw-prize-name').value = record ? record.prizeName || '' : '';
    document.getElementById('gw-prize-details').value = record ? record.prizeDetails || '' : '';
    document.getElementById('gw-retail-value').value = record && record.retailValue !== null ? record.retailValue : '';
    document.getElementById('gw-currency').value = record ? record.currency || '' : '';
    document.getElementById('gw-winner-count').value = record && record.winnerCount !== null ? record.winnerCount : '';
    document.getElementById('gw-provider-name').value = record ? record.providerName || '' : '';
    document.getElementById('gw-provider-url').value = record ? record.providerUrl || '' : '';
    document.getElementById('gw-cover-url').value = record ? record.coverUrl || '' : '';
    document.getElementById('gw-cover-alt').value = record ? record.coverAlt || '' : '';
    document.getElementById('gw-opens-at').value = record ? toLocalDateTimeInput(record.opensAt) : '';
    document.getElementById('gw-closes-at').value = record ? toLocalDateTimeInput(record.closesAt) : '';
    document.getElementById('gw-eligibility').value = record ? record.eligibility || '' : '';
    document.getElementById('gw-rules').value = record ? record.rules || '' : '';
    document.getElementById('gw-rules-version').value = record ? record.rulesVersion || '' : '';
    document.getElementById('gw-internal-notes').value = record ? record.internalNotes || '' : '';
    document.getElementById('gw-winner-labels').value = record && Array.isArray(record.winnerLabels) ? record.winnerLabels.join('\n') : '';
    document.getElementById('gw-cancellation-notice').value = record ? record.cancellationNotice || '' : '';

    const slug = record && record.slug ? record.slug : '';
    document.getElementById('gw-slug').value = slug ? '/giveaways/' + slug : '';
    document.getElementById('gw-public-url').value = slug ? 'https://glitchrealm.ca/giveaways/' + slug : '';
    document.getElementById('gw-delete').hidden = !record || !!record.slug;
    document.getElementById('gw-save').textContent = slug ? 'Save changes' : 'Save draft';
    updateGiveawayPublishButton();

    document.getElementById('giveaway-editor-modal').style.display = 'flex';
};

// A draft is hidden on the site, so it has nothing to publish. The button follows the status and
// says what will happen to the public page.
function updateGiveawayPublishButton() {
    const status = document.getElementById('gw-status').value;
    const slug = document.getElementById('gw-slug').value;
    const button = document.getElementById('gw-publish');
    const hint = document.getElementById('gw-status-hint');
    const isDraft = status === 'draft';
    button.disabled = isDraft;
    button.textContent = isDraft ? 'Publish' : (slug ? 'Update live page' : 'Publish');
    if (isDraft) {
        hint.textContent = slug
            ? 'A draft is hidden. Updating the live page with this status hides the giveaway but keeps its address.'
            : 'A draft is hidden. Pick a public status to publish the giveaway.';
    } else {
        hint.textContent = slug
            ? 'Updating the live page replaces the public giveaway with these details.'
            : 'Publishing writes the public page and reserves its address.';
    }
}

window.closeGiveawayEditor = function() {
    document.getElementById('giveaway-editor-modal').style.display = 'none';
    giveawayState.editing = null;
};

// The datetime-local inputs work in the viewer's own time zone.
function toLocalDateTimeInput(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDateTimeInput(value) {
    if (!value) return null;
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString();
}

// The form is the full content of the giveaway, so every field is sent on every save.
function giveawayFormPayload() {
    const read = (elementId) => {
        const el = document.getElementById(elementId);
        return el ? el.value.trim() : '';
    };
    const winnerLabels = read('gw-winner-labels').split('\n').map(l => l.trim()).filter(Boolean);
    return {
        status: document.getElementById('gw-status').value,
        title: read('gw-title'),
        description: read('gw-description'),
        prizeName: read('gw-prize-name'),
        prizeDetails: read('gw-prize-details'),
        retailValue: read('gw-retail-value') === '' ? null : Number(read('gw-retail-value')),
        currency: read('gw-currency'),
        winnerCount: read('gw-winner-count') === '' ? null : Number(read('gw-winner-count')),
        providerName: read('gw-provider-name'),
        providerUrl: read('gw-provider-url'),
        coverUrl: read('gw-cover-url'),
        coverAlt: read('gw-cover-alt'),
        opensAt: fromLocalDateTimeInput(document.getElementById('gw-opens-at').value),
        closesAt: fromLocalDateTimeInput(document.getElementById('gw-closes-at').value),
        eligibility: read('gw-eligibility'),
        rules: read('gw-rules'),
        rulesVersion: read('gw-rules-version'),
        internalNotes: read('gw-internal-notes'),
        winnerLabels,
        cancellationNotice: read('gw-cancellation-notice')
    };
}

async function saveGiveaway(publish) {
    const errorBox = document.getElementById('gw-error');
    errorBox.textContent = '';
    const buttons = ['gw-save', 'gw-publish'].map(id => document.getElementById(id));
    buttons.forEach(b => { b.disabled = true; });
    try {
        const payload = giveawayFormPayload();
        if (publish && payload.status === 'draft') {
            errorBox.textContent = 'Pick a public status before publishing. A draft stays hidden on the site.';
            showToast('Nothing was published: the giveaway is still a draft.', 'error');
            return;
        }
        const id = giveawayState.editing;
        const saved = await giveawayRequest('save', { id: id || undefined, ...payload });
        const recordId = saved.id || id;

        let published = null;
        if (publish) {
            published = await giveawayRequest('publish', { id: recordId });
        }

        await recordAudit({
            action: publish ? (id ? 'giveaway.publish' : 'giveaway.create') : 'giveaway.update',
            targetType: 'giveaway',
            targetId: recordId,
            targetLabel: truncate(payload.title || 'Untitled giveaway', 120),
            summary: publish
                ? (published && published.slug
                    ? `Published the giveaway at /giveaways/${published.slug}`
                    : 'Saved the giveaway as a private draft')
                : 'Saved the giveaway draft'
        });

        giveawayState.loaded = false;
        await loadGiveaways(true);
        window.openGiveawayEditor(recordId);
        if (!publish) showToast('Giveaway saved.', 'success');
        else if (published && published.slug) showToast('Giveaway published.', 'success');
        else showToast((published && published.message) || 'Nothing was published.', 'info');
    } catch (err) {
        errorBox.textContent = err.message;
        showToast('Could not save the giveaway: ' + err.message, 'error');
    } finally {
        buttons.forEach(b => { b.disabled = false; });
        updateGiveawayPublishButton();
    }
}

// Changes the status of a giveaway and refreshes the public page straight away.
window.setGiveawayStatus = async function(id, status) {
    if (status === 'draft') {
        const ok = confirm('Hide this giveaway? The public page stops working, but the address is kept.');
        if (!ok) return;
    }
    try {
        const data = await giveawayRequest('set-status', { id, status });
        await recordAudit({
            action: status === 'draft' ? 'giveaway.unpublish' : 'giveaway.status',
            targetType: 'giveaway',
            targetId: id,
            targetLabel: truncate((giveawayState.records.find(r => r.id === id) || {}).title || id, 120),
            summary: status === 'draft'
                ? 'Hid the giveaway from the public site'
                : `Changed the giveaway status to ${status}`,
            changes: [{ field: 'status', to: status }]
        });
        giveawayState.loaded = false;
        await loadGiveaways(true);
        showToast(data.message || 'Giveaway updated.', 'success');
    } catch (err) {
        showToast('Could not update the giveaway: ' + err.message, 'error');
    }
};

window.deleteGiveawayDraft = async function(id) {
    if (!confirm('Delete this draft? This cannot be undone.')) return;
    try {
        await giveawayRequest('delete', { id });
        await recordAudit({
            action: 'giveaway.delete',
            targetType: 'giveaway',
            targetId: id,
            summary: 'Deleted an unpublished giveaway draft'
        });
        giveawayState.loaded = false;
        await loadGiveaways(true);
        showToast('Draft deleted.', 'info');
    } catch (err) {
        showToast('Could not delete the draft: ' + err.message, 'error');
    }
};

// Fills in the banner form with the giveaway link, so the announcement follows the same workflow
// as every other site banner.
window.announceGiveaway = function(slug) {
    // The title comes from the loaded records, never from the click handler, so a title can never
    // break out of the inline attribute.
    const record = giveawayState.records.find(r => r.slug === slug);
    const title = record ? record.title : '';
    document.getElementById('banner-message').value = title ? `${title} is live — enter now!` : 'A new giveaway is live.';
    document.getElementById('banner-link').value = 'https://glitchrealm.ca/giveaways/' + slug;
    document.getElementById('banner-link-text').value = 'View giveaway';
    document.getElementById('banner-type').value = 'info';
    const nav = document.querySelector('.nav-item[data-section="banners"]');
    if (nav) nav.click();
    showToast('Banner filled in. Review it and publish it when you are ready.', 'info');
};

window.copyGiveawayLink = async function(slug) {
    const url = 'https://glitchrealm.ca/giveaways/' + slug;
    try {
        await navigator.clipboard.writeText(url);
        showToast('Public link copied.', 'success');
    } catch {
        showToast(url, 'info');
    }
};

function setupGiveaways() {
    document.getElementById('giveaways-filter').addEventListener('change', () => renderGiveaways());
    document.getElementById('giveaways-search').addEventListener('input', debounce(() => renderGiveaways(), 200));
    document.getElementById('giveaways-new').addEventListener('click', () => window.openGiveawayEditor(null));
    document.getElementById('gw-status').addEventListener('change', updateGiveawayPublishButton);
    document.getElementById('gw-save').addEventListener('click', () => saveGiveaway(false));
    document.getElementById('gw-publish').addEventListener('click', () => saveGiveaway(true));
    document.getElementById('gw-delete').addEventListener('click', () => {
        const id = giveawayState.editing;
        window.closeGiveawayEditor();
        window.deleteGiveawayDraft(id);
    });
    bindModal('giveaway-editor-modal', ['gw-close', 'gw-cancel'], window.closeGiveawayEditor);
}

// ================================================================
// SITE BANNERS
// ================================================================
async function loadBanners() {
    const container = document.getElementById('banners-list');
    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        const snap = await window.firestoreGetDocs(col('site_banners'));
        let items = [];
        snap.forEach(d => items.push({ id: d.id, ...d.data() }));

        // Sort active first, then by creation date
        items.sort((a, b) => {
            if (a.active && !b.active) return -1;
            if (!a.active && b.active) return 1;
            return (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0);
        });

        if (items.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>No banners</h3><p>Create one above to notify all users.</p></div>';
            return;
        }

        const typeIcons = { info: 'ℹ️', warning: '⚠️', error: '🚨', success: '✅' };

        container.innerHTML = items.map(b => `
            <div class="list-item ${b.active ? 'is-active' : 'is-inactive'}">
                <div class="list-item-icon tone-${typeIcons[b.type] ? b.type : 'info'}">
                    ${typeIcons[b.type] || 'ℹ️'}
                </div>
                <div class="list-item-body">
                    <div class="list-item-title">${escapeHTML(b.message)}</div>
                    <div class="list-item-sub">
                        ${b.active ? '<span class="pill pill-success">Active</span>' : '<span class="pill pill-muted">Inactive</span>'}
                        · Type: ${b.type || 'info'}
                        ${b.expiresAt ? ' · Expires: ' + formatDate(b.expiresAt) : ' · No expiry'}
                        ${b.linkUrl ? ' · Link: ' + escapeHTML(b.linkUrl) : ''}
                        · Created: ${formatDate(b.createdAt)}
                    </div>
                </div>
                <div class="list-item-actions">
                    ${b.active
                        ? `<button class="btn-warn btn-sm" onclick="toggleBanner('${b.id}', false)">Deactivate</button>`
                        : `<button class="btn-success btn-sm" onclick="toggleBanner('${b.id}', true)">Activate</button>`
                    }
                    <button class="btn-danger btn-sm" onclick="deleteBanner('${b.id}')">Delete</button>
                </div>
            </div>
        `).join('');
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

async function handleBannerSubmit(e) {
    e.preventDefault();
    const message = document.getElementById('banner-message').value.trim();
    const type = document.getElementById('banner-type').value;
    const linkUrl = document.getElementById('banner-link').value.trim();
    const linkText = document.getElementById('banner-link-text').value.trim();
    const expiresVal = document.getElementById('banner-expires').value;
    const dismissible = document.getElementById('banner-dismissible').checked;

    if (!message) return showToast('Banner message is required', 'error');

    const bannerData = {
        message,
        type,
        active: true,
        dismissible,
        createdAt: window.firestoreServerTimestamp(),
        createdBy: currentUser.uid
    };

    if (linkUrl) {
        bannerData.linkUrl = linkUrl;
        bannerData.linkText = linkText || 'Learn more';
    }

    if (expiresVal) {
        bannerData.expiresAt = window.firestoreTimestamp.fromDate(new Date(expiresVal));
    }

    try {
        const ref = window.firestoreDoc(window.firestoreCollection(db(), 'site_banners'));
        await window.firestoreSetDoc(ref, bannerData);
        await recordAudit({
            action: 'banner.create', targetType: 'banner', targetId: ref.id, targetLabel: truncate(message, 120),
            summary: `Created a ${type} banner`,
            changes: [{ field: 'message', to: truncate(message, 300) }, { field: 'type', to: type }, { field: 'expiresAt', to: expiresVal || null }]
        });
        showToast('Banner published to all users!', 'success');
        document.getElementById('banner-form').reset();
        loadBanners();
        loadDashboard();
    } catch (err) {
        showToast('Failed to create banner: ' + err.message, 'error');
    }
}

window.toggleBanner = async function(id, active) {
    try {
        await window.firestoreUpdateDoc(docRef('site_banners', id), { active });
        await recordAudit({
            action: active ? 'banner.activate' : 'banner.deactivate', targetType: 'banner', targetId: id,
            summary: active ? 'Activated the banner' : 'Deactivated the banner',
            changes: [{ field: 'active', from: !active, to: active }]
        });
        showToast(active ? 'Banner activated' : 'Banner deactivated', 'success');
        loadBanners();
        loadDashboard();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

window.deleteBanner = async function(id) {
    if (!confirm('Delete this banner permanently?')) return;
    try {
        await window.firestoreDeleteDoc(docRef('site_banners', id));
        await recordAudit({ action: 'banner.delete', targetType: 'banner', targetId: id, summary: 'Deleted the banner' });
        showToast('Banner deleted', 'info');
        loadBanners();
        loadDashboard();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

// ================================================================
// REPORTS
// ================================================================
async function loadReports() {
    const container = document.getElementById('reports-list');
    const typeFilter = document.getElementById('reports-type-filter').value;
    const statusFilter = document.getElementById('reports-status-filter').value;

    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        let allReports = [];

        if (typeFilter === 'all' || typeFilter === 'game') {
            let q = col('game_reports');
            if (statusFilter !== 'all') q = window.firestoreQuery(q, window.firestoreWhere('status', '==', statusFilter));
            const snap = await window.firestoreGetDocs(q);
            snap.forEach(d => allReports.push({ id: d.id, type: 'game', collection: 'game_reports', ...d.data() }));
        }

        if (typeFilter === 'all' || typeFilter === 'community') {
            let q = col('community_post_reports');
            if (statusFilter !== 'all') q = window.firestoreQuery(q, window.firestoreWhere('status', '==', statusFilter));
            const snap = await window.firestoreGetDocs(q);
            snap.forEach(d => allReports.push({ id: d.id, type: 'community', collection: 'community_post_reports', ...d.data() }));
        }

        allReports.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

        if (allReports.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>No reports found</h3></div>';
            return;
        }

        container.innerHTML = allReports.map(r => `
            <div class="list-item report-${escapeHTML(r.status || 'unknown')}">
                <div class="list-item-icon tone-${r.type === 'game' ? 'info' : 'community'}">
                    ${r.type === 'game' ? '🎮' : '💬'}
                </div>
                <div class="list-item-body">
                    <div class="list-item-title">${escapeHTML(r.reason || 'No reason given')}</div>
                    <div class="list-item-sub">
                        <span class="status-badge status-${r.status === 'open' ? 'draft' : r.status === 'closed' ? 'archived' : 'published'}">${escapeHTML(r.status || 'unknown')}</span>
                        · ${r.type === 'game' ? 'Game: ' + escapeHTML(r.gameId || '?') : 'Post: ' + escapeHTML(r.postId || '?')}
                        · Reporter: ${escapeHTML(r.userId || 'Unknown')}
                        · ${formatDate(r.createdAt)}
                    </div>
                </div>
                <div class="list-item-actions">
                    ${r.status !== 'closed' ? `<button class="btn-warn btn-sm" onclick="closeReport('${r.collection}','${r.id}')">Close</button>` : ''}
                    ${r.status === 'closed' ? `<button class="btn-secondary btn-sm" onclick="reopenReport('${r.collection}','${r.id}')">Reopen</button>` : ''}
                    <button class="btn-secondary btn-sm" onclick="editDoc('${r.collection}','${r.id}')">View</button>
                </div>
            </div>
        `).join('');
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

window.closeReport = async function(collectionName, id) {
    try {
        const now = new Date();
        const expiresDate = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24 hours TTL
        await window.firestoreUpdateDoc(window.firestoreDoc(db(), collectionName, id), {
            status: 'closed',
            closedAt: window.firestoreServerTimestamp(),
            expiresAt: window.firestoreTimestamp.fromDate(expiresDate)
        });
        await recordAudit({
            action: 'report.close', targetType: collectionName, targetId: id, summary: 'Closed the report',
            changes: [{ field: 'status', from: 'open', to: 'closed' }]
        });
        showToast('Report closed', 'success');
        loadReports();
        loadDashboard();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

window.reopenReport = async function(collectionName, id) {
    try {
        const snap = await window.firestoreGetDoc(window.firestoreDoc(db(), collectionName, id));
        if (!snap.exists()) return showToast('Document not found', 'error');
        const data = snap.data();

        // Build update to reopen: set status to open, remove closedAt and expiresAt
        const updateData = { status: 'open' };

        // For Firestore, we need to set these fields to null instead of using deleteField
        // since the rules check for null values on reopen
        if (data.closedAt !== undefined) updateData.closedAt = null;
        if (data.expiresAt !== undefined) updateData.expiresAt = null;

        await window.firestoreUpdateDoc(window.firestoreDoc(db(), collectionName, id), updateData);
        await recordAudit({
            action: 'report.reopen', targetType: collectionName, targetId: id, summary: 'Reopened the report',
            changes: [{ field: 'status', from: 'closed', to: 'open' }]
        });
        showToast('Report reopened', 'info');
        loadReports();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
};

// ================================================================
// DATABASE BROWSER
// ================================================================
async function loadDbCollection() {
    const selectedCollection = document.getElementById('db-collection').value;
    const customCollection = (document.getElementById('db-collection-custom')?.value || '').trim();
    const collectionName = customCollection || selectedCollection;
    const container = document.getElementById('db-results');

    if (!collectionName) {
        container.innerHTML = '<div class="loading-placeholder">Select a collection first</div>';
        return;
    }

    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';

    try {
        const snap = await window.firestoreGetDocs(window.firestoreQuery(colPath(collectionName), window.firestoreLimit(100)));
        const docs = [];
        snap.forEach(d => docs.push({ id: d.id, data: d.data() }));

        if (docs.length === 0) {
            container.innerHTML = '<div class="empty-state"><h3>Empty collection</h3></div>';
            return;
        }

        // Gather all unique keys across documents
        const allKeys = new Set();
        docs.forEach(d => Object.keys(d.data).forEach(k => allKeys.add(k)));
        const keys = Array.from(allKeys).sort();

        // Show only first 6 columns plus ID
        const displayKeys = keys.slice(0, 6);

        container.innerHTML = `
            <p class="db-meta"><strong>${docs.length}</strong> document${docs.length === 1 ? '' : 's'} in <code>${escapeHTML(collectionName)}</code> · Click an ID to view or edit${keys.length > displayKeys.length ? ` · Showing ${displayKeys.length} of ${keys.length} fields` : ''}</p>
            <div class="db-table-wrap">
            <table class="db-table">
                <thead>
                    <tr>
                        <th>Document ID</th>
                        ${displayKeys.map(k => `<th>${escapeHTML(k)}</th>`).join('')}
                    </tr>
                </thead>
                <tbody>
                    ${docs.map(d => `
                        <tr>
                            <td class="doc-id" title="${escapeHTML(d.id)}" onclick="editDoc('${collectionName}','${d.id}')">${d.id.length > 16 ? d.id.slice(0, 16) + '...' : d.id}</td>
                            ${displayKeys.map(k => {
                                const val = d.data[k];
                                let display = '';
                                if (val === null || val === undefined) display = '<span class="db-null">null</span>';
                                else if (val?.toDate) display = formatDate(val);
                                else if (typeof val === 'boolean') display = val ? '<span class="db-true">true</span>' : '<span class="db-false">false</span>';
                                else if (Array.isArray(val)) display = `<span class="db-obj">[${val.length}]</span>`;
                                else if (typeof val === 'object') display = '<span class="db-obj">{…}</span>';
                                else display = escapeHTML(truncate(String(val), 40));
                                return `<td>${display}</td>`;
                            }).join('')}
                        </tr>
                    `).join('')}
                </tbody>
            </table>
            </div>
        `;
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

// ================================================================
// DOCUMENT EDITOR
// ================================================================
let editorState = { collection: '', id: '' };

window.editDoc = async function(collectionName, id) {
    try {
        const snap = await window.firestoreGetDoc(docPath(collectionName, id));
        if (!snap.exists()) return showToast('Document not found', 'error');

        editorState = { collection: collectionName, id };

        document.getElementById('doc-editor-title').textContent = `${collectionName} / ${id}`;
        document.getElementById('doc-editor-id').value = id;

        // Convert timestamps to readable format for editing
        const data = snap.data();
        const jsonReady = {};
        for (const [key, val] of Object.entries(data)) {
            if (val?.toDate) jsonReady[key] = { _type: 'timestamp', value: val.toDate().toISOString() };
            else jsonReady[key] = val;
        }
        // Kept so the audit entry can show which fields a save actually changed.
        editorState.original = jsonReady;

        document.getElementById('doc-editor-json').value = JSON.stringify(jsonReady, null, 2);
        document.getElementById('doc-editor-modal').style.display = 'flex';
    } catch (err) {
        showToast('Failed to load document: ' + err.message, 'error');
    }
};

function closeDocEditor() {
    document.getElementById('doc-editor-modal').style.display = 'none';
}

async function saveDocEdit() {
    const jsonStr = document.getElementById('doc-editor-json').value;
    let parsed;

    try {
        parsed = JSON.parse(jsonStr);
    } catch (e) {
        return showToast('Invalid JSON: ' + e.message, 'error');
    }

    // Convert timestamp markers back
    const data = {};
    for (const [key, val] of Object.entries(parsed)) {
        if (val && typeof val === 'object' && val._type === 'timestamp' && val.value) {
            data[key] = window.firestoreTimestamp.fromDate(new Date(val.value));
        } else {
            data[key] = val;
        }
    }

    if (!confirm(`Save changes to ${editorState.collection}/${editorState.id}?`)) return;

    try {
        await window.firestoreSetDoc(docPath(editorState.collection, editorState.id), data);
        await recordAudit({
            action: 'doc.update', targetType: editorState.collection, targetId: editorState.id,
            summary: 'Replaced the document from the database browser',
            changes: auditDiff(editorState.original || {}, parsed)
        });
        showToast('Document saved', 'success');
        closeDocEditor();
        // Refresh the current section
        const activeNav = document.querySelector('.nav-item.active');
        if (activeNav) loadSection(activeNav.dataset.section);
    } catch (err) {
        showToast('Save failed: ' + err.message, 'error');
    }
}

async function deleteDocFromEditor() {
    if (!confirm(`DELETE ${editorState.collection}/${editorState.id}? This cannot be undone.`)) return;
    try {
        await window.firestoreDeleteDoc(docPath(editorState.collection, editorState.id));
        await recordAudit({
            action: 'doc.delete', targetType: editorState.collection, targetId: editorState.id,
            summary: 'Deleted the document from the database browser'
        });
        showToast('Document deleted', 'info');
        closeDocEditor();
        const activeNav = document.querySelector('.nav-item.active');
        if (activeNav) loadSection(activeNav.dataset.section);
    } catch (err) {
        showToast('Delete failed: ' + err.message, 'error');
    }
}

// ================================================================
// SHARED: DELETE
// ================================================================
window.deleteItem = async function(collectionName, id, name) {
    if (!confirm(`Delete "${name}" from ${collectionName}? This cannot be undone.`)) return;
    try {
        await window.firestoreDeleteDoc(window.firestoreDoc(db(), collectionName, id));
        await recordAudit({
            action: 'doc.delete', targetType: collectionName, targetId: id, targetLabel: name || '',
            summary: 'Deleted the document'
        });
        showToast(`Deleted: ${name}`, 'info');
        const activeNav = document.querySelector('.nav-item.active');
        if (activeNav) loadSection(activeNav.dataset.section);
    } catch (err) {
        showToast('Delete failed: ' + err.message, 'error');
    }
};

// ================================================================
// STAFF STATUS
// ================================================================
const STAFF_STATUS_COLORS = {
    operational: { bg: '#17703f', label: 'Operational' },
    degraded: { bg: '#b87000', label: 'Degraded' },
    down: { bg: '#c0261a', label: 'Down' }
};

async function loadStaffStatus() {
    const indicator = document.getElementById('staff-status-indicator');
    const currentText = document.getElementById('staff-status-current');
    const metaEl = document.getElementById('staff-status-meta');

    try {
        const snap = await window.firestoreGetDoc(window.firestoreDoc(db(), 'system', 'status'));
        if (!snap.exists()) {
            currentText.textContent = 'Not set';
            metaEl.textContent = '';
            document.getElementById('staff-status-select').value = 'operational';
            document.getElementById('staff-status-message').value = '';
            document.getElementById('staff-status-description').value = '';
            return;
        }
        const data = snap.data();
        const status = data.status || 'operational';
        staffLastLoaded = { status, message: data.message || '', description: data.description || '' };
        const message = data.message || 'All Systems Operational';
        const description = data.description || '';
        const colors = STAFF_STATUS_COLORS[status] || STAFF_STATUS_COLORS.operational;

        indicator.style.background = colors.bg;
        indicator.style.boxShadow = `0 0 10px ${colors.bg}`;
        currentText.textContent = `${colors.label} — ${message}`;

        const parts = [];
        if (data.updatedBy) parts.push(`Updated by: ${data.updatedBy}`);
        if (data.updatedAt) parts.push(`at ${data.updatedAt}`);
        metaEl.textContent = parts.join(' ');

        // Populate form fields
        document.getElementById('staff-status-select').value = status;
        document.getElementById('staff-status-message').value = message;
        document.getElementById('staff-status-description').value = description;
    } catch (err) {
        console.error('Failed to load staff status:', err);
        currentText.textContent = 'Error loading status';
        metaEl.textContent = err.message;
    }
}

async function saveStaffStatus() {
    const statusVal = document.getElementById('staff-status-select').value;
    const message = document.getElementById('staff-status-message').value.trim();
    const description = document.getElementById('staff-status-description').value.trim();
    const savingEl = document.getElementById('staff-status-saving');

    if (!message) {
        showToast('Status message is required', 'error');
        return;
    }
    if (message.length > 100) {
        showToast('Message must be 100 characters or fewer', 'error');
        return;
    }

    savingEl.textContent = 'Saving...';
    savingEl.style.color = '';

    const payload = {
        status: statusVal,
        message: message,
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser ? currentUser.uid : 'unknown'
    };

    if (description) {
        payload.description = description;
    }

    try {
        await window.firestoreSetDoc(window.firestoreDoc(db(), 'system', 'status'), payload);
        await recordAudit({
            action: 'staff_status.update', targetType: 'staff_status', targetId: 'system/status',
            summary: `Set the staff status to ${STAFF_STATUS_COLORS[statusVal]?.label || statusVal}`,
            changes: auditDiff(staffLastLoaded || {}, { status: statusVal, message, description: description || '' })
        });
        staffLastLoaded = { status: statusVal, message, description: description || '' };
        showToast(`Status updated to: ${STAFF_STATUS_COLORS[statusVal]?.label || statusVal}`, 'success');
        savingEl.textContent = '';
        loadStaffStatus();
    } catch (err) {
        console.error('Failed to save staff status:', err);
        showToast('Save failed: ' + err.message, 'error');
        savingEl.textContent = 'Save failed.';
        savingEl.style.color = '#c0261a';
    }
}

async function resetStaffStatus() {
    if (!confirm('Reset status to Operational?')) return;

    const payload = {
        status: 'operational',
        message: 'All Systems Operational',
        updatedAt: new Date().toISOString(),
        updatedBy: currentUser ? currentUser.uid : 'unknown'
    };

    try {
        await window.firestoreSetDoc(window.firestoreDoc(db(), 'system', 'status'), payload);
        await recordAudit({
            action: 'staff_status.reset', targetType: 'staff_status', targetId: 'system/status',
            summary: 'Reset the staff status to Operational',
            changes: auditDiff(staffLastLoaded || {}, { status: 'operational', message: payload.message, description: '' })
        });
        staffLastLoaded = { status: 'operational', message: payload.message, description: '' };
        showToast('Status reset to Operational', 'success');
        loadStaffStatus();
    } catch (err) {
        showToast('Reset failed: ' + err.message, 'error');
    }
}

// ================================================================
// MAINTENANCE MODE
// ================================================================
async function loadMaintenance() {
    const badge = document.getElementById('maint-badge');
    try {
        const snap = await window.firestoreGetDoc(window.firestoreDoc(db(), 'site_config', 'maintenance'));
        if (!snap.exists()) {
            badge.textContent = 'Not set';
            badge.className = 'pill pill-muted';
            return;
        }
        const d = snap.data();
        document.getElementById('maint-enabled').checked = !!d.enabled;
        document.getElementById('maint-title').value = d.title || '';
        document.getElementById('maint-message').value = d.message || '';
        document.getElementById('maint-bypass').value = (d.allowedPaths || []).filter(p => p !== '/maintenance.html').join(', ');
        if (d.expiresAt) {
            const dt = d.expiresAt.toDate ? d.expiresAt.toDate() : new Date(d.expiresAt);
            const pad = n => String(n).padStart(2, '0');
            document.getElementById('maint-expires').value =
                `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
        } else {
            document.getElementById('maint-expires').value = '';
        }
        if (d.enabled) {
            badge.textContent = 'Live — visitors are redirected'; badge.className = 'pill pill-danger';
        } else {
            badge.textContent = 'Off'; badge.className = 'pill pill-success';
        }
    } catch (err) {
        showToast('Failed to load maintenance settings', 'error');
    }
}

// Convert a local 'YYYY-MM-DDTHH:mm' wall time in an IANA time zone to a UTC Date
function findEpochForLocal(localIso, timeZone) {
    const [date, time] = (localIso || '').split('T');
    if (!date || !time) return null;
    const [year, month, day] = date.split('-').map(Number);
    const [hour, minute] = time.split(':').map(Number);
    const desired = { year, month, day, hour, minute };

    const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hour12: false,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
    });
    const getParts = (epoch) => {
        const parts = fmt.formatToParts(new Date(epoch));
        const map = {};
        for (const p of parts) map[p.type] = p.value;
        return {
            year: Number(map.year),
            month: Number(map.month),
            day: Number(map.day),
            hour: Number(map.hour),
            minute: Number(map.minute)
        };
    };

    // Search window: the day range ±24h to safely cover DST transitions
    const dayStartUtc = Date.UTC(year, month - 1, day, 0, 0);
    let lo = dayStartUtc - 24 * 3600 * 1000;
    let hi = dayStartUtc + 24 * 3600 * 1000 + 23 * 60 * 1000;

    while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const p = getParts(mid);
        const cmp = (p.year - desired.year) || (p.month - desired.month) || (p.day - desired.day) || (p.hour - desired.hour) || (p.minute - desired.minute);
        if (cmp === 0) return new Date(mid);
        if (cmp < 0) lo = mid + 60000; else hi = mid - 60000;
    }
    return null;
}

document.getElementById('maint-save-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('maint-status');
    statusEl.textContent = 'Saving...';
    statusEl.style.color = '';

    const enabled = document.getElementById('maint-enabled').checked;
    const title = document.getElementById('maint-title').value.trim();
    const message = document.getElementById('maint-message').value.trim();
    const expiresVal = document.getElementById('maint-expires').value;
    const bypassPaths = document.getElementById('maint-bypass').value.split(',').map(s => s.trim()).filter(Boolean);

    const payload = {
        enabled,
        title: title || 'Under Maintenance',
        message: message || 'We are performing scheduled maintenance. Please check back shortly.',
        allowedPaths: ['/maintenance.html', ...bypassPaths],
        allowedUids: Array.from(DEV_UIDS),
        updatedAt: window.firestoreServerTimestamp(),
        updatedBy: currentUser ? currentUser.uid : null
    };

    if (expiresVal) {
        // Interpret the input as Calgary time (America/Edmonton) and convert to UTC
        try {
            const tz = 'America/Edmonton';
            const zoned = findEpochForLocal(expiresVal, tz);
            if (zoned) {
                payload.expiresAt = zoned;
            } else {
                // fallback: treat as local
                payload.expiresAt = new Date(expiresVal);
            }
        } catch (e) {
            payload.expiresAt = new Date(expiresVal);
        }
    } else {
        try {
            const mod = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js');
            payload.expiresAt = mod.deleteField();
        } catch (e) { payload.expiresAt = null; }
    }

    try {
        await window.firestoreSetDoc(window.firestoreDoc(db(), 'site_config', 'maintenance'), payload, { merge: true });
        await recordAudit({
            action: 'maintenance.update', targetType: 'maintenance', targetId: 'site_config/maintenance',
            summary: enabled ? 'Turned maintenance mode on' : 'Saved maintenance settings',
            changes: [
                { field: 'enabled', to: enabled },
                { field: 'title', to: payload.title },
                { field: 'message', to: payload.message },
                { field: 'expiresAt', to: expiresVal || null }
            ]
        });
        showToast(enabled ? 'Maintenance mode ENABLED' : 'Maintenance settings saved', enabled ? 'error' : 'success');
        statusEl.textContent = '';
        loadMaintenance();
    } catch (err) {
        showToast('Save failed: ' + err.message, 'error');
        statusEl.textContent = 'Save failed.';
        statusEl.style.color = '#c0261a';
    }
});

document.getElementById('maint-clear-btn').addEventListener('click', async () => {
    try {
        await window.firestoreSetDoc(window.firestoreDoc(db(), 'site_config', 'maintenance'), {
            enabled: false,
            updatedAt: window.firestoreServerTimestamp(),
            updatedBy: currentUser ? currentUser.uid : null
        }, { merge: true });
        await recordAudit({
            action: 'maintenance.disable', targetType: 'maintenance', targetId: 'site_config/maintenance',
            summary: 'Turned maintenance mode off', changes: [{ field: 'enabled', to: false }]
        });
        document.getElementById('maint-enabled').checked = false;
        document.getElementById('maint-title').value = '';
        document.getElementById('maint-message').value = '';
        document.getElementById('maint-expires').value = '';
        document.getElementById('maint-bypass').value = '';
        showToast('Maintenance mode disabled', 'success');
        loadMaintenance();
    } catch (err) {
        showToast('Failed to disable: ' + err.message, 'error');
    }
});

// ================================================================
// SEASONAL EFFECTS
// ================================================================
const FX_PRESETS = [
    { id: 'canada-day',   name: 'Canada Day',     emoji: '🍁', defaultStart: '07-01T00:00', defaultEnd: '07-02T23:59', color: '#ff0000', intensity: 'medium' },
    { id: 'christmas',    name: 'Christmas',       emoji: '❄️', defaultStart: '12-20T00:00', defaultEnd: '12-26T23:59', color: '#ffffff', intensity: 'medium' },
    { id: 'halloween',    name: 'Halloween',       emoji: '🎃', defaultStart: '10-28T00:00', defaultEnd: '11-01T02:00', color: '#ff8c00', intensity: 'medium' },
    { id: 'valentines',   name: "Valentine's Day", emoji: '❤️', defaultStart: '02-13T00:00', defaultEnd: '02-15T23:59', color: '#ff1493', intensity: 'low'    },
    { id: 'new-year',     name: "New Year's",      emoji: '🎆', defaultStart: '12-31T20:00', defaultEnd: '01-01T23:59', color: '#ffd700', intensity: 'high'   },
    { id: 'st-patricks',  name: "St. Patrick's",   emoji: '☘️', defaultStart: '03-17T00:00', defaultEnd: '03-18T23:59', color: '#00c853', intensity: 'medium' }
];

let effectsState = { presets: {}, custom: [] };

function normalizeEmojiList(emojis, fallbackEmoji) {
    const raw = Array.isArray(emojis) ? emojis : [];
    const clean = raw.map(v => String(v || '').trim()).filter(Boolean);
    if (clean.length) return clean;
    const fallback = String(fallbackEmoji || '').trim();
    return fallback ? [fallback] : ['✨'];
}

function collectEmojiValues(selector) {
    return Array.from(document.querySelectorAll(selector))
        .map(el => String(el.value || '').trim())
        .filter(Boolean);
}

function buildEmojiEditorRows(kind, key, emojis) {
    return emojis.map((emoji, index) => `
        <div class="fx-emoji-input-row">
            <input type="text" class="${kind === 'preset' ? 'fx-preset-emoji' : 'fx-custom-emoji-edit'} fx-emoji-input" ${kind === 'preset' ? `data-id="${key}"` : `data-idx="${key}"`} maxlength="4" value="${escapeHTML(emoji)}">
            <button type="button" class="btn-icon fx-remove-emoji" data-kind="${kind}" ${kind === 'preset' ? `data-id="${key}"` : `data-idx="${key}"`} title="Remove emoji" ${index === 0 && emojis.length === 1 ? 'disabled' : ''}>−</button>
        </div>
    `).join('');
}

function fxLocalToStr(dt) {
    if (!dt) return '';
    const d = dt.toDate ? dt.toDate() : new Date(dt);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function currentYear() { return new Date().getFullYear(); }

function defaultDatetime(mmddTime, yearOffset) {
    const y = currentYear() + (yearOffset || 0);
    return `${y}-${mmddTime}`;
}

async function loadEffects() {
    try {
        const snap = await window.firestoreGetDoc(window.firestoreDoc(db(), 'site_config', 'seasonal_effects'));
        if (snap.exists()) {
            const d = snap.data();
            effectsState.presets = d.presets || {};
            effectsState.custom = d.custom || [];
        } else {
            effectsState = { presets: {}, custom: [] };
        }
    } catch (err) {
        effectsState = { presets: {}, custom: [] };
    }
    renderPresets();
    renderCustomEffects();
}

function renderPresets() {
    const container = document.getElementById('effects-presets');
    container.innerHTML = FX_PRESETS.map(p => {
        const saved = effectsState.presets[p.id] || {};
        const enabled = saved.enabled || false;
        const startVal = saved.startAt ? fxLocalToStr(saved.startAt) : defaultDatetime(p.defaultStart);
        const endVal = saved.endAt ? fxLocalToStr(saved.endAt) : defaultDatetime(p.defaultEnd, p.id === 'new-year' ? 1 : 0);
        const intensity = saved.intensity || p.intensity;
        const emojis = normalizeEmojiList(saved.emojis, saved.emoji || p.emoji);
        const color = saved.color || p.color;

        return `
        <div class="fx-row ${enabled ? 'is-on' : ''}">
            <label class="fx-row-head">
                <span class="switch">
                    <input type="checkbox" class="fx-preset-enabled" data-id="${p.id}" ${enabled ? 'checked' : ''}>
                    <span class="switch-track" aria-hidden="true"></span>
                </span>
                <span class="fx-row-emoji">${escapeHTML(emojis[0])}</span>
                <span class="fx-row-name">${escapeHTML(p.name)}</span>
            </label>
            <div class="fx-row-fields">
                <div class="fx-field fx-field-dates">
                    <span class="fx-field-label">Runs</span>
                    <div class="fx-dates">
                        <input type="datetime-local" class="fx-preset-start fx-input" data-id="${p.id}" value="${startVal}" aria-label="${escapeHTML(p.name)} start">
                        <span class="fx-arrow">→</span>
                        <input type="datetime-local" class="fx-preset-end fx-input" data-id="${p.id}" value="${endVal}" aria-label="${escapeHTML(p.name)} end">
                    </div>
                </div>
                <div class="fx-field">
                    <span class="fx-field-label">Intensity</span>
                    <select class="fx-preset-intensity fx-input" data-id="${p.id}">
                        <option value="low" ${intensity==='low'?'selected':''}>Low</option>
                        <option value="medium" ${intensity==='medium'?'selected':''}>Medium</option>
                        <option value="high" ${intensity==='high'?'selected':''}>High</option>
                    </select>
                </div>
                <div class="fx-field">
                    <span class="fx-field-label">Color</span>
                    <input type="color" class="fx-preset-color color-input" data-id="${p.id}" value="${color}" title="Particle color">
                </div>
                <div class="fx-field">
                    <span class="fx-field-label">Emojis</span>
                    <div class="fx-emoji-editor">
                        <div class="fx-emoji-list" data-kind="preset" data-id="${p.id}">
                            ${buildEmojiEditorRows('preset', p.id, emojis)}
                        </div>
                        <button type="button" class="btn-icon fx-add-emoji" data-kind="preset" data-id="${p.id}" title="Add emoji">+</button>
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');
}

function renderCustomEffects() {
    const container = document.getElementById('effects-custom-list');
    if (effectsState.custom.length === 0) {
        container.innerHTML = '<p class="empty-inline">No custom effects yet. Add one below.</p>';
        return;
    }
    container.innerHTML = effectsState.custom.map((c, i) => {
        const startVal = c.startAt ? fxLocalToStr(c.startAt) : '';
        const endVal = c.endAt ? fxLocalToStr(c.endAt) : '';
        const emojis = normalizeEmojiList(c.emojis, c.emoji || '✨');
        return `
        <div class="fx-row ${c.enabled ? 'is-on' : ''}">
            <div class="fx-row-top">
                <label class="fx-row-head">
                    <span class="switch">
                        <input type="checkbox" class="fx-custom-enabled" data-idx="${i}" ${c.enabled ? 'checked' : ''}>
                        <span class="switch-track" aria-hidden="true"></span>
                    </span>
                    <span class="fx-row-emoji">${escapeHTML(emojis[0])}</span>
                    <span class="fx-row-name">${escapeHTML(c.name || 'Untitled')}</span>
                </label>
                <button class="btn-danger btn-sm" onclick="removeCustomEffect(${i})" title="Remove effect">Remove</button>
            </div>
            <div class="fx-row-fields">
                <div class="fx-field fx-field-dates">
                    <span class="fx-field-label">Runs</span>
                    <div class="fx-dates">
                        <input type="datetime-local" class="fx-custom-start fx-input" data-idx="${i}" value="${startVal}" aria-label="Start">
                        <span class="fx-arrow">→</span>
                        <input type="datetime-local" class="fx-custom-end fx-input" data-idx="${i}" value="${endVal}" aria-label="End">
                    </div>
                </div>
                <div class="fx-field">
                    <span class="fx-field-label">Intensity</span>
                    <select class="fx-custom-intensity fx-input" data-idx="${i}">
                        <option value="low" ${c.intensity==='low'?'selected':''}>Low</option>
                        <option value="medium" ${c.intensity==='medium'?'selected':''}>Medium</option>
                        <option value="high" ${c.intensity==='high'?'selected':''}>High</option>
                    </select>
                </div>
                <div class="fx-field">
                    <span class="fx-field-label">Color</span>
                    <input type="color" class="fx-custom-color-edit color-input" data-idx="${i}" value="${c.color || '#ffffff'}" title="Particle color">
                </div>
                <div class="fx-field">
                    <span class="fx-field-label">Emojis</span>
                    <div class="fx-emoji-editor">
                        <div class="fx-emoji-list" data-kind="custom" data-idx="${i}">
                            ${buildEmojiEditorRows('custom', i, emojis)}
                        </div>
                        <button type="button" class="btn-icon fx-add-emoji" data-kind="custom" data-idx="${i}" title="Add emoji">+</button>
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');
}

document.addEventListener('change', (e) => {
    if (e.target.matches('.fx-preset-enabled, .fx-custom-enabled')) {
        const row = e.target.closest('.fx-row');
        if (row) row.classList.toggle('is-on', e.target.checked);
    }
});

document.addEventListener('click', (e) => {
    const addBtn = e.target.closest('.fx-add-emoji');
    if (addBtn) {
        const kind = addBtn.dataset.kind;
        const keyAttr = kind === 'preset' ? 'id' : 'idx';
        const key = addBtn.dataset[keyAttr];
        const list = document.querySelector(`.fx-emoji-list[data-kind="${kind}"][data-${keyAttr}="${key}"]`);
        if (!list) return;
        const inputClass = kind === 'preset' ? 'fx-preset-emoji' : 'fx-custom-emoji-edit';
        list.insertAdjacentHTML('beforeend', `
            <div class="fx-emoji-input-row">
                <input type="text" class="${inputClass} fx-emoji-input" data-${keyAttr}="${key}" maxlength="4" value="">
                <button type="button" class="btn-icon fx-remove-emoji" data-kind="${kind}" data-${keyAttr}="${key}" title="Remove emoji">−</button>
            </div>
        `);
        return;
    }

    const removeBtn = e.target.closest('.fx-remove-emoji');
    if (removeBtn) {
        const row = removeBtn.closest('.fx-emoji-input-row');
        const list = removeBtn.closest('.fx-emoji-list');
        if (!row || !list) return;
        const rowCount = list.querySelectorAll('.fx-emoji-input-row').length;
        if (rowCount <= 1) return;
        row.remove();
        return;
    }

    const addNewBtn = e.target.closest('#fx-custom-add-emoji');
    if (addNewBtn) {
        const list = document.getElementById('fx-custom-emojis');
        if (!list) return;
        list.insertAdjacentHTML('beforeend', `
            <div class="fx-emoji-input-row">
                <input type="text" class="fx-custom-emoji-new fx-emoji-input" maxlength="4" placeholder="✨">
                <button type="button" class="btn-icon fx-remove-emoji-new" title="Remove emoji">−</button>
            </div>
        `);
        return;
    }

    const removeNewBtn = e.target.closest('.fx-remove-emoji-new');
    if (removeNewBtn) {
        const list = document.getElementById('fx-custom-emojis');
        if (!list) return;
        const row = removeNewBtn.closest('.fx-emoji-input-row');
        const rowCount = list.querySelectorAll('.fx-emoji-input-row').length;
        if (rowCount <= 1) return;
        if (row) row.remove();
    }
});

// Add custom effect to local state
document.getElementById('fx-add-custom-btn').addEventListener('click', () => {
    const name = document.getElementById('fx-custom-name').value.trim();
    const emojis = collectEmojiValues('.fx-custom-emoji-new');
    const startVal = document.getElementById('fx-custom-start').value;
    const endVal = document.getElementById('fx-custom-end').value;
    const intensity = document.getElementById('fx-custom-intensity').value;
    const color = document.getElementById('fx-custom-color').value;

    if (!name) return showToast('Give the effect a name', 'error');
    if (!emojis.length) return showToast('Pick at least one emoji or symbol', 'error');
    if (!startVal || !endVal) return showToast('Set start and end dates', 'error');

    const tz = 'America/Edmonton';
    effectsState.custom.push({
        name,
        emoji: emojis[0],
        emojis,
        enabled: true,
        startAt: findEpochForLocal(startVal, tz) || new Date(startVal),
        endAt: findEpochForLocal(endVal, tz) || new Date(endVal),
        intensity,
        color
    });

    document.getElementById('fx-custom-name').value = '';
    const newEmojiList = document.getElementById('fx-custom-emojis');
    if (newEmojiList) {
        newEmojiList.innerHTML = `
            <div class="fx-emoji-input-row">
                <input type="text" class="fx-custom-emoji-new fx-emoji-input" maxlength="4" placeholder="✨">
                <button type="button" class="btn-icon fx-remove-emoji-new" title="Remove emoji">−</button>
            </div>
        `;
    }
    document.getElementById('fx-custom-start').value = '';
    document.getElementById('fx-custom-end').value = '';
    renderCustomEffects();
    showToast('Effect added — click Save All to persist', 'info');
});

window.removeCustomEffect = function(idx) {
    effectsState.custom.splice(idx, 1);
    renderCustomEffects();
    showToast('Effect removed — click Save All to persist', 'info');
};

// Save all effects to Firestore
document.getElementById('fx-save-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('fx-status');
    statusEl.textContent = 'Saving...';
    statusEl.style.color = '';

    const tz = 'America/Edmonton';
    const presets = {};

    FX_PRESETS.forEach(p => {
        const el = (cls) => document.querySelector(`.${cls}[data-id="${p.id}"]`);
        const enabled = el('fx-preset-enabled')?.checked || false;
        const startVal = el('fx-preset-start')?.value || '';
        const endVal = el('fx-preset-end')?.value || '';
        const intensity = el('fx-preset-intensity')?.value || p.intensity;
        const emojis = normalizeEmojiList(collectEmojiValues(`.fx-preset-emoji[data-id="${p.id}"]`), p.emoji);
        const color = el('fx-preset-color')?.value || p.color;

        presets[p.id] = {
            enabled,
            emoji: emojis[0],
            emojis,
            color,
            intensity,
            startAt: startVal ? (findEpochForLocal(startVal, tz) || new Date(startVal)) : null,
            endAt: endVal ? (findEpochForLocal(endVal, tz) || new Date(endVal)) : null
        };
    });

    // Update custom effects from current DOM state
    effectsState.custom.forEach((c, i) => {
        const el = (cls) => document.querySelector(`.${cls}[data-idx="${i}"]`);
        c.enabled = el('fx-custom-enabled')?.checked ?? c.enabled;
        const sv = el('fx-custom-start')?.value;
        const ev = el('fx-custom-end')?.value;
        if (sv) c.startAt = findEpochForLocal(sv, tz) || new Date(sv);
        if (ev) c.endAt = findEpochForLocal(ev, tz) || new Date(ev);
        c.intensity = el('fx-custom-intensity')?.value || c.intensity;
        c.emojis = normalizeEmojiList(collectEmojiValues(`.fx-custom-emoji-edit[data-idx="${i}"]`), c.emoji || '✨');
        c.emoji = c.emojis[0];
        c.color = el('fx-custom-color-edit')?.value || c.color;
    });

    const payload = {
        presets,
        custom: effectsState.custom,
        updatedAt: window.firestoreServerTimestamp(),
        updatedBy: currentUser ? currentUser.uid : null
    };

    try {
        await window.firestoreSetDoc(window.firestoreDoc(db(), 'site_config', 'seasonal_effects'), payload);
        await recordAudit({
            action: 'effects.update', targetType: 'seasonal_effects', targetId: 'site_config/seasonal_effects',
            summary: 'Saved the seasonal effects configuration',
            changes: [
                { field: 'presets', to: `${presets.length} preset(s)` },
                { field: 'custom', to: `${effectsState.custom.length} custom effect(s)` }
            ]
        });
        showToast('Seasonal effects saved!', 'success');
        statusEl.textContent = '';
        loadEffects();
    } catch (err) {
        showToast('Save failed: ' + err.message, 'error');
        statusEl.textContent = 'Save failed.';
        statusEl.style.color = '#c0261a';
    }
});

// ================================================================
// REVIEWS
// ================================================================
const REVIEWS_BLOCKED_SET = ['blocked', 'rejected'];

let reviewsState = {
    loaded: false,
    reviews: [],
    subtab: 'queue',
    modLoaded: false,
    modLoading: false,
    modState: null
};

function loadReviewsSection() {
    switchReviewsSubtab(reviewsState.subtab || 'queue');
}

function switchReviewsSubtab(name) {
    if (!['queue', 'filters', 'stats'].includes(name)) name = 'queue';
    reviewsState.subtab = name;

    document.querySelectorAll('#reviews-subtabs .subtab').forEach(btn => {
        const active = btn.dataset.subtab === name;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('#sec-reviews .subtab-panel').forEach(p => p.classList.remove('active'));
    const panel = document.getElementById(`reviews-panel-${name}`);
    if (panel) panel.classList.add('active');

    if (name === 'queue') {
        loadReviewsData().then(renderReviewsQueue);
    } else if (name === 'filters') {
        loadModerationConfig();
    } else if (name === 'stats') {
        loadReviewsData().then(renderReviewsStats);
    }
}

function loadReviewsData(force) {
    if (reviewsState.loaded && !force) return Promise.resolve();
    if (!reviewsState.loadPromise) {
        reviewsState.loadPromise = (async () => {
            try {
                const snap = await window.firestoreGetDocs(col('reviews'));
                const items = [];
                snap.forEach(d => items.push({ id: d.id, ...d.data() }));
                items.sort((a, b) => (b.timestamp?.toMillis?.() || 0) - (a.timestamp?.toMillis?.() || 0));
                reviewsState.reviews = items;
                reviewsState.loaded = true;
                setNavCount('nav-count-reviews', items.filter(r => r.moderationStatus === 'pending').length);
            } catch (err) {
                console.error('Failed to load reviews:', err);
                showToast('Failed to load reviews: ' + err.message, 'error');
                const container = document.getElementById('reviews-list');
                if (container) container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
            } finally {
                reviewsState.loadPromise = null;
            }
        })();
    }
    return reviewsState.loadPromise;
}

function updateReviewCounts() {
    const rs = reviewsState.reviews;
    const pending = rs.filter(r => r.moderationStatus === 'pending').length;
    const blocked = rs.filter(r => REVIEWS_BLOCKED_SET.includes(r.moderationStatus)).length;
    const approved = rs.filter(r => r.moderationStatus === 'approved').length;
    document.getElementById('revcount-pending').textContent = pending;
    document.getElementById('revcount-blocked').textContent = blocked;
    document.getElementById('revcount-approved').textContent = approved;
    document.getElementById('revcount-all').textContent = rs.length;
}

function renderStars(rating) {
    const r = Math.max(0, Math.min(5, Number(rating) || 0));
    let html = '';
    for (let i = 1; i <= 5; i++) {
        html += `<span class="star ${i <= r ? 'star-on' : 'star-off'}">★</span>`;
    }
    return `<span class="stars" aria-label="${r} out of 5 stars" title="${r} out of 5">${html}</span>`;
}

function reviewStatusBadge(status) {
    const cls = status === 'approved' ? 'status-published'
        : status === 'pending' ? 'status-draft'
        : 'status-archived';
    return `<span class="status-badge ${cls}">${escapeHTML(status || 'unknown')}</span>`;
}

function reviewerAvatarHTML(r) {
    const name = r.userDisplayName || 'Guest';
    const initial = escapeHTML(name.charAt(0).toUpperCase());
    if (r.authorPhotoUrl) {
        const safeUrl = escapeAttr(r.authorPhotoUrl);
        return `<img class="review-avatar" src="${safeUrl}" alt="" loading="lazy" onerror="this.style.display='none'">`;
    }
    return `<div class="review-avatar review-avatar-initial">${initial}</div>`;
}

function reviewAiVerdictHTML(r) {
    const v = r.aiVerdict;
    if (!v || !v.verdict) return '';
    const cls = v.verdict === 'approve' ? 'pill-success' : v.verdict === 'block' ? 'pill-danger' : 'pill-warning';
    const reason = v.reason ? ` — ${escapeHTML(String(v.reason))}` : '';
    return `<span class="pill ${cls}" title="AI moderation verdict">AI: ${escapeHTML(v.verdict)}${reason}</span>`;
}

function renderReviewsQueue() {
    if (!reviewsState.loaded) {
        document.getElementById('reviews-list').innerHTML = '<div class="loading-placeholder">Loading…</div>';
        return;
    }

    updateReviewCounts();

    const activeBtn = document.querySelector('#reviews-status-tabs .filter-tab.active');
    const statusFilter = activeBtn ? activeBtn.dataset.status : 'pending';
    const search = (document.getElementById('reviews-search')?.value || '').toLowerCase().trim();

    let items = reviewsState.reviews;
    if (statusFilter === 'pending') items = items.filter(r => r.moderationStatus === 'pending');
    else if (statusFilter === 'blocked') items = items.filter(r => REVIEWS_BLOCKED_SET.includes(r.moderationStatus));
    else if (statusFilter === 'approved') items = items.filter(r => r.moderationStatus === 'approved');

    if (search) {
        items = items.filter(r =>
            (r.gameName || '').toLowerCase().includes(search) ||
            (r.userDisplayName || '').toLowerCase().includes(search)
        );
    }

    const container = document.getElementById('reviews-list');
    const line = document.getElementById('reviews-count-line');
    if (line) {
        line.textContent = statusFilter === 'all'
            ? `Showing ${items.length} of ${reviewsState.reviews.length} reviews`
            : `Showing ${items.length} review${items.length === 1 ? '' : 's'}`;
    }

    if (items.length === 0) {
        container.innerHTML = '<div class="empty-state"><h3>No reviews found</h3><p>Try a different status filter or search.</p></div>';
        return;
    }

    container.innerHTML = items.map(r => {
        const guest = r.isGuest === true;
        const comment = (r.comment || '').trim();
        const metaBits = [];
        if (r.moderationSource) metaBits.push(`Source: ${escapeHTML(r.moderationSource)}`);
        if (r.authProvider) metaBits.push(`Auth: ${escapeHTML(r.authProvider)}`);
        if (guest) metaBits.push('Guest reviewer');

        return `
        <div class="review-card" data-id="${r.id}">
            <div class="review-card-top">
                <div class="review-card-title">
                    <span class="item-card-title">${escapeHTML(r.gameName || r.gameId || 'Unknown game')}</span>
                    ${reviewStatusBadge(r.moderationStatus)}
                </div>
                <div class="review-card-stars">${renderStars(r.rating)} <span class="review-time">${formatDate(r.timestamp)}</span></div>
            </div>
            ${comment ? `<div class="review-comment">${escapeHTML(comment)}</div>` : '<div class="review-comment review-comment-empty">Rating-only review (no comment)</div>'}
            <div class="review-reviewer">
                ${reviewerAvatarHTML(r)}
                <div class="review-reviewer-info">
                    <span class="review-reviewer-name">${escapeHTML(r.userDisplayName || 'Unknown')}${guest ? ' <span class="pill pill-guest">Guest</span>' : ''}</span>
                    <span class="review-reviewer-sub">${metaBits.join(' · ')}</span>
                </div>
            </div>
            ${(r.reason || r.moderationSource || r.aiVerdict) ? `
            <div class="review-modmeta">
                ${r.reason ? `<div class="review-modmeta-line"><span class="review-modmeta-label">Reason</span>${escapeHTML(r.reason)}</div>` : ''}
                ${r.aiVerdict && r.aiVerdict.verdict ? `<div class="review-modmeta-line"><span class="review-modmeta-label">AI verdict</span>${reviewAiVerdictHTML(r)}</div>` : ''}
            </div>` : ''}
            <div class="item-card-actions">
                ${r.moderationStatus !== 'approved' ? `<button class="btn-success btn-sm" onclick="reviewSetStatus('${r.id}','approved')">Approve</button>` : ''}
                ${r.moderationStatus !== 'rejected' ? `<button class="btn-warn btn-sm" onclick="reviewSetStatus('${r.id}','rejected')">Reject</button>` : ''}
                ${r.moderationStatus !== 'blocked' ? `<button class="btn-danger btn-sm" onclick="reviewSetStatus('${r.id}','blocked')">Block</button>` : ''}
                <button class="btn-danger btn-sm" onclick="reviewDelete('${r.id}')">Delete</button>
            </div>
        </div>`;
    }).join('');
}

window.reviewSetStatus = async function(id, status) {
    const idx = reviewsState.reviews.findIndex(r => r.id === id);
    if (idx === -1) return showToast('Review not found', 'error');

    const labels = { approved: 'approved', rejected: 'rejected (hidden, marked as manually rejected)', blocked: 'blocked' };
    if (!confirm(`Set this review to "${labels[status] || status}"?`)) return;

    const original = reviewsState.reviews[idx].moderationStatus;

    // Optimistic update
    reviewsState.reviews[idx] = { ...reviewsState.reviews[idx], moderationStatus: status };
    renderReviewsQueue();

    try {
        await window.firestoreUpdateDoc(docRef('reviews', id), {
            moderationStatus: status,
            moderatedAt: window.firestoreServerTimestamp(),
            moderatedBy: currentUser ? currentUser.uid : null
        });
        await recordAudit({
            action: 'review.moderate', targetType: 'review', targetId: id,
            summary: `Set the review to ${status}`,
            changes: [{ field: 'moderationStatus', from: original, to: status }]
        });
        setNavCount('nav-count-reviews', reviewsState.reviews.filter(r => r.moderationStatus === 'pending').length);
        showToast(`Review ${status}`, 'success');
    } catch (err) {
        // Revert on failure
        reviewsState.reviews[idx] = { ...reviewsState.reviews[idx], moderationStatus: original };
        renderReviewsQueue();
        showToast('Failed: ' + err.message, 'error');
    }
};

window.reviewDelete = async function(id) {
    if (!confirm('Delete this review permanently? This cannot be undone.')) return;
    const idx = reviewsState.reviews.findIndex(r => r.id === id);
    if (idx === -1) return showToast('Review not found', 'error');

    const removed = reviewsState.reviews[idx];

    // Optimistic update
    reviewsState.reviews.splice(idx, 1);
    renderReviewsQueue();

    try {
        await window.firestoreDeleteDoc(docRef('reviews', id));
        await recordAudit({
            action: 'review.delete', targetType: 'review', targetId: id,
            summary: `Deleted a review (${removed.moderationStatus || 'unknown'} status)`
        });
        setNavCount('nav-count-reviews', reviewsState.reviews.filter(r => r.moderationStatus === 'pending').length);
        showToast('Review deleted', 'info');
    } catch (err) {
        // Revert on failure
        reviewsState.reviews.splice(idx, 0, removed);
        renderReviewsQueue();
        showToast('Delete failed: ' + err.message, 'error');
    }
};

// ----------------------------------------------------------------
// Filter word manager (moderation_config/filters)
// ----------------------------------------------------------------
const MOD_LIST_FIELDS = [
    { key: 'bannedWords', placeholder: 'e.g. badword' },
    { key: 'suspiciousWords', placeholder: 'e.g. suspiciousword' },
    { key: 'bannedPatterns', placeholder: 'e.g. b\\s*[^a-z]*\\s*a\\s*[^a-z]*\\s*d' }
];

async function loadModerationConfig() {
    if (reviewsState.modLoading) return;
    reviewsState.modLoading = true;
    const container = document.getElementById('reviews-panel-filters');
    try {
        const snap = await window.firestoreGetDoc(window.firestoreDoc(db(), 'moderation_config', 'filters'));
        const d = snap.exists() ? snap.data() : {};
        reviewsState.modState = {
            bannedWords: (d.bannedWords || []).map(String),
            suspiciousWords: (d.suspiciousWords || []).map(String),
            bannedPatterns: (d.bannedPatterns || []).map(String),
            aiModerationEnabled: d.aiModerationEnabled !== false,
            existed: snap.exists(),
            base: d
        };
        reviewsState.modLoaded = true;
        renderModerationEditor();
    } catch (err) {
        console.error('Failed to load moderation config:', err);
        showToast('Failed to load filter config: ' + err.message, 'error');
    } finally {
        reviewsState.modLoading = false;
    }
}

function renderModerationEditor() {
    const s = reviewsState.modState;
    if (!s) return;

    document.getElementById('mod-ai-enabled').checked = !!s.aiModerationEnabled;

    MOD_LIST_FIELDS.forEach(f => {
        const wrap = document.querySelector(`.word-rows[data-field="${f.key}"]`);
        if (!wrap) return;
        const values = s[f.key] || [];
        wrap.innerHTML = values.length === 0
            ? '<p class="empty-inline">Empty — leave blank to rely on the built-in defaults.</p>'
            : values.map((v, i) => `
                <div class="word-row">
                    <input type="text" class="mod-word-input mono-input" data-field="${f.key}" data-idx="${i}" value="${escapeAttr(v)}" placeholder="${f.placeholder}" spellcheck="false" autocomplete="off">
                    <button type="button" class="btn-icon mod-remove-word" data-field="${f.key}" data-idx="${i}" title="Remove">&times;</button>
                </div>`).join('');
    });
}

function bindModerationListEditors() {
    // Live-update state as rows are edited
    document.getElementById('reviews-panel-filters').addEventListener('input', (e) => {
        if (!e.target.matches('.mod-word-input')) return;
        const s = reviewsState.modState;
        if (!s) return;
        const { field, idx } = e.target.dataset;
        const list = s[field];
        if (Array.isArray(list)) list[Number(idx)] = e.target.value;
    });

    document.getElementById('reviews-panel-filters').addEventListener('click', (e) => {
        const s = reviewsState.modState;
        if (!s) return;

        const addBtn = e.target.closest('.mod-add-word');
        if (addBtn) {
            s[addBtn.dataset.field].push('');
            renderModerationEditor();
            const rows = document.querySelectorAll(`.word-rows[data-field="${addBtn.dataset.field}"] .mod-word-input`);
            if (rows.length) rows[rows.length - 1].focus();
            return;
        }

        const removeBtn = e.target.closest('.mod-remove-word');
        if (removeBtn) {
            const { field, idx } = removeBtn.dataset;
            s[field].splice(Number(idx), 1);
            renderModerationEditor();
        }
    });
}

async function saveModerationConfig() {
    const s = reviewsState.modState;
    if (!s) return showToast('Filter config not loaded yet', 'error');

    // Collect current values from state (inputs already sync into state on input)
    const payload = {
        bannedWords: s.bannedWords.map(v => String(v || '').trim()).filter(Boolean),
        suspiciousWords: s.suspiciousWords.map(v => String(v || '').trim()).filter(Boolean),
        bannedPatterns: s.bannedPatterns.map(v => String(v || '').trim()).filter(Boolean),
        aiModerationEnabled: document.getElementById('mod-ai-enabled').checked,
        updatedAt: window.firestoreServerTimestamp(),
        updatedBy: currentUser ? currentUser.uid : null
    };

    // Validate regex patterns so a typo never breaks the server filter
    for (const p of payload.bannedPatterns) {
        try { new RegExp(p, 'i'); } catch (e) {
            return showToast(`Invalid regex pattern: "${p}" — ${e.message}`, 'error');
        }
    }

    // Preserve any unknown fields already stored in the document
    const base = s.base || {};
    Object.keys(base).forEach(k => {
        if (!(k in payload) && !['updatedAt', 'updatedBy'].includes(k)) payload[k] = base[k];
    });

    const statusEl = document.getElementById('mod-save-status');
    statusEl.textContent = 'Saving…';

    try {
        await window.firestoreSetDoc(window.firestoreDoc(db(), 'moderation_config', 'filters'), payload);
        await recordAudit({
            action: 'moderation_config.update', targetType: 'moderation_config', targetId: 'moderation_config/filters',
            summary: 'Saved the review content filter',
            changes: [
                { field: 'bannedWords', from: `${(base.bannedWords || []).length} item(s)`, to: `${payload.bannedWords.length} item(s)` },
                { field: 'suspiciousWords', from: `${(base.suspiciousWords || []).length} item(s)`, to: `${payload.suspiciousWords.length} item(s)` },
                { field: 'bannedPatterns', from: `${(base.bannedPatterns || []).length} item(s)`, to: `${payload.bannedPatterns.length} item(s)` },
                { field: 'aiModerationEnabled', from: base.aiModerationEnabled ?? null, to: payload.aiModerationEnabled }
            ]
        });
        s.bannedWords = [...payload.bannedWords];
        s.suspiciousWords = [...payload.suspiciousWords];
        s.bannedPatterns = [...payload.bannedPatterns];
        s.aiModerationEnabled = payload.aiModerationEnabled;
        s.existed = true;
        s.base = { ...payload };
        renderModerationEditor();
        statusEl.textContent = '';
        showToast('Filter configuration saved', 'success');
    } catch (err) {
        console.error('Failed to save moderation config:', err);
        statusEl.textContent = 'Save failed.';
        statusEl.style.color = '#c0261a';
        showToast('Save failed: ' + err.message, 'error');
    }
}

// Offline approximation of the server-side normalization used by
// netlify/functions/lib/content-filter.mjs — good enough to preview
// how a sample would be classified.
const MOD_LOOKALIKES = {
    '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g',
    '@': 'a', '$': 's', '!': 'i', '|': 'i', '+': 't', '€': 'e', '£': 'l', '¥': 'y',
    'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p',
    'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'i', 'ѕ': 's', 'ԁ': 'd', 'ј': 'j',
    'α': 'a', 'β': 'b', 'γ': 'g', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ο': 'o', 'ρ': 'p',
    'σ': 's', 'τ': 't', 'υ': 'u', 'χ': 'x', 'ɡ': 'g', 'ℓ': 'l', '０': '0'
};

function modNormalize(raw, { compact = false } = {}) {
    let s = String(raw || '').toLowerCase();
    // Strip diacritics / unicode lookalike forms
    s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    // Strip zero-width chars, soft hyphens, bidi controls
    s = s.replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u206a-\u206f\ufeff]/g, '');
    // Map lookalikes (cyrillic/greek homoglyphs, leetspeak digits/symbols)
    s = Array.from(s).map(ch => MOD_LOOKALIKES[ch] || ch).join('');
    // Collapse repeated letters ("baaaad" -> "bad")
    s = s.replace(/([a-z])\1+/g, '$1');
    if (compact) {
        // Defeat separator tricks ("b.a.d", "b a d")
        return s.replace(/[^a-z0-9]/g, '');
    }
    // Keep word boundaries, drop remaining punctuation tricks
    return s.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

function runFilterTest() {
    const s = reviewsState.modState;
    const resultEl = document.getElementById('mod-test-result');
    if (!s) return showToast('Filter config not loaded yet', 'error');

    const raw = document.getElementById('mod-test-input').value;
    if (!raw.trim()) {
        resultEl.className = 'mod-test-result';
        resultEl.textContent = '';
        return showToast('Enter some sample text first', 'error');
    }

    const spaced = modNormalize(raw);
    const compact = modNormalize(raw, { compact: true });

    const listHit = (list, kind) => {
        for (const entry of list) {
            const w = String(entry || '').trim().toLowerCase();
            if (!w) continue;
            const targets = compact.includes(modNormalize(w, { compact: true })) ? ['compact'] : [];
            if (spaced.includes(modNormalize(w))) targets.push('spaced');
            if (targets.length) return { kind, entry: w, via: targets[0] };
        }
        return null;
    };

    let hit = listHit(s.bannedWords, 'banned word');
    let verdict = hit ? 'blocked' : null;
    let reason = hit ? `Contains banned word "${hit.entry}"` : null;

    if (!verdict) {
        for (const p of s.bannedPatterns) {
            const src = String(p || '').trim();
            if (!src) continue;
            try {
                if (new RegExp(src, 'i').test(spaced) || new RegExp(src, 'i').test(compact)) {
                    verdict = 'blocked';
                    reason = `Matches banned pattern /${src}/i`;
                    break;
                }
            } catch (e) { /* invalid pattern — server would reject it at save time */ }
        }
    }

    if (!verdict) {
        hit = listHit(s.suspiciousWords, 'suspicious word');
        if (hit) {
            verdict = 'pending';
            reason = `Contains suspicious word "${hit.entry}" — queued for review`;
        }
    }

    if (!verdict) {
        verdict = 'approved';
        reason = s.aiModerationEnabled
            ? 'No filter match — would still go through AI moderation'
            : 'No filter match';
    }

    const cls = verdict === 'blocked' ? 'pill-danger' : verdict === 'pending' ? 'pill-warning' : 'pill-success';
    resultEl.className = `mod-test-result`;
    resultEl.innerHTML = `<span class="pill ${cls}">${verdict}</span> <span class="mod-test-reason">${escapeHTML(reason)}</span>`;
}

// ----------------------------------------------------------------
// Stats & activity
// ----------------------------------------------------------------
function renderReviewsStats() {
    if (!reviewsState.loaded) {
        document.getElementById('revstats-feed').innerHTML = '<div class="loading-placeholder">Loading…</div>';
        return;
    }

    const rs = reviewsState.reviews;
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const ms = (r) => r.timestamp?.toMillis?.() || 0;

    const total = rs.length;
    const pending = rs.filter(r => r.moderationStatus === 'pending').length;
    const approved = rs.filter(r => r.moderationStatus === 'approved').length;
    const blockedRejected = rs.filter(r => REVIEWS_BLOCKED_SET.includes(r.moderationStatus)).length;
    const last24h = rs.filter(r => ms(r) >= now - DAY).length;
    const last7d = rs.filter(r => ms(r) >= now - 7 * DAY).length;

    const stats = [
        { value: total, label: 'Total reviews' },
        { value: pending, label: 'Pending' },
        { value: approved, label: 'Approved' },
        { value: blockedRejected, label: 'Blocked / rejected' },
        { value: last24h, label: 'Last 24 hours' },
        { value: last7d, label: 'Last 7 days' }
    ];
    document.getElementById('revstats-grid').innerHTML = stats.map(s => `
        <div class="stat-card stat-card-static">
            <div class="stat-icon reviews-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
            </div>
            <div class="stat-info">
                <span class="stat-value">${s.value}</span>
                <span class="stat-label">${s.label}</span>
            </div>
        </div>`).join('');

    // Recent activity feed (latest 50)
    const feed = rs.slice(0, 50);
    document.getElementById('revstats-feed').innerHTML = feed.length === 0
        ? '<div class="empty-state"><p>No reviews yet</p></div>'
        : feed.map(r => `
            <div class="recent-item rev-feed-item">
                <div class="rev-feed-main">
                    <span class="recent-item-title">${escapeHTML(r.gameName || r.gameId || 'Unknown game')} ${reviewStatusBadge(r.moderationStatus)}</span>
                    <span class="recent-item-meta">
                        ${escapeHTML(r.userDisplayName || 'Unknown')}${r.isGuest ? ' (guest)' : ''}
                        ${r.rating ? '· ' + Number(r.rating) + '/5' : ''}
                        ${r.reason ? '· ' + escapeHTML(truncate(r.reason, 90)) : ''}
                    </span>
                </div>
                <span class="recent-item-meta">${formatDate(r.timestamp)}</span>
            </div>`).join('');

    // Abuse signals
    const guests = new Set(rs.filter(r => r.isGuest === true && r.userId).map(r => r.userId));
    const ipCounts = new Map();
    rs.forEach(r => {
        const h = r.clientIpHash;
        if (h) ipCounts.set(h, (ipCounts.get(h) || 0) + 1);
    });
    const topIps = Array.from(ipCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);

    const abuseEl = document.getElementById('revstats-abuse');
    const parts = [];
    parts.push(`<div class="recent-item"><span class="recent-item-title">Distinct guest reviewers</span><span class="recent-item-meta">${guests.size}</span></div>`);
    if (topIps.length === 0) {
        parts.push('<div class="recent-item"><span class="recent-item-title">No IP hash data</span><span class="recent-item-meta">—</span></div>');
    } else {
        topIps.forEach(([hash, count]) => {
            parts.push(`
                <div class="recent-item">
                    <span class="recent-item-title mono" title="${escapeAttr(hash)}">${escapeHTML(hash.length > 12 ? hash.slice(0, 12) + '…' : hash)}</span>
                    <span class="recent-item-meta">${count} review${count === 1 ? '' : 's'}</span>
                </div>`);
        });
    }
    parts.push('<div class="recent-item rev-abuse-note"><span class="recent-item-meta">Rate-limit counters live in <code>review_rate_limits</code> (server-only) and are not readable here. Only pre-hashed IP prefixes are shown — raw IPs are never stored or displayed.</span></div>');
    abuseEl.innerHTML = parts.join('');
}

// ================================================================
// USER MENU + SETTINGS
// ================================================================
function getPref(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : v; } catch (e) { return fallback; }
}

function setPref(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* storage unavailable */ }
}

function applyDensity() {
    if (!document.body) return;
    document.body.classList.toggle('density-compact', getPref('gr_admin_compact', '0') === '1');
}
applyDensity();

async function signOutAdmin() {
    try {
        const authMod = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
        await authMod.signOut(window.firebaseAuth);
    } catch (e) {
        console.warn('Sign out failed', e);
    }
    window.location.reload();
}

function setupUserMenu() {
    const btn = document.getElementById('admin-user-btn');
    const menu = document.getElementById('user-menu');
    if (!btn || !menu) return;

    const close = (refocus) => {
        menu.hidden = true;
        btn.setAttribute('aria-expanded', 'false');
        if (refocus) btn.focus();
    };
    const open = () => {
        menu.hidden = false;
        btn.setAttribute('aria-expanded', 'true');
        const first = menu.querySelector('.user-menu-item');
        if (first) first.focus();
    };

    btn.addEventListener('click', () => (menu.hidden ? open() : close(false)));
    document.addEventListener('click', (e) => {
        if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) close(false);
    });
    document.addEventListener('keydown', (e) => {
        if (menu.hidden) return;
        if (e.key === 'Escape') { close(true); return; }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const items = Array.from(menu.querySelectorAll('.user-menu-item'));
            const i = items.indexOf(document.activeElement);
            const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
            items[next].focus();
        }
    });

    menu.querySelectorAll('[data-open-settings]').forEach(item => {
        item.addEventListener('click', () => {
            close(false);
            openSettings(item.dataset.openSettings);
        });
    });
    document.getElementById('user-menu-signout').addEventListener('click', signOutAdmin);
}

function openSettings(tab) {
    showSection('settings');
    switchSettingsTab(tab || 'account');
}

function switchSettingsTab(tab) {
    document.querySelectorAll('#settings-nav .settings-tab').forEach(b => {
        b.classList.toggle('active', b.dataset.settingsTab === tab);
    });
    document.querySelectorAll('.settings-panel').forEach(p => {
        p.classList.toggle('active', p.dataset.settingsPanel === tab);
    });
    if (tab === 'security') loadPasskeys();
}

function fillAccountFacts() {
    const user = window.firebaseAuth && window.firebaseAuth.currentUser;
    const name = (user && user.displayName) || document.getElementById('admin-name').textContent || 'Admin';
    const email = (currentUser && currentUser.email) || (user && user.email) || '';
    document.getElementById('set-name').textContent = name;
    document.getElementById('set-email').textContent = email || 'Not available for passkey sign-ins';
    document.getElementById('set-uid').textContent = (currentUser && currentUser.uid) || '–';
    const menuEmail = document.getElementById('user-menu-email');
    if (menuEmail) menuEmail.textContent = email;
}

function loadSettings() {
    fillAccountFacts();
    const active = document.querySelector('#settings-nav .settings-tab.active');
    if (active && active.dataset.settingsTab === 'security') loadPasskeys();
    else if (passkeysSupported()) refreshPasskeyCount();
    document.getElementById('pref-compact').checked = getPref('gr_admin_compact', '0') === '1';
    document.getElementById('pref-start').value = getPref('gr_admin_start', 'dashboard');
}

function setupSettings() {
    document.querySelectorAll('#settings-nav .settings-tab').forEach(b => {
        b.addEventListener('click', () => switchSettingsTab(b.dataset.settingsTab));
    });

    document.getElementById('set-signout').addEventListener('click', signOutAdmin);
    document.getElementById('set-copy-uid').addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText((currentUser && currentUser.uid) || '');
            showToast('UID copied', 'info');
        } catch (e) {
            showToast('Could not copy the UID', 'error');
        }
    });

    document.getElementById('pref-compact').addEventListener('change', (e) => {
        setPref('gr_admin_compact', e.target.checked ? '1' : '0');
        applyDensity();
    });
    document.getElementById('pref-start').addEventListener('change', (e) => {
        setPref('gr_admin_start', e.target.value);
        showToast('Saved', 'info');
    });

    document.getElementById('passkey-add-btn').addEventListener('click', addPasskey);
    document.getElementById('passkey-name').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); addPasskey(); }
    });
    document.getElementById('passkey-list').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove-passkey]');
        if (btn) removePasskey(btn.dataset.removePasskey, btn.dataset.name || 'this passkey');
    });
}

// ================================================================
// PASSKEYS (WebAuthn). The server lives in netlify/functions/passkey.mts
// ================================================================
function passkeysSupported() {
    return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create && window.isSecureContext);
}

function b64uToBuf(str) {
    const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
}

function bufToB64u(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function creationOptionsFromJSON(o) {
    return {
        ...o,
        challenge: b64uToBuf(o.challenge),
        user: { ...o.user, id: b64uToBuf(o.user.id) },
        excludeCredentials: (o.excludeCredentials || []).map(c => ({ ...c, id: b64uToBuf(c.id) }))
    };
}

function requestOptionsFromJSON(o) {
    return {
        ...o,
        challenge: b64uToBuf(o.challenge),
        allowCredentials: (o.allowCredentials || []).map(c => ({ ...c, id: b64uToBuf(c.id) }))
    };
}

function attestationToJSON(cred) {
    return {
        id: cred.id,
        rawId: bufToB64u(cred.rawId),
        type: cred.type,
        authenticatorAttachment: cred.authenticatorAttachment || undefined,
        clientExtensionResults: cred.getClientExtensionResults(),
        response: {
            clientDataJSON: bufToB64u(cred.response.clientDataJSON),
            attestationObject: bufToB64u(cred.response.attestationObject),
            transports: typeof cred.response.getTransports === 'function' ? cred.response.getTransports() : []
        }
    };
}

function assertionToJSON(cred) {
    return {
        id: cred.id,
        rawId: bufToB64u(cred.rawId),
        type: cred.type,
        authenticatorAttachment: cred.authenticatorAttachment || undefined,
        clientExtensionResults: cred.getClientExtensionResults(),
        response: {
            clientDataJSON: bufToB64u(cred.response.clientDataJSON),
            authenticatorData: bufToB64u(cred.response.authenticatorData),
            signature: bufToB64u(cred.response.signature),
            userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : undefined
        }
    };
}

async function passkeyApi(path, body, auth) {
    const headers = { 'Content-Type': 'application/json' };
    if (auth) {
        const user = window.firebaseAuth && window.firebaseAuth.currentUser;
        if (!user) throw new Error('Sign in again to continue.');
        headers.Authorization = 'Bearer ' + await user.getIdToken();
    }
    let res;
    try {
        res = await fetch('/api/passkey/' + path, { method: 'POST', headers, body: JSON.stringify(body || {}) });
    } catch (e) {
        throw new Error('Could not reach the server. Check your connection and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ').');
    return data;
}

function passkeyErrorMessage(err, fallback) {
    if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) return 'The passkey prompt was cancelled or timed out.';
    if (err && err.name === 'InvalidStateError') return 'This device already has a passkey for your account.';
    return (err && err.message) || fallback;
}

async function loginWithPasskey() {
    const btn = document.getElementById('login-passkey-btn');
    const label = document.getElementById('login-passkey-label');
    const errorEl = document.getElementById('login-passkey-error');
    errorEl.style.display = 'none';
    btn.disabled = true;
    label.textContent = 'Waiting for your passkey…';
    try {
        await waitForFirebase();
        const { options, challengeId } = await passkeyApi('login/options', {});
        const cred = await navigator.credentials.get({ publicKey: requestOptionsFromJSON(options) });
        if (!cred) throw new Error('No passkey was selected.');
        const { token, email } = await passkeyApi('login/verify', { challengeId, response: assertionToJSON(cred) });

        const authMod = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js');
        await authMod.signInWithCustomToken(window.firebaseAuth, token);

        const activeUser = window.firebaseAuth.currentUser;
        if (!activeUser || !DEV_UIDS.has(activeUser.uid)) {
            try { await authMod.signOut(window.firebaseAuth); } catch (e) {}
            throw new Error('Signed in but not authorized as admin.');
        }
        // Keep the address the passkey belongs to on this device, so the console and the
        // Change Records allowlist always show the same account.
        if (email) rememberEmail(activeUser.uid, email);
        completeLogin(activeUser, email || '');
    } catch (err) {
        console.error('Passkey sign-in failed', err);
        errorEl.textContent = passkeyErrorMessage(err, 'Passkey sign-in failed.');
        errorEl.style.display = 'block';
    } finally {
        btn.disabled = false;
        label.textContent = 'Sign in with a passkey';
    }
}

let cachedPasskeys = [];

function renderPasskeys() {
    const list = document.getElementById('passkey-list');
    if (!cachedPasskeys.length) {
        list.innerHTML = '<div class="empty-inline">No passkeys yet. Add one to sign in without your UID and password.</div>';
    } else {
        list.innerHTML = cachedPasskeys.map(p => {
            const used = p.lastUsedAt ? 'Last used ' + formatDate(p.lastUsedAt) : 'Never used';
            const kind = p.backedUp ? 'Synced' : (p.deviceType === 'multiDevice' ? 'Multi-device' : 'This device only');
            return `
                <div class="passkey-row">
                    <div class="passkey-icon" aria-hidden="true">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="9" r="4"/><path d="M11 12l9 9M17 18l2-2M14 15l2-2"/></svg>
                    </div>
                    <div class="passkey-body">
                        <div class="passkey-title">${escapeHTML(p.name)} <span class="pill pill-muted">${escapeHTML(kind)}</span></div>
                        <div class="passkey-meta">${p.email ? escapeHTML(p.email) + ' \u00b7 ' : ''}Added ${escapeHTML(formatDate(p.createdAt))} · ${escapeHTML(used)}</div>
                    </div>
                    <button type="button" class="btn-danger btn-sm" data-remove-passkey="${escapeAttr(p.id)}" data-name="${escapeAttr(p.name)}">Remove</button>
                </div>`;
        }).join('');
    }
    document.getElementById('set-passkey-count').textContent =
        cachedPasskeys.length ? cachedPasskeys.length + ' registered' : 'None yet';
}

async function refreshPasskeyCount() {
    try {
        const { passkeys } = await passkeyApi('list', {}, true);
        cachedPasskeys = passkeys || [];
        document.getElementById('set-passkey-count').textContent =
            cachedPasskeys.length ? cachedPasskeys.length + ' registered' : 'None yet';
    } catch (e) {
        document.getElementById('set-passkey-count').textContent = 'Unavailable';
    }
}

async function loadPasskeys() {
    const list = document.getElementById('passkey-list');
    const add = document.getElementById('passkey-add');
    const unsupported = document.getElementById('passkey-unsupported');
    const supported = passkeysSupported();
    unsupported.hidden = supported;
    add.hidden = !supported;
    list.innerHTML = '<div class="loading-placeholder">Loading…</div>';
    try {
        const { passkeys } = await passkeyApi('list', {}, true);
        cachedPasskeys = passkeys || [];
        renderPasskeys();
    } catch (err) {
        list.innerHTML = `<div class="empty-state"><h3>Could not load passkeys</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

async function addPasskey() {
    const btn = document.getElementById('passkey-add-btn');
    const nameEl = document.getElementById('passkey-name');
    btn.disabled = true;
    btn.textContent = 'Waiting for your device…';
    try {
        const { options, challengeId } = await passkeyApi('register/options', {}, true);
        const cred = await navigator.credentials.create({ publicKey: creationOptionsFromJSON(options) });
        if (!cred) throw new Error('No passkey was created.');
        await passkeyApi('register/verify', {
            challengeId,
            name: nameEl.value.trim(),
            response: attestationToJSON(cred)
        }, true);
        nameEl.value = '';
        showToast('Passkey added. You can now sign in with it.');
        await loadPasskeys();
    } catch (err) {
        console.error('Add passkey failed', err);
        showToast(passkeyErrorMessage(err, 'Could not add the passkey.'), 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = 'Add a passkey';
    }
}

async function removePasskey(id, name) {
    if (!confirm('Remove "' + name + '"? You will no longer be able to sign in with it.')) return;
    try {
        await passkeyApi('remove', { id }, true);
        showToast('Passkey removed');
        await loadPasskeys();
    } catch (err) {
        showToast(err.message || 'Could not remove the passkey.', 'error');
    }
}

function setupLoginPasskey() {
    const block = document.getElementById('login-passkey-block');
    const btn = document.getElementById('login-passkey-btn');
    if (!block || !btn || !passkeysSupported()) return;
    block.hidden = false;
    btn.addEventListener('click', loginWithPasskey);
}

// Only attach the submit listener if the form does NOT already have
// an inline onsubmit handler (handleLoginInline in index.html).
// Having both causes handleLogin to fire with an empty DEV_UIDS set
// before init() finishes loading UIDs.
const loginForm = document.getElementById('login-form');
if (loginForm && !loginForm.hasAttribute('onsubmit')) {
    loginForm.addEventListener('submit', handleLogin);
}

// ================================================================
// AUDIT LOG: shared helpers
// Each admin write also records an entry on the server. The server takes the
// actor from the verified Firebase ID token, so an entry cannot name another admin.
// ================================================================
const AUDIT_VALUE_MAX = 500;
const AUDIT_PAGE_SIZE = 50;

// Turns a value into something short and safe to store as "before" / "after".
function auditValue(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean' || typeof v === 'number') return v;
    const text = typeof v === 'string' ? v : JSON.stringify(v);
    return String(text).slice(0, AUDIT_VALUE_MAX);
}

// Field-by-field comparison used for "what changed". Compares every key present on either side.
function auditDiff(before, after) {
    const b = before || {};
    const a = after || {};
    const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
    const changes = [];
    for (const key of keys) {
        const from = b[key] === undefined ? null : b[key];
        const to = a[key] === undefined ? null : a[key];
        if (JSON.stringify(from) === JSON.stringify(to)) continue;
        changes.push({ field: key, from: auditValue(from), to: auditValue(to) });
        if (changes.length === 50) break;
    }
    return changes;
}

async function auditRequest(path, body) {
    const user = window.firebaseAuth && window.firebaseAuth.currentUser;
    if (!user) throw new Error('Sign in again to continue.');
    const res = await fetch('/api/admin/audit/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await user.getIdToken() },
        body: JSON.stringify(body || {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ').');
    return data;
}

// Records one admin action. Called after the Firestore write has succeeded, so a failure here
// never undoes the change; it is reported as a warning instead.
async function recordAudit(entry) {
    try {
        await auditRequest('write', {
            action: entry.action,
            targetType: entry.targetType,
            targetId: String(entry.targetId ?? ''),
            targetLabel: entry.targetLabel || '',
            summary: entry.summary || '',
            reason: entry.reason || '',
            changes: Array.isArray(entry.changes) ? entry.changes.slice(0, 50) : []
        });
        return true;
    } catch (err) {
        console.error('Audit log write failed:', err);
        // The success toast for the change is shown right after this, so the warning follows it.
        setTimeout(() => showToast('Saved, but the audit log entry failed: ' + err.message, 'error'), 400);
        return false;
    }
}

function gameLabel(id) {
    return gameTitles.get(id) || id;
}

// ================================================================
// LIVE GAME CATALOG
// Edits published game documents directly. Delisting, unpublishing and relisting
// need a reason. Every change is written to the audit log.
// ================================================================
const CATALOG_AGE_RATINGS = [
    { value: 'E', label: 'E · Everyone' },
    { value: 'E10+', label: 'E10+ · Everyone 10+' },
    { value: 'T', label: 'T · Teen' },
    { value: 'M', label: 'M · Mature 17+' },
    { value: 'AO', label: 'AO · Adults only' },
    { value: 'unrated', label: 'Unrated' }
];
const CATALOG_STATUS_LABELS = { published: 'Live', delisted: 'Delisted', draft: 'Unpublished' };
const CATALOG_TAG_MAX = 10;
const CATALOG_REASON_MIN = 10;
const CATALOG_ACTIONS = {
    delist: {
        title: 'Delist game',
        body: 'Delisted games are hidden from the live catalog and kept on record. You can relist them later.',
        button: 'Delist game', cls: 'btn-danger', action: 'game.delist'
    },
    unpublish: {
        title: 'Unpublish game',
        body: 'The game is hidden from the live catalog and moved back to the submissions queue as a draft.',
        button: 'Unpublish', cls: 'btn-warn', action: 'game.unpublish'
    },
    relist: {
        title: 'Relist game',
        body: 'The game returns to the live catalog.',
        button: 'Relist game', cls: 'btn-success', action: 'game.relist'
    }
};
const catalogState = { filter: 'published', games: [], editing: null, action: null };

function catalogRatingValue(v) {
    return CATALOG_AGE_RATINGS.some(r => r.value === v) ? v : 'unrated';
}

function parseCatalogTags(raw) {
    const tags = [...new Set(String(raw || '').split(',').map(t => t.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))];
    if (tags.length > CATALOG_TAG_MAX) return { error: `Use at most ${CATALOG_TAG_MAX} tags.` };
    for (const tag of tags) {
        if (!/^[a-z0-9][a-z0-9 +-]{1,23}$/.test(tag)) {
            return { error: `The tag "${tag}" must be 2–24 characters: letters, numbers, spaces, + or -.` };
        }
    }
    return { tags };
}

// Thumbnails and banners are links: an https address or a path on this site.
function cleanCatalogImageUrl(raw, label) {
    const v = String(raw || '').trim();
    if (!v) return { value: null };
    if (v.length > 2048) return { error: `${label} link is too long.` };
    if (v.startsWith('/') && !v.startsWith('//')) return { value: v };
    try {
        if (new URL(v).protocol === 'https:') return { value: v };
    } catch (e) { /* fall through to the error below */ }
    return { error: `${label} must be an https:// link or a path starting with /.` };
}

function updateCatalogPreview(inputId, imgId) {
    const input = document.getElementById(inputId);
    const img = document.getElementById(imgId);
    const url = input.value.trim();
    if (!url) {
        img.removeAttribute('src');
        img.hidden = true;
        return;
    }
    img.onerror = () => { img.hidden = true; };
    img.hidden = false;
    img.src = url;
}

// Field names that may hold a game's thumbnail URL, in priority order.
const THUMBNAIL_FIELDS = ['coverImageUrl', 'thumbnailUrl', 'thumbnail', 'thumbnailURL', 'imageUrl', 'image', 'coverUrl', 'logoUrl', 'logo'];

function usableImageUrl(v) {
    if (typeof v !== 'string') return null;
    const s = v.trim();
    if (!s) return null;
    if (s.startsWith('/') && !s.startsWith('//')) return s;
    try { return new URL(s).protocol === 'https:' ? s : null; } catch (e) { return null; }
}

function gameThumbnailUrl(g) {
    for (const f of THUMBNAIL_FIELDS) {
        const url = usableImageUrl(g[f]);
        if (url) return url;
    }
    return null;
}

function catalogMatches(g) {
    const search = document.getElementById('catalog-search').value.toLowerCase().trim();
    const tag = document.getElementById('catalog-tag').value.toLowerCase().trim();
    const age = document.getElementById('catalog-age').value;
    const featured = document.getElementById('catalog-featured').value;
    if (search && !`${g.title || ''} ${g.description || ''} ${g.ownerUsername || ''} ${g.id}`.toLowerCase().includes(search)) return false;
    if (tag && !(Array.isArray(g.tags) ? g.tags : []).some(t => String(t).includes(tag))) return false;
    if (age !== 'all' && catalogRatingValue(g.ageRating) !== age) return false;
    if (featured === 'featured' && g.featured !== true) return false;
    if (featured === 'not' && g.featured === true) return false;
    return true;
}

async function loadCatalog() {
    const container = document.getElementById('catalog-list');
    container.innerHTML = '<div class="loading-placeholder">Loading...</div>';
    try {
        const q = catalogState.filter === 'all'
            ? window.firestoreQuery(col('game_submissions'), window.firestoreWhere('status', 'in', ['published', 'delisted']))
            : window.firestoreQuery(col('game_submissions'), window.firestoreWhere('status', '==', catalogState.filter));
        const snap = await window.firestoreGetDocs(q);
        catalogState.games = [];
        snap.forEach(d => catalogState.games.push({ id: d.id, ...d.data() }));
        catalogState.games.forEach(g => gameTitles.set(g.id, g.title || g.id));
        renderCatalog();
    } catch (err) {
        container.innerHTML = `<div class="empty-state"><h3>Error</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

function renderCatalog() {
    const container = document.getElementById('catalog-list');
    const countEl = document.getElementById('catalog-count');
    const items = catalogState.games
        .filter(catalogMatches)
        .sort((a, b) => Number(b.featured === true) - Number(a.featured === true) || (a.title || '').localeCompare(b.title || ''));
    countEl.textContent = `${items.length} of ${catalogState.games.length} games`;
    if (!items.length) {
        container.innerHTML = '<div class="empty-state"><h3>No games match</h3><p>Try changing your filters</p></div>';
        return;
    }
    container.innerHTML = items.map(catalogCardHTML).join('');
}

function catalogCardHTML(g) {
    const status = g.status || 'draft';
    const thumbUrl = gameThumbnailUrl(g);
    const thumb = thumbUrl
        ? `<img src="${escapeAttr(thumbUrl)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.innerHTML='<span class=&quot;catalog-thumb-empty&quot;>Image unavailable</span>'">`
        : '<span class="catalog-thumb-empty">No thumbnail</span>';
    const tags = (Array.isArray(g.tags) ? g.tags : []).map(t => `<span class="catalog-tag">${escapeHTML(t)}</span>`).join('');
    const lastChange = g.catalogUpdatedAt || g.updatedAt;
    const delistNote = status === 'delisted' && g.delistReason
        ? ` · Delisted: ${escapeHTML(truncate(g.delistReason, 90))}` : '';
    const actions = status === 'delisted'
        ? `<button class="btn-secondary btn-sm" data-cat-action="edit">Edit</button>
           <button class="btn-success btn-sm" data-cat-action="relist">Relist</button>`
        : `<button class="btn-secondary btn-sm" data-cat-action="edit">Edit</button>
           <button class="btn-ghost btn-sm" data-cat-action="feature">${g.featured === true ? 'Unfeature' : 'Feature'}</button>
           <button class="btn-warn btn-sm" data-cat-action="unpublish">Unpublish</button>
           <button class="btn-danger btn-sm" data-cat-action="delist">Delist</button>`;

    return `
    <div class="item-card catalog-card" data-id="${escapeAttr(g.id)}">
        <div class="catalog-thumb">${thumb}</div>
        <div class="catalog-main">
            <div class="item-card-header">
                <span class="item-card-title">${escapeHTML(g.title || 'Untitled')}</span>
                <span class="status-badge status-${escapeAttr(status)}">${escapeHTML(CATALOG_STATUS_LABELS[status] || status)}</span>
            </div>
            <div class="catalog-badges">
                <span class="catalog-age">${escapeHTML(catalogRatingValue(g.ageRating))}</span>
                ${g.featured === true ? '<span class="catalog-featured">★ Featured</span>' : ''}
            </div>
            <div class="catalog-tags">${tags || '<span class="subtle-text">No tags</span>'}</div>
            <div class="item-card-meta">Last catalog change: ${lastChange ? formatDate(lastChange) : 'never'}${delistNote}</div>
        </div>
        <div class="item-card-actions">${actions}</div>
    </div>`;
}

function onCatalogListClick(e) {
    const btn = e.target.closest('[data-cat-action]');
    if (!btn) return;
    const card = btn.closest('.catalog-card');
    const game = catalogState.games.find(x => x.id === (card && card.dataset.id));
    if (!game) return showToast('Game not found. Refresh and try again.', 'error');
    switch (btn.dataset.catAction) {
        case 'edit': return openCatalogEditor(game.id);
        case 'feature': return toggleCatalogFeatured(game);
        case 'unpublish':
        case 'delist':
        case 'relist': return openCatalogAction(btn.dataset.catAction, game);
    }
}

async function openCatalogEditor(id) {
    try {
        const snap = await window.firestoreGetDoc(docRef('game_submissions', id));
        if (!snap.exists()) return showToast('Game not found', 'error');
        const g = snap.data();
        const original = {
            title: g.title || '',
            description: g.description || '',
            tags: Array.isArray(g.tags) ? g.tags.map(String) : [],
            ageRating: catalogRatingValue(g.ageRating),
            featured: g.featured === true,
            thumbnailUrl: gameThumbnailUrl(g),
            bannerUrl: usableImageUrl(g.bannerUrl)
        };
        catalogState.editing = { id, original };

        document.getElementById('catalog-edit-title').textContent = `Edit · ${original.title || id}`;
        document.getElementById('cat-title').value = original.title;
        document.getElementById('cat-description').value = original.description;
        document.getElementById('cat-tags').value = original.tags.join(', ');
        document.getElementById('cat-age').value = original.ageRating;
        document.getElementById('cat-featured').checked = original.featured;
        document.getElementById('cat-thumb-url').value = original.thumbnailUrl || '';
        document.getElementById('cat-banner-url').value = original.bannerUrl || '';
        document.getElementById('cat-note').value = '';
        document.getElementById('cat-edit-error').textContent = '';
        updateCatalogPreview('cat-thumb-url', 'cat-thumb-preview');
        updateCatalogPreview('cat-banner-url', 'cat-banner-preview');
        document.getElementById('catalog-edit-modal').style.display = 'flex';
    } catch (err) {
        showToast('Failed to load game: ' + err.message, 'error');
    }
}

function closeCatalogEditor() {
    catalogState.editing = null;
    document.getElementById('catalog-edit-modal').style.display = 'none';
}

async function saveCatalogEdit() {
    const ed = catalogState.editing;
    if (!ed) return;
    const errorEl = document.getElementById('cat-edit-error');
    const fail = (msg) => { errorEl.textContent = msg; };

    const title = document.getElementById('cat-title').value.trim();
    const description = document.getElementById('cat-description').value.trim();
    const tagResult = parseCatalogTags(document.getElementById('cat-tags').value);
    const thumb = cleanCatalogImageUrl(document.getElementById('cat-thumb-url').value, 'Thumbnail');
    const banner = cleanCatalogImageUrl(document.getElementById('cat-banner-url').value, 'Banner');
    const note = document.getElementById('cat-note').value.trim();

    if (!title) return fail('Title is required.');
    if (title.length > 80) return fail('Title must be 80 characters or fewer.');
    if (description.length > 1000) return fail('Description must be 1000 characters or fewer.');
    if (tagResult.error) return fail(tagResult.error);
    if (thumb.error) return fail(thumb.error);
    if (banner.error) return fail(banner.error);
    if (note.length > 500) return fail('The change note must be 500 characters or fewer.');

    const next = {
        title,
        description,
        tags: tagResult.tags,
        ageRating: document.getElementById('cat-age').value,
        featured: document.getElementById('cat-featured').checked,
        thumbnailUrl: thumb.value,
        bannerUrl: banner.value
    };

    // Only the fields that really changed are written and logged.
    const o = ed.original;
    const changes = [];
    for (const field of ['title', 'description', 'tags', 'ageRating', 'featured', 'thumbnailUrl', 'bannerUrl']) {
        const from = field === 'tags' ? o.tags.join(', ') : (o[field] ?? null);
        const to = field === 'tags' ? next.tags.join(', ') : (next[field] ?? null);
        if (from === to) continue;
        changes.push({ field, from, to });
    }
    if (!changes.length) return showToast('No changes to save', 'info');

    const uid = currentUser ? currentUser.uid : null;
    const payload = {
        updatedAt: window.firestoreServerTimestamp(),
        catalogUpdatedAt: window.firestoreServerTimestamp(),
        catalogUpdatedBy: uid
    };
    for (const c of changes) payload[c.field] = next[c.field];
    if (changes.some(c => c.field === 'featured')) {
        payload.featuredAt = next.featured ? window.firestoreServerTimestamp() : null;
    }
    // Tags are stored as a list, not the comma-separated string used in the form.
    if (changes.some(c => c.field === 'tags')) payload.tags = next.tags;

    const saveBtn = document.getElementById('cat-edit-save');
    saveBtn.disabled = true;
    try {
        await window.firestoreUpdateDoc(docRef('game_submissions', ed.id), payload);
        gameTitles.set(ed.id, next.title);
        await recordAudit({
            action: 'game.update', targetType: 'game', targetId: ed.id, targetLabel: next.title,
            summary: `Edited ${changes.map(c => c.field).join(', ')}`,
            reason: note,
            changes
        });
        closeCatalogEditor();
        showToast('Game updated', 'success');
        loadCatalog();
    } catch (err) {
        fail('Save failed: ' + err.message);
    } finally {
        saveBtn.disabled = false;
    }
}

async function toggleCatalogFeatured(g) {
    const featured = g.featured !== true;
    const uid = currentUser ? currentUser.uid : null;
    try {
        const now = window.firestoreServerTimestamp();
        await window.firestoreUpdateDoc(docRef('game_submissions', g.id), {
            featured,
            featuredAt: featured ? now : null,
            updatedAt: now,
            catalogUpdatedAt: now,
            catalogUpdatedBy: uid
        });
        await recordAudit({
            action: featured ? 'game.feature' : 'game.unfeature', targetType: 'game', targetId: g.id,
            targetLabel: g.title || g.id,
            summary: featured ? 'Featured the game' : 'Removed the game from featured',
            changes: [{ field: 'featured', from: !featured, to: featured }]
        });
        showToast(featured ? 'Game featured' : 'Game unfeatured', 'success');
        loadCatalog();
    } catch (err) {
        showToast('Failed: ' + err.message, 'error');
    }
}

function openCatalogAction(kind, g) {
    const cfg = CATALOG_ACTIONS[kind];
    catalogState.action = { kind, id: g.id, title: g.title || g.id, status: g.status || 'draft' };
    document.getElementById('cat-action-title').textContent = cfg.title;
    document.getElementById('cat-action-desc').textContent = `${g.title || g.id}. ${cfg.body}`;
    const confirmBtn = document.getElementById('cat-action-confirm');
    confirmBtn.textContent = cfg.button;
    confirmBtn.className = cfg.cls;
    document.getElementById('cat-action-reason').value = '';
    document.getElementById('cat-action-error').textContent = '';
    document.getElementById('catalog-action-modal').style.display = 'flex';
    document.getElementById('cat-action-reason').focus();
}

function closeCatalogAction() {
    catalogState.action = null;
    document.getElementById('catalog-action-modal').style.display = 'none';
}

async function confirmCatalogAction() {
    const act = catalogState.action;
    if (!act) return;
    const errorEl = document.getElementById('cat-action-error');
    const reason = document.getElementById('cat-action-reason').value.trim();
    if (reason.length < CATALOG_REASON_MIN) {
        errorEl.textContent = `Enter a reason of at least ${CATALOG_REASON_MIN} characters. It is saved to the audit log.`;
        return;
    }
    if (reason.length > 500) {
        errorEl.textContent = 'The reason must be 500 characters or fewer.';
        return;
    }

    const uid = currentUser ? currentUser.uid : null;
    const now = window.firestoreServerTimestamp();
    let payload;
    let nextStatus;
    let summary;
    if (act.kind === 'delist') {
        nextStatus = 'delisted';
        summary = 'Delisted the game from the live catalog';
        payload = { status: 'delisted', delistedAt: now, delistedBy: uid, delistReason: reason };
    } else if (act.kind === 'unpublish') {
        nextStatus = 'draft';
        summary = 'Unpublished the game from the live catalog';
        payload = { status: 'draft', unpublishedAt: now, unpublishedBy: uid, unpublishReason: reason };
    } else {
        nextStatus = 'published';
        summary = 'Relisted the game in the live catalog';
        payload = {
            status: 'published', relistedAt: now, relistedBy: uid, relistReason: reason,
            delistedAt: null, delistedBy: null, delistReason: null
        };
    }

    const confirmBtn = document.getElementById('cat-action-confirm');
    confirmBtn.disabled = true;
    try {
        await window.firestoreUpdateDoc(docRef('game_submissions', act.id), {
            ...payload,
            updatedAt: now,
            catalogUpdatedAt: now,
            catalogUpdatedBy: uid
        });
        await recordAudit({
            action: CATALOG_ACTIONS[act.kind].action, targetType: 'game', targetId: act.id,
            targetLabel: act.title, summary, reason,
            changes: [{ field: 'status', from: act.status, to: nextStatus }]
        });
        closeCatalogAction();
        showToast({ delist: 'Game delisted', unpublish: 'Game unpublished', relist: 'Game relisted' }[act.kind], 'info');
        loadCatalog();
        loadDashboard();
    } catch (err) {
        errorEl.textContent = 'Failed: ' + err.message;
    } finally {
        confirmBtn.disabled = false;
    }
}

// ================================================================
// AUDIT LOG VIEWER (read-only)
// ================================================================
const auditState = { entries: [], before: null, hasMore: false, facetsLoaded: false };

function auditLabel(action) {
    const [area = '', verb = ''] = String(action || '').split('.');
    const human = (s) => s.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase());
    return `${human(area)} · ${verb.replace(/_/g, ' ')}`;
}

function formatAuditTime(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString('en-US', {
        month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
}

function auditCell(v) {
    if (v === undefined) return '<span class="db-null">not recorded</span>';
    if (v === null) return '<span class="db-null">empty</span>';
    if (typeof v === 'boolean') return `<span class="${v ? 'db-true' : 'db-false'}">${v}</span>`;
    return `<span class="audit-value">${escapeHTML(String(v))}</span>`;
}

function auditFilterBody(before) {
    const body = { limit: AUDIT_PAGE_SIZE };
    const search = document.getElementById('audit-search').value.trim();
    const action = document.getElementById('audit-action').value;
    const actor = document.getElementById('audit-actor').value;
    const target = document.getElementById('audit-target').value;
    const from = document.getElementById('audit-from').value;
    const to = document.getElementById('audit-to').value;
    if (search) body.search = search;
    if (action) body.action = action;
    if (actor) body.actor = actor;
    if (target) body.targetType = target;
    if (from) body.from = new Date(from + 'T00:00:00').toISOString();
    if (to) {
        // The "to" date is inclusive, so the range ends at the start of the following day.
        const end = new Date(to + 'T00:00:00');
        end.setDate(end.getDate() + 1);
        body.to = end.toISOString();
    }
    if (before) body.before = before;
    return body;
}

async function loadAuditFacets() {
    const data = await auditRequest('facets', {});
    const fill = (id, options, emptyLabel) => {
        const sel = document.getElementById(id);
        const keep = sel.value;
        sel.innerHTML = `<option value="">${emptyLabel}</option>` +
            options.map(o => `<option value="${escapeAttr(o.value)}">${escapeHTML(o.label)}</option>`).join('');
        sel.value = keep;
    };
    fill('audit-action', data.actions.map(a => ({ value: a, label: auditLabel(a) })), 'All actions');
    fill('audit-actor', data.actors.map(a => ({ value: a.uid, label: a.email || a.uid })), 'All admins');
    fill('audit-target', data.targetTypes.map(t => ({ value: t, label: t.replace(/_/g, ' ') })), 'All targets');
    auditState.facetsLoaded = true;
}

async function loadAudit(reset) {
    const list = document.getElementById('audit-list');
    const moreBtn = document.getElementById('audit-more');
    if (reset) {
        auditState.entries = [];
        auditState.before = null;
        auditState.facetsLoaded = false;
        list.innerHTML = '<div class="loading-placeholder">Loading...</div>';
    }
    moreBtn.hidden = true;
    try {
        if (!auditState.facetsLoaded) await loadAuditFacets();
        const data = await auditRequest('query', auditFilterBody(auditState.before));
        auditState.entries.push(...data.entries);
        auditState.hasMore = data.hasMore;
        if (data.entries.length) auditState.before = data.entries[data.entries.length - 1].id;
        renderAudit();
    } catch (err) {
        list.innerHTML = `<div class="empty-state"><h3>Could not load the audit log</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

function renderAudit() {
    const list = document.getElementById('audit-list');
    const moreBtn = document.getElementById('audit-more');
    const count = document.getElementById('audit-count');
    const n = auditState.entries.length;
    count.textContent = n ? `${n}${auditState.hasMore ? '+' : ''} entries` : '';
    if (!n) {
        list.innerHTML = '<div class="empty-state"><h3>No matching entries</h3><p>Admin actions appear here as they happen.</p></div>';
        moreBtn.hidden = true;
        return;
    }
    list.innerHTML = auditState.entries.map(auditEntryHTML).join('');
    moreBtn.hidden = !auditState.hasMore;
}

function auditEntryHTML(e) {
    const changes = Array.isArray(e.changes) ? e.changes : [];
    const changeRows = changes.length
        ? `<table class="db-table audit-changes">
             <thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead>
             <tbody>${changes.map(c => `
               <tr><td class="mono-cell">${escapeHTML(c.field)}</td><td>${auditCell(c.from)}</td><td>${auditCell(c.to)}</td></tr>`).join('')}
             </tbody>
           </table>`
        : '<p class="subtle-text">No field-level changes were recorded for this action.</p>';
    return `
    <details class="audit-entry">
        <summary class="audit-row">
            <span class="audit-time">${escapeHTML(formatAuditTime(e.createdAt))}</span>
            <span class="audit-who">${escapeHTML(e.actorEmail || e.actorUid)}</span>
            <span class="audit-action-label">${escapeHTML(auditLabel(e.action))}</span>
            <span class="audit-target"><strong>${escapeHTML(e.targetLabel || e.targetId)}</strong><small>${escapeHTML(e.targetType.replace(/_/g, ' '))}</small></span>
            <span class="audit-summary">${escapeHTML(e.summary || '')}</span>
            <span class="audit-count-pill">${changes.length ? changes.length + ' change' + (changes.length === 1 ? '' : 's') : ''}</span>
        </summary>
        <div class="audit-detail">
            ${e.reason ? `<div class="audit-reason"><span>Reason</span><p>${escapeHTML(e.reason)}</p></div>` : ''}
            ${changeRows}
            <dl class="audit-meta">
                <dt>Entry</dt><dd>#${e.id}</dd>
                <dt>Target ID</dt><dd class="mono-cell">${escapeHTML(e.targetId)}</dd>
                <dt>Admin UID</dt><dd class="mono-cell">${escapeHTML(e.actorUid)}</dd>
                <dt>Recorded</dt><dd>${escapeHTML(new Date(e.createdAt).toISOString())}</dd>
            </dl>
        </div>
    </details>`;
}

function clearAuditFilters() {
    ['audit-search', 'audit-from', 'audit-to'].forEach(id => { document.getElementById(id).value = ''; });
    ['audit-action', 'audit-actor', 'audit-target'].forEach(id => { document.getElementById(id).value = ''; });
    loadAudit(true);
}

// ================================================================
// WIRING for the Catalog Manager and Audit Log
// ================================================================
function bindModal(overlayId, closeIds, closeFn) {
    const overlay = document.getElementById(overlayId);
    closeIds.forEach(id => document.getElementById(id).addEventListener('click', closeFn));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeFn(); });
}

// ================================================================
// DEPLOYS
// Starts a production build through the server-side trigger. The build hook URL never reaches
// the browser; this only calls our own endpoint with the admin's Firebase ID token.
// ================================================================
function setupDeploys() {
    const btn = document.getElementById('deploy-trigger-btn');
    if (btn) btn.addEventListener('click', triggerProductionDeploy);
}

async function triggerProductionDeploy() {
    const btn = document.getElementById('deploy-trigger-btn');
    const status = document.getElementById('deploy-trigger-status');
    if (!confirm('Start a new production deploy of the live site? It rebuilds from the latest commit on the production branch.')) return;

    btn.disabled = true;
    status.textContent = 'Starting deploy…';
    try {
        const user = window.firebaseAuth && window.firebaseAuth.currentUser;
        if (!user) throw new Error('Sign in again to continue.');
        const res = await fetch('/api/admin/deploy/trigger', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + await user.getIdToken() }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ').');
        status.textContent = data.message || 'Production deploy started.';
        showToast('Production deploy started.', 'success');
        recordAudit({
            action: 'deploy.trigger',
            targetType: 'site',
            targetId: 'production',
            targetLabel: 'Production deploy',
            summary: 'Started a production deploy from the admin console'
        });
    } catch (err) {
        status.textContent = err.message;
        showToast('Deploy failed: ' + err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

function setupCatalogAndAudit() {
    const on = (id, evt, fn) => document.getElementById(id).addEventListener(evt, fn);

    catalogState.filter = document.getElementById('catalog-filter').value;
    on('catalog-filter', 'change', () => {
        catalogState.filter = document.getElementById('catalog-filter').value;
        loadCatalog();
    });
    on('catalog-search', 'input', debounce(() => renderCatalog(), 200));
    on('catalog-tag', 'input', debounce(() => renderCatalog(), 200));
    on('catalog-age', 'change', () => renderCatalog());
    on('catalog-featured', 'change', () => renderCatalog());
    on('catalog-list', 'click', onCatalogListClick);

    on('cat-thumb-url', 'input', () => updateCatalogPreview('cat-thumb-url', 'cat-thumb-preview'));
    on('cat-banner-url', 'input', () => updateCatalogPreview('cat-banner-url', 'cat-banner-preview'));
    on('cat-edit-save', 'click', saveCatalogEdit);
    on('cat-action-confirm', 'click', confirmCatalogAction);
    bindModal('catalog-edit-modal', ['cat-edit-close', 'cat-edit-cancel'], closeCatalogEditor);
    bindModal('catalog-action-modal', ['cat-action-close', 'cat-action-cancel'], closeCatalogAction);

    on('audit-search', 'input', debounce(() => loadAudit(true), 300));
    ['audit-action', 'audit-actor', 'audit-target', 'audit-from', 'audit-to'].forEach(id => on(id, 'change', () => loadAudit(true)));
    on('audit-clear', 'click', clearAuditFilters);
    on('audit-more', 'click', () => loadAudit(false));
}

init();

// ================================================================
// QUICK JUMP PALETTE (⌘K)
// The header used to be one long scrolling strip. The palette is the fast way
// into any section, no matter how the groups are arranged.
// ================================================================
const paletteState = { open: false, index: 0, items: [] };

function paletteEntries() {
    const entries = [];
    document.querySelectorAll('.nav-item[data-section]').forEach(item => {
        const group = item.closest('.nav-group');
        const groupLabel = group
            ? (group.querySelector('.nav-group-label') || {}).textContent
            : 'Overview';
        const icon = item.querySelector('svg');
        const textEl = item.querySelector('.nav-text');
        entries.push({
            section: item.dataset.section,
            name: (textEl ? textEl.textContent : item.dataset.section).trim(),
            group: (groupLabel || 'Overview').trim(),
            icon: icon ? icon.outerHTML : ''
        });
    });
    return entries;
}

function paletteOverlay() {
    return document.getElementById('command-palette');
}

function openPalette() {
    const overlay = paletteOverlay();
    if (!overlay) return;
    paletteState.open = true;
    paletteState.index = 0;
    overlay.style.display = 'flex';
    const input = document.getElementById('command-input');
    if (input) {
        input.value = '';
        renderPalette('');
        input.focus();
    }
}

function closePalette() {
    const overlay = paletteOverlay();
    if (!overlay) return;
    paletteState.open = false;
    overlay.style.display = 'none';
}

function renderPalette(query) {
    const list = document.getElementById('command-results');
    if (!list) return;
    const q = String(query || '').trim().toLowerCase();
    const all = paletteEntries();
    const items = q
        ? all.filter(e => (e.name + ' ' + e.group).toLowerCase().includes(q))
        : all;
    paletteState.items = items;
    paletteState.index = Math.min(paletteState.index, Math.max(items.length - 1, 0));

    if (!items.length) {
        list.innerHTML = '<li class="palette-empty">Nothing matches that.</li>';
        return;
    }
    list.innerHTML = items.map((e, i) => `
        <li class="palette-result${i === paletteState.index ? ' selected' : ''}" role="option" aria-selected="${i === paletteState.index}" data-index="${i}" data-section="${escapeAttr(e.section)}">
            ${e.icon}
            <span class="palette-result-name">${escapeHTML(e.name)}</span>
            <span class="palette-result-group">${escapeHTML(e.group)}</span>
        </li>`).join('');
}

function movePaletteSelection(step) {
    const total = paletteState.items.length;
    if (!total) return;
    paletteState.index = (paletteState.index + step + total) % total;
    renderPalette(document.getElementById('command-input').value);
    const selected = document.querySelector('.palette-result.selected');
    if (selected) selected.scrollIntoView({ block: 'nearest' });
}

function runPaletteSelection() {
    const chosen = paletteState.items[paletteState.index];
    if (!chosen) return;
    closePalette();
    const nav = document.querySelector(`.nav-item[data-section="${chosen.section}"]`);
    if (nav) nav.click();
}

function setupCommandPalette() {
    const btn = document.getElementById('command-btn');
    if (btn) btn.addEventListener('click', () => (paletteState.open ? closePalette() : openPalette()));

    const overlay = paletteOverlay();
    if (overlay) {
        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) closePalette();
        });
    }

    const input = document.getElementById('command-input');
    if (input) {
        input.addEventListener('input', () => {
            paletteState.index = 0;
            renderPalette(input.value);
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); movePaletteSelection(1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); movePaletteSelection(-1); }
            else if (e.key === 'Enter') { e.preventDefault(); runPaletteSelection(); }
            else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
        });
    }

    const results = document.getElementById('command-results');
    if (results) {
        results.addEventListener('click', (e) => {
            const item = e.target.closest('.palette-result');
            if (!item) return;
            paletteState.index = Number(item.dataset.index) || 0;
            runPaletteSelection();
        });
    }

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'k' && e.key !== 'K') return;
        if (!e.metaKey && !e.ctrlKey) return;
        e.preventDefault();
        paletteState.open ? closePalette() : openPalette();
    });

    // The hint shows ⌘K on Apple keyboards and Ctrl K everywhere else.
    const hint = document.getElementById('command-hint');
    if (hint) {
        const apple = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
        hint.textContent = apple ? '⌘K' : 'Ctrl K';
    }
}

// ================================================================
// CHANGE RECORDS
// The .html reports live in object storage; this list is the metadata index
// the server keeps in Postgres. Every read and write goes through the server,
// which checks the admin session and the allowlist before it serves anything.
// ================================================================
const recordsState = { records: [], tools: [], backend: '' };

async function recordsRequest(path, body) {
    const user = window.firebaseAuth && window.firebaseAuth.currentUser;
    if (!user) throw new Error('Sign in again to continue.');
    const res = await fetch('/api/admin/records/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await user.getIdToken() },
        body: JSON.stringify(body || {})
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed (' + res.status + ').');
    return data;
}

function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

function fillSelect(id, values, keepLabel) {
    const select = document.getElementById(id);
    if (!select) return;
    const current = select.value;
    const first = select.querySelector('option');
    select.innerHTML = '';
    if (first) select.appendChild(first);
    values.forEach(v => {
        const opt = document.createElement('option');
        opt.value = String(v);
        opt.textContent = String(v);
        select.appendChild(opt);
    });
    if (keepLabel && first) first.textContent = keepLabel;
    if (values.map(String).includes(current)) select.value = current;
}

async function loadRecords() {
    const list = document.getElementById('records-list');
    if (!list) return;
    const search = (document.getElementById('records-search') || {}).value || '';
    const year = (document.getElementById('records-year') || {}).value || '';
    const tool = (document.getElementById('records-tool') || {}).value || '';

    list.innerHTML = '<div class="loading-placeholder">Loading…</div>';
    try {
        const data = await recordsRequest('list', {
            search: search.trim(),
            year: year ? Number(year) : null,
            sourceTool: tool
        });
        recordsState.records = data.records || [];
        recordsState.tools = data.sourceTools || [];
        recordsState.backend = data.backend || '';

        const years = Array.from(new Set(recordsState.records.map(r => r.year).filter(Boolean))).sort((a, b) => b - a);
        fillSelect('records-year', years, 'All years');
        fillSelect('records-tool', recordsState.tools, 'All tools');

        renderRecords();
    } catch (err) {
        list.innerHTML = `<div class="empty-state"><h3>Could not load the change records</h3><p>${escapeHTML(err.message)}</p></div>`;
    }
}

function renderRecords() {
    const list = document.getElementById('records-list');
    const count = document.getElementById('records-count');
    const backend = document.getElementById('records-backend');
    if (!list) return;

    const n = recordsState.records.length;
    if (count) count.textContent = n ? `${n} record${n === 1 ? '' : 's'}` : '';
    if (backend) {
        backend.textContent = recordsState.backend === 'neon'
            ? 'Stored in Neon Object Storage'
            : 'Stored in Netlify Blobs \u00b7 Neon Object Storage is not configured yet';
    }

    if (!n) {
        list.innerHTML = '<div class="empty-state"><h3>No records yet</h3><p>Upload an .html report to start the ledger.</p></div>';
        return;
    }

    list.innerHTML = recordsState.records.map(r => `
        <article class="record-card">
            <div>
                <div class="record-card-title">${escapeHTML(r.title)}</div>
                <div class="record-card-meta">
                    <span><strong>${escapeHTML(r.uploadedByEmail || 'Unknown admin')}</strong></span>
                    <span title="${escapeAttr(r.uploadedByUid)}">UID ${escapeHTML(String(r.uploadedByUid || '').slice(0, 10))}…</span>
                    <span>${escapeHTML(formatAuditTime(r.createdAt))}</span>
                    ${r.sourceTool ? `<span>${escapeHTML(r.sourceTool)}</span>` : ''}
                    ${r.commitSha ? `<span title="${escapeAttr(r.commitSha)}">${escapeHTML(String(r.commitSha).slice(0, 10))}…</span>` : ''}
                    <span>${escapeHTML(formatBytes(r.sizeBytes))}</span>
                </div>
            </div>
            <div class="record-card-actions">
                <button type="button" class="btn-secondary btn-sm" data-record-open="${escapeAttr(r.id)}">Open</button>
            </div>
        </article>`).join('');
}

// ---------------------------------------------------------------- viewer
async function openRecord(id) {
    const modal = document.getElementById('records-view-modal');
    const frame = document.getElementById('records-view-frame');
    const meta = document.getElementById('records-view-meta');
    const title = document.getElementById('records-view-title');
    if (!modal || !frame) return;

    modal.style.display = 'flex';
    if (meta) meta.innerHTML = '<div><dt>Loading</dt><dd>…</dd></div>';
    if (title) title.textContent = 'Change record';

    try {
        const data = await recordsRequest('content', { id });
        const r = data.record;
        if (title) title.textContent = r.title || 'Change record';
        if (meta) {
            meta.innerHTML = [
                ['Uploaded by', escapeHTML(r.uploadedByEmail || 'Unknown admin'), false],
                ['Admin UID', escapeHTML(r.uploadedByUid || ''), true],
                ['Stored', escapeHTML(formatAuditTime(r.createdAt)), false],
                ['Source tool', escapeHTML(r.sourceTool || '—'), false],
                ['Commit', escapeHTML(r.commitSha || '—'), true],
                ['SHA-256', escapeHTML((r.sha256 || '').slice(0, 32)) + '…', true],
                ['Object path', escapeHTML(r.storageKey || ''), true]
            ].map(([k, v, mono]) => `<div><dt>${k}</dt><dd class="${mono ? 'mono' : ''}">${v}</dd></div>`).join('');
        }
        // The report is rendered in a sandboxed frame with scripts removed.
        frame.srcdoc = data.html || '';
        if (window.location.hash !== `#/records/${id}`) {
            history.replaceState(null, '', `#/records/${id}`);
        }
    } catch (err) {
        if (meta) meta.innerHTML = `<div><dt>Error</dt><dd>${escapeHTML(err.message)}</dd></div>`;
        frame.srcdoc = '';
    }
}

function closeRecordViewer() {
    const modal = document.getElementById('records-view-modal');
    const frame = document.getElementById('records-view-frame');
    if (modal) modal.style.display = 'none';
    if (frame) frame.srcdoc = '';
    if (window.location.hash.startsWith('#/records/')) {
        history.replaceState(null, '', window.location.pathname + window.location.search);
    }
}

// ---------------------------------------------------------------- upload
let recordsUploadHtml = '';

function openUploadModal() {
    const modal = document.getElementById('records-upload-modal');
    if (!modal) return;
    recordsUploadHtml = '';
    const errEl = document.getElementById('records-upload-error');
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }
    const fileEl = document.getElementById('records-file-input');
    if (fileEl) fileEl.value = '';
    const htmlEl = document.getElementById('records-html-input');
    if (htmlEl) htmlEl.value = '';
    const titleEl = document.getElementById('records-title-input');
    if (titleEl) { titleEl.value = ''; titleEl.focus(); }
    modal.style.display = 'flex';
}

function closeUploadModal() {
    const modal = document.getElementById('records-upload-modal');
    if (modal) modal.style.display = 'none';
}

async function submitRecordUpload() {
    const errEl = document.getElementById('records-upload-error');
    const btn = document.getElementById('records-upload-save');
    const title = ((document.getElementById('records-title-input') || {}).value || '').trim();
    const tool = ((document.getElementById('records-tool-input') || {}).value || '').trim();
    const commit = ((document.getElementById('records-commit-input') || {}).value || '').trim();
    const pasted = ((document.getElementById('records-html-input') || {}).value || '').trim();
    const html = recordsUploadHtml || pasted;

    const fail = (message) => {
        if (errEl) { errEl.textContent = message; errEl.hidden = false; }
    };

    if (!title) return fail('Give the record a title.');
    if (!html) return fail('Choose an .html file or paste the report.');

    if (btn) btn.disabled = true;
    try {
        const result = await recordsRequest('upload', { title, sourceTool: tool, commitSha: commit, html });
        closeUploadModal();
        showToast('Change record stored.', 'success');
        if (result.audited === false) {
            showToast('Stored, but the audit log entry failed.', 'error');
        }
        await loadRecords();
        if (result.record && result.record.id) openRecord(result.record.id);
    } catch (err) {
        fail(err.message);
    } finally {
        if (btn) btn.disabled = false;
    }
}

function setupRecords() {
    const on = (id, evt, fn) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener(evt, fn);
    };

    on('records-search', 'input', debounce(() => loadRecords(), 300));
    on('records-year', 'change', () => loadRecords());
    on('records-tool', 'change', () => loadRecords());
    on('records-upload-btn', 'click', openUploadModal);
    on('records-upload-close', 'click', closeUploadModal);
    on('records-upload-cancel', 'click', closeUploadModal);
    on('records-upload-save', 'click', submitRecordUpload);
    on('records-view-close', 'click', closeRecordViewer);

    const fileEl = document.getElementById('records-file-input');
    if (fileEl) {
        fileEl.addEventListener('change', () => {
            const file = fileEl.files && fileEl.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
                recordsUploadHtml = String(reader.result || '');
                const titleEl = document.getElementById('records-title-input');
                if (titleEl && !titleEl.value) titleEl.value = file.name.replace(/\.html?$/i, '');
            };
            reader.onerror = () => { recordsUploadHtml = ''; };
            reader.readAsText(file);
        });
    }

    const list = document.getElementById('records-list');
    if (list) {
        list.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-record-open]');
            if (!btn) return;
            openRecord(btn.dataset.recordOpen);
        });
    }

    const uploadModal = document.getElementById('records-upload-modal');
    if (uploadModal) {
        uploadModal.addEventListener('click', (e) => { if (e.target === uploadModal) closeUploadModal(); });
    }
    const viewModal = document.getElementById('records-view-modal');
    if (viewModal) {
        viewModal.addEventListener('click', (e) => { if (e.target === viewModal) closeRecordViewer(); });
    }
}

// Deep link: #/records/<id> opens the tab and the report straight away.
function handleRecordDeepLink() {
    const hash = window.location.hash || '';
    const match = hash.match(/^#\/records\/([A-Za-z0-9_-]+)$/);
    if (!match) return;
    const nav = document.querySelector('.nav-item[data-section="records"]');
    if (nav && !document.getElementById('sec-records').classList.contains('active')) nav.click();
    openRecord(match[1]);
}
