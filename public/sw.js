const CACHE_NAME = 'sout-al-ahzan-cache-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll([
        '/',
        '/manifest.json',
      ]);
    })
  );
});

self.addEventListener('fetch', (event) => {
  // Only the site's own requests. Everything else (a track's sound above all) is
  // the browser's: when a sound's connection drops it asks for the rest by
  // itself, unheard, which it cannot do for one that came through here
  if (new URL(event.request.url).origin !== self.location.origin) return;

  // A simple pass-through strategy for now, allowing the PWA to be installable.
  // Real offline caching can be expanded later if needed.
  event.respondWith(
    fetch(event.request).catch(() => caches.match(event.request))
  );
});
