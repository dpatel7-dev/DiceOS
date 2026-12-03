// Gateway: everything of yours, from here. Dice Workstation opens with it: sit at any Mac, bring your Dice
// with your Dice Cloud code, and it's all one screen away:
//   Your Dice      your other Dice computers (Dice Cloud's list) and the Dice PCs DiceLink knows: turn one
//                  on and use it, or send it something
//   Continue       what you were doing: what's due in Axiom, the notes you last wrote
//   Dice Drop      a link or some text to another of your computers, and what they sent here
//   Cloud PC       your own computer in the cloud: is it on, its desktop, its files
//   Your web apps  the sites you use as apps (your school's), and cloud games
// On DiceOS and DiceWeb it's an app like the rest. Everything it opens goes through the computer's own
// browser (on a Workstation), so whatever rules that computer has still apply.
(function () {
  'use strict';
  const D = window.Dice, h = D.h, esc = D.esc, G = D.G, L = D.L;
  const C = () => D.cloud;
  const ago = (t) => {
    const s = Math.round((Date.now() - t) / 1000);
    return s < 90 ? 'now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago';
  };
  const GAMES = [
    ['Xbox Cloud Gaming', 'https://www.xbox.com/play', '#107c10'], ['GeForce NOW', 'https://play.geforcenow.com/', '#76b900'],
    ['Boosteroid', 'https://cloud.boosteroid.com/', '#7a4dff'], ['Amazon Luna', 'https://luna.amazon.com/', '#5a2fd6'],
  ];
  // sites a student uses every day, to add as apps in one go
  const SCHOOL = [['Google Classroom', 'https://classroom.google.com/'], ['Google Drive', 'https://drive.google.com/'], ['Canvas', 'https://canvas.instructure.com/'],
    ['Khan Academy', 'https://www.khanacademy.org/'], ['Quizlet', 'https://quizlet.com/'], ['Desmos', 'https://www.desmos.com/calculator']];

  // opening a site: on a Workstation, the computer's own browser; on DiceOS, a window; in a browser, a tab
  function go(url, name) {
    if (D.sys) return D.sys.open(url, { app: true, name: name || '' });
    const w = window.open(url, '_blank', 'noopener');
    if (!w) location.href = url;
  }
  const hello = () => { const hr = new Date().getHours(); return hr < 5 ? 'Up late' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'; };
  const named = () => (D.state.name && D.state.name !== 'player' ? ', ' + D.state.name : '');
  const where = () => (D.ws ? (D.sys && D.sys.info.platform === 'darwin' ? 'this Mac' : 'this computer') : 'here');

  D.register({ id: 'gateway', mount(root, ctx) {
    root.classList.add('gw');
    root.innerHTML = '<div class="gw-scroll" data-scroll="40"><header class="gw-top"><span class="gw-mark"></span><div class="gw-hi"><h2></h2><p></p></div><div class="gw-state"></div></header><div class="gw-bring"></div><div class="gw-grid"></div></div>';
    root.querySelector('.gw-mark').appendChild(G.appIcon('gateway', 56));
    const grid = root.querySelector('.gw-grid'), bring = root.querySelector('.gw-bring'), state = root.querySelector('.gw-state');
    let gate = { dicelink: false, pcs: [] }, cpc = {}, pairing = null, sendTo = 'all', alive = true;

    function card(cls, title, sub) {
      const c = h('<section class="gw-card ' + cls + '"><header><h3></h3>' + (sub ? '<span></span>' : '') + '</header></section>');
      c.querySelector('h3').textContent = title;
      if (sub) c.querySelector('header span').textContent = sub;
      return c;
    }
    const btn = (key, label, run, cls) => { const b = h('<button class="b small' + (cls ? ' ' + cls : '') + '" data-nav data-key="' + key + '"></button>'); b.textContent = label; b.onclick = run; return b; };

    // ---- the top: hello, and whether Dice Cloud is on ----------------------------------------------
    function top() {
      root.querySelector('.gw-hi h2').textContent = hello() + named();
      root.querySelector('.gw-hi p').textContent = D.ws ? 'Everything of yours, from ' + where() + '. It all opens in ' + where() + '\'s own browser, under its own rules.' : 'Everything of yours, in one place.';
      state.innerHTML = '';
      const cl = C();
      const on = cl && cl.on(), c = on && D.state.cloud;
      const pill = h('<span class="gw-pill ' + (on ? (cl.error ? 'bad' : 'ok') : 'off') + '"><i></i><span></span></span>');
      pill.querySelector('span').textContent = !on ? 'Dice Cloud is off' : cl.busy ? 'Syncing…' : cl.error ? 'Dice Cloud: ' + cl.error : 'Synced ' + (c.last ? ago(c.last) : 'soon');
      state.appendChild(pill);
      if (on) state.appendChild(btn('gw:sync', 'Sync now', () => cl.sync()));
      if (on && D.ws) {
        const leave = btn('gw:leave', 'Leave nothing here', () => D.sys.power('shutdown', { clean: true }), 'gw-leave');
        leave.title = 'Quit Dice, and take everything of yours off ' + where() + ' (it\'s in Dice Cloud)';
        state.appendChild(leave);
      }
    }

    // ---- not on Dice Cloud yet: bring your Dice here ------------------------------------------------
    function bringYours() {
      bring.innerHTML = '';
      const cl = C();
      if (!cl || cl.on()) return;
      const b = h('<section class="gw-card gw-bringcard"><div><h3>Bring your Dice here</h3><p>Type your Dice Cloud code, and your notes, Axiom, your apps, your look and your files come to ' + esc(where()) +
        '. The code is in Settings, Dice Cloud, on your Dice PC (or any computer that has your Dice).</p></div>' +
        '<form class="gw-code"><input name="code" autocomplete="off" spellcheck="false" placeholder="XXXXX-XXXXX-XXXXX-XXXXX" aria-label="Your Dice Cloud code"><button class="b go" data-nav data-key="gw:join">Bring it here</button></form>' +
        '<div class="gw-or"><button class="b small" data-nav data-key="gw:short">Use a short code instead</button><button class="b small" data-nav data-key="gw:new">Start Dice Cloud here</button></div><p class="gw-short" hidden></p></section>');
      b.querySelector('form').onsubmit = async (e) => {
        e.preventDefault();
        const code = b.querySelector('input').value;
        if (!cl.valid(code)) return D.toast({ icon: 'cloud', c: '#ff4d5e', title: 'That isn\'t a Dice Cloud code', text: 'It\'s 20 letters and numbers, like 7K2QM-4XN9P-BW3RT-H6JVA.' });
        D.toast({ icon: 'cloud', c: '#4b7bec', title: 'Bringing your Dice', text: 'Opening your Dice Cloud…' });
        const ok = await cl.turnOn(code);
        D.toast(ok ? { icon: 'cloud', c: '#4fc16b', title: 'Your Dice is here', text: 'Your notes, Axiom and the rest are on ' + where() + ' now.' } : { icon: 'cloud', c: '#ff4d5e', title: 'Couldn\'t bring it', text: cl.error || 'Check the code and the internet.' });
        paint();
      };
      b.querySelector('[data-key="gw:short"]').onclick = () => {
        if (pairing) pairing.stop();
        const out = b.querySelector('.gw-short');
        pairing = cl.pairStart((ok, from, why) => {
          pairing = null;
          if (ok) D.toast({ icon: 'cloud', c: '#4fc16b', title: 'Your Dice is here', text: 'Added by ' + (from || 'your other computer') + '.' });
          else if (why === 'time') out.textContent = 'That code ran out. Make another one.';
          if (alive) paint();
        });
        out.hidden = false;
        out.innerHTML = 'On a computer that has your Dice, open <b>Dice Cloud</b>, choose <b>Add a computer</b>, and type <code></code>. This waits ten minutes.';
        out.querySelector('code').textContent = pairing.code;
      };
      b.querySelector('[data-key="gw:new"]').onclick = async () => {
        const y = await D.ask({ title: 'Start Dice Cloud here?', text: 'A new Dice Cloud, with what\'s on ' + where() + ' in it. If you already have one on your Dice PC, use its code instead, so they share.', buttons: [{ label: 'Start a new one', value: true, go: true }, { label: 'Cancel', value: false }] });
        if (y) { await cl.turnOn(); paint(); }
      };
      bring.appendChild(b);
    }

    // ---- your Dice: the other computers, and the Dice PCs DiceLink knows -----------------------------
    function yours() {
      const c = card('gw-you', 'Your Dice', D.ws ? 'Turn your Dice PC on, use it, or send it something' : 'Your other computers');
      const list = h('<div class="gw-list"></div>');
      const cl = C();
      const devs = cl && cl.on() ? cl.devices().filter((d) => !d.me) : [];
      // a Dice PC DiceLink knows by the same name as one in Dice Cloud's list is one computer: one row
      const linkOf = (name) => gate.pcs.find((p) => p.toLowerCase() === String(name || '').toLowerCase());
      const linked = new Set();
      const linkBtns = (name, i) => {
        const run = (act) => async () => {
          const res = await D.sys.post('/api/gateway', { act, name });
          D.toast(res && res.ok ? { icon: 'link', c: '#8fb6ff', title: act === 'wake' ? 'Turning on ' + name : 'Connecting to ' + name, text: act === 'wake' ? 'It takes a minute or so to start.' : 'Its window opens in a moment.' }
            : { icon: 'link', c: '#ff4d5e', title: 'DiceLink didn\'t start', text: (res && res.error) || 'Dice\'s helper didn\'t answer.' });
        };
        return [btn('gw:wake:' + i, 'Turn on', run('wake')), btn('gw:use:' + i, 'Use it', run('connect'), 'go')];
      };
      devs.forEach((d) => {
        const live = d.seen && Date.now() - d.seen < 3 * 60000;
        const r = h('<div class="gw-row"><i class="gw-dot' + (live ? ' on' : '') + '"></i><span class="gw-ic"></span><div class="gw-txt"><b></b><span class="gw-sub"></span></div><div class="gw-acts"></div></div>');
        r.querySelector('.gw-ic').innerHTML = D.glyph(d.tv ? 'tv' : 'desktop', 2);
        r.querySelector('b').textContent = d.name || 'A computer';
        r.querySelector('.gw-sub').textContent = (d.kind === 'Workstation' ? 'Dice Workstation' : d.kind || 'Dice') + (d.tv ? ' on a TV' : '') + ' · ' + (live ? 'on now' : d.seen ? 'seen ' + ago(d.seen) : 'not seen yet');
        r.querySelector('.gw-acts').appendChild(btn('gw:to:' + d.id, 'Send', () => { sendTo = d.id; paint(); const t = root.querySelector('.gw-drop textarea'); if (t) t.focus(); }));
        const ln = linkOf(d.name);
        if (ln) { linked.add(ln); r.querySelector('.gw-acts').append(...linkBtns(ln, gate.pcs.indexOf(ln))); r.querySelector('.gw-sub').textContent += ' · DiceLink'; }
        list.appendChild(r);
      });
      gate.pcs.forEach((name, i) => {
        if (linked.has(name)) return;
        const r = h('<div class="gw-row"><i class="gw-dot link"></i><span class="gw-ic"></span><div class="gw-txt"><b></b><span class="gw-sub">With DiceLink: its own screen, from here</span></div><div class="gw-acts"></div></div>');
        r.querySelector('.gw-ic').innerHTML = D.glyph('link', 2);
        r.querySelector('b').textContent = name;
        r.querySelector('.gw-acts').append(...linkBtns(name, i));
        list.appendChild(r);
      });
      if (!devs.length && !gate.pcs.length) {
        list.appendChild(h('<p class="gw-none">' + (cl && cl.on() ? 'Your other Dice computers show up here when they\'re on Dice Cloud too.' : 'Bring your Dice here (above), and your other Dice computers show up here.') + '</p>'));
      }
      c.appendChild(list);
      if (D.ws && !gate.dicelink) {
        const p = h('<p class="gw-tip">To use your Dice PC\'s own screen from here, get <b>DiceLink</b>: in Terminal, type <code>pca</code> and pick dicelink, then pair it with the code on your Dice PC.</p>');
        c.appendChild(p);
      } else if (D.ws && gate.dicelink && !gate.pcs.length) {
        c.appendChild(h('<p class="gw-tip">DiceLink is here. Pair your Dice PC: open DiceLink on it for a code, then type <code>dicelink pair</code> and the code in Terminal.</p>'));
      }
      return c;
    }

    // ---- continue: what's due, and what you last wrote ----------------------------------------------
    function more() {
      const c = card('gw-cont', 'Continue', 'Where you left off');
      const list = h('<div class="gw-list"></div>');
      const A = D.state.axiom;
      const today = L.dayKey(new Date()), soon = L.addDays(today, 7);
      const tasks = A && Array.isArray(A.tasks) ? A.tasks.filter((t) => !t.done && t.due && t.due <= soon).sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0)).slice(0, 4) : [];
      const when = (k) => (k < today ? 'late' : k === today ? 'today' : k === L.addDays(today, 1) ? 'tomorrow' : new Date(k + 'T12:00').toLocaleDateString(undefined, { weekday: 'long' }));
      tasks.forEach((t) => {
        const cls = (A.classes || []).find((x) => x.id === t.classId);
        const r = h('<button class="gw-item" data-nav data-key="gw:task:' + esc(t.id) + '"><i style="--t:' + esc((cls && cls.color) || '#d4a857') + '"></i><b></b><span></span></button>');
        r.querySelector('b').textContent = t.title;
        r.querySelector('span').textContent = (cls ? cls.name + ' · ' : '') + 'due ' + when(t.due);
        if (t.due < today) r.classList.add('late');
        r.onclick = () => D.launch('calendar');
        list.appendChild(r);
      });
      const notes = D.notesApi ? D.notesApi.all().filter((n) => n.t).sort((a, b) => b.t - a.t).slice(0, 3) : [];
      notes.forEach((n, i) => {
        const r = h('<button class="gw-item note" data-nav data-key="gw:note:' + i + '"><i></i><b></b><span></span></button>');
        r.querySelector('b').textContent = n.title;
        r.querySelector('span').textContent = (n.book ? n.book + ' · ' : '') + 'written ' + ago(n.t);
        r.onclick = () => D.notesApi.open(n.rel);
        list.appendChild(r);
      });
      if (!tasks.length && !notes.length) list.appendChild(h('<p class="gw-none">Nothing to pick up yet. Homework you put in Axiom, and the notes you write, show up here, from any of your computers.</p>'));
      c.appendChild(list);
      c.appendChild(h('<div class="gw-foot"></div>'));
      c.lastChild.append(btn('gw:axiom', 'Open Axiom', () => D.launch('calendar')), btn('gw:notes', 'Notes', () => D.launch('notes')));
      return c;
    }

    // ---- Dice Drop: send a link or some text, and what came here --------------------------------------
    function drop() {
      const c = card('gw-drop', 'Dice Drop', 'A link or some text, to your other computers');
      const cl = C();
      if (!cl || !cl.on()) { c.appendChild(h('<p class="gw-none">Dice Drop sends links and text between your computers, once Dice Cloud is on.</p>')); return c; }
      const devs = cl.devices().filter((d) => !d.me);
      if (sendTo !== 'all' && !devs.some((d) => d.id === sendTo)) sendTo = 'all';
      const f = h('<form class="gw-send"><textarea rows="2" maxlength="4000" placeholder="Paste a link, or type something" aria-label="What to send"></textarea><div><select aria-label="Send to"></select><button class="b go" data-nav data-key="gw:send">Send</button></div></form>');
      const sel = f.querySelector('select');
      sel.appendChild(new Option('All my computers', 'all'));
      devs.forEach((d) => sel.appendChild(new Option(d.name || 'A computer', d.id)));
      sel.value = sendTo;
      sel.onchange = () => { sendTo = sel.value; };
      f.onsubmit = async (e) => {
        e.preventDefault();
        const v = f.querySelector('textarea').value.trim();
        if (!v) return;
        const url = /^https?:\/\/\S+$/i.test(v) ? v : '';
        const ok = await cl.send(sendTo, url ? { url, title: url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60) } : { text: v, title: v.slice(0, 60) });
        D.toast(ok ? { icon: 'cloud', c: '#4fc16b', title: 'Sent', text: sendTo === 'all' ? 'To all your computers.' : 'To ' + sel.selectedOptions[0].text + '.' } : { icon: 'cloud', c: '#ff4d5e', title: 'Didn\'t send', text: cl.error || 'Is the internet working?' });
        if (ok) f.querySelector('textarea').value = '';
      };
      c.appendChild(f);
      const inbox = cl.inbox().slice(-4).reverse();
      if (inbox.length) {
        const list = h('<div class="gw-list gw-inbox"></div>');
        inbox.forEach((d) => {
          const r = h('<div class="gw-row"><span class="gw-ic"></span><div class="gw-txt"><b></b><span class="gw-sub"></span></div><div class="gw-acts"></div></div>');
          r.querySelector('.gw-ic').innerHTML = D.glyph(d.url ? 'link' : 'copy', 2);
          r.querySelector('b').textContent = d.title || d.url || d.text;
          r.querySelector('.gw-sub').textContent = 'From ' + (d.fromName || 'another computer') + ' · ' + ago(d.at);
          r.querySelector('.gw-acts').append(
            btn('gw:open:' + d.id, d.url ? 'Open' : 'Copy', () => { if (d.url) go(d.url, d.title); else { D.copy(d.text); D.toast({ icon: 'copy', c: '#4b7bec', title: 'Copied', text: 'Paste it anywhere.' }); } }),
            btn('gw:forget:' + d.id, 'Done', () => cl.forget(d.id)));
          list.appendChild(r);
        });
        c.appendChild(list);
      }
      return c;
    }

    // ---- your Cloud PC ----------------------------------------------------------------------------------
    function cloudPc() {
      const c = card('gw-cpc', 'Cloud PC', 'Your own computer, in the cloud');
      const pcs = D.cloudpc ? D.cloudpc.list() : [];
      if (!pcs.length) {
        c.appendChild(h('<p class="gw-none">Rent a computer in the cloud, and its desktop, its games and lots of room for your files are a click away, on any computer.</p>'));
        c.appendChild(h('<div class="gw-foot"></div>'));
        c.lastChild.appendChild(btn('gw:cpc', 'Set one up', () => D.launch('cloudpc')));
        return c;
      }
      const list = h('<div class="gw-list"></div>');
      pcs.slice(0, 3).forEach((pc, i) => {
        const s = cpc[pc.url];
        const r = h('<div class="gw-row"><i class="gw-dot' + (s && s.ok !== false ? ' on' : '') + '"></i><div class="gw-txt"><b></b><span class="gw-sub"></span></div><div class="gw-acts"></div></div>');
        r.querySelector('b').textContent = pc.name || new URL(pc.url).hostname;
        r.querySelector('.gw-sub').textContent = !s ? 'Looking…' : s.ok === false ? 'Off, or out of reach' : 'On' + (s.gpu ? ' · ' + s.gpu : '');
        r.querySelector('.gw-acts').appendChild(btn('gw:desk:' + i, 'Its desktop', () => go(pc.url + '/desktop/vnc.html?path=desktop/websockify&autoconnect=1&resize=remote&reconnect=1', (pc.name || 'Cloud PC') + ' desktop'), 'go'));
        list.appendChild(r);
      });
      c.appendChild(list);
      c.appendChild(h('<div class="gw-foot"></div>'));
      c.lastChild.appendChild(btn('gw:cpcmore', 'Manage', () => D.launch('cloudpc')));
      return c;
    }

    // ---- your web apps, and cloud games -----------------------------------------------------------------
    function webApps() {
      const c = card('gw-web', 'Your web apps', D.ws ? 'Opening in ' + where() + '\'s browser' : 'Sites you use as apps');
      const M = D.myApps;
      const mine = M ? M.list().filter((a) => a.kind === 'web') : [];
      const row = h('<div class="gw-tiles"></div>');
      mine.slice(0, 12).forEach((a) => {
        const t = h('<button class="gw-tile" data-nav data-key="gw:wa:' + esc(a.id) + '"><span></span></button>');
        t.insertBefore(M.el(a, 40), t.firstChild);
        t.querySelector('span').textContent = a.name;
        t.onclick = () => M.open(a);
        row.appendChild(t);
      });
      const add = h('<button class="gw-tile add" data-nav data-key="gw:wa:add"><i>' + D.glyph('plus', 2) + '</i><span>Add a site</span></button>');
      add.onclick = () => D.launch('store', { arg: 'web' });
      row.appendChild(add);
      c.appendChild(row);
      // a few a student uses, to add in one go
      const have = new Set(mine.map((a) => a.url));
      const ideas = SCHOOL.filter(([, u]) => !have.has(u)).slice(0, 4);
      if (ideas.length && M && M.addWeb) {
        const s = h('<div class="gw-ideas"><span>For school:</span></div>');
        ideas.forEach(([name, url], i) => s.appendChild(btn('gw:idea:' + i, '+ ' + name, () => { M.addWeb(name, url); paint(); })));
        c.appendChild(s);
      }
      return c;
    }
    function games() {
      const c = card('gw-games', 'Cloud games', 'Big games, in the browser');
      const row = h('<div class="gw-gamelist"></div>');
      GAMES.forEach(([name, url, col], i) => {
        const b = h('<button class="gw-game" data-nav data-key="gw:game:' + i + '" style="--g:' + col + '"><i></i><span></span></button>');
        b.querySelector('span').textContent = name;
        b.onclick = () => go(url, name);
        row.appendChild(b);
      });
      c.appendChild(row);
      return c;
    }

    function paint() {
      if (!alive) return;
      const sc = root.querySelector('.gw-scroll'), y = sc.scrollTop;
      top(); bringYours();
      grid.replaceChildren(yours(), more(), drop(), cloudPc(), webApps(), games());
      sc.scrollTop = y;
    }

    async function look() {
      if (D.sys && !D.sys.info.emulated) {
        const g = await D.sys.get('/api/gateway');
        if (g && g.ok) gate = g;
      }
      if (D.cloudpc) await Promise.all(D.cloudpc.list().slice(0, 3).map(async (pc) => { cpc[pc.url] = await D.cloudpc.status(pc); }));
      paint();
    }
    const offs = [D.on('cloud', paint), D.on('myapps', paint)];
    const every = setInterval(() => { if (!document.hidden) top(); }, 30000);
    paint(); look();
    if (C() && C().on()) C().soon(400);
    return {
      unmount() { alive = false; clearInterval(every); offs.forEach((f) => f && f()); if (pairing) pairing.stop(); },
      refresh() { look(); },
    };
  } });
})();
