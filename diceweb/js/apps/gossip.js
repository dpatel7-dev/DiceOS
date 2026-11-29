// gossip: private chat with your friends, as part of DiceOS.
//
// The OS version of gossip from the suite, with Pebble the penguin. It talks to the same relay as gossip
// in Terminal, with the same end-to-end encryption (js/gossipcrypto.js), so DiceOS and Terminal users chat
// with each other. The relay only ever sees sealed envelopes. Your keys stay on this computer.
// The People list holds only the people you add yourself. Someone new who writes to you shows up under
// "Wants to talk", where you can add or block them. Safety numbers let two people check nobody swapped a key.
// Text messages and servers (#rooms you're in) work here; files and calls are for gossip in Terminal.
(function () {
  'use strict';
  const D = window.Dice, h = D.h, esc = D.esc, S = D.S, G = D.G, C = window.GossipCrypto;
  const GS = (D.gossip = {});
  const KEY = 'dice-gossip';
  let V = null;
  try { V = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { V = null; }
  const fresh = () => ({ name: '', identity: null, relay: '', people: [], strangers: {}, rooms: [], chats: {}, unread: {}, blocked: [], changed: {} });
  V = Object.assign(fresh(), V || {});
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(V)); } catch (e) { /* full */ } };
  GS.v = () => V;
  const relayUrl = () => V.relay || (D.onSite ? location.origin + '/api' : 'https://djp7.pythonanywhere.com/api');
  const viaDice = () => D.sys && !D.sys.info.emulated && !D.onSite && !V.relay;
  const N = { state: 'off', token: null, online: new Set(), typing: {}, timer: 0, polling: false, open: false, err: '' };
  GS.net = N;

  // ---- talking to the relay -----------------------------------------------------------------------------------------
  async function post(m) {
    let r;
    if (viaDice()) r = await D.sys.post('/api/gossip', m);
    else { const res = await fetch(relayUrl(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(m) }); r = await res.json(); }
    if (!r || r.t === 'err') throw Object.assign(new Error((r && r.msg) || 'The relay didn\'t answer.'), { code: r && r.code });
    return r;
  }
  const call = (t, body) => post(Object.assign({ t, token: N.token }, body || {}));
  const set = (s, err) => { N.state = s; N.err = err || ''; D.emit('gossip'); };
  GS.signIn = async function (create) {
    if (!V.identity || !V.name) return;
    set('connecting');
    try {
      const hello = await post({ t: 'hello' });
      const res = await post({ t: 'auth', nonce: hello.nonce, name: V.name, ...C.bundleOf(V.identity), sig: await C.authProof(V.identity, String(hello.nonce), V.name), create: !!create, mode: 'live' });
      N.token = res.token;
      V.rooms = (res.rooms || []).map((r) => r.name);
      save(); set('online');
      await deliver(res.events);
      watch();
      poll();
      return res;
    } catch (e) {
      N.token = null;
      set('offline', e.code === 'name_taken' ? 'Someone already has the name ' + V.name + '.' : e.code === 'unknown_user' ? 'There\'s no account called ' + V.name + ' on this relay.' : /fetch|network|Failed/i.test(e.message) ? 'gossip\'s relay can\'t be reached from here.' : e.message);
      clearTimeout(N.timer); N.timer = setTimeout(() => GS.signIn(false), 20000);
      throw e;
    }
  };
  function poll() {
    clearTimeout(N.timer);
    if (N.state !== 'online') return;
    N.timer = setTimeout(async () => {
      try { const r = await call('poll'); await deliver(r.events); poll(); }
      catch (e) { if (e.code === 'bad_session' || /fetch|network/i.test(e.message)) GS.signIn(false).catch(() => {}); else poll(); }
    }, document.hidden ? 15000 : N.open ? 1500 : 5000);
  }
  async function watch() { try { const r = await call('watch', { names: V.people.map((p) => p.name) }); N.online = new Set(r.online || []); D.emit('gossip'); } catch (e) { /* later */ } }

  // ---- people and their keys (pinned the first time, warned about if they change) -----------------------------------
  const person = (n) => V.people.find((p) => p.name === n) || V.strangers[n] || null;
  async function lookup(name) {
    const r = await call('lookup', { name });
    const u = r.user;
    if (!(await C.validBundle(u))) throw new Error('Those keys don\'t check out.');
    return u;
  }
  async function peer(name, refresh) {
    let p = person(name);
    if (p && !refresh) return p;
    const u = await lookup(name);
    if (p && p.signPub !== u.signPub) { V.changed[name] = u; save(); D.emit('gossip'); return p; } // keep the old key until you trust the new one
    if (p) { p.dhPub = u.dhPub; save(); return p; }
    V.strangers[u.name] = { name: u.name, signPub: u.signPub, dhPub: u.dhPub };
    save();
    return V.strangers[u.name];
  }
  GS.add = async function (name) {
    name = String(name || '').trim().replace(/^@/, '').toLowerCase();
    if (!C.NAME_RE.test(name) || C.RESERVED.includes(name)) throw new Error('Usernames are 3 to 20 letters, numbers, _ and -.');
    if (name === V.name) throw new Error('That\'s you.');
    if (V.people.some((p) => p.name === name)) return name;
    const u = await lookup(name);
    V.people.push({ name: u.name, signPub: u.signPub, dhPub: u.dhPub, added: Date.now() });
    delete V.strangers[u.name];
    save(); watch(); D.emit('gossip');
    return u.name;
  };
  GS.trust = function (name) { const u = V.changed[name], p = V.people.find((x) => x.name === name); if (u && p) { p.signPub = u.signPub; p.dhPub = u.dhPub; } delete V.changed[name]; save(); D.emit('gossip'); };
  GS.block = async function (name) { if (!V.blocked.includes(name)) V.blocked.push(name); V.people = V.people.filter((p) => p.name !== name); delete V.strangers[name]; save(); try { await call('block', { name }); } catch (e) { /* noted here anyway */ } D.emit('gossip'); };

  // ---- messages -----------------------------------------------------------------------------------------------------
  const chat = (k) => V.chats[k] || (V.chats[k] = []);
  const keep = (k, msg) => { const L = chat(k); if (L.some((x) => x.id === msg.id)) return false; L.push(msg); L.sort((a, b) => a.ts - b.ts); if (L.length > 400) L.splice(0, L.length - 400); return true; };
  async function deliver(events) {
    if (!Array.isArray(events)) return;
    const acks = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      if (ev.t === 'msg') { if (await incoming(ev)) acks.push(ev.mid); }
      else if (ev.t === 'presence') { if (ev.online) N.online.add(ev.name); else N.online.delete(ev.name); D.emit('gossip'); }
      else if (ev.t === 'typing') { const k = ev.conv && ev.conv.startsWith('room:') ? '#' + ev.conv.slice(5) : '@' + ev.from; N.typing[k] = { who: ev.from, until: Date.now() + 4000 }; D.emit('gossip'); }
      else if (ev.t === 'renamed') { const p = person(ev.from); if (p) p.name = ev.to; if (V.chats['@' + ev.from]) { V.chats['@' + ev.to] = V.chats['@' + ev.from]; delete V.chats['@' + ev.from]; } save(); D.emit('gossip'); }
      else if (ev.t === 'signed_out') { N.token = null; set('offline', 'Signed out from another place.'); }
    }
    if (acks.length) call('got', { mids: acks }).catch(() => {});
  }
  async function incoming(m) {
    const env = m.env, from = env && env.from;
    if (!from || V.blocked.includes(from)) return true;
    let k;
    if (String(env.conv).startsWith('dm:')) { if (env.conv !== C.dmConv(from, V.name)) return true; k = '@' + from; }
    else if (String(env.conv).startsWith('room:')) k = '#' + env.conv.slice(5);
    else return true;
    if (chat(k).some((x) => x.id === env.id)) return true;
    let p;
    try { p = await peer(from); } catch (e) { return false; } // can't fetch their key now: leave it on the relay
    let payload;
    try { payload = await C.open({ identity: V.identity, me: V.name, env, senderSignPub: p.signPub }); }
    catch (e) {
      if (e.code === 'not_for_me') return true;
      if (e.code === 'bad_signature') { try { await peer(from, true); } catch (er) { /* stay */ } keep(k, { id: env.id, from: '', ts: env.ts, sys: 'A message from ' + from + ' couldn\'t be checked, so it was hidden.' }); save(); D.emit('gossip'); return true; }
      return true;
    }
    const ts = Number.isSafeInteger(m.ts) ? m.ts : env.ts;
    if (payload && payload.call) { if (payload.call.kind === 'offer' || payload.call.type === 'offer') keep(k, { id: env.id, from: '', ts, sys: from + ' called. Calls are in gossip in Terminal.' }); }
    else if (payload && payload.watch) return true;
    else if (payload && payload.file) keep(k, { id: env.id, from, ts, sys: from + ' sent a file (' + String(payload.file.name || 'a file').slice(0, 80) + '). Files are in gossip in Terminal for now.' });
    else if (payload && payload.chunk) return true;
    else if (payload && typeof payload.text === 'string' && payload.text.trim()) keep(k, { id: env.id, from, ts, text: payload.text.slice(0, 4000) });
    else return true;
    delete N.typing[k];
    if (GS.viewing !== k) {
      V.unread[k] = (V.unread[k] || 0) + 1;
      if (payload.text) D.notify({ icon: 'friends', c: '#7cc4ff', title: (k.startsWith('#') ? from + ' in ' + k : from), text: payload.text.slice(0, 140), app: 'gossip' });
    }
    save(); D.emit('gossip');
    return true;
  }
  GS.send = async function (k, text) {
    text = String(text || '').trim().slice(0, 4000);
    if (!text) return;
    const id = C.randomId(), ts = Date.now(), msg = { id, from: V.name, ts, text, mine: true, state: 'sending' };
    keep(k, msg); save(); D.emit('gossip');
    try {
      let recipients, conv;
      if (k.startsWith('@')) {
        const name = k.slice(1);
        if (V.changed[name]) throw new Error(name + '\'s security key changed. Check your safety numbers, then press Trust.');
        const p = await peer(name);
        recipients = [{ name: p.name, dhPub: p.dhPub }]; conv = C.dmConv(V.name, p.name);
      } else {
        const room = k.slice(1), r = await call('members', { room });
        recipients = [];
        for (const u of r.members || []) { if (u.name === V.name || !(await C.validBundle(u))) continue; const p = person(u.name); if (p && p.signPub !== u.signPub) continue; recipients.push({ name: u.name, dhPub: u.dhPub }); }
        conv = 'room:' + room;
      }
      const env = await C.seal({ identity: V.identity, from: V.name, conv, recipients, payload: { text }, id, ts });
      const r = await call('send', { env });
      msg.state = 'sent'; if (r.ts) msg.ts = r.ts;
    } catch (e) { msg.state = 'failed'; msg.why = e.message; }
    save(); D.emit('gossip');
  };
  GS.typing = function (k) { if (N.state !== 'online') return; const conv = k.startsWith('@') ? C.dmConv(V.name, k.slice(1)) : 'room:' + k.slice(1); call('typing', { conv }).catch(() => {}); };
  GS.start = async function (name) {
    name = String(name || '').trim().replace(/^@/, '').toLowerCase();
    if (!C.NAME_RE.test(name) || C.RESERVED.includes(name)) throw new Error('Usernames are 3 to 20 letters, numbers, _ and -, starting with a letter or number.');
    V.identity = V.identity || await C.createIdentity();
    V.name = name; save();
    try { await GS.signIn(true); } catch (e) { if (e.code === 'name_taken' || e.code === 'bad_name') { V.name = ''; save(); } throw e; }
  };
  GS.leave = function () { clearTimeout(N.timer); if (N.token) call('bye').catch(() => {}); V = fresh(); save(); N.token = null; set('off'); };
  // signed in already: keep listening from start-up, so messages arrive even with the app closed
  if (V.identity && V.name && C) setTimeout(() => GS.signIn(false).catch(() => {}), 3000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && N.state === 'online') poll(); });

  // ---- the app: gossip's own look, as in a terminal (gossip/src/theme.js, Arctic or Daylight, and Pebble) ------------
  const THEME = {
    arctic: { bg: '#0f131c', fg: '#e8edf5', accent: '#7cc7ff', accent2: '#ffb86b', border: '#4a566e', dim: '#8a94a8', ok: '#7ddba3', warn: '#f6c177', err: '#ff7b8a', server: '#7fe3d4', link: '#9db8ff', names: ['#7cc7ff', '#ffb86b', '#7ddba3', '#c6a0f6', '#f5a3c7', '#7fe3d4', '#f6c177', '#9db8ff'] },
    daylight: { bg: '#f7f5f0', fg: '#1c2230', accent: '#0b6bcb', accent2: '#c2410c', border: '#aeb7c4', dim: '#5f6b7a', ok: '#15803d', warn: '#a16207', err: '#b91c1c', server: '#0f766e', link: '#1d4ed8', names: ['#0b6bcb', '#c2410c', '#15803d', '#7e22ce', '#be185d', '#0f766e', '#a16207', '#4338ca'] },
  };
  const INK = { B: '#567ab0', D: '#3a5480', W: '#f4f7fc', w: '#d6deeb', O: '#ffb048', o: '#e48a34', E: '#1a1e2a', R: '#ff707a', r: '#d45262' };
  const FRONT = ['......BBBB......', '....BBBBBBBB....', '...BBBBBBBBBB...', '..BBWWWBBWWWBB..', '..BWWEWWWWEWWB..', '..BWWWWOOWWWWB..', '..BBWWWooWWWBB..', '...RRRRRRRRRR...', '..BBrRWWWWWWBB..', '.BBBRRWWWWWWBBB.', 'BBB.RWWWWWWW.BBB', 'BB..WWWWWWWW..BB', '....BWWWWWWB....', '....BBwwwwBB....', '...OOOBBBBOOO...', '..OOOO....OOOO..'];
  const UP = ['......BBBB......', '....BBBBBBBB....', '...BBBBBBBBBB...', '..BBWWWBBWWWBB..', '..BWWEWWWWEWWB..', '..BWWWWOOWWWWB..', 'B.BBWWWooWWWBB.B', 'BB.RRRRRRRRRR.BB', '.BBBrRWWWWWWBBB.', '..BBRRWWWWWWBB..', '...BRWWWWWWWB...', '....WWWWWWWW....', '....BWWWWWWB....', '....BBwwwwBB....', '...OOOBBBBOOO...', '..OOOO....OOOO..'];
  function pebble(px, grid) {
    const c = document.createElement('canvas'); c.width = 16; c.height = 16; c.className = 'gs-peb';
    const g = c.getContext('2d');
    (grid || FRONT).forEach((row, y) => [...row].forEach((ch, x) => { if (INK[ch]) { g.fillStyle = INK[ch]; g.fillRect(x, y, 1, 1); } }));
    c.style.width = c.style.height = px + 'px';
    return c;
  }
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const nameInk = (T, n) => T.names[[...String(n)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % T.names.length];
  const host = () => { try { return new URL(relayUrl()).host; } catch (e) { return 'the relay'; } };
  D.register({ id: 'gossip', mount(root, ctx) {
    root.classList.add('gossip', 'gs-term');
    N.open = true;
    let k = null, menu = false, dance = 0;
    const T = () => THEME[D.night() ? 'arctic' : 'daylight'];
    const theme = () => { const t = T(); Object.entries({ bg: t.bg, fg: t.fg, accent: t.accent, accent2: t.accent2, border: t.border, dim: t.dim, ok: t.ok, warn: t.warn, err: t.err, server: t.server, link: t.link }).forEach(([n, v]) => root.style.setProperty('--g-' + n, v)); };
    theme();
    const offLook = D.on('look', () => { theme(); paint(); });
    const paint = () => (V.identity && V.name ? main() : welcome());
    // first time: like gossip's own first run
    function welcome() {
      root.innerHTML = '<div class="gs-first"><p><b class="gs-a">gossip</b> <span class="gs-d">v0.11.0</span></p><p><b>Welcome - let\'s get you set up.</b></p><p class="gs-a2">One quick question.</p><br>' +
        '<form class="gs-start"><p><b>Pick a username.</b>  <span class="gs-d">3-20 characters: a-z, 0-9, _ and -</span></p><label class="gs-prompt"><span class="gs-ac2">› </span><input data-nav data-key="gs:name" maxlength="20" autocomplete="off" spellcheck="false" aria-label="Pick a username"></label>' +
        '<p class="gs-d gs-hint">Already use gossip in Terminal? Pick a new name for this computer (like yourname-pi): each computer has its own keys.</p><p class="gs-err" role="alert"></p></form>' +
        '<details class="gs-relay"><summary class="gs-d">A different relay</summary><label class="gs-prompt"><span class="gs-ac2">› </span><input data-nav data-key="gs:relay" placeholder="' + esc(relayUrl()) + '"></label></details></div>';
      const f = root.querySelector('form'), inp = f.querySelector('input');
      f.onsubmit = async (e) => {
        e.preventDefault();
        const r = root.querySelector('.gs-relay input').value.trim(); V.relay = r ? r.replace(/\/+$/, '').replace(/(\/api)?$/, '/api') : ''; save();
        f.querySelector('.gs-err').textContent = 'Making your keys and signing in…';
        try { await GS.start(inp.value); paint(); }
        catch (er) { f.querySelector('.gs-err').textContent = N.err || er.message; }
      };
      setTimeout(() => inp.focus(), 50);
    }
    // the chat screen: like gossip's in a terminal (boxes, PEOPLE and SERVERS, Pebble, the log, the line you type on)
    function chats() {
      const wants = Object.keys(V.chats).filter((x) => x.startsWith('@') && !V.people.some((p) => '@' + p.name === x) && !V.blocked.includes(x.slice(1)) && V.chats[x].some((m) => !m.mine));
      const people = V.people.slice().sort((a, b) => (N.online.has(b.name) - N.online.has(a.name)) || a.name.localeCompare(b.name)).map((p) => '@' + p.name);
      return { wants, people, rooms: V.rooms.map((r) => '#' + r) };
    }
    function main() {
      const t = T();
      if (!root.querySelector('.gs-frame')) {
        root.innerHTML = '<div class="gs-frame"><aside class="gs-box gs-left"><span class="gs-title gs-a">gossip</span><div class="gs-lists"></div><div class="gs-pebble"><i class="gs-note l">♪</i><i class="gs-note r">♫</i></div></aside>' +
          '<section class="gs-box gs-right"><span class="gs-title gs-head"></span><div class="gs-warn" hidden></div><div class="gs-log" aria-live="polite"></div><p class="gs-typing gs-d"></p>' +
          '<form class="gs-compose"><span class="gs-ac2">› </span><input data-nav data-key="gs:msg" autocomplete="off" spellcheck="false" aria-label="Message"></form></section></div>' +
          '<footer class="gs-foot"><span class="gs-d">↑↓ chats · tab menu · enter send · pgup/pgdn scroll</span><span class="gs-me"></span></footer><div class="gs-menu" hidden></div>';
        root.querySelector('.gs-pebble').appendChild(pebble(120));
        // like the terminal: tab opens the menu and the line you type on keeps the keyboard
        root.querySelector('.gs-frame').addEventListener('keydown', (e) => { if (e.key === 'Tab' && !e.target.closest('.gs-compose')) { e.preventDefault(); e.stopPropagation(); openMenu(); } });
        setTimeout(() => { const i = root.querySelector('.gs-compose input'); if (i && root.isConnected) i.focus(); }, 60);
        const inp = root.querySelector('.gs-compose input');
        root.querySelector('.gs-compose').onsubmit = (e) => { e.preventDefault(); command(inp.value); inp.value = ''; };
        let typedAt = 0;
        inp.oninput = () => { if (k && Date.now() - typedAt > 2500) { typedAt = Date.now(); GS.typing(k); } };
        inp.onkeydown = (e) => {
          if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); openMenu(); return; }
          if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !inp.value) { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); return; }
          if (e.key === 'PageUp' || e.key === 'PageDown') { e.preventDefault(); const l = root.querySelector('.gs-log'); l.scrollTop += (e.key === 'PageDown' ? 1 : -1) * l.clientHeight * 0.8; }
        };
      }
      const me = root.querySelector('.gs-me');
      me.innerHTML = '<span style="color:' + (N.state === 'online' ? t.ok : N.state === 'connecting' ? t.warn : t.err) + '">●</span> <span></span> <span class="gs-d">· ' + esc(host()) + '</span>';
      me.children[1].textContent = V.name;
      side(); talk();
    }
    function side() {
      const t = T(), box = root.querySelector('.gs-lists'), c = chats();
      box.innerHTML = '';
      const row = (key, label, mark, ink) => {
        const b = h('<button class="gs-row' + (key === k ? ' on' : '') + '" data-nav data-key="gs:' + esc(key) + '"><span class="gs-ptr">' + (key === k ? '›' : ' ') + '</span> <span class="gs-mark"></span> <span class="gs-nm"></span>' + (V.unread[key] ? ' <span class="gs-un">' + V.unread[key] + '</span>' : '') + '</button>');
        b.querySelector('.gs-mark').textContent = mark; b.querySelector('.gs-mark').style.color = ink || '';
        b.querySelector('.gs-nm').textContent = label;
        b.onclick = () => pick(key);
        return b;
      };
      const head = (txt) => box.appendChild(h('<p class="gs-h">' + esc(txt) + '</p>'));
      const plus = (txt, fn, key) => { const b = h('<button class="gs-row gs-plus" data-nav data-key="gs:' + key + '"><span class="gs-ptr"> </span> + <span></span></button>'); b.querySelector('span:last-child').textContent = txt; b.onclick = fn; box.appendChild(b); };
      if (c.wants.length) { head('WANTS TO TALK'); c.wants.forEach((x) => box.appendChild(row(x, x.slice(1), '?', t.warn))); box.appendChild(h('<br>')); }
      head('PEOPLE');
      if (!c.people.length) box.appendChild(h('<p class="gs-d gs-none">  nobody yet</p>'));
      c.people.forEach((x) => { const on = N.online.has(x.slice(1)); box.appendChild(row(x, x.slice(1), on ? '●' : '○', on ? t.ok : t.dim)); });
      plus('Add a person', () => addPerson(), 'add');
      box.appendChild(h('<br>'));
      head('SERVERS');
      c.rooms.forEach((x) => box.appendChild(row(x, x.slice(1), '#', t.server)));
      plus('Join or create', () => D.toast({ icon: 'friends', c: t.accent, title: 'Servers', text: 'Join or make one in gossip in Terminal (/servers): it shows up here.' }), 'join');
      box.appendChild(h('<br>'));
      const m = h('<button class="gs-row gs-plus" data-nav data-key="gs:menu"><span class="gs-ptr"> </span> ≡ Menu<span class="gs-tab">tab</span></button>');
      m.onclick = openMenu;
      box.appendChild(m);
    }
    function pick(key) { k = key; V.unread[key] = 0; save(); paint(); setTimeout(() => { const i = root.querySelector('.gs-compose input'); if (i) i.focus(); }, 20); }
    function step(d) { const c = chats(), all = c.wants.concat(c.people, c.rooms); if (!all.length) return; const i = all.indexOf(k); pick(all[(i + d + all.length) % all.length] || all[0]); }
    async function addPerson() {
      const r = await D.ask({ title: 'Add a person', text: 'Their gossip username. Only people you add are in your People.', input: { label: 'Username', placeholder: 'maya' }, buttons: [{ label: 'Add', value: true, go: true }, { label: 'Cancel', value: false }] });
      if (!r || !r.ok) return;
      try { const n = await GS.add(r.value); pick('@' + n); } catch (er) { D.toast({ icon: 'friends', c: T().err, title: 'Couldn\'t add them', text: er.message }); }
    }
    // a few of gossip's slash commands work here too
    function command(v) {
      v = String(v || '').trim();
      if (!v) return;
      if (v === '/dance') { dance = Date.now() + 2600; paintPebble(); return; }
      if (/^\/(add|to)\s+@?\S+/.test(v)) { const n = v.split(/\s+/)[1]; if (v.startsWith('/add')) GS.add(n).then((x) => pick('@' + x)).catch((er) => D.toast({ icon: 'friends', c: T().err, title: 'Couldn\'t add them', text: er.message })); else pick((n.startsWith('#') ? '' : '@') + n.replace(/^@/, '')); return; }
      if (v === '/help' || v === '/menu') return openMenu();
      if (/^@\S+\s/.test(v)) { const n = v.slice(1).split(/\s/)[0]; GS.send('@' + n, v.slice(n.length + 2)); pick('@' + n); return; }
      if (!k) { D.toast({ icon: 'friends', c: T().accent, title: 'Who to?', text: 'Pick someone on the left (↑↓), or type @name hello.' }); return; }
      GS.send(k, v);
    }
    function openMenu() {
      const box = root.querySelector('.gs-menu'), t = T();
      menu = !menu;
      box.hidden = !menu;
      if (!menu) { const i = root.querySelector('.gs-compose input'); if (i) i.focus(); return; }
      const name = k && k.slice(1), isDm = k && k.startsWith('@');
      const real = D.sys && D.sys.info && !D.sys.info.emulated && D.suiteReal;
      const items = [['Add a person', addPerson]].concat(isDm && !V.people.some((p) => p.name === name) ? [['Add ' + name + ' to your People', () => GS.add(name).then(paint).catch((er) => D.toast({ icon: 'friends', c: t.err, title: 'Couldn\'t add them', text: er.message }))]] : []).concat(isDm ? [['Safety number with ' + name, async () => { const p = person(name); if (!p) return; const n = await C.safetyNumber(V.identity.signPub, p.signPub); D.ask({ title: 'Your safety number with ' + name, text: n + '\n\nCompare it with theirs (in gossip: verify ' + V.name + '). The same numbers mean nobody in between swapped a key.', buttons: [{ label: 'OK', value: true, go: true }] }); }],
        ['Block ' + name, () => D.ask({ title: 'Block ' + name + '?', text: 'Their messages stop arriving, and they\'re taken off your People.', buttons: [{ label: 'Block', value: true, danger: true, go: true }, { label: 'Never mind', value: false }] }).then((ok) => { if (ok) { GS.block(name); k = null; paint(); } })]] : []).concat([['Dance, Pebble', () => { dance = Date.now() + 2600; paintPebble(); }]]).concat(real ? [['Open gossip in Terminal (files, calls, servers)', () => D.suiteReal('gossip')]] : []).concat([['Sign out of this computer', () => D.ask({ title: 'Sign out of gossip here?', text: 'This computer forgets your keys and chats. Your account stays on the relay.', buttons: [{ label: 'Sign out', value: true, danger: true, go: true }, { label: 'Cancel', value: false }] }).then((ok) => { if (ok) { GS.leave(); paint(); } })]]);
      box.innerHTML = '<p class="gs-a">Menu</p>';
      items.forEach(([label, fn], i) => { const b = h('<button class="gs-row" data-nav data-key="gs:m' + i + '"><span class="gs-ptr"></span> <span></span></button>'); b.querySelector('span:last-child').textContent = label; b.onclick = () => { menu = false; box.hidden = true; fn(); }; box.appendChild(b); });
      box.appendChild(h('<p class="gs-d">esc closes</p>'));
      box.onkeydown = (e) => {
        if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); openMenu(); }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); const all = [...box.querySelectorAll('button')], i = all.indexOf(document.activeElement); all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length].focus(); }
      };
      setTimeout(() => { const f = box.querySelector('button'); if (f) f.focus(); }, 20);
      box.style.borderColor = t.border;
    }
    function paintPebble() {
      const p = root.querySelector('.gs-pebble');
      if (!p) return;
      const up = dance > Date.now() && Math.floor(Date.now() / 260) % 2;
      p.querySelector('canvas').replaceWith(pebble(120, up ? UP : FRONT));
      p.classList.toggle('dancing', dance > Date.now());
    }
    function talk() {
      const t = T(), box = root.querySelector('.gs-right');
      GS.viewing = k;
      const head = box.querySelector('.gs-head'), input = box.querySelector('.gs-compose input');
      const log = box.querySelector('.gs-log'), stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
      const warn = box.querySelector('.gs-warn');
      if (!k) {
        head.innerHTML = '<span class="gs-d">nobody picked</span>';
        input.placeholder = 'Message someone: @name hello';
        log.innerHTML = '<p class="gs-d">Pick someone on the left (↑↓), or add a friend by their username. Only people you add are here.</p>';
        warn.hidden = true;
        return;
      }
      const name = k.slice(1), isDm = k.startsWith('@'), on = N.online.has(name);
      head.innerHTML = isDm ? '<span style="color:' + nameInk(t, name) + '">@' + esc(name) + '</span> <span class="gs-d">' + (on ? '<span style="color:' + t.ok + '">●</span> online' : '○ offline') + '</span>' : '<span style="color:' + t.server + '">#' + esc(name) + '</span>';
      input.placeholder = 'Message ' + (isDm ? name : '#' + name);
      warn.hidden = !V.changed[name];
      if (V.changed[name]) { warn.innerHTML = '<span style="color:' + t.warn + '">! ' + esc(name) + '\'s security key changed.</span> <span class="gs-d">That happens when they reinstall gossip, or (rarely) when someone is pretending. Compare safety numbers, then </span><button class="gs-btn">trust it</button>'; warn.querySelector('button').onclick = () => { GS.trust(name); paint(); }; }
      log.innerHTML = '';
      (V.chats[k] || []).forEach((m) => {
        const line = document.createElement('p');
        line.className = 'gs-line';
        if (m.sys) { line.innerHTML = '<span class="gs-d">' + esc(clock(m.ts)) + '  * </span><span class="gs-d"></span>'; line.lastChild.textContent = m.sys; log.appendChild(line); return; }
        const who = m.mine ? 'you' : m.from;
        line.innerHTML = '<span class="gs-t"></span>  <b></b><span class="gs-d">:</span> <span class="gs-tx"></span>' + (m.mine && m.state === 'sending' ? ' <span class="gs-d">…</span>' : m.state === 'failed' ? ' <span style="color:' + t.err + '">not sent (click to try again)</span>' : '');
        line.querySelector('.gs-t').textContent = clock(m.ts).padStart(8);
        line.querySelector('b').textContent = who; line.querySelector('b').style.color = m.mine ? '' : nameInk(t, m.from);
        line.querySelector('.gs-tx').textContent = m.text;
        if (m.state === 'failed') line.onclick = () => { V.chats[k] = V.chats[k].filter((x) => x !== m); GS.send(k, m.text); };
        log.appendChild(line);
      });
      if (!(V.chats[k] || []).length) log.appendChild(h('<p class="gs-d">Say hi. What you send is sealed on this computer and opened only on theirs.</p>'));
      if (stick) log.scrollTop = log.scrollHeight;
      const ty = N.typing[k];
      box.querySelector('.gs-typing').textContent = ty && ty.until > Date.now() ? ty.who + ' is typing…' : '';
    }
    const off = D.on('gossip', () => { if (root.isConnected) paint(); });
    const offGo = D.on('gossip:go', (a) => { if (typeof a === 'string' && /^[@#]/.test(a)) pick(a); });
    if (ctx.arg && typeof ctx.arg === 'string' && /^[@#]/.test(ctx.arg)) k = ctx.arg;
    paint();
    if (V.identity && N.state !== 'online' && N.state !== 'connecting') GS.signIn(false).then(paint).catch(paint);
    else poll();
    const tick = setInterval(() => { if (k && N.typing[k] && N.typing[k].until < Date.now()) { delete N.typing[k]; talk(); } if (dance) { paintPebble(); if (dance < Date.now()) dance = 0; } }, 260);
    ctx.legend([]);
    return { unmount() { N.open = false; GS.viewing = null; off(); offGo(); offLook(); clearInterval(tick); } };
  } });
})();
