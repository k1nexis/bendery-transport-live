/* Service worker «Бендеры Транспорт Live».
 * Оболочка приложения кешируется при установке и работает без сети.
 * Все свои файлы берутся СНАЧАЛА ИЗ СЕТИ, кеш — только запасной вариант без сети:
 * так новая index.html никогда не получит старые скрипты (ошибка v1.2.0).
 * тайлы карты кешируются по мере просмотра (не больше MAX_TILES).
 * Все пути относительные — работает в подпапке GitHub Pages. */
'use strict';

var VERSION = 'btl-v1.2.2';
var SHELL_CACHE = VERSION + '-shell';
var TILE_CACHE = 'btl-tiles-v1';
var MAX_TILES = 800;
var APP_V = '1.2.2'; // совпадает с ?v= в index.html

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

// Файлы скачиваются в обход HTTP-кеша браузера (cache: 'reload'), иначе
// GitHub Pages (max-age=600) может отдать старую копию прямо при установке.
self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return Promise.all(SHELL.map(function (u) {
        var url = /\.(js|css)$/.test(u) ? u + '?v=' + APP_V : u;
        return fetch(new Request(url, { cache: 'reload' })).then(function (res) {
          if (!res.ok) throw new Error('Не скачан ' + u + ': ' + res.status);
          return cache.put(url, res);
        });
      }));
    }).then(function () { return self.skipWaiting(); })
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

self.addEventListener('message', function (event) {
  if (event.data === 'skipWaiting') self.skipWaiting();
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

// Запасной ответ без сети: точное совпадение, затем тот же файл без ?v=
function fromCache(req, key) {
  return caches.open(SHELL_CACHE).then(function (c) {
    return c.match(key || req).then(function (hit) { return hit || c.match(key || req, { ignoreSearch: true }); });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);

  // Тайлы карты: сначала кеш, затем сеть (с сохранением)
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

  // Страница и все свои файлы: сеть (с проверкой свежести), кеш — только без сети
  var isNav = req.mode === 'navigate';
  event.respondWith(
    fetch(isNav ? new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' }) : new Request(req, { cache: 'no-cache' }))
      .then(function (res) {
        if (res && res.ok && res.type === 'basic') {
          var copy = res.clone();
          caches.open(SHELL_CACHE).then(function (c) { return c.put(isNav ? 'index.html' : req, copy); });
        }
        return res;
      })
      .catch(function () {
        return fromCache(req, isNav ? 'index.html' : null).then(function (hit) {
          return hit || new Response('Нет сети', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        });
      })
  );
});
