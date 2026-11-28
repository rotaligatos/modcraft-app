/* Modcraft — main app service worker (index.html, scope ./).
 *
 * Keeps a copy of the app on the PC so Modcraft opens on a slow or dropped line (2026-11-28).
 * sw.js is unchanged and still serves approve.html, the Command Center and HATID, caching nothing.
 *
 * Why this is safe from the old "stale build" trap (2026-07-02, 2026-08-08):
 *  - The app page is NETWORK FIRST. Every open asks GitHub for it, as a cheap revalidation
 *    (unchanged = a tiny 304). The kept copy is used only when the line is down, or slower than
 *    NAV_WAIT_MS, and the network answer still replaces the copy in the background.
 *  - A reload asked for by the "new version" banner (?cb=) waits for the network much longer,
 *    so it never shows the old copy again.
 *  - The kept copy keeps its Last-Modified header, so the app's own new-build check still works.
 *  - Only the files listed here are kept. Other pages under this folder (HATID, Command Center,
 *    approve.html) pass straight through, even on a browser where their own worker is not yet
 *    registered.
 *  - Cache name carries a version; activate deletes only older "modcraft-app-" caches, never
 *    another app's (ShelfSync shares the origin).
 */
'use strict';
var CACHE = 'modcraft-app-v1';
var NAV_WAIT_MS = 6000;          // normal open: wait this long for the network, then use the copy
var NAV_WAIT_RELOAD_MS = 45000;  // reload for a new version: wait for the real thing
var ASSET_WAIT_MS = 8000;

// Same-origin files that make up the app (paths relative to this worker's folder).
var APP_FILES = /^(index\.html|holiday-theme\.js|jo-labels\.js|app\.webmanifest|login-bg\.webp|icons\/(modcraft|labels)\/[^/]+)$/;
// Outside libraries, kept so a slow CDN cannot stop the app starting.
var LIB_HOSTS = { 'cdn.jsdelivr.net': 1, 'cdnjs.cloudflare.com': 1 };

var BASE = new URL('./', self.location).pathname;   // e.g. /modcraft-app/

self.addEventListener('install', function(e){ self.skipWaiting(); });
self.addEventListener('activate', function(e){
  e.waitUntil(caches.keys().then(function(keys){
    return Promise.all(keys.filter(function(k){ return k.indexOf('modcraft-app-') === 0 && k !== CACHE; })
      .map(function(k){ return caches.delete(k); }));
  }).then(function(){ return self.clients.claim(); }));
});

function relPath(url){
  if (url.origin !== self.location.origin) return null;
  if (url.pathname.indexOf(BASE) !== 0) return null;
  var p = url.pathname.slice(BASE.length);
  return p === '' ? 'index.html' : p;
}
function cacheKey(rel){ return BASE + rel; }   // query strings (cb, v, fs) never make a second copy

var OFFLINE_HTML =
  '<!doctype html><meta charset="utf-8">'+
  '<meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>Offline</title>'+
  '<body style="margin:0;display:grid;place-items:center;height:100vh;background:#0b1220;'+
  'color:#e5e9f0;font:15px/1.5 -apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif">'+
  '<div style="text-align:center;padding:24px">'+
  '<div style="font-size:18px;font-weight:600;margin-bottom:6px">No connection</div>'+
  '<div style="color:#9aa5b5">Reconnect and reload.</div></div>';
function offline(){ return new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }); }

function store(key, res){
  // Opaque (cross-origin script) responses are fine to keep; anything else must be a real 200.
  if (!res || !(res.ok || res.type === 'opaque')) return Promise.resolve();
  var copy = res.clone();
  return caches.open(CACHE).then(function(c){ return c.put(key, copy); }).catch(function(){});
}

// Network first; after waitMs (or on failure) answer from the kept copy, but let the network
// finish and refresh the copy in the background.
function networkFirst(event, req, key, waitMs, fallback){
  var net = fetch(req).then(function(res){ event.waitUntil(store(key, res)); return res; });
  event.waitUntil(net.catch(function(){}));
  return new Promise(function(resolve){
    var done = false;
    var useCopy = function(){
      if (done) return;
      caches.match(key).then(function(hit){
        if (done) return;
        if (hit) { done = true; resolve(hit); }
      });
    };
    var t = setTimeout(useCopy, waitMs);
    net.then(function(res){ if (done) return; done = true; clearTimeout(t); resolve(res); },
      function(){
        clearTimeout(t);
        caches.match(key).then(function(hit){ if (done) return; done = true; resolve(hit || fallback()); });
      });
  });
}

self.addEventListener('fetch', function(event){
  var req = event.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  var rel = relPath(url);

  if (req.mode === 'navigate') {
    if (rel === 'index.html') {
      var qs = url.searchParams;
      // Never answer a sign-in round-trip from the copy.
      if (qs.get('supaAuthPopup') === '1' || qs.has('code')) return;
      var wait = qs.has('cb') ? NAV_WAIT_RELOAD_MS : NAV_WAIT_MS;
      // cache:'no-cache' = ask GitHub "changed?" — a 304 costs almost nothing.
      var fresh = new Request(req.url, { cache: 'no-cache', credentials: 'same-origin', redirect: 'follow' });
      event.respondWith(networkFirst(event, fresh, cacheKey('index.html'), wait, offline));
      return;
    }
    // Other pages: straight to the network, plain notice if the line is down.
    event.respondWith(fetch(req).catch(offline));
    return;
  }

  if (rel && APP_FILES.test(rel)) {
    var freshA = new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' });
    event.respondWith(networkFirst(event, freshA, cacheKey(rel), ASSET_WAIT_MS, function(){ return Response.error(); }));
    return;
  }

  if (LIB_HOSTS[url.hostname] && (req.destination === 'script' || req.destination === 'style' || req.destination === 'font' || req.destination === 'worker')) {
    // Kept copy first (fast start), refreshed in the background every time.
    event.respondWith(caches.match(req.url).then(function(hit){
      var net = fetch(req).then(function(res){ event.waitUntil(store(req.url, res)); return res; });
      if (hit) { event.waitUntil(net.catch(function(){})); return hit; }
      return net;
    }));
    return;
  }
  // Everything else (Google, Supabase, Sheets, AI, other pages' files): untouched.
});
