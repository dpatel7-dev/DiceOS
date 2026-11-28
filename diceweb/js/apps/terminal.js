// Terminal (2.7): tabs, panes side by side, completions you can see, history you can search.
//
// On DiceOS each pane is a real shell (js/apps/realterm.js). In a browser, each is DiceWeb's own shell
// (L.run in js/logic.js), with its disk kept in the browser: ls, cd, cat, grep, find, cp, mv, pipes (a | b),
// a && b, and > file after anything.
// Tab completes (a list comes up when there's more than one), → takes the grey suggestion from what you
// typed before, Ctrl+R searches all of it. Ctrl+Shift+T a new tab, Ctrl+Shift+D a pane beside this one,
// Ctrl+Shift+E one below, Alt + arrows between panes, Ctrl+Shift+F finds in what's shown, Ctrl + = and
// Ctrl + - for bigger and smaller text. Colours from the ⋯ menu.
(function () {
  'use strict';
  const D = window.Dice, L = D.L, esc = D.esc, h = D.h;
  const DESC = {
    help: 'what you can type', ls: 'what\'s in a folder', cd: 'go into a folder', pwd: 'where you are', cat: 'show a file', echo: 'say something (or > a file)',
    mkdir: 'make a folder', touch: 'make a file', rm: 'remove', cp: 'copy', mv: 'move or rename', grep: 'lines with some words', find: 'files by name',
    head: 'the start of a file', tail: 'the end of a file', wc: 'count lines and words', sort: 'sort lines', uniq: 'drop repeated lines', tree: 'everything under a folder',
    calc: 'a sum', cal: 'this month', roll: 'roll dice', apps: 'every app', open: 'open an app', say: 'a friend says something', look: 'day or night',
    neofetch: 'about this computer', date: 'the date and time', whoami: 'your name', uptime: 'how long DiceWeb has been on', history: 'what you typed before',
    fortune: 'a tip', clear: 'a clean screen', exit: 'close this', notes: 'your notes', man: 'help for one command',
  };
  const COMMANDS = Object.keys(DESC);
  const THEMES = {
    dice: ['Dice', null], night: ['Night', true], paper: ['Paper', false], ocean: ['Ocean', true], forest: ['Forest', true], amber: ['Amber', true], rose: ['Rosé', false],
  };
  const conf = () => { const t = D.state.term && typeof D.state.term === 'object' ? D.state.term : (D.state.term = {}); if (!THEMES[t.theme]) t.theme = 'dice'; if (!(t.size >= 10 && t.size <= 26)) t.size = 14; return t; };
  const isDark = () => { const t = THEMES[conf().theme][1]; return t === null ? document.documentElement.getAttribute('data-look') === 'dark' : t; };

  D.register({ id: 'terminal', mount(root, ctx) {
    root.classList.add('tx');
    root.innerHTML = '<div class="tx-bar" role="tablist" aria-label="Terminal tabs"><div class="tx-tabs"></div>' +
      '<button class="tx-b tx-add" data-nav data-key="tx:new" aria-label="New tab (Ctrl+Shift+T)" title="New tab (Ctrl+Shift+T)">+</button><span class="tx-sp"></span>' +
      '<button class="tx-b" data-nav data-key="tx:right" aria-label="A pane beside this one (Ctrl+Shift+D)" title="Side by side (Ctrl+Shift+D)"><i class="tx-split r"></i></button>' +
      '<button class="tx-b" data-nav data-key="tx:down" aria-label="A pane below this one (Ctrl+Shift+E)" title="One above the other (Ctrl+Shift+E)"><i class="tx-split d"></i></button>' +
      '<button class="tx-b" data-nav data-key="tx:find" aria-label="Find in what\'s shown (Ctrl+Shift+F)" title="Find (Ctrl+Shift+F)">' + D.glyph('search', 1) + '</button>' +
      '<button class="tx-b" data-nav data-key="tx:more" aria-label="Colours and text size" title="Colours and text size">⋯</button></div><div class="tx-pages"></div>';
    const tabsEl = root.querySelector('.tx-tabs'), pagesEl = root.querySelector('.tx-pages');
    const tabs = [];
    let cur = null; // the tab in front
    let seq = 0;
    function style() {
      const c = conf();
      root.dataset.theme = c.theme;
      root.classList.toggle('tx-dark', isDark());
      root.style.setProperty('--tx-size', c.size + 'px');
      tabs.forEach((t) => t.panes.forEach((p) => p.repaint && p.repaint()));
    }

    // ---- tabs and panes ----
    function newTab(cmd) {
      if (tabs.length >= 8) { D.toast({ icon: 'keys', title: 'Eight tabs is the most', text: 'Close one first (Ctrl+Shift+W).' }); return; }
      const t = { id: ++seq, panes: [], dir: 'row', page: h('<div class="tx-page"></div>'), tab: h('<div class="tx-tab" role="tab"><button class="tx-tt" data-nav></button><button class="tx-tx" aria-label="Close tab">×</button></div>'), at: 0 };
      t.tab.querySelector('.tx-tt').dataset.key = 'tx:tab' + t.id;
      t.tab.querySelector('.tx-tt').onclick = () => show(t);
      t.tab.querySelector('.tx-tx').onclick = (e) => { e.stopPropagation(); closeTab(t); };
      t.tab.querySelector('.tx-tt').onauxclick = (e) => { if (e.button === 1) closeTab(t); };
      tabsEl.appendChild(t.tab); pagesEl.appendChild(t.page);
      tabs.push(t);
      addPane(t, null, cmd);
      show(t);
      return t;
    }
    function addPane(t, dir, cmd) {
      if (t.panes.length >= 4) { D.toast({ icon: 'keys', title: 'Four panes is the most', text: 'Try a new tab (Ctrl+Shift+T).' }); return null; }
      if (dir && t.panes.length === 1) t.dir = dir;
      const host = { keys: shortcut, title: () => titles(), dark: isDark, focused: (p) => { t.at = t.panes.indexOf(p); paintFocus(); }, closed: (p) => closePane(t, p) };
      const p = D.realTerm ? D.realTerm.pane(host) : pretend(host);
      // the new pane goes just after the one you're in
      const idx = t.panes.length ? t.at + 1 : 0;
      t.page.insertBefore(p.el, t.panes[idx] ? t.panes[idx].el : null);
      t.panes.splice(idx, 0, p);
      t.at = idx;
      layout(t);
      if (p.start) p.start();
      if (cmd) p.type(cmd);
      setTimeout(() => { p.focus(); t.panes.forEach((x) => x.fit && x.fit()); }, 30);
      titles();
      return p;
    }
    function layout(t) {
      t.page.className = 'tx-page tx-' + t.dir + ' n' + t.panes.length;
      paintFocus();
    }
    function show(t) {
      cur = t;
      tabs.forEach((x) => { x.page.hidden = x !== t; x.tab.classList.toggle('on', x === t); x.tab.setAttribute('aria-selected', String(x === t)); });
      const p = t.panes[t.at] || t.panes[0];
      setTimeout(() => { t.panes.forEach((x) => x.fit && x.fit()); if (p) p.focus(); }, 20);
      titles();
    }
    function closePane(t, p) {
      const i = t.panes.indexOf(p);
      if (i < 0) return;
      p.close(); p.el.remove();
      t.panes.splice(i, 1);
      if (!t.panes.length) return closeTab(t);
      t.at = Math.max(0, Math.min(t.at, t.panes.length - 1));
      layout(t);
      setTimeout(() => { t.panes.forEach((x) => x.fit && x.fit()); t.panes[t.at].focus(); }, 20);
      titles();
    }
    function closeTab(t) {
      const i = tabs.indexOf(t);
      if (i < 0) return;
      t.panes.forEach((p) => p.close());
      t.tab.remove(); t.page.remove();
      tabs.splice(i, 1);
      if (!tabs.length) { ctx.close(); return; }
      if (cur === t) show(tabs[Math.max(0, i - 1)]);
      titles();
    }
    function titles() {
      tabs.forEach((t) => { const p = t.panes[t.at] || t.panes[0]; t.tab.querySelector('.tx-tt').textContent = (p ? p.title : 'Shell') + (t.panes.length > 1 ? ' (' + t.panes.length + ')' : ''); });
      const p = cur && (cur.panes[cur.at] || cur.panes[0]);
      ctx.setTitle((p ? p.title + ' – ' : '') + 'Terminal');
      root.classList.toggle('one-tab', tabs.length === 1);
    }
    function paintFocus() { tabs.forEach((t) => t.panes.forEach((p, i) => p.el.classList.toggle('on', i === t.at && t.panes.length > 1))); }
    const active = () => cur && (cur.panes[cur.at] || cur.panes[0]);
    // Alt + arrows: the pane that way
    function moveFocus(key) {
      const t = cur; if (!t || t.panes.length < 2) return;
      const r = t.panes[t.at].el.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      let best = -1, bd = Infinity;
      t.panes.forEach((p, i) => {
        if (i === t.at) return;
        const q = p.el.getBoundingClientRect(), dx = q.left + q.width / 2 - cx, dy = q.top + q.height / 2 - cy;
        const ok = key === 'ArrowRight' ? dx > 4 : key === 'ArrowLeft' ? dx < -4 : key === 'ArrowDown' ? dy > 4 : dy < -4;
        const d = Math.abs(dx) + Math.abs(dy);
        if (ok && d < bd) { bd = d; best = i; }
      });
      if (best >= 0) { t.at = best; paintFocus(); t.panes[best].focus(); titles(); }
    }
    function size(d) { const c = conf(); c.size = d === 0 ? 14 : Math.max(10, Math.min(26, c.size + d)); D.save(); style(); }
    // Terminal's own keys, from any pane
    function shortcut(e, pane) {
      const k = e.key, cs = (e.ctrlKey || e.metaKey) && e.shiftKey;
      const stop = () => { e.preventDefault(); e.stopPropagation(); return true; };
      if (cs && (k === 'T' || k === 't')) { newTab(); return stop(); }
      if (cs && (k === 'W' || k === 'w')) { if (cur) closePane(cur, pane || active()); return stop(); }
      if (cs && (k === 'D' || k === 'd')) { if (cur) addPane(cur, 'row'); return stop(); }
      if (cs && (k === 'E' || k === 'e')) { if (cur) addPane(cur, 'col'); return stop(); }
      if (cs && (k === 'F' || k === 'f')) { const p = pane || active(); if (p) finder(p); return stop(); }
      if (e.altKey && !e.ctrlKey && /^Arrow/.test(k)) { moveFocus(k); return stop(); }
      if (e.altKey && !e.ctrlKey && /^[1-9]$/.test(k) && tabs[+k - 1]) { show(tabs[+k - 1]); return stop(); }
      if (e.ctrlKey && !e.shiftKey && (k === 'PageDown' || k === 'PageUp') && tabs.length > 1) { show(tabs[(tabs.indexOf(cur) + (k === 'PageDown' ? 1 : -1) + tabs.length) % tabs.length]); return stop(); }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (k === '=' || k === '+')) { size(1); return stop(); }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && k === '-') { size(-1); return stop(); }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && k === '0') { size(0); return stop(); }
      return false;
    }
    root.addEventListener('keydown', (e) => { shortcut(e); });

    // ---- find in what's shown ----
    function finder(p) {
      let bar = p.el.querySelector('.tx-findbar');
      if (bar) { bar.querySelector('input').select(); return; }
      bar = h('<div class="tx-findbar" role="search"><input aria-label="Find in what\'s shown" placeholder="Find" spellcheck="false" autocomplete="off"><span class="tx-fc"></span><button aria-label="Previous" title="Previous (Shift+Enter)">↑</button><button aria-label="Next" title="Next (Enter)">↓</button><button aria-label="Close" title="Close (Esc)">×</button></div>');
      p.el.appendChild(bar);
      const input = bar.querySelector('input'), count = bar.querySelector('.tx-fc'), [up, down, x] = bar.querySelectorAll('button');
      let hits = [], at = 0;
      const can = typeof Highlight !== 'undefined' && CSS.highlights;
      function look() {
        const q = input.value.toLowerCase();
        hits = [];
        if (can) { CSS.highlights.delete('tx-find'); CSS.highlights.delete('tx-find-on'); }
        if (q.length >= 1) {
          const walker = document.createTreeWalker(p.scroller, NodeFilter.SHOW_TEXT);
          let n;
          while ((n = walker.nextNode()) && hits.length < 500) {
            const t = n.nodeValue.toLowerCase();
            let i = t.indexOf(q);
            while (i >= 0 && hits.length < 500) { const r = new Range(); r.setStart(n, i); r.setEnd(n, i + q.length); hits.push(r); i = t.indexOf(q, i + q.length); }
          }
        }
        at = Math.max(0, hits.length - 1);
        paint();
      }
      function paint() {
        count.textContent = hits.length ? (at + 1) + ' of ' + hits.length : input.value ? 'None' : '';
        if (!hits.length) return;
        if (can) { CSS.highlights.set('tx-find', new Highlight(...hits)); CSS.highlights.set('tx-find-on', new Highlight(hits[at])); }
        const r = hits[at].getBoundingClientRect(), s = p.scroller.getBoundingClientRect();
        if (r.top < s.top + 10 || r.bottom > s.bottom - 10) p.scroller.scrollTop += r.top - s.top - s.height / 2;
      }
      const go = (d) => { if (hits.length) { at = (at + d + hits.length) % hits.length; paint(); } };
      const close = () => { if (can) { CSS.highlights.delete('tx-find'); CSS.highlights.delete('tx-find-on'); } bar.remove(); p.focus(); if (D.keyHook && D.keyHook.tx) D.keyHook = null; };
      input.addEventListener('input', look);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
        else shortcut(e, p);
      });
      input.addEventListener('focus', () => { const hk = (e) => e.target === input && !(e.ctrlKey && (e.key === '1' || e.key === '2')); hk.tx = true; D.keyHook = hk; });
      up.onclick = () => go(-1); down.onclick = () => go(1); x.onclick = close;
      input.focus();
    }

    // ---- the pretend shell: one pane ----
    function pretend(host) {
      const el = h('<div class="tx-pane"><div class="tx-out" aria-live="polite"></div>' +
        '<div class="tx-rs" hidden><span>Find in what you typed before</span><input aria-label="Find in what you typed before" spellcheck="false" autocomplete="off"><b class="tx-rsm"></b></div>' +
        '<form class="tx-line"><label class="tx-ps"></label><span class="tx-field"><span class="tx-ghost" aria-hidden="true"></span><input class="tx-in" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Type a command"></span></form>' +
        '<div class="tx-pop" role="listbox" hidden></div></div>');
      const out = el.querySelector('.tx-out'), input = el.querySelector('.tx-in'), ps = el.querySelector('.tx-ps'), ghost = el.querySelector('.tx-ghost'), pop = el.querySelector('.tx-pop');
      const rs = el.querySelector('.tx-rs'), rsIn = rs.querySelector('input'), rsMatch = rs.querySelector('.tx-rsm');
      let cwd = D.home(), prev = null, hi = (D.state.hist || []).length, draft = '', opts = [], optAt = 0, rsAt = -1;
      const hist = () => (D.state.hist = Array.isArray(D.state.hist) ? D.state.hist : []);
      const where = () => (cwd === D.home() ? '~' : cwd.startsWith(D.home() + '/') ? '~' + cwd.slice(D.home().length) : cwd);
      function prompt() {
        ps.innerHTML = '<span class="t-hi">' + esc(D.user()) + '@' + (D.sys ? 'dice' : 'diceweb') + '</span> <span class="t-dir">' + esc(where()) + '</span> <span class="t-dim">$</span>';
        pane.title = where();
        host.title(pane);
      }
      // lots of output at once arrives in one go (one layout, not one per line)
      function lines(list, cls) {
        const frag = document.createDocumentFragment();
        list.forEach((x) => {
          const d = document.createElement('div');
          d.className = 'tl ' + (cls || '');
          if (typeof x === 'string') d.textContent = x;
          else x.s.forEach(([t, c]) => { const s = document.createElement('span'); s.textContent = t; if (c) s.className = 't-' + c; d.appendChild(s); });
          frag.appendChild(d);
        });
        out.appendChild(frag);
        // keep the scrollback to 3000 lines
        while (out.childElementCount > 3000) out.firstElementChild.remove();
      }
      const bottom = () => { out.scrollTop = out.scrollHeight; };
      function run(text) {
        // !! and !3: again
        const h0 = hist();
        text = text.replace(/^!!$/, h0[h0.length - 1] || '').replace(/^!(\d+)$/, (m, n) => h0[+n - 1] || m);
        lines([{ s: [[ps.textContent + ' ', 'dim'], [text, 'cmd']] }], 'tl-cmd');
        if (text.trim() && text !== h0[h0.length - 1]) { h0.push(text); if (h0.length > 500) h0.splice(0, h0.length - 500); }
        hi = h0.length; draft = '';
        const apps = D.all().map((a) => ({ id: a.id, name: a.name, kind: a.suite ? 'suite' : a.kind }));
        const friends = {}; D.friends.forEach((f) => { friends[f.id] = f.name; });
        const t0 = performance.now();
        const res = L.run(text, { disk: D.state.disk, cwd, prev, user: D.user(), apps, friends, rand: Math.random, now: Date.now(), started: D.started, history: h0, look: D.state.look === 'auto' ? 'follows the clock (' + (D.night() ? 'night' : 'day') + ' now)' : D.state.look, screen: innerWidth + 'x' + innerHeight, version: D.version });
        if (res.clear) out.innerHTML = '';
        lines(res.out);
        cwd = res.cwd; prev = res.prev;
        if (res.changed) D.emit('disk');
        if (res.look) { D.set('look', res.look); D.applyLook(true); }
        if (res.rolled) ctx.sound.play('rattle');
        if (text.trim()) D.state.stats.cmds = (D.state.stats.cmds || 0) + 1;
        if (performance.now() - t0 > 400) lines([{ s: [['(took ' + Math.round(performance.now() - t0) + ' ms)', 'dim']] }]);
        D.save();
        prompt();
        bottom();
        if (res.open) setTimeout(() => ctx.open(res.open), 250);
        if (res.exit) setTimeout(() => host.closed(pane), 120);
      }
      el.querySelector('form').onsubmit = (e) => { e.preventDefault(); const v = input.value; input.value = ''; closePop(); paintGhost(); run(v); };

      // ---- the grey suggestion: the last thing you typed that starts like this ----
      let sugg = '';
      function paintGhost() {
        const v = input.value;
        sugg = '';
        if (v.length >= 2 && input.selectionStart === v.length) { const h0 = hist(); for (let i = h0.length - 1; i >= 0; i--) if (h0[i].startsWith(v) && h0[i] !== v) { sugg = h0[i]; break; } }
        ghost.innerHTML = sugg && input.scrollWidth <= input.clientWidth + 1 ? '<i>' + esc(v) + '</i>' + esc(sugg.slice(v.length)) : '';
      }
      // ---- completing: one choice fills in, more show a list ----
      function choices() {
        const v = input.value.slice(0, input.selectionStart), parts = v.split(' '), last = parts[parts.length - 1];
        let list;
        if (parts.length === 1) list = COMMANDS.filter((c) => c.startsWith(last)).map((c) => ({ v: c, label: c, sub: DESC[c], kind: 'cmd' }));
        else if (/^(open|start|play)$/.test(parts[0])) list = D.all().filter((a) => !a.suite).filter((a) => a.id.startsWith(last.toLowerCase()) || a.name.toLowerCase().startsWith(last.toLowerCase())).map((a) => ({ v: a.id, label: a.id, sub: a.name, kind: 'app' }));
        else if (/^(man|help)$/.test(parts[0])) list = COMMANDS.filter((c) => c.startsWith(last)).map((c) => ({ v: c, label: c, sub: DESC[c], kind: 'cmd' }));
        else if (/^look$/.test(parts[0])) list = ['day', 'night', 'auto'].filter((x) => x.startsWith(last)).map((x) => ({ v: x, label: x, kind: 'word' }));
        else {
          const slash = last.lastIndexOf('/'), dir = slash >= 0 ? last.slice(0, slash + 1) : '';
          const node = L.walk(D.state.disk, L.resolve(cwd, dir || '.', D.home()));
          const dirsOnly = /^cd$/.test(parts[0]);
          list = node && node.type === 'dir' ? Object.keys(node.kids).filter((n) => n.startsWith(last.slice(slash + 1)) && !(n.startsWith('.') && !last.slice(slash + 1).startsWith('.')) && (!dirsOnly || node.kids[n].type === 'dir')).sort()
            .map((n) => { const d = node.kids[n].type === 'dir'; const q = /\s/.test(n) ? '"' + dir + n + (d ? '/' : '') + '"' : dir + n + (d ? '/' : ''); return { v: q, label: n + (d ? '/' : ''), kind: d ? 'dir' : 'file', end: d }; }) : [];
        }
        return { list, start: v.length - last.length };
      }
      function take(c, start) {
        const v = input.value, end = input.selectionStart;
        const ins = c.v + (c.end || c.kind === 'dir' ? '' : ' ');
        input.value = v.slice(0, start) + ins + v.slice(end);
        const at = start + ins.length;
        input.setSelectionRange(at, at);
        closePop(); paintGhost();
      }
      function complete(dir) {
        if (!pop.hidden) { optAt = (optAt + (dir || 1) + opts.length) % opts.length; paintPop(); return; }
        const { list, start } = choices();
        if (!list.length) { D.S.play('error'); return; }
        if (list.length === 1) return take(list[0], start);
        // the part they all share fills in first
        let common = list[0].v;
        list.forEach((c) => { while (!c.v.startsWith(common)) common = common.slice(0, -1); });
        const typed = input.value.slice(start, input.selectionStart);
        if (common.length > typed.length && !common.startsWith('"')) { const v = input.value; input.value = v.slice(0, start) + common + v.slice(input.selectionStart); input.setSelectionRange(start + common.length, start + common.length); }
        opts = list.slice(0, 60); opts.start = start; optAt = 0;
        paintPop();
      }
      function paintPop() {
        pop.hidden = false;
        pop.innerHTML = '';
        opts.forEach((c, i) => {
          const b = h('<button type="button" role="option" class="tx-o k-' + c.kind + (i === optAt ? ' on' : '') + '" aria-selected="' + (i === optAt) + '"><b></b>' + (c.sub ? '<small></small>' : '') + '</button>');
          b.querySelector('b').textContent = c.label;
          if (c.sub) b.querySelector('small').textContent = c.sub;
          b.onmousedown = (e) => e.preventDefault();
          b.onclick = () => { take(c, opts.start); input.focus(); };
          pop.appendChild(b);
        });
        const on = pop.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
      }
      function closePop() { pop.hidden = true; opts = []; }

      // ---- Ctrl+R: find in what you typed before ----
      function rsOpen() { rs.hidden = false; rsIn.value = input.value; rsAt = hist().length; rsFind(-1); rsIn.focus(); }
      function rsFind(d) {
        const q = rsIn.value, h0 = hist();
        let i = rsAt + d;
        for (; i >= 0 && i < h0.length; i += d) if (!q || h0[i].includes(q)) break;
        if (i >= 0 && i < h0.length) { rsAt = i; const s = h0[i], k = q ? s.indexOf(q) : -1; rsMatch.innerHTML = k >= 0 ? esc(s.slice(0, k)) + '<u>' + esc(q) + '</u>' + esc(s.slice(k + q.length)) : esc(s); rs.classList.remove('none'); }
        else if (d < 0) { rs.classList.add('none'); if (!rsMatch.textContent) rsMatch.textContent = 'Nothing like that yet'; }
      }
      function rsClose(take) { const h0 = hist(); if (take && h0[rsAt] && !rs.classList.contains('none')) input.value = h0[rsAt]; rs.hidden = true; rsMatch.textContent = ''; input.focus(); input.setSelectionRange(input.value.length, input.value.length); paintGhost(); }
      rsIn.addEventListener('input', () => { rsAt = hist().length; rsMatch.textContent = ''; rsFind(-1); });
      rsIn.addEventListener('keydown', (e) => {
        if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) { e.preventDefault(); rsFind(-1); }
        else if (e.ctrlKey && (e.key === 's' || e.key === 'S')) { e.preventDefault(); rsFind(1); }
        else if (e.key === 'Enter') { e.preventDefault(); rsClose(true); if (!e.shiftKey) el.querySelector('form').requestSubmit(); }
        else if (e.key === 'Escape' || (e.ctrlKey && (e.key === 'g' || e.key === 'c'))) { e.preventDefault(); rsClose(false); }
        else if (e.key === 'ArrowRight' || e.key === 'Tab') { e.preventDefault(); rsClose(true); }
      });

      // ---- keys while typing ----
      input.addEventListener('keydown', (e) => {
        if (shortcut(e, pane)) return;
        const k = e.key, ctrl = e.ctrlKey || e.metaKey, end = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
        if (!pop.hidden) {
          if (k === 'ArrowDown' || k === 'ArrowUp') { e.preventDefault(); optAt = (optAt + (k === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length; paintPop(); return; }
          if (k === 'Enter' || (k === 'ArrowRight' && end)) { e.preventDefault(); take(opts[optAt], opts.start); return; }
          if (k === 'Escape') { e.preventDefault(); closePop(); return; }
        }
        if (k === 'Tab') { e.preventDefault(); complete(e.shiftKey ? -1 : 1); return; }
        if (k === 'ArrowUp' || k === 'ArrowDown') {
          e.preventDefault();
          const h0 = hist();
          if (hi === h0.length) draft = input.value;
          // with something typed, only the ones that start like it
          const pre = draft.trim();
          let i = hi;
          do { i += k === 'ArrowUp' ? -1 : 1; } while (i >= 0 && i < h0.length && pre && !h0[i].startsWith(pre));
          if (i < 0) return;
          hi = Math.min(i, h0.length);
          input.value = hi >= h0.length ? draft : h0[hi];
          input.setSelectionRange(input.value.length, input.value.length);
          closePop(); paintGhost();
          return;
        }
        if ((k === 'ArrowRight' || k === 'End') && end && sugg) { e.preventDefault(); input.value = sugg; paintGhost(); return; }
        if (ctrl && k === 'ArrowRight' && end && sugg) { e.preventDefault(); const rest = sugg.slice(input.value.length), m = /^\s*\S+/.exec(rest); input.value += m ? m[0] : rest; paintGhost(); return; }
        if (ctrl && !e.shiftKey && (k === 'r' || k === 'R')) { e.preventDefault(); rsOpen(); return; }
        if (ctrl && !e.shiftKey && (k === 'l' || k === 'L')) { e.preventDefault(); out.innerHTML = ''; return; }
        if (ctrl && !e.shiftKey && (k === 'c' || k === 'C') && !getSelection().toString()) { e.preventDefault(); lines([{ s: [[ps.textContent + ' ', 'dim'], [input.value, 'cmd'], ['^C', 'dim']] }], 'tl-cmd'); input.value = ''; closePop(); paintGhost(); bottom(); return; }
        if (ctrl && e.shiftKey && (k === 'C' || k === 'c')) { e.preventDefault(); const t = getSelection().toString(); if (t && navigator.clipboard) navigator.clipboard.writeText(t).catch(() => {}); return; }
        if (ctrl && !e.shiftKey && (k === 'u' || k === 'U')) { e.preventDefault(); input.value = input.value.slice(input.selectionStart); input.setSelectionRange(0, 0); paintGhost(); return; }
        if (ctrl && !e.shiftKey && (k === 'w' || k === 'W')) { e.preventDefault(); const s = input.selectionStart, before = input.value.slice(0, s).replace(/\S+\s*$/, ''); input.value = before + input.value.slice(s); input.setSelectionRange(before.length, before.length); paintGhost(); return; }
        if (k === 'Escape') { e.preventDefault(); if (input.value) { input.value = ''; paintGhost(); } return; }
      });
      input.addEventListener('input', () => { hi = hist().length; if (!pop.hidden) { const { list, start } = choices(); if (list.length) { opts = list.slice(0, 60); opts.start = start; optAt = 0; paintPop(); } else closePop(); } paintGhost(); });
      input.addEventListener('focus', () => { host.focused(pane); D.keyHook = (e) => e.target === input && !(e.ctrlKey && (e.key === '1' || e.key === '2')); });
      input.addEventListener('blur', () => { if (D.keyHook) D.keyHook = null; setTimeout(() => { if (!el.contains(document.activeElement)) closePop(); }, 100); });
      ['click', 'keyup'].forEach((ev) => input.addEventListener(ev, paintGhost));
      el.addEventListener('pointerup', (e) => { if (!getSelection().toString() && !e.target.closest('.tx-findbar, .tx-rs, .tx-pop')) input.focus(); });
      const pane = {
        el, title: '~',
        start() {
          lines([{ s: [[D.brand + ' ' + D.version + ' Terminal. ', 'hi'], ['Type ', 'out'], ['help', 'hi'], [' to see what you can do. Tab completes, Ctrl+R finds what you typed before.', 'out']] }]);
          prompt();
        },
        focus() { input.focus({ preventScroll: true }); },
        fit() {},
        repaint() {},
        type(cmd) { input.value = String(cmd); input.focus(); paintGhost(); },
        clear() { out.innerHTML = ''; },
        scroller: out,
        close() { if (document.activeElement === input) D.keyHook = null; },
      };
      return pane;
    }

    // ---- the top bar ----
    root.querySelector('[data-key="tx:new"]').onclick = () => newTab();
    root.querySelector('[data-key="tx:right"]').onclick = () => cur && addPane(cur, 'row');
    root.querySelector('[data-key="tx:down"]').onclick = () => cur && addPane(cur, 'col');
    root.querySelector('[data-key="tx:find"]').onclick = () => { const p = active(); if (p) finder(p); };
    root.querySelector('[data-key="tx:more"]').onclick = (e) => {
      const c = conf(), r = e.currentTarget.getBoundingClientRect();
      const items = Object.entries(THEMES).map(([k, [n]]) => ({ label: (c.theme === k ? '✓ ' : '  ') + n + (k === 'dice' ? ' (follows day and night)' : ''), run: () => { c.theme = k; D.save(); style(); } }))
        .concat(['-', { label: 'Bigger text  (Ctrl + =)', run: () => size(1) }, { label: 'Smaller text  (Ctrl + −)', run: () => size(-1) }, { label: 'Clear this pane  (Ctrl+L)', run: () => { const p = active(); if (p) p.clear(); } }, '-', { label: 'Close this pane  (Ctrl+Shift+W)', run: () => cur && closePane(cur, active()) }]);
      if (D.deskplus && D.deskplus.menu && D.desk && D.desk.on) D.deskplus.menu(r.right - 240, r.bottom + 6, items);
      else D.ask({ title: 'Terminal', text: 'Colours, and the size of the text.', buttons: items.filter((i) => i !== '-').map((i, k) => ({ label: i.label.trim(), value: k })).concat([{ label: 'Done', value: -1 }]) }).then((k) => { const list = items.filter((i) => i !== '-'); if (list[k]) list[k].run(); });
    };
    const offLook = D.on('look', () => { if (conf().theme === 'dice') style(); });
    // hey (and den) type a command in for you; you press Enter
    const offType = D.on('terminal-type', (cmd) => { const p = active(); if (p) p.type(cmd); });
    style();
    newTab();
    ctx.legend([]);
    return {
      resume() { const p = active(); setTimeout(() => { if (p) { p.focus(); if (p.fit) p.fit(); } }, 60); },
      resize() { tabs.forEach((t) => t.panes.forEach((p) => p.fit && p.fit())); },
      onAction(a) {
        const p = active();
        if (p && p.real) return a !== 'menu' && a !== 'quick';
        if (a === 'a' && p && !root.contains(document.activeElement)) { p.focus(); return true; }
        if (a === 'lb' || a === 'rb') { if (tabs.length > 1) show(tabs[(tabs.indexOf(cur) + (a === 'rb' ? 1 : -1) + tabs.length) % tabs.length]); return true; }
        return false;
      },
      unmount() { offType(); offLook(); tabs.forEach((t) => t.panes.forEach((p) => p.close())); D.keyHook = null; },
    };
  } });
})();
