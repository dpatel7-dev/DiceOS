// den, inside Dice: what den's server answers on a computer, Dice answers here.
// (This file is Dice's; everything else in this folder is den's own, copied by tools/sync-suite.js.)
// Every request the page makes to api/... goes to Dice's den (js/apps/den.js), which runs den's own file
// code (src/files.js) over the folder you opened in Dice. Pictures and page previews (raw/ and pv/) come
// from sw.js, which asks this page for them.
(function () {
  'use strict';
  var host = null;
  try { host = window.parent !== window && window.parent.Dice && window.parent.Dice.denHost ? window.parent.Dice.denHost : null; } catch (e) { host = null; }
  var id = (location.search.match(/[?&]w=([\w-]+)/) || [])[1] || '';
  window.__diceLook = function () { return host ? host.look() : 'auto'; };
  window.__denConfig = function () {
    if (!host) return { version: '', name: 'den', where: '', branch: null, preview: 'pv/x/', platform: 'linux', settings: {}, running: null, pty: false, home: null, root: '/', ember: null };
    return host.config(id, window);
  };
  var dir = new URL('./', location.href).pathname;
  var json = function (status, o) { return new Response(JSON.stringify(o), { status: status, headers: { 'content-type': 'application/json' } }); };
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var u;
    try { u = new URL(typeof input === 'string' ? input : input.url, location.href); } catch (e) { return realFetch(input, init); }
    if (u.origin !== location.origin || u.pathname.indexOf(dir) !== 0) return realFetch(input, init);
    var rest = u.pathname.slice(dir.length);
    if (rest === 'svc/__look') return Promise.resolve(json(200, { look: host ? host.look() : 'auto' }));
    if (rest.indexOf('api/') !== 0) return realFetch(input, init);
    if (!host) return Promise.resolve(json(503, { ok: false, error: 'den only works inside Dice here.' }));
    var name = rest.slice(4), q = {};
    u.searchParams.forEach(function (v, k) { q[k] = v; });
    var body = {};
    try { body = init && init.body ? JSON.parse(init.body) : {}; } catch (e) { body = {}; }
    // Ember's answers come back a bit at a time
    if (name === 'ask') {
      var stream = new ReadableStream({ start: function (c) {
        var enc = new TextEncoder();
        host.ask(id, body, function (t) { c.enqueue(enc.encode(t)); }, init && init.signal).then(function () { c.close(); }, function (e) { c.enqueue(enc.encode('\n\n\u0000' + (e.message || e))); c.close(); });
      } });
      return Promise.resolve(new Response(stream, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }));
    }
    return Promise.resolve().then(function () { return host.api(id, name, init && init.method === 'POST' ? body : q, init && init.method === 'POST'); })
      .then(function (out) { return json(200, out); }, function (e) { return json(200, { ok: false, code: e.code || null, error: e.message || 'Something went wrong.' }); });
  };
  // news from den: files changing, programs running, terminals
  var RealES = window.EventSource;
  window.EventSource = function (url) {
    var u = new URL(url, location.href);
    if (u.pathname !== dir + 'api/events' || !host) return new RealES(url);
    var es = this;
    es.onmessage = null; es.onerror = null; es.readyState = 1;
    var off = host.listen(id, function (ev) { if (es.onmessage) es.onmessage({ data: JSON.stringify(ev) }); });
    es.close = function () { es.readyState = 2; off(); };
    addEventListener('pagehide', function () { off(); });
  };
  // sw.js asks for files (pictures, and the pages in the preview)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (e) {
      var m = e.data, port = e.ports && e.ports[0];
      if (!m || m.den !== 'raw' || !port) return;
      if (!host) { port.postMessage({ status: 503, type: 'text/plain', body: 'den only works inside Dice.' }); return; }
      Promise.resolve().then(function () { return host.raw(m.w || id, m.path, !!m.preview); })
        .then(function (r) { port.postMessage(r, r.body instanceof ArrayBuffer ? [r.body] : []); }, function (er) { port.postMessage({ status: 404, type: 'text/plain', body: String(er.message || er) }); });
    });
  }
  if (host) host.attach(id, window);

  // den's scripts wait for sw.js, so pictures and previews work from the start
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
  var started = false;
  function start() { if (started) return; started = true; if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', later); else later(); }
  if (!('serviceWorker' in navigator)) { start(); return; }
  if (navigator.serviceWorker.controller) { start(); navigator.serviceWorker.register('sw.js').catch(function () {}); return; }
  navigator.serviceWorker.addEventListener('controllerchange', function once() { navigator.serviceWorker.removeEventListener('controllerchange', once); start(); });
  navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () { start(); });
  setTimeout(start, 4000);
})();
