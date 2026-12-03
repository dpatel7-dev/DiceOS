// DiceLink, on the Dice PC: your laptop, anywhere, sees this screen and uses it.
//
// While DiceLink is on, Dice checks its mailbox on the website every few seconds ("I'm on"). A laptop with
// the pairing code (the dicelink app) leaves a sealed hello there: a WebRTC offer. Dice shares its own
// screen (the whole DiceOS desktop is this page) and sound, answers, and from then on the picture goes
// straight to the laptop, encrypted, and the laptop's keys and mouse come back over the same line: on
// DiceOS they're typed in for real (Prism's virtual keyboard and mouse); in a browser, into this page.
//
// The pairing code is 16 random bytes made here. The mailbox address and the key that seals every message
// come from it (the same way as in dicelink: see its src/seal.js), so the website only sees scrambled bytes.
//
// Waking: when a laptop rings the doorbell, this PC (if it's only in standby) wakes the screen; and any Dice
// device you set to "Help wake" sends the PC a Wake-on-LAN packet if it's really off.
(function () {
  'use strict';
  const D = window.Dice;
  const LK = (D.link = {});
  const ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const enc = new TextEncoder(), dec = new TextDecoder();
  const real = () => !!(D.sys && D.sys.info && !D.sys.info.emulated);
  const hub = () => (D.onSite ? location.origin : (window.CATALOG && CATALOG.site) || 'https://djp7.pythonanywhere.com');
  const conf = () => { const s = D.state.link && typeof D.state.link === 'object' ? D.state.link : (D.state.link = {}); if (!Array.isArray(s.helps)) s.helps = []; if (!['sharp', 'smooth', 'saver'].includes(s.quality)) s.quality = 'sharp'; if (s.control === undefined) s.control = true; return s; };
  LK.conf = conf;

  // ---- the pairing code ----
  function b32(bytes) {
    let bits = 0, val = 0, out = '';
    for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += ABC[(val >>> (bits - 5)) & 31]; bits -= 5; } val &= 0xffff; }
    if (bits > 0) out += ABC[(val << (5 - bits)) & 31];
    return out;
  }
  function unb32(s) {
    const clean = String(s).toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-Z]/g, '');
    let bits = 0, val = 0; const out = [];
    for (const ch of clean) { const v = ABC.indexOf(ch); if (v < 0) return null; val = (val << 5) | v; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } val &= 0xfff; }
    return new Uint8Array(out);
  }
  LK.format = (bytes) => 'DL-' + b32(bytes).match(/.{1,5}/g).join('-');
  LK.parse = (text) => { const b = unb32(String(text || '').trim().replace(/^dl[-\s]*/i, '')); return b && b.length === 16 ? b : null; };
  const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');
  const joinBytes = (label, bytes) => { const a = enc.encode(label), out = new Uint8Array(a.length + bytes.length); out.set(a); out.set(bytes, a.length); return out; };
  const b64u = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = (s) => { const t = atob(String(s).replace(/-/g, '+').replace(/_/g, '/')); const u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
  // the mailbox's address and the sealing key, from the code
  async function keysOf(code) {
    const bytes = LK.parse(code);
    if (!bytes) throw new Error('That pairing code doesn\'t look right.');
    const id = hex(await crypto.subtle.digest('SHA-256', joinBytes('dicelink id', bytes))).slice(0, 32);
    const raw = await crypto.subtle.digest('SHA-256', joinBytes('dicelink key', bytes));
    const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    return { id, key };
  }
  LK.keysOf = keysOf;
  async function seal(key, obj) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj))));
    const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return b64u(out);
  }
  async function open(key, box) {
    try {
      const raw = unb64u(box);
      if (raw.length < 30) return null;
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, key, raw.subarray(12));
      return JSON.parse(dec.decode(pt));
    } catch (e) { return null; }
  }
  LK.seal = seal; LK.open = open;

  // ---- the website ----
  async function call(path, body) {
    const r = await fetch(hub() + path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) throw new Error((j && j.error) || 'The website answered ' + r.status + '.');
    return j;
  }

  // ---- this PC's own state, for the app ----
  const S = (LK.state = { running: false, me: null, after: 0, session: null, last: 0, error: '', wakeSeen: false, ice: null, iceAt: 0, shared: null });
  const tell = () => D.emit('link');
  LK.newCode = function () {
    const c = conf();
    c.code = LK.format(crypto.getRandomValues(new Uint8Array(16)));
    c.made = Date.now();
    D.save();
    S.me = null;
    if (S.session) end('A new pairing code was made.');
    tell();
    return c.code;
  };
  LK.name = () => conf().name || (D.sys && D.sys.info && D.sys.info.host) || (D.state.name && D.state.name !== 'player' ? D.state.name + '’s Dice PC' : 'Dice PC');
  LK.turn = function (on) {
    const c = conf();
    c.on = !!on;
    if (on && !c.code) LK.newCode();
    D.save();
    if (on) start(); else { stop(); if (S.session) end('DiceLink was turned off.'); LK.syncPrism(); }
    tell();
  };

  // ---- checking the mailbox ----
  let timer = 0;
  function start() { if (S.running) return; S.running = true; S.error = ''; tick(); }
  function stop() { S.running = false; clearTimeout(timer); }
  async function tick() {
    clearTimeout(timer);
    const c = conf();
    if (!S.running || !c.on || !c.code) { S.running = false; return; }
    try {
      if (!S.me || S.me.code !== c.code) S.me = Object.assign({ code: c.code }, await keysOf(c.code));
      // (asleep: "off" like a TV. The laptop then knows to ring the doorbell, and waits for the screen)
      const r = await call('/dice/link/' + S.me.id + '/recv?me=host&after=' + S.after + (S.wakeSeen ? '&wake=seen' : '') + (asleep() ? '&asleep=1' : ''));
      S.wakeSeen = false;
      S.after = Math.max(S.after, r.n || 0);
      S.last = Date.now(); S.error = '';
      // the doorbell: a laptop wants this PC on (DiceOS "off" like a TV: the screen comes back)
      if (r.wake) { S.wakeSeen = true; rang(r.at); }
      for (const m of r.msgs || []) {
        const x = await open(S.me.key, m.box);
        if (!x) continue;
        if (x.t === 'offer' && m.from === x.v) offer(x).catch((e) => reply(x.v, { t: 'no', why: e.message }));
        else if (x.t === 'bye' && S.session && S.session.v === x.v) end();
        else if (x.t === 'card?' && /^helper:/.test(m.from)) card(m.from);
      }
    } catch (e) { S.error = e.message || 'The website isn\'t answering.'; }
    tellPrism().catch(() => {});
    tell();
    timer = setTimeout(tick, S.session && S.session.state !== 'connected' ? 1200 : S.error ? 15000 : 4000);
  }
  const asleep = () => !!(D.standbyOn || (real() && D.sys.status && D.sys.status.standby));
  // someone rang: wake up (from "off" like a TV, or the sleep screen), ding-dong, and say so
  let lastRing = 0;
  function rang(at) {
    if (at && at === lastRing) return;
    lastRing = at || Date.now();
    if (D.standbyOn || D.asleep) D.wake();
    else if (real() && D.sys.status && D.sys.status.standby) D.sys.post('/api/power', { action: 'wake' });
    if (window.DiceSound) DiceSound.play('doorbell');
    D.toast({ icon: 'link', c: '#8fb6ff', title: 'DiceLink: someone rang the doorbell', text: 'A laptop wants to use ' + LK.name() + '. You\'ll be asked before it connects.' });
    D.emit('link-rang');
  }
  LK.rang = rang;
  // On DiceOS, Prism keeps the doorbell too: Chromium can slow this page right down while the screen is
  // off, but Prism always hears it, wakes the screen, and wakes the PCs this device helps.
  let told = '';
  async function tellPrism() {
    if (!real()) return;
    const c = conf();
    const helps = [];
    for (const h of c.helps) { try { helps.push({ id: (await keysOf(h.code)).id, mac: h.mac, name: h.name }); } catch (e) { /* a broken code: skip it */ } }
    const want = { action: 'doorbell', host: c.on && S.me ? S.me.id : '', helpers: helps, hid: helps.length ? helperId() : '', hub: hub() };
    const key = JSON.stringify(want);
    if (key === told) return;
    const r = await D.sys.post('/api/link', want).catch(() => null);
    if (r && r.ok) { told = key; LK.prism = true; } else LK.prism = false;
  }
  LK.syncPrism = () => { told = ''; return tellPrism(); };
  async function reply(to, obj) { if (S.me) await call('/dice/link/' + S.me.id + '/send', { to, from: 'host', box: await seal(S.me.key, obj) }).catch(() => {}); }
  // a Dice device at home asking how to wake this PC (it has the code too)
  async function card(to) {
    let info = null;
    if (real()) info = await D.sys.get('/api/link').catch(() => null);
    reply(to, { t: 'card', name: LK.name(), mac: info && info.card ? info.card.mac : null, wired: info && info.card ? info.card.wired : null, wol: info ? info.wol : 'unknown' });
  }
  async function ice() {
    if (!S.ice || Date.now() - S.iceAt > 30 * 60000) { S.ice = await call('/dice/link/ice').then((r) => r.ice).catch(() => [{ urls: ['stun:stun.l.google.com:19302'] }]); S.iceAt = Date.now(); }
    return S.ice;
  }

  // ---- showing this screen ----
  // The whole DiceOS desktop is this page, so sharing "this tab" shares the screen. On DiceOS it starts by
  // itself (Chromium is told to allow it); in a browser, someone at this computer presses Share first.
  async function capture() {
    if (S.shared && S.shared.getVideoTracks().some((t) => t.readyState === 'live')) return S.shared;
    const want = { video: { frameRate: { ideal: 60, max: 60 }, width: { ideal: 2560 }, height: { ideal: 1440 }, cursor: 'always' }, audio: { suppressLocalAudioPlayback: false },
      preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', systemAudio: 'include', monitorTypeSurfaces: 'include' };
    let stream;
    // with its sound if it can (some computers can't share sound: then just the picture)
    try { stream = await navigator.mediaDevices.getDisplayMedia(want); } catch (e) {
      if (e && e.name === 'NotAllowedError') throw e;
      stream = await navigator.mediaDevices.getDisplayMedia(Object.assign({}, want, { audio: false, systemAudio: 'exclude' }));
    }
    S.shared = stream;
    stream.getVideoTracks().forEach((t) => t.addEventListener('ended', () => { if (S.shared === stream) S.shared = null; if (S.session) end('Sharing this screen stopped.'); tell(); }));
    tell();
    return stream;
  }
  LK.share = () => capture();
  LK.unshare = () => { if (S.shared) S.shared.getTracks().forEach((t) => t.stop()); S.shared = null; if (S.session) end('Sharing stopped.'); tell(); };

  // how each picture setting goes out: sharp text, smooth movement, or less data
  const QUALITY = {
    sharp: { hint: 'detail', bitrate: 22e6, fps: 30, scale: 1, prefer: 'maintain-resolution' },
    smooth: { hint: 'motion', bitrate: 18e6, fps: 60, scale: 1, prefer: 'maintain-framerate' },
    saver: { hint: 'detail', bitrate: 2.5e6, fps: 24, scale: 1.5, prefer: 'balanced' },
  };
  async function setQuality(sess, q) {
    const Q = QUALITY[q] || QUALITY.sharp;
    sess.quality = q;
    const v = sess.pc.getSenders().find((s) => s.track && s.track.kind === 'video');
    if (!v) return;
    try { v.track.contentHint = Q.hint; } catch (e) { /* fine */ }
    try {
      const p = v.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].maxBitrate = Q.bitrate; p.encodings[0].maxFramerate = Q.fps; p.encodings[0].scaleResolutionDownBy = Q.scale;
      p.degradationPreference = Q.prefer;
      await v.setParameters(p);
    } catch (e) { /* some browsers won't: the picture still works */ }
  }

  async function picture(sess, on) {
    const v = sess.pc && sess.pc.getSenders().find((x) => x.track && x.track.kind === 'video');
    if (!v) return;
    try {
      const p = v.getParameters();
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings.forEach((e) => { e.active = on; });
      await v.setParameters(p);
    } catch (e) { /* this browser can't pause it: the picture just keeps coming */ }
  }

  // ---- a laptop says hello ----
  async function offer(x) {
    const c = conf();
    if (typeof x.sdp !== 'string') return;
    if (S.session && S.session.v !== x.v && S.session.state === 'connected') return reply(x.v, { t: 'no', why: LK.name() + ' is already being used from ' + (S.session.from || 'another laptop') + '.' });
    if (S.session) end();
    const sess = { v: x.v, from: String(x.from || 'a laptop').slice(0, 40), state: 'asking', started: Date.now(), quality: x.quality || c.quality };
    S.session = sess; tell();
    // someone at the PC can say yes or no (if you asked for that)
    if (c.ask) {
      await reply(x.v, { t: 'wait', why: 'asking' });
      const ok = await Promise.race([D.ask({ title: (sess.from || 'A laptop') + ' wants to use this PC', text: 'With DiceLink, from anywhere. They\'ll see the screen and can use the keyboard and mouse. Only say yes if it\'s you, or someone you trust.', buttons: [{ label: 'Let them in', value: true, go: true }, { label: 'No', value: false }] }), new Promise((r) => setTimeout(() => r(false), 30000))]);
      if (!ok) { S.session = null; tell(); return reply(x.v, { t: 'no', why: 'The person at the PC said no.' }); }
    }
    if (D.standbyOn || D.asleep) D.wake();
    else if (real() && D.sys.status && D.sys.status.standby) await D.sys.post('/api/power', { action: 'wake' }).catch(() => {});
    let stream;
    try { stream = await capture(); } catch (e) {
      S.session = null; tell();
      return reply(x.v, { t: 'no', why: real() ? 'DiceOS couldn\'t share its screen (' + (e.message || e.name) + '). Restart the desktop on the PC and try again.' : 'Someone at the PC has to press Share this screen in DiceLink first (a browser asks before sharing).' });
    }
    const pc = new RTCPeerConnection({ iceServers: await ice(), bundlePolicy: 'max-bundle' });
    sess.pc = pc;
    stream.getTracks().forEach((t) => pc.addTrack(t, stream));
    pc.ondatachannel = (e) => { const ch = e.channel; if (ch.label === 'in') sess.ch = ch; ch.onmessage = (m) => input(sess, m.data); if (ch.label === 'in') ch.onopen = () => { ch.send(JSON.stringify({ t: 'hello', name: LK.name() })); if (!c.control) ch.send(JSON.stringify({ t: 'note', text: 'You can watch, but control is off on this PC.' })); }; };
    pc.onconnectionstatechange = () => {
      const s = pc.connectionState;
      if (s === 'connected') { sess.state = 'connected'; sess.since = Date.now(); D.toast({ icon: 'link', c: '#8fb6ff', title: 'DiceLink: ' + sess.from + ' is using this PC', text: 'From far away. DiceLink, Disconnect ends it.' }); openInput(sess); tell(); }
      if (s === 'failed' && sess.state !== 'connected' && S.session === sess) D.toast({ icon: 'link', c: '#96969f', title: 'DiceLink: the line to ' + sess.from + ' didn\'t open', text: 'The two couldn\'t reach each other. ' + sess.from + ' is told why.' });
      if (s === 'failed' || s === 'closed') { if (S.session === sess) end(); }
    };
    await pc.setRemoteDescription({ type: 'offer', sdp: x.sdp });
    await setQuality(sess, sess.quality);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await new Promise((ok) => { if (pc.iceGatheringState === 'complete') return ok(); const t = setTimeout(ok, 3500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); ok(); } }); });
    sess.state = 'answered'; tell();
    // (and how big this screen is, so the laptop's pointer moves at the same speed in Control)
    await reply(x.v, { t: 'answer', sdp: pc.localDescription.sdp, name: LK.name(), screen: [Math.round(screen.width * devicePixelRatio), Math.round(screen.height * devicePixelRatio)] });
    // nobody came: let go
    setTimeout(() => { if (S.session === sess && sess.state !== 'connected') end(); }, 45000);
  }
  function end(why) {
    const sess = S.session;
    if (!sess) return;
    S.session = null;
    try { if (sess.ch && sess.ch.readyState === 'open') sess.ch.send(JSON.stringify({ t: 'bye', why: why || '' })); } catch (e) { /* gone */ }
    if (sess.ws) { try { sess.ws.close(); } catch (e) { /* gone */ } }
    setTimeout(() => { try { sess.pc && sess.pc.close(); } catch (e) { /* gone */ } }, 200);
    // in a browser, the screen stays shared for the next time until you press Stop; on DiceOS, it stops
    if (real() && S.shared) { S.shared.getTracks().forEach((t) => t.stop()); S.shared = null; }
    if (sess.state === 'connected') D.toast({ icon: 'link', c: '#8fb6ff', title: 'DiceLink: ' + sess.from + ' left', text: why || '' });
    tell();
  }
  LK.end = end;

  // ---- their keys and mouse ----
  function openInput(sess) {
    if (!real() || !D.sys.linkUrl) return;
    try {
      const ws = new WebSocket(D.sys.linkUrl());
      sess.ws = ws; sess.queue = [];
      ws.onopen = () => { (sess.queue || []).forEach((m) => ws.send(m)); sess.queue = null; };
      ws.onmessage = (e) => { let r; try { r = JSON.parse(e.data); } catch (x) { return; } if (r.ok === false && sess.ch && sess.ch.readyState === 'open') sess.ch.send(JSON.stringify({ t: 'note', text: r.error })); };
      ws.onclose = () => { if (sess.ws === ws) sess.ws = null; };
    } catch (e) { /* control won't work; the picture still does */ }
  }
  function input(sess, data) {
    let m;
    try { m = JSON.parse(data); } catch (e) { return; }
    if (!m || typeof m.t !== 'string') return;
    if (m.t === 'q') { setQuality(sess, String(m.q)); conf().quality = String(m.q); return; }
    // the laptop doesn't need the picture just now (it's controlling this screen from beside it, like
    // Deskflow, or seeing it through an HDMI capture adapter): send none until it asks again
    if (m.t === 'pic') { picture(sess, m.on !== false); return; }
    if (m.t === 'bye') { end(); return; }
    if (!conf().control) return;
    sess.lastInput = Date.now();
    if (real()) {
      const s = JSON.stringify(m);
      if (sess.ws && sess.ws.readyState === 1) sess.ws.send(s);
      else if (sess.queue) sess.queue.push(s);
      return;
    }
    inPage(m);
  }
  // In a browser, there's no real keyboard to type with: clicks and typing go into this page instead.
  let downAt = null;
  function inPage(m) {
    const x = Math.round((m.x || 0) * innerWidth), y = Math.round((m.y || 0) * innerHeight);
    if (m.t === 'b') {
      const el = document.elementFromPoint(x, y) || document.body;
      const o = { bubbles: true, cancelable: true, clientX: x, clientY: y, button: m.b === 2 ? 2 : m.b === 1 ? 1 : 0, view: window };
      if (m.d) { downAt = el; el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new MouseEvent('mousedown', o)); if (el.focus) el.focus(); }
      else { el.dispatchEvent(new PointerEvent('pointerup', o)); el.dispatchEvent(new MouseEvent('mouseup', o)); if (downAt === el || (downAt && downAt.contains(el))) el.dispatchEvent(new MouseEvent(m.b === 2 ? 'contextmenu' : 'click', o)); downAt = null; }
    } else if (m.t === 'w') {
      const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      let s = el; while (s && s !== document.body && !(s.scrollHeight > s.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(s).overflowY))) s = s.parentElement;
      if (s) s.scrollBy({ top: m.dy || 0, left: m.dx || 0 });
    } else if (m.t === 'k' && m.d) {
      const el = document.activeElement || document.body;
      const key = KEY_OF[m.c] || (m.c.startsWith('Key') ? m.c.slice(3).toLowerCase() : m.c.startsWith('Digit') ? m.c.slice(5) : m.c);
      const ev = new KeyboardEvent('keydown', { key, code: m.c, bubbles: true, cancelable: true });
      const go = el.dispatchEvent(ev);
      if (go && key.length === 1 && el.matches && el.matches('input, textarea, [contenteditable]')) document.execCommand('insertText', false, key);
      if (go && key === 'Backspace' && el.matches && el.matches('input, textarea')) document.execCommand('delete');
    } else if (m.t === 'txt') {
      const el = document.activeElement;
      if (el && el.matches && el.matches('input, textarea, [contenteditable]')) document.execCommand('insertText', false, String(m.s || ''));
    }
  }
  const KEY_OF = { Space: ' ', Enter: 'Enter', Backspace: 'Backspace', Tab: 'Tab', Escape: 'Escape', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: '\'', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`' };

  // ---- helping wake other PCs (a Dice device that stays on at home: your Raspberry Pi, say) ----
  LK.help = async function (code, name) {
    const k = await keysOf(code);
    const c = conf();
    if (c.code && LK.parse(c.code) && (await keysOf(c.code)).id === k.id) throw new Error('That\'s this PC\'s own code. Type it on another Dice device at home.');
    const helper = 'helper:' + b64u(crypto.getRandomValues(new Uint8Array(6)));
    await call('/dice/link/' + k.id + '/send', { to: 'host', from: helper, box: await seal(k.key, { t: 'card?' }) });
    // the PC answers with its network card's address (it has to be on now, at home)
    let got = null;
    for (let i = 0; i < 20 && !got; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const r = await call('/dice/link/' + k.id + '/recv?me=' + encodeURIComponent(helper)).catch(() => null);
      for (const m of (r && r.msgs) || []) { const x = await open(k.key, m.box); if (x && x.t === 'card') got = x; }
    }
    if (!got) throw new Error('The PC didn\'t answer. Turn DiceLink on there (and leave it on), then try again.');
    if (!got.mac) throw new Error(got.name + ' didn\'t say its network card (Wake-on-LAN needs DiceOS on a PC, plugged in with a cable).');
    c.helps = c.helps.filter((x) => x.mac !== got.mac).concat([{ name: name || got.name, code: LK.format(LK.parse(code)), mac: got.mac, wired: got.wired, wol: got.wol, at: Date.now() }]);
    D.save(); LK.syncPrism(); helping(); tell();
    return got;
  };
  LK.unhelp = (mac) => { const c = conf(); c.helps = c.helps.filter((x) => x.mac !== mac); D.save(); LK.syncPrism(); tell(); };
  const helperId = () => { const c = conf(); if (!c.hid) { c.hid = b64u(crypto.getRandomValues(new Uint8Array(6))); D.save(); } return c.hid; };
  let helpT = 0;
  async function helping() {
    clearTimeout(helpT);
    const c = conf();
    if (!c.helps.length || !real()) return;
    if (LK.prism) { helpT = setTimeout(helping, 60000); return; } // Prism is listening for these
    for (const h of c.helps) {
      try {
        const k = await keysOf(h.code);
        const r = await call('/dice/link/' + k.id + '/wake?helper=' + helperId());
        if (r.wake && r.at && r.at !== h.lastRing) {
          h.lastRing = r.at; h.woke = Date.now(); D.save();
          await D.sys.post('/api/link', { action: 'wake', mac: h.mac });
          D.toast({ icon: 'link', c: '#8fb6ff', title: 'DiceLink: waking ' + h.name, text: 'Someone far away rang its doorbell.' });
        }
      } catch (e) { /* next time */ }
    }
    helpT = setTimeout(helping, 12000);
  }
  LK.wakeNow = async (mac) => (real() ? D.sys.post('/api/link', { action: 'wake', mac }) : { ok: false, error: 'Waking another PC works on DiceOS.' });
  LK.hub = hub;

  // Prism heard a doorbell (this PC's, while the page was slowed down) or woke a PC this device helps
  D.on('link-ev', (ev) => {
    if (ev.t === 'rang') { S.wakeSeen = true; rang(ev.at); }
    if (ev.t === 'woke') { const h = conf().helps.find((x) => x.mac === ev.mac); if (h) { h.lastRing = ev.at; h.woke = Date.now(); D.save(); } D.toast({ icon: 'link', c: '#8fb6ff', title: 'DiceLink: waking ' + (ev.name || 'a PC'), text: 'Someone far away rang its doorbell.' }); tell(); }
  });
  // ring this PC's own doorbell, to try it (from the DiceLink app)
  LK.testBell = async function () {
    const c = conf();
    if (!c.on || !c.code) throw new Error('Turn DiceLink on first.');
    const k = await keysOf(c.code);
    await call('/dice/link/' + k.id + '/wake', {});
    clearTimeout(timer); timer = setTimeout(tick, 300);
  };
  // on at start, if it was on before
  setTimeout(() => { const c = conf(); if (c.on && c.code) start(); tellPrism().then(helping, helping); }, 2500);
})();
