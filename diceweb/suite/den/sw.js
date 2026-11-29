// den, inside Dice: the files themselves (pictures, sounds, PDFs) and den's page previews, served from
// the folder den has open in Dice. (den's server does this on a computer: raw/ and its preview address.)
// This worker has no files of its own: it asks den's page (suite/den/dice.js), which asks Dice.
'use strict';
const ROOT = new URL('./', self.registration.scope).pathname;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

function ask(client, msg) {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => resolve(null), 8000);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(e.data); };
    client.postMessage(msg, [ch.port2]);
  });
}
async function denPages() {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  return all.filter((c) => { const p = new URL(c.url).pathname; return p === ROOT || p === ROOT + 'index.html'; });
}
async function serve(e, rest) {
  // raw/<path>: for den's own page;  pv/<window>/<path>: a page in the preview (and what it loads)
  const preview = rest.startsWith('pv/');
  let w = '', path;
  if (preview) { const i = rest.indexOf('/', 3); w = rest.slice(3, i < 0 ? undefined : i); path = i < 0 ? '' : rest.slice(i + 1); }
  else path = rest.slice(4);
  try { path = decodeURIComponent(path); } catch (er) { return new Response('bad address\n', { status: 400 }); }
  let pages = await denPages();
  const mine = e.clientId && pages.find((c) => c.id === e.clientId);
  if (mine) pages = [mine].concat(pages.filter((c) => c !== mine));
  for (const c of pages.slice(0, 3)) {
    const r = await ask(c, { den: 'raw', w, path, preview });
    if (!r) continue;
    const headers = { 'Content-Type': r.type || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    // on den's own address, files run in a sandbox (as on a computer); the preview is a real page
    if (!preview && r.status === 200 && !/pdf/.test(r.type || '')) headers['Content-Security-Policy'] = 'sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads';
    return new Response(e.request.method === 'HEAD' ? null : r.body, { status: r.status || 200, headers });
  }
  return new Response('den isn\'t open\n', { status: 404, headers: { 'Content-Type': 'text/plain' } });
}
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || !u.pathname.startsWith(ROOT)) return;
  const rest = u.pathname.slice(ROOT.length);
  if (!/^(raw|pv)\//.test(rest) || !(e.request.method === 'GET' || e.request.method === 'HEAD')) return;
  e.respondWith(serve(e, rest));
});
