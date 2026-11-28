// Axiom's calendar (2.7): Day, Week, Month and List views of everything on your plate. That's
// your own events (one-off or repeating), the calendars you bring in (an .ics file, or a webcal://
// or https:// link that stays up to date), your classes and what's due. You can:
//   - add events in plain words ("Soccer every Tuesday at 5pm") or with the full form;
//   - click an empty time to make an event there, drag one to move it, drag its bottom edge for longer;
//   - get a reminder before an event, search every calendar, and save yours as an .ics file.
// The know-how (reading .ics files, repeats, plain words) is js/callogic.js. Your own events are kept
// with Axiom; calendars you bring in are kept on their own (they can be big), so saving stays quick.
// D.axiom is how the rest of Dice reads it: Deuce ("what's on my calendar tomorrow?"), Search, Dice Home.
(function () {
  'use strict';
  const D = window.Dice, C = window.DiceCal, L = D.L, h = D.h, esc = D.esc;
  if (!C) return;
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const two = (n) => String(n).padStart(2, '0');
  const PALETTE = ['#6fa8c9', '#9b8ad8', '#d47a9a', '#8fb67c', '#f0945a', '#c05a3e', '#5ab0a5', '#b08a5a'];
  const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const timeWords = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const dayWords = (key, o) => C.toDate(key).toLocaleDateString([], o || { weekday: 'long', month: 'long', day: 'numeric' });
  const todayKey = () => C.dayKey(new Date());

  // ---- where everything is kept ----
  function data() {
    const a = D.state.axiom || (D.state.axiom = { classes: [], tasks: [], notes: [], theme: 'dawn' });
    if (!Array.isArray(a.events)) a.events = [];
    if (!Array.isArray(a.cals) || !a.cals.length) a.cals = [{ id: 'mine', name: 'My calendar', color: '#d4a857', kind: 'mine', show: true }];
    if (!a.calShow) a.calShow = { classes: true, tasks: true };
    return a;
  }
  // calendars you bring in: { calId: [events] }, kept apart from the rest of Dice's state
  const EXT_KEY = () => (D.stateKey || 'diceweb') + '-cals';
  let EXT = null;
  function ext() {
    if (EXT) return EXT;
    try { EXT = JSON.parse(localStorage.getItem(EXT_KEY()) || '{}') || {}; } catch (e) { EXT = {}; }
    return EXT;
  }
  function saveExt() { try { localStorage.setItem(EXT_KEY(), JSON.stringify(ext())); } catch (e) { D.toast({ icon: 'bell', c: '#e0775a', title: 'Axiom', text: 'There\'s no room left to keep that calendar on this computer.' }); } }
  const writable = (cal) => cal && (cal.kind === 'mine' || cal.kind === 'own');
  const calOf = (id) => data().cals.find((c) => c.id === id);

  // ---- everything on the calendar between two days (keys, both included) ----
  function items(fromKey, toKey, opts) {
    const A = data(), out = [];
    opts = opts || {};
    A.cals.forEach((cal) => {
      if (!cal.show && !opts.all) return;
      const list = writable(cal) ? A.events.filter((e) => (e.cal || 'mine') === cal.id) : ext()[cal.id] || [];
      list.forEach((ev) => C.occurrences(ev, fromKey, toKey).forEach((o) => out.push({
        id: ev.id + '@' + C.stamp(o.start), ev, cal, kind: 'event', title: ev.title, start: o.start, end: o.end, allDay: !!ev.allDay, where: ev.where || '', color: ev.color || cal.color, ro: !writable(cal),
      })));
    });
    // your classes, at their times
    if (A.calShow.classes || opts.all) {
      for (let k = fromKey, n = 0; k <= toKey && n < 62; k = C.addDays(k, 1), n++) {
        L.classesOn(A.classes, k).forEach((s) => {
          const d = C.toDate(k);
          out.push({ id: 'class:' + s.cls.id + '@' + k + s.start, kind: 'class', cls: s.cls, title: s.cls.name, start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, s.from), end: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, s.to), allDay: false, where: s.cls.room || '', color: s.cls.color, ro: true });
        });
      }
    }
    // what's due
    if (A.calShow.tasks || opts.all) {
      A.tasks.forEach((t) => {
        if (!t.due || t.due < fromKey || t.due > toKey) return;
        const c = A.classes.find((x) => x.id === t.classId), d = C.toDate(t.due);
        const at = t.time ? new Date(d.getFullYear(), d.getMonth(), d.getDate(), +t.time.slice(0, 2), +t.time.slice(3, 5)) : d;
        out.push({ id: 'task:' + t.id, kind: 'task', task: t, title: t.title, start: at, end: t.time ? new Date(at.getTime() + 30 * 60000) : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1), allDay: !t.time, where: '', color: c ? c.color : '#d4a857', ro: true, done: !!t.done });
      });
    }
    // by day; on each day, all-day things first, then by time
    return out.sort((a, b) => C.dayKey(a.start).localeCompare(C.dayKey(b.start)) || (b.allDay - a.allDay) || (a.start - b.start) || a.title.localeCompare(b.title));
  }

  // ---- reminders: a little before an event (while Dice is open) ----
  const told = {};
  let soonAt = 0, soon = [];
  setInterval(() => {
    if (!D.state || !D.state.axiom) return;
    const now = Date.now();
    if (now - soonAt > 5 * 60000) { soonAt = now; const t = todayKey(); soon = items(t, C.addDays(t, 1)).filter((x) => x.kind === 'event' && x.ev.remind !== undefined && x.ev.remind !== null && (x.cal.kind !== 'link' || x.cal.alerts)); }
    soon.forEach((x) => {
      const at = x.allDay ? new Date(x.start.getFullYear(), x.start.getMonth(), x.start.getDate(), 9) - x.ev.remind * 60000 : x.start - x.ev.remind * 60000;
      if (told[x.id] || now < at || now - at > 10 * 60000) return;
      told[x.id] = true;
      const mins = Math.round((x.start - now) / 60000);
      D.notify({ icon: 'bell', c: x.color, title: x.title, text: x.allDay ? 'Today' + (x.where ? ', ' + x.where : '') : (mins > 1 ? 'In ' + mins + ' minutes' : 'Starting now') + ', at ' + timeWords(x.start) + (x.where ? ', ' + x.where : '') + '.' });
    });
  }, 20000);

  // ---- calendars from elsewhere: a file, or a link that's checked again every few hours ----
  async function fetchCal(url) {
    const u = C.webcal(url);
    if (!u) throw new Error('That isn\'t a web address.');
    // DiceOS fetches it itself
    if (D.sys && !D.sys.info.emulated) { const r = await D.sys.get('/api/calendar?url=' + encodeURIComponent(u)); if (r && r.ok) return r.text; if (r && r.error) throw new Error(r.error); }
    // the calendar site might let a page fetch it
    try { const r = await fetch(u, { cache: 'no-store' }); if (r.ok) { const t = await r.text(); if (/BEGIN:VCALENDAR/i.test(t.slice(0, 4000))) return t; } } catch (e) { /* most don't */ }
    // DiceWeb on the website: the website fetches it
    if (D.onSite) {
      const r = await fetch('/dice/ical?url=' + encodeURIComponent(u)).then((x) => x.json()).catch(() => null);
      if (r && r.ok) return r.text;
      throw new Error((r && r.error) || 'The website couldn\'t get it.');
    }
    throw new Error('This browser isn\'t allowed to fetch that calendar. Download the .ics file and use Import a file instead.');
  }
  function keepExt(cal, parsed) {
    // only what's still to come, or repeats, or the last year (calendars can go back decades)
    const cut = C.addDays(todayKey(), -400);
    const evs = parsed.events.filter((e) => e.rule || (e.end || e.start).slice(0, 10) >= cut).slice(0, 4000).map((e, i) => Object.assign({ id: cal.id + '-' + i }, e));
    ext()[cal.id] = evs;
    cal.n = evs.length; cal.at = Date.now(); delete cal.error;
    saveExt();
  }
  async function subscribe(url, name) {
    const A = data(), text = await fetchCal(url), parsed = C.parse(text);
    if (!parsed.events.length) throw new Error('That calendar is empty.');
    const cal = { id: uid(), name: (name || parsed.name || hostName(url)).slice(0, 60), color: PALETTE[A.cals.length % PALETTE.length], kind: 'link', url: C.webcal(url), show: true };
    A.cals.push(cal);
    keepExt(cal, parsed);
    D.save();
    return cal;
  }
  const hostName = (u) => { try { return new URL(C.webcal(u)).hostname.replace(/^www\./, ''); } catch (e) { return 'Calendar'; } };
  async function refresh(cal) {
    try { keepExt(cal, C.parse(await fetchCal(cal.url))); } catch (e) { cal.error = e.message; cal.at = Date.now(); }
    D.save(); D.emit('axiom-cals');
  }
  function refreshDue() { data().cals.filter((c) => c.kind === 'link' && Date.now() - (c.at || 0) > 6 * 3600e3).forEach(refresh); }
  D.on('booted', () => setTimeout(() => { if (D.state.axiom && D.state.axiom.cals) refreshDue(); }, 30000));
  setInterval(() => { if (D.state.axiom && D.state.axiom.cals) refreshDue(); }, 30 * 60000);
  function importText(text, fileName) {
    const A = data(), parsed = C.parse(text);
    if (!parsed.events.length) return null;
    const cal = { id: uid(), name: (parsed.name || String(fileName || 'Imported').replace(/\.ics$/i, '')).slice(0, 60), color: PALETTE[A.cals.length % PALETTE.length], kind: 'file', show: true };
    A.cals.push(cal);
    keepExt(cal, parsed);
    D.save();
    return cal;
  }
  function removeCal(cal) {
    const A = data();
    A.cals = A.cals.filter((c) => c !== cal);
    if (writable(cal)) A.events = A.events.filter((e) => (e.cal || 'mine') !== cal.id);
    else { delete ext()[cal.id]; saveExt(); }
    D.save();
  }
  function download(name, text, type) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type || 'text/calendar' }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  // ---- for the rest of Dice ----
  function describe(ev) {
    const s = C.toDate(ev.start);
    const day = ev.start.slice(0, 10) === todayKey() ? 'today' : ev.start.slice(0, 10) === C.addDays(todayKey(), 1) ? 'tomorrow' : s.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
    return (ev.rule ? C.ruleWords(ev.rule) + ', from ' + day : day) + (ev.allDay ? '' : ' at ' + timeWords(s)) + (ev.where ? ', at ' + ev.where : '');
  }
  const AX = D.axiom = {
    items, data, describe, refresh: refreshDue,
    agenda: (from, to) => items(from, to).filter((x) => !(x.kind === 'task' && x.done)),
    next() {
      const now = new Date(), list = items(todayKey(), C.addDays(todayKey(), 60)).filter((x) => !x.allDay && x.end > now && !(x.kind === 'task' && x.done));
      return list.sort((a, b) => a.start - b.start)[0] || null;
    },
    quickAdd(text) {
      const ev = C.quick(text, new Date());
      if (!ev) return null;
      AX.add(ev);
      return { ok: true, ev, text: describe(ev) };
    },
    add(ev) { const A = data(); ev.id = ev.id || uid(); ev.cal = ev.cal || 'mine'; A.events.push(ev); D.save(); D.emit('axiom-cals'); return ev; },
    get: (id) => data().events.find((e) => e.id === id),
    remove(id) { const A = data(), had = A.events.length; A.events = A.events.filter((e) => e.id !== id); D.save(); D.emit('axiom-cals'); return A.events.length < had; },
    // for Search: events whose words match, each with when it next happens
    search(q, max) {
      const low = String(q || '').toLowerCase().trim();
      if (low.length < 2) return [];
      const A = data(), out = [], t = todayKey();
      A.cals.forEach((cal) => (writable(cal) ? A.events.filter((e) => (e.cal || 'mine') === cal.id) : ext()[cal.id] || []).forEach((ev) => {
        if (out.length >= (max || 20)) return;
        if (!(ev.title + ' ' + (ev.where || '') + ' ' + (ev.notes || '')).toLowerCase().includes(low)) return;
        const o = C.occurrences(ev, t, C.addDays(t, 366))[0] || C.occurrences(ev, C.addDays(t, -366), t).pop();
        if (o) out.push({ ev, cal, title: ev.title, start: o.start, allDay: !!ev.allDay, color: ev.color || cal.color });
      }));
      return out.sort((a, b) => Math.abs(a.start - Date.now()) - Math.abs(b.start - Date.now()));
    },
  };

  // ======================================================================================================
  // ---- the page, inside Axiom: Axiom calls D.axiomCal(main, ctx, opts) ----
  const VIEW = { v: 'week', anchor: null, q: '', side: null };
  D.axiomCal = function (main, ctx, opts) {
    opts = opts || {};
    const A = data();
    if (!VIEW.anchor) VIEW.anchor = todayKey();
    if (main.clientWidth && main.clientWidth < 640 && VIEW.v === 'week' && !VIEW.chosen) VIEW.v = 'day';
    if (VIEW.side === null) VIEW.side = !main.clientWidth || main.clientWidth > 1000; // the side opens by itself on a big window
    main.classList.add('axc-on');
    main.innerHTML = '<div class="axc">' +
      '<header class="axc-top"><div class="axc-nav"><button class="ax-btn" data-nav data-key="axc:prev" aria-label="Back">‹</button><button class="ax-btn" data-nav data-key="axc:today">Today</button><button class="ax-btn" data-nav data-key="axc:next" aria-label="Forward">›</button></div>' +
        '<h1 class="axc-title"></h1>' +
        '<div class="axc-views" role="tablist" aria-label="View">' + [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['list', 'List']].map(([k, n]) => '<button role="tab" data-nav data-key="axc:v-' + k + '" data-v="' + k + '">' + n + '</button>').join('') + '</div>' +
        '<button class="ax-btn axc-sidebtn" data-nav data-key="axc:side" aria-label="Calendars">Calendars</button>' +
        '<button class="ax-btn gold" data-nav data-key="axc:new">+ Event</button></header>' +
      '<form class="axc-quick"><input data-nav data-key="axc:q" placeholder="Add in plain words: Soccer every Tuesday at 5pm, Dentist Friday 3pm, Trip Dec 20 to 27" aria-label="Add an event in plain words" autocomplete="off"><span class="axc-hint" aria-live="polite"></span><button class="ax-btn" data-nav data-key="axc:qadd">Add</button></form>' +
      '<div class="axc-body"><aside class="axc-side" aria-label="Calendars"></aside><section class="axc-view"></section></div></div>';
    const $ = (s) => main.querySelector(s);
    const view = $('.axc-view'), side = $('.axc-side'), qIn = $('.axc-quick input'), hint = $('.axc-hint');

    // ---- the plain-words box: shows what it understood as you type ----
    qIn.addEventListener('input', () => {
      const ev = qIn.value.trim() ? C.quick(qIn.value, new Date()) : null;
      hint.textContent = ev ? ev.title + ', ' + describe(ev) : qIn.value.trim() ? 'Say when, like "Friday 3pm"' : '';
    });
    $('.axc-quick').onsubmit = (e) => {
      e.preventDefault();
      const v = qIn.value.trim();
      if (!v) return;
      const ev = C.quick(v, new Date());
      if (!ev) { editor({ title: v.charAt(0).toUpperCase() + v.slice(1), start: VIEW.anchor + 'T09:00', end: VIEW.anchor + 'T10:00', allDay: false }); return; }
      AX.add(ev); qIn.value = ''; hint.textContent = '';
      D.S.play('select');
      D.toast({ icon: 'bell', c: '#d4a857', title: 'Added: ' + ev.title, text: describe(ev) });
      VIEW.anchor = ev.start.slice(0, 10); paint();
    };

    // ---- moving around ----
    function step(dir) {
      const k = VIEW.anchor;
      if (VIEW.v === 'day') VIEW.anchor = C.addDays(k, dir);
      else if (VIEW.v === 'week' || VIEW.v === 'list') VIEW.anchor = C.addDays(k, dir * 7);
      else { const d = C.toDate(k); VIEW.anchor = C.dayKey(new Date(d.getFullYear(), d.getMonth() + dir, 1)); }
      paint();
    }
    $('[data-key="axc:prev"]').onclick = () => step(-1);
    $('[data-key="axc:next"]').onclick = () => step(1);
    $('[data-key="axc:today"]').onclick = () => { VIEW.anchor = todayKey(); paint(); };
    main.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => { VIEW.v = b.dataset.v; VIEW.chosen = true; paint(); }; });
    $('[data-key="axc:new"]').onclick = () => newAt(VIEW.anchor, VIEW.v === 'month' ? null : 9 * 60);
    $('[data-key="axc:side"]').onclick = () => { VIEW.side = !VIEW.side; paint(); };
    main.onkeydown = (e) => {
      if (e.target.closest('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 't') { VIEW.anchor = todayKey(); paint(); } else if (k === 'd' || k === 'w' || k === 'm' || k === 'l') { VIEW.v = { d: 'day', w: 'week', m: 'month', l: 'list' }[k]; VIEW.chosen = true; paint(); } else if (k === 'n') newAt(VIEW.anchor, 9 * 60); else if (k === 'j' || k === 'arrowright' && e.shiftKey) step(1); else if (k === 'k' || k === 'arrowleft' && e.shiftKey) step(-1); else return;
      e.preventDefault();
    };

    // ---- the side: a little month, your calendars, bringing calendars in, search ----
    function paintSide() {
      side.innerHTML = '';
      side.hidden = !VIEW.side;
      // a little month
      const a = C.toDate(VIEW.anchor), y = a.getFullYear(), m = a.getMonth(), t = todayKey();
      const mini = h('<div class="axc-mini"><div class="axc-mh"><b>' + esc(a.toLocaleDateString([], { month: 'long', year: 'numeric' })) + '</b></div><div class="axc-mg">' + DAYN.map((d) => '<i>' + d[0] + '</i>').join('') + '</div></div>');
      const busy = new Set(items(L.monthGrid(y, m)[0].key, L.monthGrid(y, m)[41].key).map((x) => C.dayKey(x.start)));
      L.monthGrid(y, m).forEach((c) => {
        const b = h('<button class="' + (c.inMonth ? '' : 'out ') + (c.key === t ? 'today ' : '') + (c.key === VIEW.anchor ? 'on ' : '') + (busy.has(c.key) ? 'busy' : '') + '" aria-label="' + esc(dayWords(c.key)) + '">' + c.d + '</button>');
        b.onclick = () => { VIEW.anchor = c.key; if (VIEW.v === 'month') VIEW.v = 'day'; paint(); };
        mini.querySelector('.axc-mg').appendChild(b);
      });
      side.appendChild(mini);
      // search every calendar
      const find = h('<label class="axc-find">' + D.glyph('search', 1) + '<input data-nav data-key="axc:find" placeholder="Search events" aria-label="Search events" autocomplete="off"></label>');
      const fi = find.querySelector('input');
      fi.value = VIEW.q;
      fi.oninput = () => { VIEW.q = fi.value; if (VIEW.q && VIEW.v !== 'list') { VIEW.v = 'list'; } paintView(); paintTop(); };
      side.appendChild(find);
      // your calendars
      const list = h('<div class="axc-cals"><h3>Calendars</h3></div>');
      const row = (label, color, on, sub, set, menu) => {
        const r = h('<div class="axc-cal"><button class="axc-tick" role="checkbox" aria-checked="' + !!on + '" style="--c:' + color + '"></button><span><b></b><small></small></span></div>');
        r.querySelector('b').textContent = label; r.querySelector('small').textContent = sub || '';
        r.querySelector('.axc-tick').setAttribute('aria-label', 'Show ' + label);
        r.querySelector('.axc-tick').onclick = () => { set(!on); D.save(); paint(); };
        if (menu) { const mb = h('<button class="axc-more" aria-label="More for ' + esc(label) + '">⋯</button>'); mb.onclick = (e) => { e.stopPropagation(); menu(mb); }; r.appendChild(mb); }
        list.appendChild(r);
      };
      A.cals.forEach((cal) => row(cal.name, cal.color, cal.show, cal.kind === 'link' ? (cal.error ? 'Couldn\'t update: ' + cal.error : 'Updated ' + (cal.at ? D.ago(cal.at) : 'never')) : cal.kind === 'file' ? (cal.n || 0) + ' events, from a file' : A.events.filter((e) => (e.cal || 'mine') === cal.id).length + ' events',
        (v) => { cal.show = v; }, (btn) => calMenu(cal, btn)));
      row('Classes', '#8a9aa8', A.calShow.classes, A.classes.length ? A.classes.length + ' classes' : 'From Classes', (v) => { A.calShow.classes = v; });
      row('Due', '#d4a857', A.calShow.tasks, 'Your tasks, on their days', (v) => { A.calShow.tasks = v; });
      side.appendChild(list);
      // bringing calendars in
      const add = h('<div class="axc-add"><button class="ax-btn" data-nav data-key="axc:import">Import a file (.ics)</button><button class="ax-btn" data-nav data-key="axc:sub">Subscribe by link</button><button class="ax-link small" data-nav data-key="axc:newcal">New calendar</button><input type="file" accept=".ics,text/calendar" hidden></div>');
      const file = add.querySelector('input');
      add.querySelector('[data-key="axc:import"]').onclick = () => file.click();
      file.onchange = async () => {
        const f = file.files[0];
        file.value = '';
        if (!f) return;
        if (f.size > 8 * 1024 * 1024) return D.toast({ icon: 'bell', c: '#e0775a', title: 'Axiom', text: 'That file is too big for a calendar.' });
        const cal = importText(await f.text(), f.name);
        if (!cal) return D.toast({ icon: 'bell', c: '#e0775a', title: 'Axiom', text: 'There were no events in that file. Is it an .ics calendar?' });
        D.toast({ icon: 'bell', c: cal.color, title: 'Imported ' + cal.name, text: cal.n + ' events are on your calendar now.' });
        paint();
      };
      add.querySelector('[data-key="axc:sub"]').onclick = async () => {
        const r = await D.ask({ title: 'Subscribe to a calendar', text: 'Paste its link: one that starts with webcal://, or ends in .ics. Google Calendar: Settings, your calendar, "Public address in iCal format". School and sports sites often have a "Subscribe" or "iCal" link. It stays up to date by itself.', input: { label: 'Link', placeholder: 'webcal://…', value: '' }, buttons: [{ label: 'Subscribe', value: true, go: true }, { label: 'Cancel', value: false }] });
        if (!r || !r.ok || !String(r.value || '').trim()) return;
        D.toast({ icon: 'bell', c: '#6fa8c9', title: 'Axiom', text: 'Getting that calendar…' });
        try { const cal = await subscribe(r.value.trim()); D.toast({ icon: 'bell', c: cal.color, title: 'Subscribed to ' + cal.name, text: cal.n + ' events. It updates every few hours.' }); paint(); } catch (e) { D.ask({ title: 'That calendar didn\'t come in', text: e.message, buttons: [{ label: 'OK', value: true, go: true }] }); }
      };
      add.querySelector('[data-key="axc:newcal"]').onclick = async () => {
        const r = await D.ask({ title: 'A new calendar', text: 'For one part of your life: Sports, Family, Work…', input: { label: 'Name', placeholder: 'Sports', value: '' }, buttons: [{ label: 'Make it', value: true, go: true }, { label: 'Cancel', value: false }] });
        if (!r || !r.ok || !String(r.value || '').trim()) return;
        A.cals.push({ id: uid(), name: r.value.trim().slice(0, 40), color: PALETTE[A.cals.length % PALETTE.length], kind: 'own', show: true });
        D.save(); paint();
      };
      side.appendChild(add);
    }
    function calMenu(cal, btn) {
      const r = btn.getBoundingClientRect();
      const items2 = [];
      if (cal.kind === 'link') items2.push({ label: 'Update now', icon: 'loop', run: async () => { D.toast({ icon: 'loop', c: cal.color, title: cal.name, text: 'Updating…' }); await refresh(cal); paint(); D.toast({ icon: 'bell', c: cal.color, title: cal.name, text: cal.error ? 'Couldn\'t update: ' + cal.error : 'Up to date: ' + cal.n + ' events.' }); } });
      if (cal.kind === 'link') items2.push({ label: cal.alerts ? 'No reminders from it' : 'Remind me of its events', icon: 'bell', run: () => { cal.alerts = !cal.alerts; D.save(); paint(); } });
      items2.push({ label: 'Save as .ics', icon: 'copy', run: () => download(cal.name.replace(/[^\w .-]/g, '') + '.ics', C.ics(writable(cal) ? A.events.filter((e) => (e.cal || 'mine') === cal.id) : ext()[cal.id] || [], cal.name)) });
      items2.push({ label: 'Rename', icon: 'dots', run: async () => { const q = await D.ask({ title: 'Rename', input: { label: 'Name', value: cal.name }, buttons: [{ label: 'Rename', value: true, go: true }, { label: 'Cancel', value: false }] }); if (q && q.ok && q.value.trim()) { cal.name = q.value.trim().slice(0, 60); D.save(); paint(); } } });
      items2.push({ label: 'Change colour', icon: 'bright', run: () => { cal.color = PALETTE[(PALETTE.indexOf(cal.color) + 1) % PALETTE.length]; D.save(); paint(); } });
      if (cal.id !== 'mine') items2.push({ label: cal.kind === 'link' ? 'Unsubscribe' : 'Remove', icon: 'trash', run: async () => { const ok = await D.ask({ title: (cal.kind === 'link' ? 'Unsubscribe from ' : 'Remove ') + cal.name + '?', text: writable(cal) ? 'Its events go too.' : 'You can bring it back the same way.', buttons: [{ label: cal.kind === 'link' ? 'Unsubscribe' : 'Remove', value: true, go: true, danger: true }, { label: 'Keep it', value: false }] }); if (ok) { removeCal(cal); paint(); } } });
      if (D.deskplus && D.deskplus.menu) D.deskplus.menu(r.left, r.bottom + 4, items2);
      else items2[0].run();
    }

    // ---- the views ----
    function range() {
      const k = VIEW.anchor, d = C.toDate(k);
      if (VIEW.v === 'day') return [k, k];
      if (VIEW.v === 'week') { const s = C.addDays(k, -d.getDay()); return [s, C.addDays(s, 6)]; }
      if (VIEW.v === 'month') { const g = L.monthGrid(d.getFullYear(), d.getMonth()); return [g[0].key, g[41].key]; }
      return [k, C.addDays(k, 59)];
    }
    function paintTop() {
      const [a, b] = range(), da = C.toDate(a), db = C.toDate(b), an = C.toDate(VIEW.anchor);
      $('.axc-title').textContent = VIEW.v === 'day' ? an.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
        : VIEW.v === 'month' ? an.toLocaleDateString([], { month: 'long', year: 'numeric' })
          : VIEW.v === 'list' && VIEW.q ? 'Events with "' + VIEW.q + '"'
            : da.getMonth() === db.getMonth() ? da.toLocaleDateString([], { month: 'long' }) + ' ' + da.getDate() + ' to ' + db.getDate()
              : da.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' to ' + db.toLocaleDateString([], { month: 'short', day: 'numeric' });
      main.querySelectorAll('[data-v]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.v === VIEW.v)));
      $('.axc-sidebtn').setAttribute('aria-pressed', String(VIEW.side));
    }
    function paintView() {
      view.innerHTML = '';
      view.className = 'axc-view v-' + VIEW.v;
      if (VIEW.v === 'month') return month();
      if (VIEW.v === 'list') return agenda();
      return days(VIEW.v === 'day' ? 1 : 7);
    }
    function paint() { paintTop(); paintSide(); paintView(); ctx.setTitle('Axiom, ' + $('.axc-title').textContent); }

    // a block for one event
    function chip(x, cls) {
      const b = h('<button class="axe ' + (cls || '') + (x.kind !== 'event' ? ' k-' + x.kind : '') + (x.done ? ' done' : '') + (x.ev && x.ev.rule ? ' rep' : '') + '" style="--c:' + x.color + '"></button>');
      b.innerHTML = '<b></b>' + (x.allDay ? '' : '<small>' + esc(timeWords(x.start)) + (x.where ? ', ' + esc(x.where) : '') + '</small>');
      b.querySelector('b').textContent = (x.kind === 'task' ? (x.done ? '✓ ' : '○ ') : '') + x.title;
      b.title = x.title + (x.allDay ? '' : ', ' + timeWords(x.start) + ' to ' + timeWords(x.end)) + (x.where ? ', ' + x.where : '');
      b.onclick = (e) => { e.stopPropagation(); if (b.dataset.dragged) { delete b.dataset.dragged; return; } open(x); };
      return b;
    }

    // Day and Week: hours down the side, a column for each day
    const HOUR = 46;
    function days(n) {
      const [a] = range(), keys = Array.from({ length: n }, (_, i) => C.addDays(a, i)), t = todayKey();
      const all = items(keys[0], keys[n - 1]);
      const w = h('<div class="axw" style="--n:' + n + ';--hour:' + HOUR + 'px"><div class="axw-head"><span class="axw-gut"></span></div><div class="axw-all"><span class="axw-gut">All day</span></div><div class="axw-scroll"><div class="axw-grid"><div class="axw-hours"></div></div></div></div>');
      const head = w.querySelector('.axw-head'), allRow = w.querySelector('.axw-all'), grid = w.querySelector('.axw-grid'), hours = w.querySelector('.axw-hours');
      for (let i = 1; i < 24; i++) hours.appendChild(h('<i style="top:' + i * HOUR + 'px">' + (i % 12 || 12) + (i < 12 ? ' am' : ' pm') + '</i>'));
      keys.forEach((k, i) => {
        const d = C.toDate(k);
        const hd = h('<button class="axw-dh' + (k === t ? ' today' : '') + '"><span>' + DAYN[d.getDay()] + '</span><b>' + d.getDate() + '</b></button>');
        hd.onclick = () => { VIEW.anchor = k; VIEW.v = 'day'; paint(); };
        head.appendChild(hd);
        // all day: events, and what's due
        const cell = h('<div class="axw-ac"></div>');
        const dayAll = all.filter((x) => x.allDay && x.start < C.toDate(C.addDays(k, 1)) && x.end > d);
        dayAll.slice(0, n === 1 ? 8 : 3).forEach((x) => cell.appendChild(chip(x, 'flat')));
        if (dayAll.length > (n === 1 ? 8 : 3)) { const more = h('<button class="axw-more">+' + (dayAll.length - 3) + ' more</button>'); more.onclick = () => { VIEW.anchor = k; VIEW.v = 'day'; paint(); }; cell.appendChild(more); }
        cell.ondblclick = (e) => { if (e.target === cell) newAt(k, null); };
        allRow.appendChild(cell);
        // the day's column
        const col = h('<div class="axw-col' + (k === t ? ' today' : '') + '" data-day="' + k + '"></div>');
        const dayStart = d, dayEnd = C.toDate(C.addDays(k, 1));
        const segs = all.filter((x) => !x.allDay && x.start < dayEnd && x.end > dayStart).map((x) => ({ x, s: Math.max(0, (Math.max(x.start, dayStart) - dayStart) / 60000), e: Math.min(1440, (Math.min(x.end, dayEnd) - dayStart) / 60000) }));
        // side by side when they overlap
        segs.sort((p, q) => p.s - q.s || q.e - p.e);
        let group = [], groupEnd = -1;
        const place = () => { const cols = []; group.forEach((g) => { let c = cols.findIndex((end) => end <= g.s); if (c < 0) { c = cols.length; cols.push(0); } cols[c] = g.e; g.col = c; }); group.forEach((g) => { g.cols = cols.length; }); };
        segs.forEach((g) => { if (g.s >= groupEnd && group.length) { place(); group = []; } group.push(g); groupEnd = Math.max(groupEnd, g.e); });
        if (group.length) place();
        segs.forEach((g) => {
          const b = chip(g.x, 'blk');
          b.style.top = (g.s / 60) * HOUR + 'px';
          b.style.height = Math.max(20, ((g.e - g.s) / 60) * HOUR - 2) + 'px';
          b.style.left = 'calc(' + (g.col / g.cols) * 100 + '% + 2px)';
          b.style.width = 'calc(' + (1 / g.cols) * 100 + '% - 4px)';
          if (g.e - g.s < 45) b.classList.add('short');
          if (!g.x.ro && !(g.x.ev && g.x.ev.rule)) { b.appendChild(h('<i class="axe-grip" aria-hidden="true"></i>')); drag(b, g.x, col); }
          col.appendChild(b);
        });
        if (k === t) { const now = new Date(), mins = now.getHours() * 60 + now.getMinutes(); col.appendChild(h('<i class="axw-now" style="top:' + (mins / 60) * HOUR + 'px"></i>')); }
        // an empty time: a new event there
        col.addEventListener('click', (e) => {
          if (e.target !== col) return;
          const mins = Math.max(0, Math.min(1410, Math.floor((e.offsetY / HOUR) * 2) * 30));
          newAt(k, mins);
        });
        grid.appendChild(col);
      });
      view.appendChild(w);
      // start the day around 7am (or an hour before now)
      const sc = w.querySelector('.axw-scroll'), now = new Date();
      sc.scrollTop = (keys.includes(t) ? Math.max(0, now.getHours() - 1.5) : 7) * HOUR;
    }
    // dragging an event to another time or day; dragging its bottom edge to make it longer
    function drag(b, x, col0) {
      b.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const grip = e.target.classList.contains('axe-grip'), startY = e.clientY, startX = e.clientX, ev = x.ev;
        const s0 = C.toDate(ev.start), e0 = C.toDate(ev.end), top0 = parseFloat(b.style.top), h0 = parseFloat(b.style.height);
        const cols = Array.from(view.querySelectorAll('.axw-col'));
        let moved = false, dMin = 0, dDay = 0;
        b.setPointerCapture(e.pointerId);
        const move = (m) => {
          const dy = m.clientY - startY, dx = m.clientX - startX;
          if (!moved && Math.hypot(dx, dy) < 5) return;
          moved = true; b.classList.add('dragging');
          dMin = Math.round(((dy / HOUR) * 60) / 15) * 15;
          if (grip) { b.style.height = Math.max(18, h0 + (dMin / 60) * HOUR) + 'px'; return; }
          b.style.top = top0 + (dMin / 60) * HOUR + 'px';
          const over = cols.findIndex((c) => { const r = c.getBoundingClientRect(); return m.clientX >= r.left && m.clientX < r.right; });
          dDay = over < 0 ? dDay : over - cols.indexOf(col0);
          b.style.transform = 'translateX(' + dDay * (col0.getBoundingClientRect().width) + 'px)';
        };
        const up = () => {
          b.removeEventListener('pointermove', move); b.removeEventListener('pointerup', up); b.removeEventListener('pointercancel', up);
          if (!moved) return;
          b.dataset.dragged = '1';
          if (grip) { const ne = new Date(Math.max(s0.getTime() + 15 * 60000, e0.getTime() + dMin * 60000)); ev.end = C.stamp(ne); }
          else { const ms = dMin * 60000 + dDay * 864e5; ev.start = C.stamp(new Date(s0.getTime() + ms)); ev.end = C.stamp(new Date(e0.getTime() + ms)); }
          D.save(); D.S.play('select');
          paintView(); paintSide();
        };
        b.addEventListener('pointermove', move); b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
      });
    }

    // Month: six weeks, a few things a day
    function month() {
      const an = C.toDate(VIEW.anchor), g = L.monthGrid(an.getFullYear(), an.getMonth()), t = todayKey();
      const all = items(g[0].key, g[41].key);
      const box = h('<div class="axm"><div class="axm-dn">' + DAYN.map((d) => '<span>' + d + '</span>').join('') + '</div><div class="axm-grid"></div></div>');
      const grid = box.querySelector('.axm-grid');
      g.forEach((c) => {
        const d = C.toDate(c.key), next = C.toDate(C.addDays(c.key, 1));
        const list = all.filter((x) => x.start < next && x.end > d || (x.start >= d && x.start < next));
        const cell = h('<div class="axm-c' + (c.inMonth ? '' : ' out') + (c.key === t ? ' today' : '') + '"><button class="axm-d" aria-label="' + esc(dayWords(c.key)) + '">' + c.d + '</button></div>');
        cell.querySelector('.axm-d').onclick = () => { VIEW.anchor = c.key; VIEW.v = 'day'; paint(); };
        list.slice(0, 3).forEach((x) => cell.appendChild(chip(x, 'flat')));
        if (list.length > 3) { const more = h('<button class="axw-more">+' + (list.length - 3) + ' more</button>'); more.onclick = () => { VIEW.anchor = c.key; VIEW.v = 'day'; paint(); }; cell.appendChild(more); }
        cell.addEventListener('click', (e) => { if (e.target === cell) newAt(c.key, null); });
        grid.appendChild(cell);
      });
      view.appendChild(box);
    }

    // List: the next two months, a day at a time (or everything that matches the search)
    function agenda() {
      const box = h('<div class="axl"></div>');
      let list;
      if (VIEW.q.trim()) {
        list = AX.search(VIEW.q, 60).map((r) => ({ id: r.ev.id, ev: r.ev, cal: r.cal, kind: 'event', title: r.title, start: r.start, end: new Date(r.start.getTime() + (C.toDate(r.ev.end) - C.toDate(r.ev.start))), allDay: r.allDay, where: r.ev.where || '', color: r.color, ro: !writable(r.cal) }));
        if (!list.length) box.appendChild(h('<p class="ax-empty">No events with "' + esc(VIEW.q) + '".</p>'));
      } else {
        const [a, b] = range();
        list = items(a, b);
        if (!list.length) box.appendChild(h('<p class="ax-empty">Nothing in the next two months. Add something above, or bring in a calendar.</p>'));
      }
      let day = '';
      list.forEach((x) => {
        const k = C.dayKey(x.start);
        if (k !== day) { day = k; box.appendChild(h('<h3' + (k === todayKey() ? ' class="today"' : '') + '>' + esc(k === todayKey() ? 'Today, ' + dayWords(k, { month: 'long', day: 'numeric' }) : dayWords(k)) + '</h3>')); }
        const r = h('<button class="axl-r" style="--c:' + x.color + '"><span class="axl-t">' + esc(x.allDay ? 'All day' : timeWords(x.start)) + '</span><i></i><span class="axl-w"><b></b><small></small></span></button>');
        r.querySelector('b').textContent = (x.kind === 'task' ? (x.done ? '✓ ' : '○ ') : '') + x.title;
        r.querySelector('small').textContent = [x.allDay ? '' : 'until ' + timeWords(x.end), x.where, x.cal ? x.cal.name : x.kind === 'class' ? 'Class' : 'Due', x.ev && x.ev.rule ? C.ruleWords(x.ev.rule) : ''].filter(Boolean).join(', ');
        r.onclick = () => open(x);
        box.appendChild(r);
      });
      view.appendChild(box);
    }

    // ---- making and changing an event ----
    function newAt(key, mins) {
      if (mins === null || mins === undefined) return editor({ title: '', allDay: true, start: key, end: C.addDays(key, 1) });
      const s = C.toDate(key), st = new Date(s.getFullYear(), s.getMonth(), s.getDate(), 0, mins);
      editor({ title: '', allDay: false, start: C.stamp(st), end: C.stamp(new Date(st.getTime() + 3600e3)) });
    }
    function open(x) {
      if (x.kind === 'event' && !x.ro) return editor(x.ev, x);
      // a class, something due, or an event from a calendar you brought in: what it is, and what you can do
      const lines = [x.allDay ? dayWords(C.dayKey(x.start)) + ', all day' : dayWords(C.dayKey(x.start)) + ', ' + timeWords(x.start) + ' to ' + timeWords(x.end)];
      if (x.where) lines.push(x.where);
      if (x.ev && x.ev.rule) lines.push('Repeats ' + C.ruleWords(x.ev.rule));
      if (x.cal) lines.push('From ' + x.cal.name);
      if (x.ev && x.ev.notes) lines.push(x.ev.notes.slice(0, 500));
      const buttons = [{ label: 'OK', value: 'ok', go: true }];
      if (x.kind === 'event') buttons.push({ label: 'Copy to My calendar', value: 'copy' });
      if (x.kind === 'task') buttons.push({ label: x.done ? 'Not done' : 'Mark done', value: 'done' });
      if (x.ev && x.ev.url) buttons.push({ label: 'Open its link', value: 'url' });
      D.ask({ title: x.title, text: lines.join('\n'), buttons }).then((v) => {
        if (v === 'copy') { const c = Object.assign({}, x.ev, { id: uid(), cal: 'mine', uid: '' }); delete c.url; AX.add(c); paint(); D.toast({ icon: 'bell', c: '#d4a857', title: 'Copied', text: x.title + ' is on My calendar now.' }); }
        if (v === 'done') { x.task.done = !x.task.done; x.task.doneAt = x.task.done ? todayKey() : null; D.save(); paint(); }
        if (v === 'url' && D.browse) D.browse(x.ev.url);
      });
    }
    function editor(ev, occ) {
      const isNew = !ev.id, own = A.cals.filter(writable);
      const sheet = h('<div class="axe-veil"><form class="axe-sheet" role="dialog" aria-label="' + (isNew ? 'New event' : 'Event') + '">' +
        '<input name="title" placeholder="What\'s happening?" aria-label="Title" maxlength="200" required>' +
        '<label class="axe-sw"><input type="checkbox" name="allDay"> All day</label>' +
        '<div class="axe-when"><span>Starts</span><input type="date" name="sd" aria-label="Starts on"><input type="time" name="st" aria-label="Starts at" step="300"><span>Ends</span><input type="date" name="ed" aria-label="Ends on"><input type="time" name="et" aria-label="Ends at" step="300"></div>' +
        '<div class="axe-row"><label>Repeats<select name="rep"><option value="">Never</option><option value="daily">Every day</option><option value="weekday">Every weekday</option><option value="weekly">Every week</option><option value="2weeks">Every 2 weeks</option><option value="monthly">Every month, same date</option><option value="monthnth">Every month, same weekday</option><option value="yearly">Every year</option></select></label>' +
          '<label class="axe-until">Until<input type="date" name="until" aria-label="Repeats until (leave empty for always)"></label></div>' +
        '<div class="axe-days" role="group" aria-label="On these days">' + DAYN.map((d, i) => '<button type="button" data-d="' + i + '" aria-pressed="false">' + d[0] + '</button>').join('') + '</div>' +
        '<div class="axe-row"><label>Calendar<select name="cal">' + own.map((c) => '<option value="' + c.id + '">' + esc(c.name) + '</option>').join('') + '</select></label>' +
          '<label>Reminder<select name="remind"><option value="">None</option><option value="0">When it starts</option><option value="5">5 minutes before</option><option value="10">10 minutes before</option><option value="15">15 minutes before</option><option value="30">30 minutes before</option><option value="60">An hour before</option><option value="1440">A day before</option></select></label></div>' +
        '<input name="where" placeholder="Where" aria-label="Where" maxlength="200">' +
        '<textarea name="notes" placeholder="Notes" aria-label="Notes" rows="3" maxlength="4000"></textarea>' +
        '<footer><span class="axe-left"></span><button type="button" class="ax-btn" data-a="cancel">Cancel</button><button class="ax-btn gold">' + (isNew ? 'Add it' : 'Save') + '</button></footer></form></div>');
      const f = sheet.querySelector('form'), el = f.elements;
      const s = C.toDate(ev.start), e = C.toDate(ev.end) || s;
      el.title.value = ev.title || '';
      el.allDay.checked = !!ev.allDay;
      el.sd.value = C.dayKey(s); el.st.value = two(s.getHours()) + ':' + two(s.getMinutes());
      el.ed.value = ev.allDay ? C.addDays(C.dayKey(e), -1) : C.dayKey(e); el.et.value = two(e.getHours()) + ':' + two(e.getMinutes());
      el.where.value = ev.where || ''; el.notes.value = ev.notes || '';
      el.cal.value = ev.cal || 'mine';
      el.remind.value = ev.remind === undefined || ev.remind === null ? '' : String(ev.remind);
      const r = ev.rule;
      el.rep.value = !r ? '' : r.freq === 'daily' ? 'daily' : r.freq === 'weekly' ? (r.every === 2 ? '2weeks' : r.days && r.days.length === 5 && !r.days.includes(0) && !r.days.includes(6) ? 'weekday' : 'weekly') : r.freq === 'monthly' ? (r.nth ? 'monthnth' : 'monthly') : 'yearly';
      el.until.value = r && r.until ? r.until.slice(0, 10) : '';
      let days = r && r.days ? r.days.slice() : [s.getDay()];
      const dayBtns = f.querySelectorAll('[data-d]');
      const sync = () => {
        f.classList.toggle('allday', el.allDay.checked);
        f.classList.toggle('repeats', !!el.rep.value);
        f.classList.toggle('weekly', el.rep.value === 'weekly' || el.rep.value === '2weeks');
        dayBtns.forEach((b) => b.setAttribute('aria-pressed', String(days.includes(+b.dataset.d))));
      };
      dayBtns.forEach((b) => { b.onclick = () => { const d = +b.dataset.d; days = days.includes(d) ? days.filter((x) => x !== d) : days.concat(d); if (!days.length) days = [d]; sync(); }; });
      el.allDay.onchange = sync; el.rep.onchange = sync;
      // moving the start keeps the length
      let len = Math.max(15 * 60000, e - s);
      const startOf = () => C.toDate(el.sd.value + (el.allDay.checked ? '' : 'T' + (el.st.value || '09:00')));
      const keepLen = () => { const st = startOf(); if (!st) return; const en = new Date(st.getTime() + (el.allDay.checked ? Math.max(0, len - 864e5) : len)); el.ed.value = C.dayKey(en); if (!el.allDay.checked) el.et.value = two(en.getHours()) + ':' + two(en.getMinutes()); };
      el.sd.onchange = keepLen; el.st.onchange = keepLen;
      const lenAgain = () => { const st = startOf(), en = C.toDate(el.ed.value + (el.allDay.checked ? '' : 'T' + (el.et.value || '10:00'))); if (st && en && en > st) len = en - st; };
      el.ed.onchange = lenAgain; el.et.onchange = lenAgain;
      sync();
      const close = () => { sheet.remove(); };
      f.querySelector('[data-a="cancel"]').onclick = close;
      sheet.addEventListener('pointerdown', (x) => { if (x.target === sheet) close(); });
      f.addEventListener('keydown', (x) => { if (x.key === 'Escape') { x.preventDefault(); x.stopPropagation(); close(); } });
      // deleting: one of a repeating event, or all of it
      if (!isNew) {
        const left = f.querySelector('.axe-left');
        if (ev.rule && occ) { const one = h('<button type="button" class="ax-link small">Skip ' + esc(occ.start.toLocaleDateString([], { month: 'short', day: 'numeric' })) + '</button>'); one.onclick = () => { (ev.skip || (ev.skip = [])).push(ev.allDay ? C.dayKey(occ.start) : C.stamp(occ.start)); D.save(); close(); paint(); }; left.appendChild(one); }
        const del = h('<button type="button" class="ax-link small danger">' + (ev.rule ? 'Delete them all' : 'Delete') + '</button>');
        del.onclick = () => {
          if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Sure? Delete'; return; }
          AX.remove(ev.id); close(); paint();
          if (D.oops) D.oops.add({ type: 'axiom-event', title: 'Deleted ' + ev.title, bar: true, ev: JSON.parse(JSON.stringify(ev)) });
        };
        left.appendChild(del);
      }
      f.onsubmit = (x) => {
        x.preventDefault();
        const all = el.allDay.checked, sd = el.sd.value, ed = el.ed.value || sd;
        if (!sd) return;
        const out = isNew ? { id: uid() } : ev;
        out.title = el.title.value.trim() || 'Untitled';
        out.allDay = all;
        if (all) { out.start = sd; out.end = C.addDays(ed < sd ? sd : ed, 1); }
        else {
          out.start = sd + 'T' + (el.st.value || '09:00');
          let en = ed + 'T' + (el.et.value || '10:00');
          if (en <= out.start) en = C.stamp(new Date(C.toDate(out.start).getTime() + 3600e3));
          out.end = en;
        }
        out.where = el.where.value.trim(); out.notes = el.notes.value.trim(); out.cal = el.cal.value || 'mine';
        out.remind = el.remind.value === '' ? null : +el.remind.value;
        const rep = el.rep.value, st = C.toDate(out.start);
        if (!rep) delete out.rule;
        else {
          const rule = { freq: { daily: 'daily', weekday: 'weekly', weekly: 'weekly', '2weeks': 'weekly', monthly: 'monthly', monthnth: 'monthly', yearly: 'yearly' }[rep], every: rep === '2weeks' ? 2 : 1 };
          if (rep === 'weekday') rule.days = [1, 2, 3, 4, 5];
          if (rep === 'weekly' || rep === '2weeks') rule.days = days.slice().sort();
          if (rep === 'monthnth') { const n = Math.ceil(st.getDate() / 7); rule.nth = [[n > 4 ? -1 : n, st.getDay()]]; }
          if (el.until.value) rule.until = el.until.value;
          out.rule = rule;
        }
        if (isNew) AX.add(out); else { D.save(); D.emit('axiom-cals'); }
        D.S.play('select');
        close();
        VIEW.anchor = out.start.slice(0, 10);
        paint();
      };
      main.appendChild(sheet);
      setTimeout(() => (isNew ? el.title : el.title).focus(), 30);
    }

    paint();
    if (opts.event) { const ev = AX.get(opts.event); if (ev) { VIEW.anchor = ev.start.slice(0, 10); paint(); editor(ev); } }
    if (opts.create) newAt(VIEW.anchor, 9 * 60);
    const off = D.on('axiom-cals', () => { if (main.isConnected && main.querySelector('.axc')) { paintSide(); if (!main.querySelector('.axe-veil')) paintView(); } });
    return { repaint: paint, off, onAction(a) { if (a === 'lb' || a === 'rb') { step(a === 'lb' ? -1 : 1); return true; } return false; } };
  };
  // Oops: a deleted event can come back
  setTimeout(() => { if (D.oops && D.oops.kind) D.oops.kind('axiom-event', { icon: 'bell', undo: (e) => { if (e.ev) { AX.add(e.ev); return true; } return false; } }); }, 0);
})();
