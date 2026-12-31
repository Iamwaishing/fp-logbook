/**
 * Couple Log Book — Service Worker (v3.2.0)
 * 1. 快取 App Shell 靜態介面（弱訊號／地鐵內一樣秒開 App）
 * 2. 絕不攔截 version.json 或 Google Apps Script API（確保更新偵測與同步準確）
 * 3. 處理背景原生 Web Push 推播通知與點擊跳轉
 */

const SHELL_CACHE = 'logbook-shell-v3.2.0';
const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css?v=3.2.0',
  './config.js?v=3.2.0',
  './cache.js?v=3.2.0',
  './image-utils.js?v=3.2.0',
  './app.js?v=3.2.0',
  './manifest.json?v=3.2.0',
  './icon-192.png?v=3.2.0',
  './icon-512.png?v=3.2.0',
  './apple-touch-icon.png?v=3.2.0',
  './icon.svg?v=3.2.0'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(function (cache) {
      return cache.addAll(SHELL_ASSETS).catch(function () {});
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== SHELL_CACHE; })
            .map(function (k) { return caches.delete(k); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

self.addEventListener('fetch', function (event) {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // 只處理本站靜態檔案，絕不攔截 Google API、GIS 登入或 version.json
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/version.json')) return;

  // HTML 頁面採用 Network-First（有網即攞新版，離線自動用快取秒開）
  if (req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html')) {
    event.respondWith(
      fetch(req).then(function (resp) {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then(function (c) { c.put('./index.html', copy); });
        }
        return resp;
      }).catch(function () {
        return caches.match('./index.html').then(function (cached) {
          return cached || caches.match('./');
        });
      })
    );
    return;
  }

  // 帶版本號的靜態資源採用 Cache-First，令開 App 速度似原生一樣快
  event.respondWith(
    caches.match(req).then(function (cached) {
      if (cached) return cached;
      return fetch(req).then(function (resp) {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then(function (c) { c.put(req, copy); });
        }
        return resp;
      });
    })
  );
});

self.addEventListener('push', function (event) {
  let data = {
    title: 'Our Log Book',
    body: '收到一條新通知 💕',
    url: './',
    tag: 'logbook-notice'
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        data = Object.assign(data, parsed);
      }
    } catch (e) {
      data.body = event.data.text() || data.body;
    }
  }

  const options = {
    body: data.body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: data.tag || 'logbook-notice',
    renotify: true,
    data: { url: data.url || './' }
  };

  event.waitUntil(self.registration.showNotification(data.title || 'Our Log Book', options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const targetUrl = (event.notification && event.notification.data && event.notification.data.url) || './';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (let i = 0; i < clientList.length; i++) {
        const client = clientList[i];
        if (client.url && client.url.indexOf('/fp-logbook') !== -1 && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
