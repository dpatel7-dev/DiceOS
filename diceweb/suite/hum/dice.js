// hum, inside Dice: the few things the Mac's panel and hum's server do for the page, done by Dice instead.
// (This file is Dice's; everything else in this folder is hum's own, copied by tools/sync-suite.js.)
//   - the panel: small or full size, hiding, what's playing (for the menu bar, the TV, Deuce and the remote)
//   - light or dark: follows Dice's day and night
//   - "Find music on this computer": your Music, Downloads, Desktop and Documents folders in Dice
//   - commands from the rest of Dice (play, pause, next…) arrive the way hum's command line sends them
//   - hum's background part is sw.js, a service worker; the page starts once it's ready
(function () {
  'use strict';
  var host = null;
  try { host = window.parent !== window && window.parent.Dice && window.parent.Dice.humHost ? window.parent.Dice.humHost : null; } catch (e) { host = null; }
  window.__diceHost = host;
  window.__diceLook = function () { return host ? host.look() : 'auto'; };
  // where hum's server would be (sw.js answers there); the page's settings are read once it's all there
  var base = new URL('svc', location.href).pathname.replace(/\/$/, '');
  var C = { secret: 'dice', version: '' };
  function config() {
    var conf = document.getElementById('config');
    try { C = JSON.parse(conf.textContent); } catch (e) { C = {}; }
    C.base = base;
    conf.textContent = JSON.stringify(C);
  }

  var json = function (o) { return new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } }); };
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var u;
    try { u = new URL(typeof input === 'string' ? input : input.url, location.href); } catch (e) { return realFetch(input, init); }
    if (u.origin === location.origin && u.pathname === base + '/__look') return Promise.resolve(json({ look: host ? host.look() : 'auto' }));
    var m = u.origin === location.origin && new RegExp('^' + base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/api/([a-z-]+)$').exec(u.pathname);
    if (m && host) {
      var what = m[1], body = {};
      try { body = init && init.body ? JSON.parse(init.body) : {}; } catch (e) { body = {}; }
      if (what === 'size') { host.size(body); return realFetch(input, init); } // (the library keeps "small" for next time)
      if (what === 'panel') { host.panel(body); return Promise.resolve(json({ ok: true })); }
      if (what === 'window') { host.panel({ do: 'show' }); return Promise.resolve(json({ ok: true })); }
      if (what === 'report') { host.report(body.state || {}); return Promise.resolve(json({ ok: true })); }
      if (what === 'scan') return scan();
    }
    return realFetch(input, init);
  };
  // "Find music on this computer": Dice looks in your folders, and hum keeps what it finds
  function scan() {
    return Promise.resolve(host.scan()).then(function (songs) {
      var go = function (b) { return realFetch(base + '/api/add-songs', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hum': C.secret }, body: JSON.stringify(b) }).then(function (r) { return r.json(); }); };
      var blobs = songs.filter(function (s) { return s.blob; }), links = songs.filter(function (s) { return !s.blob; });
      var added = 0, skipped = 0, lib = null;
      // songs kept in the browser go one at a time (they're files); songs on DiceOS go as a list (just where they are)
      var p = links.length ? go({ songs: links }).then(function (r) { added += r.added || 0; skipped += r.skipped || 0; lib = r.library; }) : Promise.resolve();
      blobs.forEach(function (s) {
        p = p.then(function () {
          return realFetch(base + '/upload?name=' + encodeURIComponent(s.name) + '&from=' + encodeURIComponent(s.from || ''), { method: 'POST', headers: { 'x-hum': C.secret, 'content-type': 'application/octet-stream' }, body: s.blob })
            .then(function (r) { return r.json(); }).then(function (r) { if (r.added) added++; else skipped++; if (r.library) lib = r.library; });
        });
      });
      return p.then(function () {
        if (!lib) return realFetch(base + '/api/library', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hum': C.secret }, body: '{}' }).then(function (r) { return r.json(); }).then(function (l) { return json({ added: added, skipped: skipped, library: l }); });
        return json({ added: added, skipped: skipped, library: lib });
      });
    });
  }
  // commands from the rest of Dice come in like the ones hum's command line sends
  var RealES = window.EventSource;
  window.EventSource = function (url) {
    var u = new URL(url, location.href);
    if (u.pathname !== base + '/events') return new RealES(url);
    var es = this;
    es.onmessage = null;
    es.close = function () {};
    window.__humCmd = function (m) { if (es.onmessage) es.onmessage({ data: JSON.stringify(m) }); };
  };
  if (host) host.attach(window);

  // hum's background part (sw.js) has to be ready before the page asks it anything
  function later() {
    var list = Array.prototype.slice.call(document.querySelectorAll('script[type="dice/later"]'));
    (function next() {
      var s = list.shift();
      if (!s) return;
      var x = document.createElement('script');
      x.src = s.getAttribute('data-src');
      x.onload = next;
      x.onerror = next;
      document.body.appendChild(x);
    })();
  }
  function start() { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', later); else later(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', config); else config();
  if (!('serviceWorker' in navigator)) { start(); return; }
  if (navigator.serviceWorker.controller) { start(); navigator.serviceWorker.register('sw.js').catch(function () {}); return; }
  navigator.serviceWorker.addEventListener('controllerchange', function once() { navigator.serviceWorker.removeEventListener('controllerchange', once); start(); });
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () { start(); });
})();
