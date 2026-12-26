/* GlitchRealm offline page and bounded public asset cache. */
const CACHE_PREFIX = 'gr-v15';
const OFFLINE_CACHE = CACHE_PREFIX + '-static';
const ASSET_CACHE = CACHE_PREFIX + '-assets';
const ASSET_LIMIT = 96;
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const OFFLINE_PAGE = '/offline.html';
const SUPABASE_ORIGIN = 'https://hkogcnxmrrkxggwcrqyh.supabase.co';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then((cache) => cache.add(OFFLINE_PAGE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => /^gr-v\d+-/.test(key) &&
      ![OFFLINE_CACHE, ASSET_CACHE].includes(key)).map((key) => caches.delete(key)));
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

function cacheLifetime(response) {
  const control = response.headers.get('cache-control') || '';
  if (response.status !== 200 || response.type === 'opaque' ||
      !/\bpublic\b/i.test(control) || /\b(?:no-cache|no-store|private)\b/i.test(control)) return 0;
  const seconds = Number(control.match(/(?:^|,)\s*max-age=(\d+)/i)?.[1] || 0);
  return Math.min(seconds, MAX_AGE_SECONDS);
}

function cacheableAsset(request, url) {
  if (request.headers.has('authorization') || request.headers.has('range')) return false;
  if (url.origin === SUPABASE_ORIGIN) {
    return request.destination === 'image' && url.pathname.startsWith('/storage/v1/object/public/');
  }
  if (url.origin !== self.location.origin) return false;
  if (['image', 'font'].includes(request.destination)) return url.pathname.startsWith('/assets/');
  return ['script', 'style'].includes(request.destination) &&
    /^\/(?:js|css)\//.test(url.pathname) && url.searchParams.has('v');
}

async function getAsset(request) {
  let cache;
  try {
    cache = await caches.open(ASSET_CACHE);
    const cached = await cache.match(request);
    if (cached) {
      const age = Date.now() - Date.parse(cached.headers.get('date') || '');
      if (age >= 0 && age < cacheLifetime(cached) * 1000) return cached;
      await cache.delete(request);
    }
  } catch {
    // Cache access is optional; the network request is still authoritative.
  }
  const response = await fetch(request);
  if (cache && cacheLifetime(response) && Number.isFinite(Date.parse(response.headers.get('date') || ''))) {
    try {
      await cache.put(request, response.clone());
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - ASSET_LIMIT)).map((key) => cache.delete(key)));
    } catch {
      // Storage quota or private mode must not interrupt delivery.
    }
  }
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate' && url.origin === self.location.origin) {
    event.respondWith((async () => {
      try {
        return (await event.preloadResponse) || await fetch(request);
      } catch {
        return (await caches.match(OFFLINE_PAGE)) || new Response('Offline', { status: 503 });
      }
    })());
    return;
  }
  if (cacheableAsset(request, url)) event.respondWith(getAsset(request));
});
