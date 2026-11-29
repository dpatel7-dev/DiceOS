// magpie: everything you copied, to paste again. The real magpie.
//
// magpie's own pages (suite/magpie/, copied from github.com/dpatel7-dev/magpie by tools/sync-suite.js), exactly
// as on a Mac: the little picker in a strip of frosted glass at the right of the screen (Ctrl + Alt + V, Super + V,
// or the magpie in the menu bar), and the big window with Pica on the rooftops (the magpie app). What magpie's
// background part does on a Mac (`magpie serve`), Dice does here: it keeps what you copy in Dice (text, links,
// colours, code; never anything that looks like a password, a key or a card number, using magpie's own
// src/kinds.js), pastes it where you were, and opens and closes the panel.
(function () {
  'use strict';
  const D = window.Dice, h = D.h, G = D.G, K = window.MagpieKinds;
  const MP = (D.magpie = {});
  const KEY = 'dice-magpie', SKEY = 'dice-magpie-settings';
  const DEFAULTS = { max: 500, ignore: [], keepSecrets: false, key: '^~v', pausedUntil: 0, skipped: 0 };
  const MAX_TEXT = 200 * 1024;
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('');
  const readJson = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
  const writeJson = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full: keep what's in memory */ } };

  // ---- what magpie keeps (magpie/src/store.js) ----
  let list = readJson(KEY, []);
  if (!Array.isArray(list)) list = [];
  // from the older Dice magpie: { id, text, pin, name, at, from, kind }
  list = list.filter((c) => c && (c.text || c.kind)).map((c) => (c.first ? c : { id: c.id || newId(), kind: K.kindOf(c.text || ''), text: c.text, at: c.at || Date.now(), first: c.at || Date.now(), app: c.from || c.app || '', bundle: '', times: c.times || 1, pin: c.pin || undefined, name: c.name || undefined }));
  const settings = { load: () => Object.assign({}, DEFAULTS, readJson(SKEY, {})), save: (s) => { writeJson(SKEY, s); return s; }, set: (p) => settings.save(Object.assign(settings.load(), p)) };
  const save = () => { writeJson(KEY, list); D.emit('magpie'); };
  const sameKey = (c) => (c.kind === 'files' ? 'f:' + (c.files || []).join('\n') : 't:' + c.text);
  function trim(max) { let n = 0; list = list.filter((c) => c.pin || n++ < max); }
  function add(c, s) {
    s = s || settings.load();
    if (s.pausedUntil && s.pausedUntil > Date.now()) return { skipped: 'paused' };
    if (c.app && (s.ignore || []).includes(c.app)) return { skipped: 'copied in ' + c.app };
    let text = String(c.text || '');
    if (!text.trim()) return { skipped: 'empty' };
    const why = K.secretWhy(text);
    if (why && !s.keepSecrets) { settings.set({ skipped: (s.skipped || 0) + 1 }); return { skipped: 'looked like ' + why }; }
    const cut = text.length > MAX_TEXT;
    if (cut) text = text.slice(0, MAX_TEXT);
    let clip = { kind: K.kindOf(text), text, cut: cut || undefined };
    const at = c.at || Date.now(), key = sameKey(clip), i = list.findIndex((x) => sameKey(x) === key);
    if (i >= 0) { const old = list.splice(i, 1)[0]; clip = Object.assign({}, old, { at, app: c.app || old.app, times: (old.times || 1) + 1 }); }
    else clip = Object.assign({ id: newId() }, clip, { at, first: at, app: c.app || '', bundle: '', times: 1 });
    list.unshift(clip);
    trim(s.max);
    save();
    return { clip };
  }
  const get = (id) => list.find((c) => c.id === id) || null;
  function search(q, o) {
    o = o || {};
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    let out = list.filter((c) => {
      if (o.kind && o.kind !== 'all' && c.kind !== o.kind && !(o.kind === 'pinned' && c.pin)) return false;
      if (o.app && c.app !== o.app) return false;
      if (!words.length) return true;
      const hay = ((c.name || '') + ' ' + (c.text || '') + ' ' + (c.app || '')).toLowerCase();
      return words.every((x) => hay.includes(x));
    });
    if (o.limit) out = out.slice(0, o.limit);
    return out;
  }
  function apps() { const m = new Map(); list.forEach((c) => { if (c.app) m.set(c.app, { app: c.app, bundle: c.app, n: ((m.get(c.app) || {}).n || 0) + 1 }); }); return [...m.values()].sort((a, b) => b.n - a.n); }
  const view = (c) => { const o = Object.assign({}, c); if (c.text && c.text.length > 4000) { o.text = c.text.slice(0, 4000); o.more = c.text.length - 4000; } return o; };
  const status = (s) => ({ version: 'Dice', watching: true, pausedUntil: s.pausedUntil > Date.now() ? s.pausedUntil : 0, skipped: s.skipped || 0, max: s.max, ignore: s.ignore, keepSecrets: !!s.keepSecrets, key: s.key, keyLabel: 'Ctrl+Alt+V', mac: false, pigeon: false });
  MP.list = () => list.slice();

  // ---- catching what you copy ----
  const appNow = () => { const w = D.desk && D.desk.on && D.desk.top && D.desk.top(); return w ? w.app.name : D.running && D.running() ? D.running().app.name : 'DiceOS'; };
  MP.remember = (text, app) => add({ text, app: app || appNow(), at: Date.now() });
  const inMagpie = (t) => t && t.ownerDocument !== document; // (copying inside magpie's own pages is magpie's doing)
  document.addEventListener('copy', (e) => { if (inMagpie(e.target)) return; const s = String(getSelection() || ''); if (s) MP.remember(s); });
  document.addEventListener('cut', () => { const s = String(getSelection() || ''); if (s) MP.remember(s); });
  const copy0 = D.copy;
  if (copy0) D.copy = function (text) { MP.remember(text); return copy0.apply(D, arguments); };
  let writing = false;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    const w0 = navigator.clipboard.writeText.bind(navigator.clipboard);
    try { navigator.clipboard.writeText = (t) => { if (!writing) MP.remember(t); return w0(t); }; } catch (e) { /* read-only here */ }
  }
  // where you were typing, to paste into
  let lastField = null;
  document.addEventListener('focusin', (e) => { const t = e.target; if (t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && /^(text|search|url|email|)$/i.test(t.type)) || t.isContentEditable)) lastField = t; });
  function putText(text, paste) {
    writing = true;
    try { navigator.clipboard.writeText(text).catch(() => {}); } catch (e) { /* not allowed here */ }
    writing = false;
    if (paste && lastField && lastField.isConnected) {
      lastField.focus();
      if (!document.execCommand('insertText', false, text)) { const f = lastField, s = f.selectionStart || 0; f.value = f.value.slice(0, s) + text + f.value.slice(f.selectionEnd || s); f.dispatchEvent(new Event('input', { bubbles: true })); }
      return true;
    }
    return false;
  }
  MP.paste = (text) => { MP.remember(text, appNow()); MP.close(); if (!putText(text, true)) D.toast({ icon: 'copy', c: '#6a9be6', title: 'Copied', text: 'Paste it with Ctrl + V.' }); };

  // ---- magpie's background part (magpie/src/server.js), for magpie's pages ----
  const fail = (msg, status) => Object.assign(new Error(msg), { status: status || 400 });
  MP.api = function (what, b, from) {
    const s = settings.load();
    const need = () => { const c = get(b.id); if (!c) throw fail("That one isn't kept any more.", 404); return c; };
    const inPanel = from && from.frameElement && from.frameElement.closest('#magpiepanel');
    switch (what) {
      case 'list': { const l = search(b.q || '', { kind: b.kind, app: b.app, limit: b.limit || 300 }); return { clips: l.map(view), total: list.length, pinned: list.filter((c) => c.pin).length, apps: apps().slice(0, 12), status: status(s) }; }
      case 'use': {
        const c = need(), text = b.how ? K.transform(c.text || '', b.how) : c.text || '';
        c.used = Date.now(); c.uses = (c.uses || 0) + 1; save();
        if (inPanel) { MP.close(); setTimeout(() => putText(text, true), 120); } else putText(text, false);
        return { ok: true, kind: c.kind };
      }
      case 'merge': {
        const l = (b.ids || []).map(get).filter((c) => c && c.text);
        if (!l.length) throw fail('Pick some text clips first.');
        const sep = b.sep === 'space' ? ' ' : b.sep === 'comma' ? ', ' : b.sep === 'blank' ? '\n\n' : '\n';
        const text = l.map((c) => c.text).join(sep);
        putText(text, false);
        return { ok: true, n: l.length, chars: text.length };
      }
      case 'transform': { const c = need(), text = K.transform(c.text || '', b.how); if (b.copy) putText(text, false); if (b.keep) add({ text, app: 'magpie' }, Object.assign({}, s, { pausedUntil: 0 })); return { text, counts: K.counts(text) }; }
      case 'ways': { const c = need(); const ways = c.text ? K.transformsFor(c.text, c.kind).map((w) => { let preview = ''; try { preview = K.transform(c.text, w.id).replace(/\s+/g, ' ').slice(0, 60); } catch (e) { /* none */ } return Object.assign({}, w, { preview }); }) : []; return { ways, counts: K.counts(c.text || '') }; }
      case 'open': { const c = need(), url = String(c.text || '').trim(); if (!/^https?:\/\/\S+$/i.test(url)) throw fail("That isn't a web address."); MP.close(); if (D.browse) D.browse(url); else D.launch('browser', { arg: url }); return { ok: true }; }
      case 'window': MP.close(); setTimeout(() => D.launch('magpie'), 60); return { ok: true };
      case 'panel': if (b.do === 'hide') MP.close(); else if (b.do === 'show') MP.open(); else MP.toggle(); return { ok: true };
      case 'full': return { text: need().text || '' };
      case 'pin': { const c = need(); c.pin = b.on !== false || undefined; if (b.on === false) delete c.name; save(); return { clip: view(c) }; }
      case 'name': { const c = need(); c.name = String(b.name || '').trim().slice(0, 60) || undefined; if (c.name) c.pin = true; save(); return { clip: view(c) }; }
      case 'delete': { const set = new Set(b.ids || [b.id]); list = list.filter((c) => !set.has(c.id)); save(); return { ok: true }; }
      case 'clear': { const keep = b.keepPinned !== false, gone = list.filter((c) => !(keep && c.pin)).length; list = list.filter((c) => keep && c.pin); save(); return { gone }; }
      case 'pause': { const mins = Number(b.minutes); settings.set({ pausedUntil: mins > 0 ? Date.now() + mins * 60000 : 0 }); return { status: status(settings.load()) }; }
      case 'settings': {
        const patch = {};
        if (Number.isFinite(b.max) && b.max >= 20 && b.max <= 5000) patch.max = Math.round(b.max);
        if (Array.isArray(b.ignore)) patch.ignore = b.ignore.filter((x) => typeof x === 'string').slice(0, 100);
        if (typeof b.keepSecrets === 'boolean') patch.keepSecrets = b.keepSecrets;
        const next = settings.set(patch);
        if (patch.max) { trim(next.max); save(); }
        return { settings: next, status: status(next) };
      }
      case 'send': throw fail('Only on a computer with pigeon. Here, use Dice Drop: type "send" and the text in Search.');
      case 'status': return status(s);
      case 'picker': MP.open(); return { ok: true };
      case 'close': return { ok: true };
      default: throw fail('magpie doesn\'t know "' + what + '".', 404);
    }
  };
  D.magpieHost = { look: () => (D.night() ? 'dark' : 'light'), api: MP.api, attach() {} };

  // ---- the picker: a strip of frosted glass at the right of the screen (380 by 640, like the Mac's) ----
  let el = null, frame = null;
  function place() {
    if (!el) return;
    const tv = !(D.desk && D.desk.on), z = tv ? Math.min(1.5, Math.max(1, innerHeight / 760)) : 1;
    const mb = !tv && document.querySelector('#desk .mbar'), top = mb && mb.offsetHeight ? Math.round(mb.getBoundingClientRect().bottom) : 0;
    const a = D.desk && D.desk.on && D.desk.area ? D.desk.area().h : innerHeight - top;
    const ht = Math.min(640, Math.floor(a / z) - 20);
    el.style.height = ht + 'px';
    el.style.top = (top + Math.max(10, Math.round((a - ht * z) / 2))) + 'px';
    el.style.zoom = z === 1 ? '' : String(z);
  }
  function make() {
    if (el) return;
    el = h('<div id="magpiepanel" class="suitepanel" role="dialog" aria-label="magpie" hidden><iframe title="magpie" src="suite/magpie/pick.html?panel=1"></iframe></div>');
    frame = el.querySelector('iframe');
    const scheme = () => { frame.style.colorScheme = D.night() ? 'dark' : 'light'; };
    scheme();
    D.on('look', scheme);
    document.body.appendChild(el);
    addEventListener('resize', place);
  }
  MP.isOpen = () => !!(el && el.classList.contains('on'));
  MP.open = function () {
    make();
    if (MP.isOpen()) return;
    el.hidden = false;
    place();
    requestAnimationFrame(() => el.classList.add('on'));
    D.S.play('open');
    setTimeout(() => { try { frame.focus(); const w = frame.contentWindow, q = w.document.getElementById('q'); if (q) { q.focus(); q.select(); } w.dispatchEvent(new Event('focus')); } catch (e) { /* loading */ } }, 80);
  };
  MP.close = function () { if (!MP.isOpen()) return; el.classList.remove('on'); setTimeout(() => { if (el && !el.classList.contains('on')) el.hidden = true; }, 200); try { frame.blur(); } catch (e) { /* fine */ } };
  MP.toggle = () => (MP.isOpen() ? MP.close() : MP.open());
  addEventListener('pointerdown', (e) => { if (MP.isOpen() && !e.target.closest('#magpiepanel') && !e.target.closest('.mb-magpie')) MP.close(); }, true);
  // Ctrl + Alt + V, like magpie's ⌃⌥V (and Super + V on the desktop)
  addEventListener('keydown', (e) => { if (e.ctrlKey && e.altKey && !e.metaKey && (e.key === 'v' || e.key === 'V' || e.code === 'KeyV')) { e.preventDefault(); e.stopPropagation(); MP.toggle(); } }, true);
  setTimeout(() => { if (D.deskplus) D.deskplus.clipboard = () => MP.toggle(); }, 0);
  // and a magpie in the menu bar, like the Mac one's
  function perch() {
    const r = document.querySelector('#desk .mbar .mb-r');
    if (!r || r.querySelector('.mb-magpie')) return;
    const b = h('<button class="mb-magpie" aria-label="magpie: what you copied (Ctrl + Alt + V)" title="magpie (Ctrl + Alt + V)"><canvas width="20" height="20"></canvas></button>');
    const bird = G.mascot && G.mascot('magpie');
    if (bird) { const g = b.querySelector('canvas').getContext('2d'); g.imageSmoothingEnabled = false; const k = 20 / Math.max(bird.width, bird.height); g.drawImage(bird, (20 - bird.width * k) / 2, (20 - bird.height * k) / 2, bird.width * k, bird.height * k); }
    b.onclick = (e) => { e.stopPropagation(); MP.toggle(); };
    const s = r.querySelector('.mb-search'); r.insertBefore(b, s);
  }
  D.on('desk', (on) => { if (on) setTimeout(perch, 50); else MP.close(); });

  // the magpie app: magpie's big window, with Pica on the rooftops
  D.register({ id: 'magpie', mount(root, ctx) {
    root.classList.add('suite-frame');
    root.innerHTML = '<iframe title="magpie" src="suite/magpie/index.html"></iframe>';
    const f = root.querySelector('iframe');
    const scheme = () => { f.style.colorScheme = D.night() ? 'dark' : 'light'; };
    scheme();
    const off = D.on('look', scheme);
    setTimeout(() => { try { f.focus(); } catch (e) { /* fine */ } }, 200);
    ctx.legend([]);
    return { unmount() { off(); } };
  } });
})();
