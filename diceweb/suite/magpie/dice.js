// magpie, inside Dice: what magpie's background part (`magpie serve`) answers on a Mac, Dice answers here.
// (This file is Dice's; everything else in this folder is magpie's own, copied by tools/sync-suite.js.)
// Every request the page makes to /api/... goes to Dice's magpie (js/apps/magpie.js), which keeps what you
// copy in Dice, pastes where you were, and opens and closes the side panel.
(function () {
  'use strict';
  var host = null;
  try { host = window.parent !== window && window.parent.Dice && window.parent.Dice.magpieHost ? window.parent.Dice.magpieHost : null; } catch (e) { host = null; }
  window.__diceLook = function () { return host ? host.look() : 'auto'; };
  var base = new URL('svc', location.href).pathname.replace(/\/$/, '');
  var json = function (status, o) { return new Response(JSON.stringify(o), { status: status, headers: { 'content-type': 'application/json' } }); };
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var u;
    try { u = new URL(typeof input === 'string' ? input : input.url, location.href); } catch (e) { return realFetch(input, init); }
    if (u.origin !== location.origin || u.pathname.indexOf(base + '/') !== 0) return realFetch(input, init);
    var rest = u.pathname.slice(base.length);
    if (rest === '/__look') return Promise.resolve(json(200, { look: host ? host.look() : 'auto' }));
    var m = /^\/api\/([a-z-]+)$/.exec(rest);
    if (!m) return Promise.resolve(json(404, { error: 'not here' }));
    if (!host) return Promise.resolve(json(503, { error: 'magpie only works inside Dice here.' }));
    var body = {};
    try { body = init && init.body ? JSON.parse(init.body) : {}; } catch (e) { body = {}; }
    return Promise.resolve().then(function () { return host.api(m[1], body, window); })
      .then(function (out) { return json(200, out === undefined ? { ok: true } : out); }, function (e) { return json(e.status || 400, { error: e.message || 'Something went wrong.' }); });
  };
  if (host) host.attach(window);
  function later() {
    var list = Array.prototype.slice.call(document.querySelectorAll('script[type="dice/later"]'));
    (function next() {
      var s = list.shift();
      if (!s) return;
      var x = document.createElement('script');
      x.src = s.getAttribute('data-src');
      x.onload = next; x.onerror = next;
      document.body.appendChild(x);
    })();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', later); else later();
})();
