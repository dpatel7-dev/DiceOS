// Search (2.7): one search for everything, everywhere.
//
// Ctrl + Space (or the magnifier in the menu bar, the dock, DiceTV's top bar, the Y button, the / key) opens
// the same search on the desktop and on DiceTV. It finds apps, open windows, settings (with Show me how),
// things to do, your notes (by what's in them), your calendar and tasks, your files, pages from SereneTab
// (Later and history), things you copied, emoji (":heart"), and it answers on the spot: sums, unit
// conversions, timers, "dentist friday 3pm" straight onto the calendar, "todo essay due monday" into Axiom.
// Anything else goes to the web or to Deuce. The best match is always first, with a preview beside it.
// Tab (or L and R) narrows it to one kind. Everything here stays on this computer.
// The Dice menu shows the same results when you type in it (D.find.query); D.find.open(q) opens this.
(function () {
  'use strict';
  const D = window.Dice, L = D.L, h = D.h, esc = D.esc, S = D.S, G = D.G;
  const F = D.find = {};
  const KINDS = [['all', 'All'], ['apps', 'Apps'], ['settings', 'Settings'], ['notes', 'Notes'], ['calendar', 'Calendar'], ['files', 'Files'], ['web', 'Web']];
  // each group: its heading, its colour, and which kind of filter it belongs to
  const GROUPS = {
    answer: ['Answer', '#ff9f43', 'all'], windows: ['Open windows', '#4b7bec', 'apps'], apps: ['Apps', '#4b7bec', 'apps'], settings: ['Settings', '#7c9cff', 'settings'],
    actions: ['Do it', '#2fa59a', 'settings'], notes: ['Notes', '#e8a33a', 'notes'], calendar: ['Calendar', '#d45d9a', 'calendar'], tasks: ['Tasks', '#d4a857', 'calendar'],
    files: ['Files', '#5aa469', 'files'], pages: ['From SereneTab', '#8a6bd8', 'web'], copied: ['Copied', '#96969f', 'all'], emoji: ['Emoji', '#f2c14e', 'all'],
    recent: ['Recent', '#4b7bec', 'apps'], next: ['Coming up', '#d45d9a', 'calendar'], web: ['The web', '#3a6fd9', 'web'], deuce: ['Deuce', '#9b6bf0', 'all'],
  };
  const desk = () => !!(D.desk && D.desk.on);
  const words = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const when = (d) => { const t = L.dayKey(new Date()), k = L.dayKey(d); return k === t ? 'Today' : k === L.addDays(t, 1) ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); };
  const clock = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function openApp(a, arg) {
    if (desk()) return a.suite ? D.desk.open('store') : D.desk.open(a.id, arg ? { arg } : undefined);
    if (arg || a.kind === 'system' || a.suite) return D.launch(a.id, { arg });
    if (D.suspendIfRunning) D.suspendIfRunning();
    D.shell.go('page', a.id);
  }
  const copyIt = (text) => { if (D.copy) D.copy(text); else if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => {}); D.toast({ icon: 'copy', title: 'Copied', text: String(text).slice(0, 80) }); };
  const browse = (url) => (D.browse ? D.browse(url) : D.launch('browser', { arg: url }));

  // ---- the answers that need no list: sums, conversions, timers, the calendar, tasks --------------------------
  function answers(v, out) {
    const tk = L.dayKey(new Date());
    if (/[\d)]\s*[-+*/×÷%^]\s*[\d(.]|^\s*\(/.test(v) && !/[a-z]/i.test(v.replace(/e[+-]?\d/gi, ''))) {
      try { const n = L.calc(v.replace(/\^/g, '**').replace(/\*\*/g, '*')); if (isFinite(n)) out.push({ g: 'answer', name: '= ' + L.calcText(n), sub: v, big: true, icon: 'chart', act: 'Copy', run: () => copyIt(L.calcText(n).replace(/,/g, '')) }); } catch (e) { /* not a sum */ }
    } else if (window.DeuceCalc && window.DeuceCalc.looks && window.DeuceCalc.looks(v) && !L.convert(v)) {
      try { const r = window.DeuceCalc.eval(v); if (r && r.text) out.push({ g: 'answer', name: '= ' + r.text, sub: v, big: true, icon: 'chart', act: 'Copy', run: () => copyIt(r.text) }); } catch (e) { /* no */ }
    }
    const conv = L.convert(v);
    if (conv) out.push({ g: 'answer', name: conv.text, sub: 'Unit conversion', big: true, icon: 'chart', act: 'Copy', run: () => copyIt(String(+conv.value.toPrecision(6))) });
    const ms = L.parseTimer(v);
    if (ms) out.push({ g: 'answer', name: 'Start a ' + (ms >= 60000 ? Math.round(ms / 6000) / 10 + '-minute' : Math.round(ms / 1000) + '-second') + ' timer', sub: 'The Clock rings when it\'s done', icon: 'timer', act: 'Start',
      run: () => { const T = D.timer || (D.timer = {}); Object.assign(T, { total: ms, left: ms, end: Date.now() + ms, running: true }); D.toast({ icon: 'timer', c: '#2f9e8f', title: 'Timer started', text: 'It rings in ' + Math.round(ms / 60000 * 10) / 10 + ' minutes.' }); } });
    if (out.length) return;
    const task = L.parseTask(v, tk);
    if (task && D.app('calendar')) out.push({ g: 'answer', name: 'Add "' + task.title + '" to Axiom', sub: 'A task, due ' + (task.due === tk ? 'today' : task.due === L.addDays(tk, 1) ? 'tomorrow' : new Date(task.due + 'T12:00').toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })), icon: 'bell', act: 'Add',
      run: () => { const A = D.state.axiom || (D.state.axiom = { classes: [], tasks: [], notes: [], theme: 'dawn' }); (A.tasks = A.tasks || []).push({ id: Date.now().toString(36), title: task.title, classId: null, type: 'homework', due: task.due, time: '', done: false }); D.save(); D.toast({ icon: 'bell', c: '#d4a857', title: 'Added to Axiom', text: task.title }); } });
    // "dentist friday 3pm", "soccer every tuesday at 5": straight onto the calendar
    if (!task && D.axiom && window.DiceCal && words(v).length >= 2 && /[a-z]{2}/i.test(v)) {
      const ev = window.DiceCal.quick(v, new Date());
      if (ev && ev.title && ev.title.length > 1) out.push({ g: 'answer', name: 'Add "' + ev.title + '" to your calendar', sub: D.axiom.describe(ev), icon: 'bell', act: 'Add',
        run: () => { const r = D.axiom.quickAdd(v); if (r) D.toast({ icon: 'bell', c: '#d45d9a', title: 'On your calendar', text: r.ev.title + ', ' + r.text }); } });
    }
  }

  // ---- everything that can be found by name -------------------------------------------------------------------
  function actionList() {
    const list = desk() && D.deskplus && D.deskplus.actions ? D.deskplus.actions() : D.search && D.search.ACTIONS ? D.search.ACTIONS : [];
    return list.map((a) => ({ name: a.name, words: a.words, icon: a.icon, run: a.run }));
  }
  function named(v, out, strict) {
    // a long question only brings names most of its words match; an answer (a sum, a conversion) only names that match outright
    const lv = v.toLowerCase(), floor = strict ? 45 : words(v).length >= 3 ? 27 : 1;
    const pick = (list, g, n, min) => list.map((it) => [L.score(v, it), it]).filter((x) => x[0] >= Math.max(min || 1, floor)).sort((a, b) => b[0] - a[0]).slice(0, n).forEach(([s, it]) => out.push(Object.assign({ g, score: s }, it)));
    if (desk()) pick(D.desk.wins.map((w) => ({ name: w.el.querySelector('.wt').textContent, words: w.app.name, icon: 'desktop', win: w, app: w.app, run: () => D.desk.focus(w) })), 'windows', 4);
    const apps = D.all().filter((a) => (desk() ? !a.suite || D.state.seen : !a.suite && !a.pc && a.id !== 'store')).filter((a, i, arr) => arr.findIndex((x) => x.id === a.id) === i);
    pick(apps.map((a) => ({ name: a.name, words: (a.words || '') + ' ' + (a.blurb || '') + ' ' + (a.line || ''), app: a, sub: a.blurb || a.line || '', run: () => openApp(a) })), 'apps', 6);
    // settings: each part of Settings, and the ones Deuce can walk you through
    const sets = (D.settingsSections ? D.settingsSections() : []).map(([k, n]) => ({ name: n, words: 'settings ' + k, icon: 'gear', sub: 'Settings', run: () => D.launch('settings', { arg: k }) }));
    const T = (D.showme && D.showme.TOPICS) || {};
    Object.keys(T).filter((id) => !(T[id].dice && !D.sys)).forEach((id) => sets.push({ name: T[id].name, words: 'how to show me ' + (T[id].words || ''), icon: 'gear', sub: 'Show me how: Deuce lights the way', run: () => setTimeout(() => D.showme.start(id), 140) }));
    if (window.DeuceBrain && window.DeuceBrain.howto) { const id = window.DeuceBrain.howto(v); if (id && T[id] && !sets.some((s) => s.name === T[id].name && s.score)) sets.unshift({ name: T[id].name, words: v, icon: 'gear', sub: 'Show me how: Deuce lights the way', run: () => setTimeout(() => D.showme.start(id), 140) }); }
    pick(sets, 'settings', 5);
    const setNames = new Set(out.filter((x) => x.g === 'settings').map((x) => x.name.toLowerCase()));
    pick(actionList().filter((a) => !setNames.has(a.name.toLowerCase())), 'actions', 4);
    // notes: by what's in them
    if (D.notesApi && lv.length >= 2) D.notesApi.search(v, 5).forEach((n, i) => out.push({ g: 'notes', name: n.title, sub: (n.book ? n.book + ': ' : '') + n.snippet, icon: 'copy', note: n, score: (n.title.toLowerCase().startsWith(lv) ? 70 : n.title.toLowerCase().includes(lv) ? 50 : 30) - i, run: () => D.notesApi.open(n.rel) }));
    // the calendar and Axiom's tasks
    if (D.axiom && lv.length >= 2) D.axiom.search(v, 5).forEach((x, i) => out.push({ g: 'calendar', name: x.title, sub: when(x.start) + (x.allDay ? '' : ', ' + clock(x.start)) + (x.cal && x.cal.name ? ', ' + x.cal.name : ''), icon: 'bell', c: x.color, ev: x, score: (x.title.toLowerCase().startsWith(lv) ? 66 : 40) - i,
      run: () => D.launch('calendar', { arg: x.cal && x.cal.kind !== 'link' && x.cal.kind !== 'file' ? 'event:' + x.ev.id : 'calendar' }) }));
    const A = D.state.axiom;
    if (A && Array.isArray(A.tasks) && lv.length >= 2) A.tasks.filter((t) => !t.done && words(v).every((w) => t.title.toLowerCase().includes(w))).slice(0, 4).forEach((t) => out.push({ g: 'tasks', name: t.title, sub: 'Due ' + when(new Date(t.due + 'T12:00')), icon: 'bell', task: t, score: t.title.toLowerCase().startsWith(lv) ? 64 : 38, run: () => D.launch('calendar', { arg: 'tasks' }) }));
    // pages: SereneTab's Later and history
    const st = D.state.st;
    if (st && lv.length >= 2) {
      const seen = new Set(), match = (x) => words(v).every((w) => ((x.title || '') + ' ' + x.url).toLowerCase().includes(w));
      (st.later || []).filter(match).slice(0, 3).forEach((x) => { seen.add(x.url); out.push({ g: 'pages', name: x.title || x.url, sub: 'Saved for later: ' + x.url.replace(/^https?:\/\/(www\.)?/, ''), icon: 'link', url: x.url, score: 36, run: () => browse(x.url) }); });
      (st.history || []).filter((x) => match(x) && !seen.has(x.url) && !x.search).slice(0, 4).forEach((x) => { seen.add(x.url); out.push({ g: 'pages', name: x.title || x.url, sub: x.url.replace(/^https?:\/\/(www\.)?/, ''), icon: 'link', url: x.url, score: 30, run: () => browse(x.url) }); });
    }
    // things you copied
    const clips = (D.deskplus && D.deskplus.clips) || [];
    clips.filter((c) => c.toLowerCase().includes(lv)).slice(0, 3).forEach((c) => out.push({ g: 'copied', name: c.replace(/\s+/g, ' ').slice(0, 90), sub: 'Copied earlier. Enter copies it again', icon: 'copy', score: 20, run: () => copyIt(c) }));
  }

  // ---- the query: groups, best first --------------------------------------------------------------------------
  // returns { items, wait } where wait (a promise) brings slower results (files on DiceOS) a moment later
  F.query = function (q, opts) {
    opts = opts || {};
    const v = String(q || '').trim(), out = [];
    if (!v) return { items: empty(), wait: null };
    answers(v, out);
    if (/^:\S/.test(v) && D.extras && D.extras.emojiFind) D.extras.emojiFind(v).slice(0, 8).forEach((x) => out.push({ g: 'emoji', name: x.e + '  ' + x.words.split(' ')[0], sub: 'Enter puts it where you were typing, or copies it', icon: 'dots', score: 90, run: () => D.extras.put(x.e, F.target) }));
    // "send <a link or some words>": Dice Drop, to your other computers
    const snd = /^send\s+(?:to\s+tv\s+)?(.+)$/i.exec(v);
    if (snd && D.cloud && D.cloud.on && D.cloud.on()) {
      const what = snd[1].trim(), url = /^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(what) && !/\s/.test(what) ? (/^https?:/i.test(what) ? what : 'https://' + what) : '';
      D.cloud.devices().filter((d) => !d.me).slice(0, 4).forEach((d) => out.push({ g: 'answer', name: 'Send to ' + d.name, sub: url || what.slice(0, 80), icon: d.tv ? 'tv' : 'desktop', act: 'Send',
        run: () => D.cloud.send(d.id, url ? { url } : { text: what }).then((ok) => D.toast({ icon: 'cloud', c: ok ? '#4b7bec' : '#e5534b', title: ok ? 'Sent to ' + d.name : 'Not sent yet', text: ok ? 'It shows up there in a few seconds.' : 'It goes as soon as Dice Cloud can be reached.' })) }));
    }
    const answered = out.some((x) => x.g === 'answer' && x.big);
    if (!/^[:=]/.test(v)) named(v, out, answered);
    // the web, and Deuce
    const o = L.omni(v, (D.state.st && D.state.st.engine) || 'ddg'), question = /\?\s*$/.test(v) || /^(who|what|whats|when|where|why|how|which|remind|remember|turn|start|is|are|can|does|do|tell|play|add)\b/i.test(v);
    if (o && !/^:/.test(v)) out.push({ g: 'web', name: o.search ? 'Search the web for "' + v + '"' : 'Open ' + v, sub: o.search ? '' : o.url, icon: 'link', url: o.url, score: o.search ? 2 : 75, run: () => browse(o.url) });
    if (D.deuce && D.deuce.ask && (!D.deuce.cfg || D.deuce.cfg().on) && words(v).length >= 2 && !/^[:=]/.test(v) && !answered) out.push({ g: 'deuce', name: 'Ask Deuce: ' + v, sub: 'Answers from the web, or does it for you', icon: 'die', score: question ? 58 : 3, run: () => (D.deuceAsk ? D.deuceAsk(v) : D.deuce.ask(v)) });
    let wait = null;
    if (v.length >= 2 && !/^[:=]/.test(v) && D.extras && D.extras.findFiles && opts.files !== false) {
      // (notes are files too, in ~/notes, but they show up under Notes)
      wait = D.extras.findFiles(v).then((list) => list.filter((f) => !(D.notesApi && /^~\/notes\/.+\.(md|txt)$/i.test(f.path))).slice(0, 6).map((f, i) => ({ g: 'files', name: f.name, sub: f.path, icon: f.dir ? 'box' : 'copy', file: f, score: (f.name.toLowerCase().startsWith(v.toLowerCase()) ? 62 : 34) - i, run: () => D.extras.openFile(f) }))).catch(() => []);
    }
    return { items: out, wait };
  };
  // nothing typed: recent apps, what's next on the calendar, recent notes, a few things to do
  function empty() {
    const out = [];
    (D.state.recent || []).map((id) => D.app(id)).filter((a) => a && !a.suite && (desk() || !a.pc)).slice(0, 5).forEach((a) => out.push({ g: 'recent', name: a.name, sub: a.blurb || '', app: a, run: () => openApp(a) }));
    if (D.axiom && D.axiom.agenda) {
      const t = L.dayKey(new Date()), now = new Date();
      D.axiom.agenda(t, L.addDays(t, 2)).filter((x) => x.allDay || x.end > now).slice(0, 3).forEach((x) => out.push({ g: 'next', name: x.title, sub: when(x.start) + (x.allDay ? ', all day' : ', ' + clock(x.start)), icon: 'bell', c: x.color, ev: x.ev ? x : null, run: () => D.launch('calendar', { arg: x.ev && x.ev.id && (!x.cal || x.cal.kind === 'mine' || x.cal.kind === 'own') ? 'event:' + x.ev.id : 'calendar' }) }));
    }
    if (D.notesApi) D.notesApi.all().sort((a, b) => (b.pin - a.pin) || (b.t - a.t)).slice(0, 3).forEach((n) => out.push({ g: 'notes', name: n.title, sub: (n.book ? n.book + ': ' : '') + (window.DiceMD ? window.DiceMD.snippet(n.text, 80) : ''), icon: 'copy', note: n, run: () => D.notesApi.open(n.rel) }));
    actionList().slice(0, 3).forEach((a) => out.push(Object.assign({ g: 'actions' }, a)));
    return out;
  }
  // put the groups in order: answers first, then whichever group has the best match, the web and Deuce last
  F.arrange = function (items, kind) {
    const by = {};
    items.filter((it) => kind === 'all' || !kind || GROUPS[it.g][2] === kind || (kind === 'web' && it.g === 'deuce')).forEach((it) => (by[it.g] = by[it.g] || []).push(it));
    const best = (g) => (g === 'answer' || g === 'emoji' ? 1e4 : g === 'recent' ? 900 : g === 'next' ? 800 : by[g].reduce((m, it) => Math.max(m, it.score || 0), 0) + (g === 'apps' || g === 'windows' ? 6 : 0));
    return Object.keys(by).sort((a, b) => best(b) - best(a)).map((g) => ({ g, title: GROUPS[g][0], c: GROUPS[g][1], items: by[g].sort((a, b) => (b.score || 0) - (a.score || 0)) }));
  };
  F.kinds = KINDS;
  F.GROUPS = GROUPS;

  // ======================================================================================================
  // ---- the search panel ----
  let el = null, input = null, list = null, prev = null, chips = null, kind = 'all', groups = [], flat = [], sel = 0, seq = 0, paintT = 0, back = null;
  F.isOpen = () => !!(el && el.classList.contains('on'));
  function build() {
    el = h('<div class="dfind" role="dialog" aria-modal="true" aria-label="Search" hidden><div class="df-box">' +
      '<div class="df-in">' + D.glyph('search', 3) + '<input aria-label="Search everything" placeholder="Search apps, notes, files, your calendar, settings…" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="true" aria-controls="df-list"><kbd class="df-esc">Esc</kbd></div>' +
      '<div class="df-chips" role="tablist" aria-label="Kinds"></div>' +
      '<div class="df-body"><div class="df-list" id="df-list" role="listbox" aria-label="Results"></div><aside class="df-prev" aria-live="polite"></aside></div>' +
      '<div class="df-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Tab</kbd> one kind</span><span><kbd>Ctrl</kbd><kbd>Enter</kbd> ask Deuce</span></div></div></div>');
    document.body.appendChild(el);
    input = el.querySelector('input'); list = el.querySelector('.df-list'); prev = el.querySelector('.df-prev'); chips = el.querySelector('.df-chips');
    KINDS.forEach(([k, n]) => { const b = h('<button role="tab" data-k="' + k + '">' + n + '</button>'); b.onclick = () => { setKind(k); input.focus(); }; chips.appendChild(b); });
    input.addEventListener('input', () => { sel = 0; schedule(); });
    el.addEventListener('pointerdown', (e) => { if (e.target === el) F.close(); });
    el.querySelector('.df-esc').onclick = () => F.close();
  }
  function setKind(k) { kind = k; sel = 0; chips.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.k === k))); paint(); }
  // typing: one paint per frame, however fast the keys come
  function schedule() { if (paintT) return; paintT = requestAnimationFrame(() => { paintT = 0; paint(); }); }
  function paint() {
    const q = input.value, my = ++seq, r = F.query(q);
    show(r.items);
    if (r.wait) r.wait.then((files) => { if (my === seq && F.isOpen() && files.length) show(r.items.concat(files), true); });
  }
  function show(items, late) {
    const keepName = late && flat[sel] ? flat[sel].name : null;
    groups = F.arrange(items, kind);
    flat = [];
    const frag = document.createDocumentFragment();
    groups.forEach((g) => {
      const sec = h('<section class="df-g" style="--g:' + g.c + '"><h3>' + esc(g.title) + '</h3></section>');
      g.items.slice(0, kind === 'all' ? (g.g === 'apps' ? 5 : 4) : 12).forEach((it) => {
        const i = flat.length;
        flat.push(it);
        const r = h('<button class="df-i' + (it.big ? ' big' : '') + '" role="option" id="df-' + i + '" data-i="' + i + '"><span class="df-ico"></span><span class="df-t"><b></b>' + (it.sub ? '<small></small>' : '') + '</span>' + (it.act ? '<em>' + esc(it.act) + '</em>' : '') + '</button>');
        r.querySelector('b').textContent = it.name;
        if (it.sub) r.querySelector('small').textContent = it.sub;
        const ico = r.querySelector('.df-ico');
        if (it.app) ico.appendChild(G.appIconEl(it.app.id, 30));
        else { ico.innerHTML = D.glyph(it.icon || 'dots', 2); if (it.c) ico.style.setProperty('--c', it.c); }
        r.onclick = () => run(it);
        r.onpointermove = () => { if (sel !== i) select(i, false); };
        sec.appendChild(r);
      });
      frag.appendChild(sec);
    });
    list.replaceChildren(frag);
    if (!flat.length) list.innerHTML = '<p class="df-none">' + (input.value.trim() ? (kind === 'all' ? 'Nothing found for "' + esc(input.value.trim()) + '".' : 'No ' + esc(KINDS.find((k) => k[0] === kind)[1].toLowerCase()) + ' match. Press Tab to look at everything.') : 'Start typing.') + '</p>';
    if (keepName) { const k = flat.findIndex((x) => x.name === keepName); sel = k >= 0 ? k : sel; }
    select(Math.min(sel, Math.max(0, flat.length - 1)), false);
  }
  function select(i, scroll) {
    sel = i;
    list.querySelectorAll('.df-i.on').forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-selected', 'false'); });
    const r = list.querySelector('[data-i="' + i + '"]');
    if (r) { r.classList.add('on'); r.setAttribute('aria-selected', 'true'); input.setAttribute('aria-activedescendant', r.id); if (scroll !== false) r.scrollIntoView({ block: 'nearest' }); }
    preview(flat[i]);
  }
  // the preview beside the list: the note itself, the event, the app, the page
  function preview(it) {
    prev.innerHTML = '';
    if (!it) return;
    const card = h('<div class="df-pv"></div>');
    if (it.note && window.DiceMD) {
      const n = (D.notesApi.all().find((x) => x.rel === it.note.rel) || {});
      card.innerHTML = '<p class="df-pk">Note' + (n.book ? ' in ' + esc(n.book) : '') + '</p><h4></h4><div class="md df-md"></div>';
      card.querySelector('h4').textContent = it.name;
      const body = String(n.text || '').replace(/^\s*#{1,2}\s+(.*)\n?/, (m, t) => (t.trim().toLowerCase() === it.name.toLowerCase() ? '' : m));
      card.querySelector('.df-md').innerHTML = window.DiceMD.render(body.slice(0, 1600));
    } else if (it.ev && it.ev.start) {
      const x = it.ev, e = x.ev || {};
      card.innerHTML = '<p class="df-pk"><i style="background:' + esc(x.color || '#d45d9a') + '"></i>' + esc((x.cal && x.cal.name) || 'Calendar') + '</p><h4></h4><p class="df-when"></p>' + (e.where ? '<p class="df-where"></p>' : '') + (e.notes ? '<p class="df-notes"></p>' : '');
      card.querySelector('h4').textContent = it.name;
      card.querySelector('.df-when').textContent = when(x.start) + (x.allDay ? ', all day' : ', ' + clock(x.start) + (x.end ? ' to ' + clock(x.end) : ''));
      if (e.where) card.querySelector('.df-where').textContent = e.where;
      if (e.notes) card.querySelector('.df-notes').textContent = e.notes.slice(0, 400);
    } else if (it.app) {
      const c = D.coverEl ? D.coverEl(it.app, 'square') : null;
      if (c) { c.className = 'df-cover'; card.appendChild(c); }
      card.appendChild(h('<h4>' + esc(it.app.name) + '</h4>'));
      card.appendChild(h('<p></p>')).textContent = it.app.line || it.app.blurb || '';
    } else if (it.big) {
      card.innerHTML = '<p class="df-pk">' + esc(it.sub || '') + '</p><p class="df-answer"></p>';
      card.querySelector('.df-answer').textContent = it.name.replace(/^= /, '');
    } else {
      card.innerHTML = '<p class="df-pk"></p><h4></h4>' + (it.sub ? '<p class="df-sub"></p>' : '');
      card.querySelector('.df-pk').textContent = GROUPS[it.g][0];
      card.querySelector('h4').textContent = it.name;
      if (it.sub) card.querySelector('.df-sub').textContent = it.sub;
    }
    card.style.setProperty('--g', it.c || GROUPS[it.g][1]);
    const go = h('<button class="df-go">' + esc(it.act || (it.g === 'web' || it.g === 'deuce' ? 'Go' : 'Open')) + ' <kbd>Enter</kbd></button>');
    go.onclick = () => run(it);
    card.appendChild(go);
    prev.appendChild(card);
  }
  function run(it) {
    if (!it) return;
    F.close(true);
    S.play('select');
    try { it.run(); } catch (e) { console.warn('search', e); }
  }

  F.open = function (q, opts) {
    opts = opts || {};
    if (!el) build();
    if (D.dicemenu && D.dicemenu.isOpen && D.dicemenu.isOpen()) D.dicemenu.close();
    if (D.menu && D.menu.close) D.menu.close(true);
    if (D.qam && D.qam.close) D.qam.close(true);
    const ae = document.activeElement;
    F.target = ae && ae !== input && (ae.tagName === 'TEXTAREA' || (ae.tagName === 'INPUT' && !/^(range|checkbox|radio|button)$/i.test(ae.type)) || ae.isContentEditable) ? ae : null;
    back = D.nav.el;
    el.classList.toggle('tv', !desk());
    if (!F.isOpen()) { el.hidden = false; requestAnimationFrame(() => el.classList.add('on')); S.play('open'); }
    input.value = q || '';
    kind = opts.kind || 'all'; setKind(kind);
    setTimeout(() => { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }, 30);
  };
  F.close = function (quiet) {
    if (!F.isOpen()) return;
    el.classList.remove('on');
    setTimeout(() => { if (el && !el.classList.contains('on')) el.hidden = true; }, 160);
    if (!quiet) S.play('close');
    if (input === document.activeElement) input.blur();
    if (desk()) { const t = D.desk.top(); if (t) D.desk.focus(t); }
    else if (back && back.isConnected) D.nav.focus(back, { scroll: false });
  };
  F.toggle = (q) => (F.isOpen() ? F.close() : F.open(q));
  const step = (d) => { if (flat.length) select((sel + d + flat.length) % flat.length); };
  const nextKind = (d) => { const i = KINDS.findIndex((k) => k[0] === kind); setKind(KINDS[(i + d + KINDS.length) % KINDS.length][0]); S.play('tab'); };
  // buttons from a controller or a TV remote
  F.action = function (a) {
    if (!F.isOpen()) return false;
    if (a === 'up' || a === 'down') { step(a === 'down' ? 1 : -1); S.play('move'); return true; }
    if (a === 'lb' || a === 'rb') { nextKind(a === 'rb' ? 1 : -1); return true; }
    if (a === 'left' || a === 'right') { if (document.activeElement !== input) nextKind(a === 'right' ? 1 : -1); return true; }
    if (a === 'a') { run(flat[sel]); return true; }
    if (a === 'b' || a === 'search') { F.close(); return true; }
    if (a === 'y') { input.focus(); return true; } // type (the on-screen keyboard comes up)
    return true;
  };
  // the keyboard, while typing in the box
  D.keyFirst.push((e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && !e.shiftKey && (e.key === ' ' || e.code === 'Space') && !D.booting && !D.$('#osk.open')) { e.preventDefault(); e.stopPropagation(); F.toggle(); return true; }
    if (!F.isOpen() || D.$('#osk.open') || D.$('#dialog.open')) return false;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); step(k === 'ArrowDown' ? 1 : -1); return true; }
    if (k === 'PageDown' || k === 'PageUp') { e.preventDefault(); step(k === 'PageDown' ? 5 : -5); return true; }
    if (k === 'Enter' && mod) { e.preventDefault(); const v = input.value.trim(); if (v && D.deuce) { F.close(true); (D.deuceAsk || D.deuce.ask)(v); } return true; }
    if (k === 'Enter') { e.preventDefault(); run(flat[sel]); return true; }
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); if (input.value && document.activeElement === input) { input.value = ''; sel = 0; paint(); } else F.close(); return true; }
    if (k === 'Tab') { e.preventDefault(); nextKind(e.shiftKey ? -1 : 1); return true; }
    // typing while the panel is open but the box isn't focused (after a click): it goes in the box
    if (document.activeElement !== input && k.length === 1 && !mod && !e.altKey) { input.focus(); return false; }
    return false;
  });
  D.on('desk', () => F.close(true));
})();
