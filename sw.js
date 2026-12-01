/* Service worker «Бендеры Транспорт Live».
 * Оболочка приложения кешируется при установке и работает без сети;
 * тайлы карты кешируются по мере просмотра (не больше MAX_TILES).
 * Все пути относительные — работает в подпапке GitHub Pages. */
'use strict';

var VERSION = 'btl-v1.1.0';
var SHELL_CACHE = VERSION + '-shell';
var TILE_CACHE = 'btl-tiles-v1';
var MAX_TILES = 800;

var SHELL = [
  './',
  'index.html',
  'styles.css',
  'manifest.webmanifest',
  'js/core.js',
  'js/auth.js',
  'js/data.js',
  'js/schedules.js',
  'js/app.js',
  'vendor/leaflet/leaflet.js',
  'vendor/leaflet/leaflet.css',
  'vendor/leaflet/images/layers.png',
  'vendor/leaflet/images/layers-2x.png',
  'vendor/leaflet/images/marker-icon.png',
  'vendor/leaflet/images/marker-shadow.png',
  'fonts/manrope-cyrillic.woff2',
  'fonts/manrope-latin.woff2',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) { return cache.addAll(SHELL); }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k.indexOf('btl-') === 0 && k !== SHELL_CACHE && k !== TILE_CACHE; })
        .map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isTile(url) {
  return /(^|\.)tile\.openstreetmap\.(org|fr)$/.test(url.hostname);
}

function trimTiles() {
  return caches.open(TILE_CACHE).then(function (cache) {
    return cache.keys().then(function (keys) {
      if (keys.length <= MAX_TILES) return;
      return Promise.all(keys.slice(0, keys.length - MAX_TILES).map(function (k) { return cache.delete(k); }));
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  // Тайлы: сначала кеш, затем сеть (с сохранением)
  if (isTile(url)) {
    event.respondWith(
      caches.open(TILE_CACHE).then(function (cache) {
        return cache.match(req).then(function (hit) {
          if (hit) return hit;
          return fetch(req).then(function (res) {
            if (res && (res.ok || res.type === 'opaque')) { cache.put(req, res.clone()); trimTiles(); }
            return res;
          }).catch(function () { return new Response('', { status: 504 }); });
        });
      })
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Страница: сеть, при отсутствии — кеш (чтобы обновления приходили сразу)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then(function (res) {
        var copy = res.clone();
        caches.open(SHELL_CACHE).then(function (c) { c.put('index.html', copy); });
        return res;
      }).catch(function () { return caches.match('index.html', { ignoreSearch: true }); })
    );
    return;
  }

  // Статика: кеш, в фоне обновляем из сети
  event.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      var net = fetch(req).then(function (res) {
        if (res && res.ok) { var copy = res.clone(); caches.open(SHELL_CACHE).then(function (c) { c.put(req, copy); }); }
        return res;
      }).catch(function () { return hit; });
      return hit || net;
    })
  );
});
