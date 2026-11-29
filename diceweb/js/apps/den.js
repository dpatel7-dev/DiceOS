// den, the code editor: the real one (github.com/dpatel7-dev/den), inside Dice.
// suite/den/ is den's own page, copied as it is by tools/sync-suite.js. On a computer, den's page talks to
// den's server; here it talks to this file, which runs den's own file code (src/files.js, through
// js/noderun.js) over the folder you opened in Dice. So it looks and works the same: the file tree, tabs,
// search and replace, earlier versions, den's bin, previews, the console and the terminal.
// Run: JavaScript runs in Dice's Node (js/noderun.js); Python runs on DiceOS. The terminal is Dice's shell.
// Ember answers with Deuce's brain, when it's set up. git lives in Terminal (on DiceOS).
(function () {
  'use strict';
  const D = window.Dice, L = D.L;
  const W = new Map();
  let seq = 0, code = null;
  const real = () => !!(D.sys && D.sys.info && !D.sys.info.emulated);
  const SETTINGS = { theme: ['ember', 'dusk', 'moss', 'daylight', 'frost', 'dark', 'light'], autosave: ['on', 'off'], wrap: ['auto', 'on', 'off'], tab: ['auto', '2', '4', '8'], size: null, ai: null, minimap: ['on', 'off'], guides: ['on', 'off'], check: ['on', 'off'], glass: ['on', 'off'] };
  const loadSettings = () => { try { return JSON.parse(localStorage.getItem('dice-den') || '{}'); } catch (e) { return {}; } };
  const fail = (code, message) => Object.assign(new Error(message), { code });
  const node = (p) => L.walk(D.state.disk, p);

  // den's own code, once
  function boot() {
    if (!code) {
      code = fetch('suite/den/bundle.json').then((r) => { if (!r.ok) throw new Error('den\'s files are missing from Dice.'); return r.json(); }).then((bundle) => {
        const p = D.node.run(bundle, { noMain: true, term: { write() {} } });
        const lit = (/const LISTENER = ('(?:[^'\\]|\\.)*');/.exec(bundle.files['/app/src/server.js'] || '') || [])[1];
        return {
          p, files: p.require('/app/src/files.js'), check: p.require('/app/src/check.js'), ember: p.require('/app/src/ember.js'), ai: p.require('/app/src/ai.js'),
          pkg: JSON.parse(bundle.files['/app/package.json']), listener: lit ? new Function('return ' + lit)() : '',
        };
      });
      code.catch(() => { code = null; });
    }
    return code;
  }
  const withListener = (html, listener) => {
    const m = html.match(/<head[^>]*>/i) || html.match(/<html[^>]*>/i) || html.match(/<!doctype[^>]*>/i);
    if (!m) return listener + html;
    const at = m.index + m[0].length;
    return html.slice(0, at) + listener + html.slice(at);
  };

  // ---- one den window: a folder ----
  function push(w, ev) { w.listeners.forEach((f) => { try { f(ev); } catch (e) { /* page gone */ } }); }
  function state(w) {
    const C = w.c;
    return {
      ok: true, version: C.pkg.version, name: w.folder.name, where: D.disk.show(w.folder.root), branch: null,
      preview: new URL('suite/den/pv/' + w.id + '/', location.href).href,
      platform: 'linux', settings: loadSettings(), running: w.job ? { label: w.job.label } : null, pty: false,
      home: '~', root: w.folder.root, ember: C.ember.web(),
    };
  }
  // A big file Dice keeps outside the folder tree (as a blob): den reads text, so bring it in first.
  async function hydrate(w, rel) {
    let full;
    try { full = w.folder.abs(rel); } catch (e) { return; }
    const n = node(full);
    if (!n || n.type === 'dir' || !n.blob || n.size > 3 * 1024 * 1024 || w.c.files.kindOf(full)) return;
    try { const t = await (await D.disk.read(full)).text(); if (!/\u0000/.test(t.slice(0, 8000))) { n.text = t; delete n.blob; n.size = undefined; } } catch (e) { /* leave it */ }
  }
  const call = (w, fn) => w.c.p.call(fn);

  // ---- Run: one thing at a time, its output in den's console ----
  const KIND = (p) => (/\.(m?js|cjs)$/i.test(p) ? 'js' : /\.py$/i.test(p) ? 'py' : /\.sh$/i.test(p) ? 'sh' : null);
  function runnable(w, rel) {
    const k = KIND(rel);
    if (k === 'js') return { name: 'JavaScript' };
    if (k === 'py') return real() ? { name: 'Python' } : { name: 'Python', missing: 'Python runs on DiceOS (on a Raspberry Pi or a PC). In a browser, write it here and run it there.' };
    if (k === 'sh') return { name: 'a shell script' };
    return null;
  }
  function start(w, label, file) {
    const job = { id: Date.now().toString(36), label, started: Date.now(), file: !!file, out: 0 };
    w.job = job;
    push(w, { t: 'start', id: job.id, label, file: !!file });
    return job;
  }
  function out(w, job, text, err) {
    if (w.job !== job || !text) return;
    job.out += text.length;
    if (job.out > 2 * 1024 * 1024) { if (!job.cut) { job.cut = true; push(w, { t: 'out', id: job.id, err: true, text: '\n[den: that was a lot of output, so the rest is hidden. The program is still running.]\n' }); } return; }
    push(w, { t: 'out', id: job.id, err: !!err, text });
  }
  function end(w, job, codeN, extra) {
    if (w.job !== job) return;
    w.job = null;
    push(w, Object.assign({ t: 'end', id: job.id, code: codeN, signal: null, error: null, stage: null, ms: Date.now() - job.started, stopped: !!job.stopped }, extra || {}));
  }
  async function runFile(w, rel) {
    if (w.job) throw fail('busy', 'Something is already running. Stop it first.');
    const full = w.folder.abs(rel), k = KIND(full), label = w.folder.rel(full);
    const r = runnable(w, rel);
    if (!r) throw fail('cant_run', 'den doesn\'t know how to run that kind of file here.');
    if (r.missing) { const job = start(w, label, true); end(w, job, null, { error: r.missing, stage: 'start' }); return { id: job.id, label }; }
    const job = start(w, label, true);
    if (k === 'js') {
      // Dice's Node: the file and the files next to it (require('./other') works), on Dice's disk
      const files = new Proxy({}, { get: (t, f) => { if (typeof f !== 'string') return undefined; const n = node(f); return n && n.type !== 'dir' ? n.text || '' : undefined; } });
      const nodeJob = D.node.run({ name: label, main: label, entry: full, files }, {
        cwd: full.replace(/\/[^/]+$/, '') || '/', cols: 100, rows: 30, exitWhenIdle: true,
        term: { write: (s) => out(w, job, String(s).replace(/\r\n/g, '\n').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')) },
        onExit: (c) => end(w, job, c),
      });
      job.stop = () => nodeJob.kill();
      job.input = (s) => nodeJob.send(s);
    } else if (k === 'sh' && !real()) {
      const n = node(full);
      const lines = String((n && n.text) || '').split('\n').filter((l) => l.trim() && !/^\s*#/.test(l));
      setTimeout(() => {
        let status = 0;
        for (const l of lines) { const r2 = D.node.sh(l, full.replace(/\/[^/]+$/, '')); out(w, job, r2.stdout); if (r2.status) { status = r2.status; break; } }
        end(w, job, status);
      }, 0);
    } else realRun(w, job, full, k);
    return { id: job.id, label };
  }
  // On DiceOS: the folder goes to a real one first, then Python (or sh) runs there, in a real shell.
  async function realRun(w, job, full, k) {
    const dirPath = w.folder.root, base = '/tmp/den-dice/' + w.folder.name.replace(/[^\w.-]/g, '_');
    try {
      const all = [];
      (function walk(n, at) { Object.keys(n.kids).forEach((name) => { const c = n.kids[name]; if (c.type === 'dir') { if (!/^(node_modules|\.git|\.venv|__pycache__)$/.test(name)) walk(c, at + '/' + name); } else if (c.text != null) all.push([at + '/' + name, c.text]); }); })(node(dirPath), '');
      for (const [rel, text] of all.slice(0, 400)) await D.sys.upload(base + rel, new Blob([text]), { mkdir: 1 });
    } catch (e) { out(w, job, 'den couldn\'t copy the folder to run it: ' + e.message + '\n', true); end(w, job, 1); return; }
    const here = base + full.slice(dirPath.length), q = (s) => "'" + s.replace(/'/g, "'\\''") + "'";
    const cmd = 'stty -echo 2>/dev/null; printf "%s\\n" "__DEN""_GO__"; cd ' + q(here.replace(/\/[^/]+$/, '')) + ' && ' + (k === 'py' ? 'python3 -u ' : 'sh ') + q(here.split('/').pop()) + '; printf "\\n__DEN""_END_%s__\\n" $?; exit\r';
    let ws, buf = '', go = false, done = false;
    try { ws = new WebSocket(D.sys.termUrl(100, 30)); } catch (e) { end(w, job, 1, { error: 'DiceOS\'s helper isn\'t answering.' }); return; }
    ws.binaryType = 'arraybuffer';
    const dec = new TextDecoder();
    ws.onopen = () => ws.send(new TextEncoder().encode(cmd));
    ws.onmessage = (e) => {
      let s = typeof e.data === 'string' ? e.data : dec.decode(new Uint8Array(e.data), { stream: true });
      s = s.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').replace(/\r\n?/g, '\n');
      if (!go) { buf += s; const i = buf.indexOf('__DEN_GO__\n'); if (i < 0) return; go = true; s = buf.slice(i + 11); buf = ''; }
      const m = /\n?__DEN_END_(\d+)__\n?/.exec(s);
      if (m) { out(w, job, s.slice(0, m.index)); done = true; end(w, job, Number(m[1])); try { ws.close(); } catch (er) { /* gone */ } return; }
      out(w, job, s);
    };
    ws.onclose = () => { if (!done) end(w, job, job.stopped ? null : 1); };
    job.stop = () => { try { ws.send(new TextEncoder().encode('\x03')); setTimeout(() => ws.close(), 300); } catch (e) { /* gone */ } };
    job.input = (s) => { try { ws.send(new TextEncoder().encode(String(s).replace(/\n/g, '\r'))); } catch (e) { /* gone */ } };
  }
  function runCommand(w, line) {
    if (w.job) throw fail('busy', 'Something is already running. Stop it first.');
    const job = start(w, String(line).slice(0, 60), false);
    setTimeout(() => { const r = D.node.sh(String(line), w.folder.root); out(w, job, r.stdout); out(w, job, r.stderr, true); end(w, job, r.status); }, 0);
    return { id: job.id, label: job.label };
  }

  // ---- den's terminal: Dice's own shell, in the folder ----
  function termOpen(w, m) {
    const id = 't' + (++seq);
    const cwd = (() => { try { const p = m.path ? w.folder.abs(m.path) : w.folder.root; const n = node(p); return n && n.type === 'dir' ? p : w.folder.root; } catch (e) { return w.folder.root; } })();
    const t = { id, label: 'Dice shell', cwd, line: '', replay: '', hist: [], hi: 0 };
    const say = (s) => { t.replay = (t.replay + s).slice(-20000); push(w, { t: 'term', id, d: s }); };
    const prompt = () => say('\x1b[38;5;180m' + D.user() + '\x1b[0m \x1b[38;5;110m' + D.disk.show(t.cwd) + '\x1b[0m $ ');
    t.say = say; t.prompt = prompt;
    // (once den's page knows this terminal: its first resize, or the first key)
    t.hello = () => { if (t.greeted) return; t.greeted = true; say('\x1b[2mDice\'s shell, in ' + D.disk.show(cwd) + '. Type help for the commands.\x1b[0m\r\n'); prompt(); };
    w.terms.set(id, t);
    setTimeout(t.hello, 1500);
    return { id, label: t.label, pty: false };
  }
  function termInput(w, m) {
    const t = w.terms.get(m.id);
    if (!t) return false;
    t.hello();
    for (const ch of String(m.data || '')) {
      if (ch === '\r' || ch === '\n') {
        const line = t.line; t.line = '';
        t.say('\r\n');
        if (line.trim()) {
          t.hist.push(line); t.hi = t.hist.length;
          if (/^\s*exit\s*$/.test(line)) { w.terms.delete(t.id); push(w, { t: 'term-end', id: t.id, code: 0 }); return true; }
          if (/^\s*clear\s*$/.test(line)) t.say('\x1b[2J\x1b[H');
          else {
            const cd = /^\s*cd(?:\s+(.*))?$/.exec(line);
            if (cd) { const to = L.resolve(t.cwd, (cd[1] || '~').trim().replace(/^~(?=\/|$)/, D.home()), D.home()); const n = node(to); if (n && n.type === 'dir') t.cwd = to; else t.say('cd: ' + (cd[1] || '') + ': there\'s no folder by that name\r\n'); }
            else { const r = D.node.sh(line, t.cwd); const s = (r.stdout + r.stderr).replace(/\r?\n/g, '\r\n'); if (s) t.say(s); if (r.open) D.launch(r.open.app || r.open, r.open.arg ? { arg: r.open.arg } : undefined); }
          }
        }
        t.prompt();
      } else if (ch === '\x7f' || ch === '\b') { if (t.line) { t.line = t.line.slice(0, -1); t.say('\b \b'); } }
      else if (ch === '\x03') { t.line = ''; t.say('^C\r\n'); t.prompt(); }
      else if (ch === '\x15') { t.say('\b \b'.repeat(t.line.length)); t.line = ''; }
      else if (ch >= ' ') { t.line += ch; t.say(ch); }
    }
    // the up arrow: the last command again
    const s = String(m.data || '');
    if (s === '\x1b[A' || s === '\x1b[B') { t.hi = Math.max(0, Math.min(t.hist.length, t.hi + (s === '\x1b[A' ? -1 : 1))); const v = t.hist[t.hi] || ''; t.say('\b \b'.repeat(t.line.length) + v); t.line = v; }
    return true;
  }

  // ---- what den's page asks ----
  async function api(id, name, a, post) {
    const w = W.get(id);
    if (!w) throw fail('gone', 'This den window has closed.');
    const F = w.folder, C = w.c;
    if (!post) {
      switch (name) {
        case 'state': return state(w);
        case 'list': return { ok: true, items: call(w, () => F.list(a.path || '')) };
        case 'files': return { ok: true, files: call(w, () => F.files()) };
        case 'read': await hydrate(w, a.path); return { ok: true, file: call(w, () => F.read(a.path)), runnable: runnable(w, a.path || '') };
        case 'search': return Object.assign({ ok: true }, call(w, () => F.search(a.q, { caseSensitive: a.case === '1', word: a.word === '1', regex: a.regex === '1', include: a.include || '' })));
        case 'git/status': return { ok: true, git: false };
        case 'git/base': return { ok: true, text: null };
        case 'git/branches': case 'git/log': throw fail('no_git', 'git isn\'t here inside Dice.');
        case 'term/list': return { ok: true, pty: false, items: [...w.terms.values()].map((t) => ({ id: t.id, label: t.label, pty: false, replay: t.replay })) };
        case 'bin': return { ok: true, items: call(w, () => F.bin()) };
        case 'history': return { ok: true, items: call(w, () => F.history(a.path)) };
        case 'version': return { ok: true, text: call(w, () => F.version(a.path, a.id)) };
        case 'ai': return Object.assign({ ok: true }, await aiState());
        default: throw fail('not_found', 'not found');
      }
    }
    switch (name) {
      case 'save': await hydrate(w, a.path); return Object.assign({ ok: true }, call(w, () => F.save(F.rel(F.abs(a.path)), a.text, { base: a.base, eol: a.eol, bom: !!a.bom, force: !!a.force })));
      case 'create': return Object.assign({ ok: true }, call(w, () => F.create(a.path, !!a.dir)));
      case 'rename': return Object.assign({ ok: true }, call(w, () => F.rename(a.from, a.to)));
      case 'trash': return Object.assign({ ok: true }, call(w, () => F.trash(a.path)));
      case 'restore': return Object.assign({ ok: true }, call(w, () => F.restore(a.id)));
      case 'run': return Object.assign({ ok: true }, a.path ? await runFile(w, a.path) : runCommand(w, a.command || ''));
      case 'input': if (w.job && w.job.input) { const s = String(a.text || '').slice(0, 10000); w.job.input(/\n$/.test(s) ? s : s + '\n'); return { ok: true }; } return { ok: false };
      case 'stop': if (w.job) { w.job.stopped = true; if (w.job.stop) w.job.stop(); else end(w, w.job, null); return { ok: true }; } return { ok: false };
      case 'settings': {
        const s = loadSettings();
        for (const [k, v] of Object.entries(a || {})) {
          if (!(k in SETTINGS)) continue;
          if (SETTINGS[k] && !SETTINGS[k].includes(String(v))) continue;
          if (k === 'size' && !(Number(v) >= 10 && Number(v) <= 28)) continue;
          s[k] = k === 'size' ? Number(v) : String(v).slice(0, 200);
        }
        try { localStorage.setItem('dice-den', JSON.stringify(s)); } catch (e) { /* full */ }
        return { ok: true, settings: s };
      }
      case 'reveal': { const full = F.abs(a.path || ''), n = node(full); D.launch('files', { arg: n && n.type === 'dir' ? full : full.replace(/\/[^/]+$/, '') }); return { ok: true }; }
      case 'replace': return Object.assign({ ok: true }, call(w, () => F.replace(a.q, a.with, { caseSensitive: !!a.case, word: !!a.word, regex: !!a.regex, include: a.include || '', paths: a.paths || null })));
      case 'upload': {
        // pictures and sounds keep their bytes: Dice's own disk stores them
        const clean = String(a.name || '').replace(/[\\/]/g, '_').trim();
        if (!clean || clean === '.' || clean === '..' || /[<>:"|?*\u0000-\u001f]/.test(clean)) throw fail('bad_name', a.name + ' isn\'t a name den can use.');
        const folder = F.abs(a.dir || ''), e = (/\.[^.]*$/.exec(clean) || [''])[0], stem = e ? clean.slice(0, -e.length) : clean;
        let target = folder + '/' + clean;
        for (let n = 2; node(target); n++) target = folder + '/' + stem + ' (' + n + ')' + e;
        const bin = atob(String(a.data || '')), bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await D.disk.write(target, new Blob([bytes]));
        return { ok: true, path: F.rel(target) };
      }
      case 'check': {
        if (loadSettings().check === 'off') return { ok: true, problems: null };
        const lang = String(a.lang || ''), p = String(a.path || '');
        let problems = null;
        if (lang === 'json' && !/\.jsonc$/i.test(p)) problems = C.check.json(String(a.text || ''));
        else if (lang === 'css' && /\.css$/i.test(p)) problems = C.check.css(String(a.text || ''));
        return { ok: true, problems };
      }
      case 'git/message': return { ok: false, code: 'no_git', error: 'git isn\'t here inside Dice.' };
      case 'term/open': return Object.assign({ ok: true }, termOpen(w, a));
      case 'term/input': return { ok: termInput(w, a) };
      case 'term/resize': { const t = w.terms.get(a.id); if (t) t.hello(); return { ok: true }; }
      case 'term/close': return { ok: w.terms.delete(a.id) };
      default:
        if (name.startsWith('git/')) throw fail('no_git', 'git lives in Terminal on DiceOS. Inside Dice, den keeps earlier versions of each file instead (right-click a tab, History).');
        throw fail('not_found', 'not found');
    }
  }
  async function aiState() {
    const Mind = D.deuce && D.deuce.mind;
    const s = Mind && Mind.status ? await Mind.status().catch(() => null) : null;
    const m = s && s.ready ? { key: 'deuce', name: 'Deuce\'s brain', free: true, local: true } : null;
    return { ready: !!m, tot: false, model: m, models: m ? [m] : [] };
  }
  async function ask(id, m, onText) {
    const w = W.get(id), Mind = D.deuce && D.deuce.mind;
    const s = Mind && Mind.status ? await Mind.status().catch(() => null) : null;
    if (!w || !s || !s.ready) throw new Error('Ember answers with Deuce\'s brain. Set it up in Settings, Deuce.');
    const c = m.context || {}, AI = w.c.ai;
    const hist = (Array.isArray(m.history) ? m.history : []).slice(-6).map((x) => (x.role === 'assistant' ? 'Ember: ' : 'They asked: ') + String(x.content || '').slice(0, 3000)).join('\n\n');
    const q = AI.prompt({ question: String(m.question || '').slice(0, 4000), file: c.file || null, lang: c.lang || '', text: c.text || '', selection: c.selection || '', error: c.error || '', folder: w.folder.name });
    const ans = await Mind.once(AI.SYSTEM, (hist ? 'Earlier:\n' + hist + '\n\n' : '') + q);
    if (!ans) throw new Error('Ember couldn\'t answer just now. Try again in a moment.');
    onText(String(ans));
  }
  async function raw(id, rel, preview) {
    const w = W.get(id) || [...W.values()][0];
    if (!w) return { status: 404, type: 'text/plain', body: 'den isn\'t open' };
    let full;
    try { full = w.folder.abs(rel); } catch (e) { return { status: 403, type: 'text/plain', body: 'no' }; }
    let n = node(full);
    if (n && n.type === 'dir') { full += '/index.html'; n = node(full); }
    if (!n || n.type === 'dir') return { status: 404, type: 'text/plain', body: 'not found' };
    const type = w.c.files.mimeOf(full), t = /^text\/|json|javascript|svg/.test(type) ? type + '; charset=utf-8' : type;
    if (preview && type === 'text/html' && n.text != null) return { status: 200, type: t, body: withListener(n.text, w.c.listener) };
    const blob = await D.disk.read(full);
    return { status: 200, type: t, body: await blob.arrayBuffer() };
  }

  D.denHost = {
    look: () => (D.night() ? 'dark' : 'light'),
    config: (id) => { const w = W.get(id); return w ? Object.assign({ base: './' }, state(w)) : null; },
    attach: (id, win) => { const w = W.get(id); if (w) w.win = win; },
    api, ask, raw,
    listen(id, fn) {
      const w = W.get(id);
      if (!w) return () => {};
      w.listeners.add(fn);
      setTimeout(() => fn({ t: 'hello', running: w.job ? { id: w.job.id, label: w.job.label } : null }), 0);
      return () => w.listeners.delete(fn);
    },
  };

  // ---- the window ----
  D.register({ id: 'den', mount(root, ctx) {
    root.classList.add('suite-frame');
    root.innerHTML = '<p class="suite-wait">Opening den…</p>';
    const id = 'w' + (++seq) + Math.random().toString(36).slice(2, 6);
    const w = { id, listeners: new Set(), terms: new Map(), job: null };
    let offDisk = null, offLook = null;
    // which folder: the one you opened it with (from Files), or ~/den
    let folder = D.home() + '/den', open = '';
    const arg = typeof ctx.arg === 'string' ? ctx.arg : ctx.arg && ctx.arg.path;
    if (arg) { const p = D.disk.real(arg), n = node(p); if (n && n.type === 'dir') folder = p; else if (n) { folder = p.replace(/\/[^/]+$/, ''); open = p.split('/').pop(); } }
    if (!node(folder)) { try { D.disk.mkdir(folder); } catch (e) { L.makeDir(D.state.disk, folder); D.save(); } }
    boot().then((c) => {
      if (!root.isConnected) return;
      w.c = c;
      w.folder = c.p.call(() => new c.files.Folder(folder));
      W.set(id, w);
      ctx.setTitle && ctx.setTitle('den — ' + w.folder.name);
      const f = document.createElement('iframe');
      f.title = 'den';
      f.setAttribute('allow', 'clipboard-read; clipboard-write');
      f.style.colorScheme = D.night() ? 'dark' : 'light';
      f.style.background = 'Canvas'; // as in a browser tab of its own
      f.src = 'suite/den/index.html?w=' + id + (open ? '#open=' + encodeURIComponent(open) : '');
      root.innerHTML = '';
      root.appendChild(f);
      offLook = D.on('look', () => { f.style.colorScheme = D.night() ? 'dark' : 'light'; });
      // files changed by something else in Dice (Files, Terminal): den's tree and open files catch up
      let t = 0;
      offDisk = D.on('disk', () => { clearTimeout(t); t = setTimeout(() => push(w, { t: 'fs', paths: [] }), 400); });
    }).catch((e) => { root.innerHTML = '<p class="suite-wait">den couldn\'t open: ' + D.esc(e.message) + '</p>'; });
    ctx.legend([]);
    return { unmount() {
      if (w.job) { w.job.stopped = true; if (w.job.stop) w.job.stop(); }
      W.delete(id);
      if (offDisk) offDisk();
      if (offLook) offLook();
    } };
  } });
})();
