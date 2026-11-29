// hum: your music, in a little panel at the side of the screen. The real hum.
//
// The panel shows hum's own page (suite/hum/, copied from github.com/dpatel7-dev/hum by tools/sync-suite.js),
// exactly as it is on a Mac: Bumble flying along the bar, the garden dancing, Up next, Songs, Playlists,
// Liked, the sleep timer and the equalizer. On a Mac a little server and the menu bar do a few things for
// the page; here Dice does them (suite/hum/dice.js and sw.js): the panel against the right edge of the
// screen, small in the corner (M), light or dark with Dice, your Music folders, and what's playing for
// the menu bar, the TV's Now playing, the remote and Deuce.
// Open it from the dock, the menu bar's bee, or Ctrl + Alt + M (hum's ⌃⌥M). Esc puts it away; the music
// keeps playing (YouTube pauses, as YouTube asks).
(function () {
  'use strict';
  const D = window.Dice, M = D.M, h = D.h;
  const HU = (D.hum = {});
  const FULL = { width: 380, height: 680 };
  let panel = null, frame = null, win = null, shown = false, size = { mini: false, video: false, height: 0 }, now = null, queue = [];

  // ---- the panel ----
  // the screen minus the menu bar and the dock (a Mac's "visible frame")
  function area() {
    if (!(D.desk && D.desk.on)) return { top: 0, h: innerHeight };
    const mb = document.querySelector('#desk .mbar'), top = mb && mb.offsetHeight ? Math.round(mb.getBoundingClientRect().bottom) : 0;
    const a = D.desk.area ? D.desk.area() : { h: innerHeight - top };
    return { top, h: Math.max(200, Math.min(innerHeight - top, a.h)) };
  }
  function place() {
    if (!panel) return;
    const a = area(), tv = !(D.desk && D.desk.on), z = tv ? Math.min(1.5, Math.max(1, innerHeight / 760)) : 1;
    let w, ht, top;
    if (size.mini) {
      w = size.video ? 372 : 340;
      ht = Math.max(size.video ? 330 : 96, Math.min(560, Number(size.height) || (size.video ? 344 : 132)));
      top = a.top + 12;
    } else {
      w = FULL.width; ht = Math.min(FULL.height, Math.floor(a.h / z) - 20);
      top = a.top + Math.max(10, Math.round((a.h - ht * z) / 2));
    }
    panel.style.width = w + 'px'; panel.style.height = ht + 'px';
    panel.style.top = top + 'px'; panel.style.right = (size.mini ? 12 : 10) + 'px';
    panel.style.zoom = z === 1 ? '' : String(z);
    panel.classList.toggle('mini', !!size.mini);
  }
  function make() {
    if (panel) return;
    panel = h('<div id="humpanel" role="dialog" aria-label="hum" hidden><iframe title="hum" src="suite/hum/index.html?panel=1" allow="autoplay; encrypted-media; picture-in-picture; fullscreen"></iframe></div>');
    frame = panel.querySelector('iframe');
    const scheme = () => { frame.style.colorScheme = D.night() ? 'dark' : 'light'; }; // (so the glass shows through)
    scheme();
    if (D.on) D.on('look', scheme);
    document.body.appendChild(panel);
    place();
    addEventListener('resize', place);
    if (D.on) D.on('desk', () => setTimeout(place, 50));
  }
  HU.show = function () {
    make();
    if (shown) { focus(); return; }
    shown = true;
    panel.hidden = false;
    place();
    requestAnimationFrame(() => panel.classList.add('on'));
    D.S.play('open');
    D.touch && D.touch('hum');
    if (win && win.panelShown) try { win.panelShown(); } catch (e) { /* not ready yet */ }
    focus();
  };
  HU.hide = function () {
    if (!panel || !shown) return;
    shown = false;
    panel.classList.remove('on');
    setTimeout(() => { if (!shown) panel.hidden = true; }, 180);
    if (win && win.panelHidden) try { win.panelHidden(); } catch (e) { /* fine */ }
    try { frame.blur(); } catch (e) { /* fine */ }
    D.S.play('close');
  };
  HU.toggle = () => (shown ? HU.hide() : HU.show());
  HU.isOpen = () => shown;
  // A controller or TV remote on DiceTV: while the panel is open, the arrows move between hum's buttons,
  // A presses one and B closes the panel. (A keyboard goes straight into hum's page, as on a Mac.)
  HU.action = function (a) {
    if (!shown || !win) return false;
    if (a === 'b') { HU.hide(); return true; }
    let doc; try { doc = win.document; } catch (e) { return false; }
    const all = [...doc.querySelectorAll('button, a[href], input, select, [tabindex]:not([tabindex="-1"]), li.track, [data-do], [data-menu]')]
      .filter((el) => { if (el.disabled || el.closest('[hidden]')) return false; const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.bottom > 0 && r.top < win.innerHeight; });
    const cur = all.includes(doc.activeElement) ? doc.activeElement : null;
    if (a === 'a') { if (cur) { if (/^(INPUT|SELECT)$/.test(cur.tagName)) cur.focus(); else cur.click(); D.S.play('select'); } return true; }
    if (!['up', 'down', 'left', 'right'].includes(a)) return a === 'x' || a === 'lb' || a === 'rb';
    if (!cur) { const first = all.find((el) => el.id !== 'q') || all[0]; if (first) { first.focus({ preventScroll: false }); D.S.play('move'); } return true; }
    const c = cur.getBoundingClientRect(), cx = c.left + c.width / 2, cy = c.top + c.height / 2;
    let best = null, score = Infinity;
    for (const el of all) {
      if (el === cur) continue;
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
      const dx = x - cx, dy = y - cy;
      const along = a === 'up' ? -dy : a === 'down' ? dy : a === 'left' ? -dx : dx;
      const across = a === 'up' || a === 'down' ? Math.abs(dx) : Math.abs(dy);
      if (along <= 4) continue;
      const s = along + across * 2.2;
      if (s < score) { score = s; best = el; }
    }
    if (best) { best.focus(); try { best.scrollIntoView({ block: 'nearest' }); } catch (e) { /* fine */ } D.S.play('move'); }
    return true;
  };
  function focus() { setTimeout(() => { try { frame.focus(); const q = win && win.document.getElementById('q'); if (q && !size.mini) q.focus({ preventScroll: true }); } catch (e) { /* fine */ } }, 60); }

  // what the rest of Dice can ask of hum (the same commands hum's command line sends: hum play, hum next…)
  HU.cmd = function (cmd, arg) {
    make();
    if (win && win.__humCmd) win.__humCmd({ cmd, arg: arg == null ? null : arg });
    else queue.push({ cmd, arg });
  };
  HU.now = () => now;

  // ---- what hum's page asks of Dice (suite/hum/dice.js) ----
  D.humHost = {
    look: () => (D.night() ? 'dark' : 'light'),
    attach(w) {
      win = w;
      w.addEventListener('load', () => { const q = queue.splice(0); setTimeout(() => q.forEach((c) => w.__humCmd && w.__humCmd(c)), 400); migrate(); });
    },
    size(b) { size = { mini: !!b.mini, video: !!b.video, height: Number(b.height) || 0 }; place(); },
    panel(b) { if (b.do === 'hide') HU.hide(); else if (b.do === 'show') HU.show(); else HU.toggle(); },
    report(s) {
      const was = now;
      now = s && s.id ? { kind: 'hum', name: s.title || 'hum', by: s.artist || 'hum', c: '#f5c431', playing: !!s.playing, pos: s.pos, dur: s.dur, at: Date.now() } : null;
      if (now && now.playing) radioStop(); // one thing plays at a time
      if (JSON.stringify(was) !== JSON.stringify(now)) tell();
    },
    // "Find music on this computer": the usual places, in Dice's own files
    async scan() {
      const out = [], AUD = /\.(mp3|m4a|aac|wav|aiff?|flac|ogg|oga|opus)$/i, home = D.home();
      const places = ['Music', 'Downloads', 'Desktop', 'Documents'];
      if (D.sys && D.sys.get && !D.sys.info.emulated) {
        // DiceOS: your real files stay where they are; hum plays them from there
        const walk = async (p, depth) => {
          if (out.length >= 5000 || depth > 6) return;
          let r = null;
          try { r = await D.sys.get('/api/files?path=' + encodeURIComponent(p)); } catch (e) { return; }
          for (const f of (r && r.items) || []) {
            const full = p.replace(/\/$/, '') + '/' + f.name;
            if (f.name.startsWith('.')) continue;
            if (f.dir) await walk(full, depth + 1);
            else if (AUD.test(f.name)) out.push({ name: f.name, from: full, url: location.origin + '/api/file?path=' + encodeURIComponent(full), headers: { 'X-Dice': D.sys.info.token }, size: f.size || 0 });
          }
        };
        for (const p of places) await walk('~/' + p, 0);
        return out;
      }
      // in a browser: the songs in your Dice folders
      const walk = (node, p) => {
        Object.entries(node.kids || {}).forEach(([k, v]) => {
          if (k.startsWith('.')) return;
          if (v.type === 'dir') walk(v, p + '/' + k);
          else if (AUD.test(k)) out.push({ name: k, from: p + '/' + k, ref: v });
        });
      };
      places.forEach((pl) => { const n = D.L.walk(D.state.disk, home + '/' + pl); if (n) walk(n, home + '/' + pl); });
      const done = [];
      for (const s of out) { const b = s.ref.blob && D.blobs && D.blobs.get ? await D.blobs.get(s.ref.blob).catch(() => null) : null; if (b) done.push({ name: s.name, from: s.from, blob: b }); }
      // and the songs added to the old Music app
      (M.songs || []).forEach((s) => { if (s.blob) done.push({ name: /\.\w+$/.test(s.name) ? s.name : s.name + '.mp3', from: 'music:' + s.id, blob: s.blob }); });
      return done;
    },
  };

  // what Dice had before (YouTube links and songs from the older hum), brought over once
  async function migrate() {
    const st = D.state.hum;
    if (!st || st.moved || !win) return;
    const C = JSON.parse(win.document.getElementById('config').textContent || '{}');
    const call = (what, body) => win.fetch(C.base + '/api/' + what, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hum': 'dice' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
    try {
      for (const y of st.yt || []) await call('youtube', { url: y.id }).catch(() => null);
      const lib = await call('library');
      const byYt = {};
      (lib.tracks || []).forEach((t) => { if (t.yt) byYt[t.yt] = t.id; });
      for (const l of st.lists || []) {
        const ids = (l.items || l.keys || []).map((k) => String(k)).filter((k) => k.startsWith('yt:')).map((k) => byYt[k.slice(3)]).filter(Boolean);
        if (l.name) await call('pl-new', { name: l.name, ids }).catch(() => null);
      }
      for (const k of st.liked || []) if (String(k).startsWith('yt:') && byYt[String(k).slice(3)]) await call('like', { id: byYt[String(k).slice(3)], on: true }).catch(() => null);
      st.moved = true; D.save();
      if (win.__humCmd) win.__humCmd({ cmd: 'reload' });
    } catch (e) { /* try again next time */ }
  }

  // ---- one "now playing" for all of Dice: hum's song, or Dice Radio (js/sound.js asks M.source) ----
  const tell = () => { if (M && M.tell) M.tell(); };
  const radioStop = () => { if (M && M.radioPause) M.radioPause(); };
  if (M) M.source = {
    now: () => now,
    toggle: () => HU.cmd('toggle'),
    next: () => HU.cmd('next'),
    prev: () => HU.cmd('prev'),
    pause: () => HU.cmd('pause'),
    progress: () => (now && now.dur ? { t: Math.min(now.dur, (now.pos || 0) + (now.playing ? (Date.now() - now.at) / 1000 : 0)), d: now.dur } : null),
  };

  // hum isn't a window: opening it opens the panel
  D.register({ id: 'hum', mount(root, ctx) { setTimeout(() => { ctx.close(); HU.show(); }, 0); root.innerHTML = ''; return {}; } });
  const app0 = D.app;
  D.app = (id) => app0(id === 'music' ? 'hum' : id);
  const launch0 = D.launch;
  D.launch = function (id) { if (id === 'hum' || id === 'music') return HU.show(); return launch0.apply(this, arguments); };
  if (D.desk) { const open0 = D.desk.open; D.desk.open = function (id) { if (id === 'hum' || id === 'music') return HU.show(); return open0.apply(this, arguments); }; }
  // Ctrl + Alt + M, like hum's ⌃⌥M
  addEventListener('keydown', (e) => {
    if (!(e.ctrlKey && e.altKey && (e.key === 'm' || e.key === 'M' || e.code === 'KeyM'))) return;
    e.preventDefault(); e.stopPropagation();
    HU.toggle();
  }, true);
})();
