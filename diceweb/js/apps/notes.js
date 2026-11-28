// Notes (2.7): notebooks, checklists, formatting, links between notes, tags, pins and search.
// Each note is a file in ~/notes (Markdown, so Terminal, Files and other computers can read it), and a
// notebook is a folder in there. Write it, read it formatted, or both side by side. The formatting is
// js/markdown.js: **bold**, # headings, "- [ ] " checklists you tick in the reading view, [[another note]]
// to link to it, #tags to find things again. Lists ("add milk to my shopping list") live in Lists, and
// Axiom's class notes in School. D.notesApi is how Deuce, Search and Axiom read and add to notes.
(function () {
  'use strict';
  const D = window.Dice, L = D.L, esc = D.esc, h = D.h, MD = window.DiceMD;
  const NOTE = /\.(md|txt)$/i;
  const DOTS = ['#e8913a', '#4b7bec', '#2fa59a', '#d45d9a', '#8a6bd8', '#c9a227', '#5aa469', '#e0705a'];
  const dir = () => D.home() + '/notes';
  const titleOf = (rel) => rel.split('/').pop().replace(NOTE, '');
  const bookOf = (rel) => (rel.includes('/') ? rel.split('/')[0] : '');
  const parentOf = (rel) => rel.split('/').slice(0, -1).join('/'); // School/Maths for School/Maths/Notes.md
  const cleanPath = (p) => String(p || '').split('/').map((x) => x.replace(/\\/g, '-').trim().slice(0, 40)).filter((x) => x && !x.startsWith('.')).slice(0, 2).join('/');
  const colourOf = (book) => DOTS[[...book].reduce((n, c) => n + c.charCodeAt(0), 0) % DOTS.length];
  const meta = () => (D.state.notesMeta && typeof D.state.notesMeta === 'object' ? D.state.notesMeta : (D.state.notesMeta = {}));
  function root() {
    D.ensureHome();
    let n = L.walk(D.state.disk, dir());
    if (!n) { L.makeDir(D.state.disk, dir()); n = L.walk(D.state.disk, dir()); }
    return n;
  }
  // every note: { rel, title, book, node }
  function all() {
    const out = [];
    (function walk(n, base, depth) {
      Object.entries(n.kids).forEach(([k, v]) => {
        if (k.startsWith('.')) return;
        const rel = base ? base + '/' + k : k;
        if (v.type === 'dir' && depth < 3) walk(v, rel, depth + 1);
        else if (v.type === 'file' && NOTE.test(k) && typeof v.text === 'string') out.push({ rel, title: titleOf(rel), book: bookOf(rel), node: v, pin: !!(meta()[rel] && meta()[rel].pin) });
      });
    })(root(), '', 0);
    return out;
  }
  function books() {
    return Object.entries(root().kids).filter(([k, v]) => v.type === 'dir' && !k.startsWith('.')).map(([k]) => k).sort((a, b) => a.localeCompare(b));
  }
  const nodeOf = (rel) => L.walk(D.state.disk, dir() + '/' + rel);
  function unique(folderRel, base) {
    const f = folderRel ? L.walk(D.state.disk, dir() + '/' + folderRel) : root();
    let n = base + '.md', i = 2;
    while (f.kids[n] || f.kids[base + '.txt']) n = base + ' ' + (i++) + '.md';
    return n;
  }
  function ensureBook(book) {
    let p = dir();
    String(book || '').split('/').filter(Boolean).forEach((part) => { p += '/' + part; if (!L.walk(D.state.disk, p)) L.makeDir(D.state.disk, p); });
  }
  function create(book, title, text) {
    root();
    book = cleanPath(book);
    ensureBook(book);
    const name = unique(book, String(title || 'Untitled').replace(/[/\\]/g, '-').trim().slice(0, 80) || 'Untitled');
    const rel = book ? book + '/' + name : name;
    L.writeFile(D.state.disk, dir() + '/' + rel, text || '');
    D.save(); D.emit('disk');
    return rel;
  }
  const find = (name) => { const low = String(name || '').toLowerCase().trim(); return all().find((n) => n.rel.toLowerCase() === low || n.title.toLowerCase() === low); };

  // ---- Axiom's notes come over once, into School (by class) ----
  function bringAxiomNotes() {
    const A = D.state.axiom;
    if (!A || !Array.isArray(A.notes) || !A.notes.length || A.notesMoved) return;
    A.notes.forEach((n) => {
      const c = (A.classes || []).find((x) => x.id === n.classId);
      create('School' + (c ? '/' + c.name.replace(/[/\\]/g, '-') : ''), n.title || 'Untitled', n.body || '');
    });
    A.notesMoved = true; // (the old ones stay in Axiom's data too, just in case)
    D.save();
  }

  // ---- for Deuce, Search and Axiom ----
  const API = D.notesApi = {
    bringAxiom: () => bringAxiomNotes(),
    all: () => (bringAxiomNotes(), all()).map((n) => ({ rel: n.rel, title: n.title, book: n.book, text: n.node.text, t: n.node.t || 0, pin: n.pin })),
    books,
    create,
    open(name) { const n = find(name) || all().find((x) => x.rel === name); D.launch('notes', { arg: n ? 'open:' + n.rel : 'new' }); },
    // "add milk to my shopping list": a checklist in Lists
    addToList(list, item) {
      let n = find('Lists/' + list + '.md') || find(list);
      if (!n) { const rel = create('Lists', list, '# ' + list + '\n\n'); n = { rel, node: nodeOf(rel) }; }
      const t = n.node.text.replace(/\s*$/, '');
      n.node.text = t + (t.endsWith('\n') || !t ? '' : '\n') + '- [ ] ' + String(item).trim() + '\n';
      n.node.t = Date.now();
      D.save(); D.emit('disk'); D.emit('notes-changed', n.rel);
      return n.rel;
    },
    readList(list) {
      const n = find('Lists/' + list + '.md') || find(list);
      if (!n) return null;
      return n.node.text.split('\n').map((l) => /^\s*[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ text: m[2], done: /x/i.test(m[1]) }));
    },
    search(q, max) {
      bringAxiomNotes();
      const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      return all().map((n) => {
        const hay = (n.title + ' ' + n.node.text).toLowerCase();
        if (!words.every((w) => hay.includes(w))) return null;
        const at = n.node.text.toLowerCase().indexOf(words[0]);
        const snip = at < 0 ? MD.snippet(n.node.text, 90) : MD.snippet(n.node.text.slice(Math.max(0, at - 30), at + 90), 110);
        return { rel: n.rel, title: n.title, book: n.book, snippet: snip, t: n.node.t || 0, score: words.filter((w) => n.title.toLowerCase().includes(w)).length };
      }).filter(Boolean).sort((a, b) => b.score - a.score || b.t - a.t).slice(0, max || 20);
    },
  };

  // ======================================================================================================
  D.register({ id: 'notes', mount(rootEl, ctx) {
    bringAxiomNotes();
    rootEl.classList.add('nt');
    rootEl.innerHTML = '<div class="nt-in">' +
      '<aside class="nt-side" aria-label="Notebooks"><div class="nt-brand"><b>Notes</b></div><nav class="nt-filters"></nav>' +
        '<div class="nt-h"><span>Notebooks</span><button class="nt-ic" data-nav data-key="nt:newbook" aria-label="New notebook" title="New notebook">' + D.glyph('plus', 1) + '</button></div><nav class="nt-books"></nav>' +
        '<div class="nt-h nt-tagh"><span>Tags</span></div><div class="nt-tags"></div></aside>' +
      '<section class="nt-list" aria-label="Notes"><div class="nt-lh"><button class="nt-ic nt-sidebtn" data-nav data-key="nt:side" aria-label="Notebooks">☰</button>' +
        '<label class="nt-find">' + D.glyph('search', 1) + '<input data-nav data-key="nt:find" placeholder="Search notes" aria-label="Search notes" autocomplete="off"></label>' +
        '<button class="nt-new" data-nav data-key="nt:new" aria-label="New note (Ctrl+N)" title="New note">' + D.glyph('plus', 1) + '</button></div><div class="nt-rows" role="listbox" aria-label="Notes"></div></section>' +
      '<main class="nt-page"><div class="nt-bar" role="toolbar" aria-label="Formatting"></div>' +
        '<input class="nt-title" data-nav data-key="nt:title" aria-label="Title" maxlength="80" spellcheck="false"><p class="nt-meta"></p>' +
        '<div class="nt-body"><textarea class="nt-text" data-key="nt:text" aria-label="Note" spellcheck="true" placeholder="Write something. Try - [ ] for a checklist, # for a heading, or [[ to link another note."></textarea><article class="nt-read md" aria-label="The note, formatted"></article></div>' +
        '<div class="nt-sugg" hidden></div><footer class="nt-back" hidden></footer>' +
        '<div class="nt-empty" hidden><p>No note open.</p><button class="nt-btn go" data-nav data-key="nt:new2">New note</button></div></main></div>';
    const $ = (s) => rootEl.querySelector(s);
    const rows = $('.nt-rows'), title = $('.nt-title'), text = $('.nt-text'), read = $('.nt-read'), metaEl = $('.nt-meta'), findIn = $('.nt-find input'), sugg = $('.nt-sugg'), back = $('.nt-back');
    let cur = null, filter = { kind: 'all' }, mode = /^(write|split|read)$/.test(D.state.notesMode) ? D.state.notesMode : 'write', saveT = 0, previewT = 0, sideOpen = false, quiet = false;

    // ---- the toolbar ----
    const TOOLS = [
      ['h', 'Heading', 'H', () => linePrefix('# ', /^#{1,4}\s+/)], ['b', 'Bold (Ctrl+B)', '<b>B</b>', () => wrap('**')], ['i', 'Italic (Ctrl+I)', '<i>I</i>', () => wrap('*')], ['s', 'Strike through', '<s>S</s>', () => wrap('~~')],
      '|', ['ul', 'Bullet list', '•', () => linePrefix('- ', /^\s*[-*+]\s+(?!\[)/)], ['ol', 'Numbered list', '1.', () => linePrefix('1. ', /^\s*\d+[.)]\s+/)], ['task', 'Checklist (Ctrl+Shift+C)', '☐', () => linePrefix('- [ ] ', /^\s*[-*+]\s+\[( |x|X)\]\s+/)],
      ['q', 'Quote', '“', () => linePrefix('> ', /^>\s?/)], ['code', 'Code', '{ }', () => wrap('`')], ['link', 'Link (Ctrl+K)', '\u{1F517}', () => link()], ['wiki', 'Link to another note', '[[ ]]', () => insert('[[', ']]')], ['hr', 'Line across', '—', () => insert('\n---\n', '')],
      '|', ['mode', '', '', null], '|', ['pin', 'Pin', '\u{1F4CC}', () => pin()], ['more', 'More', '⋯', (b) => more(b)],
    ];
    const bar = $('.nt-bar');
    const toList = h('<button class="nt-tool nt-tolist" data-nav data-key="nt:tolist" aria-label="All notes" title="All notes">\u2039</button>');
    toList.onclick = () => { flush(); rootEl.classList.remove('page-open'); };
    bar.appendChild(toList);
    TOOLS.forEach((t) => {
      if (t === '|') return bar.appendChild(h('<i class="nt-sep"></i>'));
      if (t[0] === 'mode') { bar.appendChild(h('<div class="nt-mode" role="group" aria-label="Show">' + [['write', 'Write'], ['split', 'Both'], ['read', 'Read']].map(([k, n]) => '<button data-nav data-key="nt:m-' + k + '" data-m="' + k + '">' + n + '</button>').join('') + '</div>')); return; }
      const b = h('<button class="nt-tool" data-nav data-key="nt:t-' + t[0] + '" data-t="' + t[0] + '" aria-label="' + esc(t[1]) + '" title="' + esc(t[1]) + '">' + t[2] + '</button>');
      b.onmousedown = (e) => e.preventDefault(); // keep the place you were typing
      b.onclick = () => { if (!cur) return; t[3](b); };
      bar.appendChild(b);
    });
    bar.querySelectorAll('[data-m]').forEach((b) => { b.onclick = () => { mode = b.dataset.m; D.state.notesMode = mode; D.save(); paintMode(); }; });
    function paintMode() {
      rootEl.dataset.mode = mode;
      bar.querySelectorAll('[data-m]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === mode)));
      if (mode !== 'write') preview();
    }

    // ---- editing helpers ----
    function edit(fn) {
      const s = text.selectionStart, e = text.selectionEnd, v = text.value;
      const r = fn(v, s, e);
      text.focus();
      text.setRangeText(r.text, r.from, r.to, 'preserve');
      if (r.sel) text.setSelectionRange(r.sel[0], r.sel[1]);
      changed();
    }
    function wrap(mark) {
      edit((v, s, e) => {
        const inner = v.slice(s, e) || 'text';
        if (v.slice(s - mark.length, s) === mark && v.slice(e, e + mark.length) === mark) return { text: inner, from: s - mark.length, to: e + mark.length, sel: [s - mark.length, s - mark.length + inner.length] };
        return { text: mark + inner + mark, from: s, to: e, sel: [s + mark.length, s + mark.length + inner.length] };
      });
    }
    function insert(a, b) { edit((v, s, e) => ({ text: a + v.slice(s, e) + b, from: s, to: e, sel: [s + a.length, s + a.length + (e - s)] })); }
    function linePrefix(prefix, has) {
      edit((v, s, e) => {
        const ls = v.lastIndexOf('\n', s - 1) + 1, le = v.indexOf('\n', e) < 0 ? v.length : v.indexOf('\n', e);
        const lines = v.slice(ls, le).split('\n'), on = lines.every((l) => has.test(l));
        const outLines = lines.map((l, i) => (on ? l.replace(has, '') : l.replace(/^\s*([-*+]\s+(\[( |x|X)\]\s+)?|\d+[.)]\s+|#{1,4}\s+|>\s?)/, '').replace(/^/, prefix === '1. ' ? (i + 1) + '. ' : prefix)));
        const out = outLines.join('\n');
        return { text: out, from: ls, to: le, sel: [ls + out.length, ls + out.length] };
      });
    }
    async function link() {
      const sel = text.value.slice(text.selectionStart, text.selectionEnd);
      const r = await D.ask({ title: 'Add a link', input: { label: 'Web address', placeholder: 'example.com', value: /^https?:/.test(sel) ? sel : '' }, buttons: [{ label: 'Add', value: true, go: true }, { label: 'Cancel', value: false }] });
      if (!r || !r.ok || !String(r.value || '').trim()) return;
      const url = String(r.value).trim();
      insert('[', '](' + url + ')');
      if (!sel) { const p = text.selectionStart; text.setRangeText('link', p, p, 'select'); }
    }
    // Enter carries a list on; Tab indents it; Ctrl+B, I, K; [[ suggests notes
    text.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && (e.key === 'b' || e.key === 'i')) { e.preventDefault(); wrap(e.key === 'b' ? '**' : '*'); return; }
      if (mod && e.key === 'k') { e.preventDefault(); link(); return; }
      if (mod && e.shiftKey && (e.key === 'C' || e.key === 'c')) { e.preventDefault(); linePrefix('- [ ] ', /^\s*[-*+]\s+\[( |x|X)\]\s+/); return; }
      if (mod && e.key === 'Enter') { // tick the checklist item you're on
        e.preventDefault();
        const n = text.value.slice(0, text.selectionStart).split('\n').length - 1, p = text.selectionStart;
        text.value = MD.toggle(text.value, n); text.setSelectionRange(p, p); changed();
        return;
      }
      if (!sugg.hidden && (e.key === 'Tab' || e.key === 'Enter')) { const f = sugg.querySelector('button'); if (f) { e.preventDefault(); f.click(); return; } }
      if (e.key === 'Escape' && !sugg.hidden) { e.preventDefault(); e.stopPropagation(); sugg.hidden = true; return; }
      if (e.key === 'Enter' && !e.shiftKey && !mod) {
        const v = text.value, s = text.selectionStart, ls = v.lastIndexOf('\n', s - 1) + 1, line = v.slice(ls, s);
        const next = MD.enter(line);
        if (next === null || text.selectionEnd !== s) return;
        e.preventDefault();
        if (next === '') { text.setRangeText('', ls, s, 'end'); }
        else text.setRangeText('\n' + next, s, s, 'end');
        changed();
        return;
      }
      if (e.key === 'Tab' && !mod) {
        const v = text.value, s = text.selectionStart, ls = v.lastIndexOf('\n', s - 1) + 1;
        if (!/^\s*([-*+]|\d+[.)])\s/.test(v.slice(ls))) return;
        e.preventDefault();
        if (e.shiftKey) { if (v.slice(ls, ls + 2) === '  ') { text.setRangeText('', ls, ls + 2, 'preserve'); text.setSelectionRange(s - 2, s - 2); } }
        else { text.setRangeText('  ', ls, ls, 'preserve'); text.setSelectionRange(s + 2, s + 2); }
        changed();
      }
    });
    // [[: notes to link to
    function suggest() {
      const s = text.selectionStart, before = text.value.slice(Math.max(0, s - 80), s), m = /\[\[([^\]\n]*)$/.exec(before);
      if (!m) { sugg.hidden = true; return; }
      const low = m[1].toLowerCase(), list = all().filter((n) => n.rel !== cur && n.title.toLowerCase().includes(low)).slice(0, 6);
      sugg.innerHTML = '<span>Link to</span>';
      list.forEach((n) => {
        const b = h('<button></button>'); b.textContent = n.title;
        b.onmousedown = (x) => x.preventDefault();
        b.onclick = () => { const p = text.selectionStart; text.setRangeText(n.title.slice(0) + ']]', p - m[1].length, p, 'end'); sugg.hidden = true; changed(); text.focus(); };
        sugg.appendChild(b);
      });
      if (!list.length) sugg.appendChild(h('<em>A new note: type its name, then ]]</em>'));
      sugg.hidden = false;
    }

    // ---- the list of notes ----
    function shown() {
      const q = findIn.value.trim();
      let list = q ? API.search(q, 200).map((r) => Object.assign(all().find((n) => n.rel === r.rel), { snip: r.snippet })) : all();
      if (filter.kind === 'pinned') list = list.filter((n) => n.pin);
      if (filter.kind === 'tasks') list = list.filter((n) => MD.tasks(n.node.text).total);
      if (filter.kind === 'book') list = list.filter((n) => (filter.book === '' ? !n.book : n.book === filter.book));
      if (filter.kind === 'tag') list = list.filter((n) => MD.tags(n.node.text).includes(filter.tag));
      return q ? list : list.sort((a, b) => (b.pin - a.pin) || ((b.node.t || 0) - (a.node.t || 0)));
    }
    function paintSide() {
      const notes = all(), f = $('.nt-filters'), bk = $('.nt-books'), tg = $('.nt-tags');
      const pick = (k, extra) => () => { filter = Object.assign({ kind: k }, extra); sideOpen = false; paintAll(); };
      f.innerHTML = '';
      [['all', 'All notes', notes.length], ['pinned', 'Pinned', notes.filter((n) => n.pin).length], ['tasks', 'Checklists', notes.filter((n) => MD.tasks(n.node.text).total).length]].forEach(([k, n, c]) => {
        const b = h('<button class="nt-f" data-nav data-key="nt:f-' + k + '" aria-pressed="' + (filter.kind === k) + '"><span>' + n + '</span><small>' + c + '</small></button>');
        b.onclick = pick(k); f.appendChild(b);
      });
      bk.innerHTML = '';
      [''].concat(books()).forEach((name) => {
        const c = notes.filter((n) => n.book === name).length;
        if (!name && !c) return;
        const b = h('<button class="nt-f" data-nav data-key="nt:b-' + esc(name) + '" aria-pressed="' + (filter.kind === 'book' && filter.book === name) + '"><i style="background:' + (name ? colourOf(name) : '#96969f') + '"></i><span></span><small>' + c + '</small></button>');
        b.querySelector('span').textContent = name || 'Loose notes';
        b.onclick = pick('book', { book: name });
        if (name) b.oncontextmenu = (e) => { e.preventDefault(); bookMenu(name, e.clientX, e.clientY); };
        bk.appendChild(b);
      });
      const tags = {};
      notes.forEach((n) => MD.tags(n.node.text).forEach((t) => { tags[t] = (tags[t] || 0) + 1; }));
      tg.innerHTML = '';
      Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 30).forEach(([t, c]) => {
        const b = h('<button class="nt-tag" aria-pressed="' + (filter.kind === 'tag' && filter.tag === t) + '">#' + esc(t) + ' <small>' + c + '</small></button>');
        b.onclick = pick('tag', { tag: t }); tg.appendChild(b);
      });
      $('.nt-tagh').hidden = !Object.keys(tags).length;
    }
    function row(n) {
      const tk = MD.tasks(n.node.text);
      const b = h('<button class="nt-row' + (n.rel === cur ? ' on' : '') + '" role="option" aria-selected="' + (n.rel === cur) + '" data-nav data-key="nt:n-' + esc(n.rel) + '">' +
        '<b></b><span class="nt-snip"></span><span class="nt-rm">' + (n.book ? '<i style="background:' + colourOf(n.book) + '"></i>' + esc(parentOf(n.rel).replace('/', ' \u203a ')) + ', ' : '') + esc(D.ago(n.node.t || Date.now())) +
        (tk.total ? '<em class="nt-prog" style="--p:' + Math.round((tk.done / tk.total) * 100) + '%">' + tk.done + '/' + tk.total + '</em>' : '') + (n.pin ? '<em class="nt-pinned" aria-label="Pinned">\u{1F4CC}</em>' : '') + '</span></button>');
      b.querySelector('b').textContent = n.title;
      b.querySelector('.nt-snip').textContent = n.snip || MD.snippet(n.node.text, 90) || 'Empty';
      b.onclick = () => { open(n.rel); if (ctx.mode !== 'run') text.focus(); };
      b.oncontextmenu = (e) => { e.preventDefault(); noteMenu(n.rel, e.clientX, e.clientY); };
      return b;
    }
    function paintList() {
      const list = shown();
      rows.innerHTML = '';
      if (!list.length) rows.appendChild(h('<p class="nt-none">' + (findIn.value.trim() ? 'No notes with "' + esc(findIn.value.trim()) + '".' : filter.kind === 'pinned' ? 'Pin a note to keep it at the top.' : 'No notes here yet.') + '</p>'));
      list.forEach((n) => rows.appendChild(row(n)));
    }
    function paintAll() { paintSide(); paintList(); rootEl.classList.toggle('side-open', sideOpen); }

    // ---- one note ----
    function open(rel) {
      flush();
      const n = rel && nodeOf(rel);
      cur = n ? rel : null;
      rootEl.classList.toggle('none-open', !cur);
      $('.nt-empty').hidden = !!cur;
      if (!cur) { paintList(); ctx.setTitle('Notes'); return; }
      title.value = titleOf(cur);
      text.value = n.text;
      paintMeta(); paintMode(); paintBack(); paintList();
      bar.querySelector('[data-t="pin"]').setAttribute('aria-pressed', String(!!(meta()[cur] && meta()[cur].pin)));
      ctx.setTitle(titleOf(cur) + ' – Notes');
      rootEl.classList.add('page-open');
    }
    function paintMeta() {
      if (!cur) return;
      const n = nodeOf(cur), words = (n.text.match(/\S+/g) || []).length, tk = MD.tasks(n.text), book = bookOf(cur);
      metaEl.innerHTML = '';
      const bits = [];
      if (book) bits.push('<span class="nt-book"><i style="background:' + colourOf(book) + '"></i>' + esc(parentOf(cur).replace('/', ' \u203a ')) + '</span>');
      bits.push('<span>' + esc(saveT ? 'Saving…' : 'Saved ' + D.ago(n.t || Date.now())) + '</span>', '<span>' + words + ' word' + (words === 1 ? '' : 's') + '</span>');
      if (tk.total) bits.push('<span>' + tk.done + ' of ' + tk.total + ' done</span>');
      metaEl.innerHTML = bits.join('');
    }
    // the notes that link here
    function paintBack() {
      const here = titleOf(cur).toLowerCase(), from = all().filter((n) => n.rel !== cur && MD.links(n.node.text).some((l) => l.toLowerCase() === here));
      back.hidden = !from.length;
      back.innerHTML = from.length ? '<span>Linked from</span>' : '';
      from.slice(0, 8).forEach((n) => { const b = h('<button></button>'); b.textContent = n.title; b.onclick = () => open(n.rel); back.appendChild(b); });
    }
    function preview() {
      if (!cur) return;
      read.innerHTML = MD.render(text.value) || '<p class="nt-none">Nothing written yet.</p>';
    }
    // writing: kept a moment after you stop
    function changed() {
      if (!cur) return;
      clearTimeout(saveT);
      saveT = setTimeout(flush, 500);
      if (mode !== 'write') { clearTimeout(previewT); previewT = setTimeout(preview, 140); }
      suggest();
    }
    function flush() {
      if (!saveT || !cur) { saveT = 0; return; }
      clearTimeout(saveT); saveT = 0;
      const n = nodeOf(cur);
      if (!n) return;
      const sig = (t) => MD.tags(t).join(' ') + '|' + (MD.tasks(t).total > 0);
      if (n.text !== text.value) {
        const side = sig(n.text) !== sig(text.value);
        n.text = text.value; n.t = Date.now(); D.save();
        quiet = true; D.emit('notes-changed', cur); quiet = false;
        if (side) paintSide();
      }
      paintMeta();
      const r = rows.querySelector('.nt-row.on .nt-snip');
      if (r) r.textContent = MD.snippet(text.value, 90) || 'Empty';
    }
    text.addEventListener('input', changed);
    text.addEventListener('keyup', (e) => { if (/^Arrow/.test(e.key)) suggest(); });
    text.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== text) sugg.hidden = true; }, 150); flush(); });
    // a new title: the file is renamed (another note with that name keeps its own)
    title.addEventListener('change', () => {
      if (!cur) return;
      const want = title.value.trim().replace(/[/\\]/g, '-').slice(0, 80) || 'Untitled', book = parentOf(cur);
      if (want === titleOf(cur)) return;
      const ext = (/\.txt$/i.test(cur) ? '.txt' : '.md'), folder = book ? L.walk(D.state.disk, dir() + '/' + book) : root();
      const name = folder.kids[want + ext] ? unique(book, want) : want + ext, rel = book ? book + '/' + name : name;
      folder.kids[name] = folder.kids[cur.split('/').pop()]; delete folder.kids[cur.split('/').pop()];
      if (meta()[cur]) { meta()[rel] = meta()[cur]; delete meta()[cur]; }
      // links to it follow the new name
      const old = titleOf(cur);
      all().forEach((n) => { if (MD.links(n.node.text).includes(old)) n.node.text = n.node.text.split('[[' + old + ']]').join('[[' + titleOf(rel) + ']]').split('[[' + old + '|').join('[[' + titleOf(rel) + '|'); });
      cur = rel; D.save(); D.emit('disk'); open(rel);
    });
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); title.blur(); text.focus(); } }, true);
    // the formatted view: tick checklists, follow links between notes, find a tag
    read.addEventListener('click', (e) => {
      const box = e.target.closest('input[type=checkbox][data-line]');
      if (box) { text.value = MD.toggle(text.value, +box.dataset.line); changed(); flush(); preview(); D.S.play('select'); return; }
      const w = e.target.closest('.md-wiki');
      if (w) { e.preventDefault(); const n = find(w.dataset.note); if (n) open(n.rel); else { const rel = create(parentOf(cur), w.dataset.note, ''); paintAll(); open(rel); text.focus(); } return; }
      const t = e.target.closest('.md-tag');
      if (t) { e.preventDefault(); filter = { kind: 'tag', tag: t.dataset.tag }; paintAll(); }
    });

    // ---- new, pin, move, save as, delete ----
    function newNote(book) {
      const b = book !== undefined ? book : filter.kind === 'book' ? filter.book : '';
      const rel = create(b, 'Untitled', '');
      if (filter.kind !== 'book' || filter.book !== b) filter = { kind: 'all' };
      findIn.value = '';
      paintAll(); open(rel);
      title.focus(); title.select();
    }
    function pin(rel) {
      rel = rel || cur;
      const m = meta(), on = !(m[rel] && m[rel].pin);
      if (on) m[rel] = Object.assign({}, m[rel], { pin: true }); else if (m[rel]) delete m[rel].pin;
      D.save(); paintAll();
      if (rel === cur) bar.querySelector('[data-t="pin"]').setAttribute('aria-pressed', String(on));
    }
    function moveTo(rel, book) {
      book = cleanPath(book);
      const name = rel.split('/').pop(), from = parentOf(rel) ? L.walk(D.state.disk, dir() + '/' + parentOf(rel)) : root();
      ensureBook(book);
      const to = book ? L.walk(D.state.disk, dir() + '/' + book) : root();
      const fresh = to.kids[name] ? unique(book, titleOf(rel)) : name, nrel = book ? book + '/' + fresh : fresh;
      to.kids[fresh] = from.kids[name]; delete from.kids[name];
      if (meta()[rel]) { meta()[nrel] = meta()[rel]; delete meta()[rel]; }
      D.save(); D.emit('disk');
      if (cur === rel) cur = nrel;
      paintAll(); if (cur === nrel) open(nrel);
    }
    function remove(rel) {
      const path = dir() + '/' + rel, name = titleOf(rel);
      try {
        const trashed = D.disk && D.disk.trash ? D.disk.trash(path) : (L.remove(D.state.disk, path), null);
        if (trashed && D.oops) D.oops.add({ type: 'trash', name: trashed, title: 'Moved the note "' + name + '" to the Trash', bar: true });
      } catch (e) { L.remove(D.state.disk, path); }
      delete meta()[rel];
      D.save(); D.emit('disk');
      if (cur === rel) { cur = null; const next = shown()[0]; open(next ? next.rel : null); } else paintAll();
    }
    function download(rel) {
      const n = nodeOf(rel), a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([n.text], { type: 'text/markdown' }));
      a.download = titleOf(rel) + '.md'; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    }
    function menuAt(x, y, items) { if (D.deskplus && D.deskplus.menu && D.desk && D.desk.on) D.deskplus.menu(x, y, items); else D.ask({ title: 'Note', buttons: items.filter((i) => i !== '-').map((i, k) => ({ label: i.label, value: k })) }).then((k) => { const list = items.filter((i) => i !== '-'); if (list[k]) list[k].run(); }); }
    function noteMenu(rel, x, y) {
      const on = !!(meta()[rel] && meta()[rel].pin);
      const items = [{ label: on ? 'Unpin' : 'Pin to the top', icon: 'plus', run: () => pin(rel) }, { label: 'Move to a notebook…', icon: 'box', run: () => pickBook(rel) },
        { label: 'Save as a .md file', icon: 'copy', run: () => download(rel) }, { label: 'Copy the text', icon: 'copy', run: () => { if (navigator.clipboard) navigator.clipboard.writeText(nodeOf(rel).text).then(() => D.toast({ title: 'Copied', text: titleOf(rel) }), () => {}); } }, '-',
        { label: 'Move to the Trash', icon: 'trash', run: () => remove(rel) }];
      menuAt(x, y, items);
    }
    function more(btn) { const r = btn.getBoundingClientRect(); noteMenu(cur, r.left, r.bottom + 4); }
    async function pickBook(rel) {
      const bs = books();
      const v = await D.ask({ title: 'Move "' + titleOf(rel) + '" to', buttons: bs.map((b) => ({ label: b, value: b })).concat([{ label: 'Loose notes', value: '\u0000' }, { label: 'A new notebook…', value: '\u0001', go: true }]) });
      if (v === undefined || v === null || v === false) return;
      if (v === '\u0001') { const r = await D.ask({ title: 'A new notebook', input: { label: 'Name', placeholder: 'Recipes' }, buttons: [{ label: 'Make it', value: true, go: true }, { label: 'Cancel', value: false }] }); if (r && r.ok && r.value.trim()) moveTo(rel, r.value.trim().replace(/[/\\]/g, '-').slice(0, 40)); return; }
      moveTo(rel, v === '\u0000' ? '' : v);
    }
    function bookMenu(name, x, y) {
      menuAt(x, y, [{ label: 'New note here', icon: 'plus', run: () => newNote(name) }, { label: 'Rename…', icon: 'dots', run: async () => {
        const r = await D.ask({ title: 'Rename ' + name, input: { label: 'Name', value: name }, buttons: [{ label: 'Rename', value: true, go: true }, { label: 'Cancel', value: false }] });
        const to = r && r.ok && r.value.trim().replace(/[/\\]/g, '-').slice(0, 40);
        if (!to || to === name || root().kids[to]) return;
        root().kids[to] = root().kids[name]; delete root().kids[name];
        Object.keys(meta()).forEach((k) => { if (k.startsWith(name + '/')) { meta()[to + k.slice(name.length)] = meta()[k]; delete meta()[k]; } });
        if (cur && cur.startsWith(name + '/')) cur = to + cur.slice(name.length);
        if (filter.book === name) filter.book = to;
        D.save(); D.emit('disk'); paintAll();
      } }]);
    }
    $('[data-key="nt:new"]').onclick = () => newNote();
    $('[data-key="nt:new2"]').onclick = () => newNote();
    $('[data-key="nt:side"]').onclick = () => { sideOpen = !sideOpen; rootEl.classList.toggle('side-open', sideOpen); };
    $('[data-key="nt:newbook"]').onclick = async () => {
      const r = await D.ask({ title: 'A new notebook', text: 'A notebook keeps notes about one thing together: School, Recipes, Ideas…', input: { label: 'Name', placeholder: 'Recipes' }, buttons: [{ label: 'Make it', value: true, go: true }, { label: 'Cancel', value: false }] });
      if (!r || !r.ok || !String(r.value || '').trim()) return;
      const name = r.value.trim().replace(/[/\\]/g, '-').slice(0, 40);
      ensureBook(name); D.save(); filter = { kind: 'book', book: name }; paintAll();
    };
    let findT = 0;
    findIn.addEventListener('input', () => { clearTimeout(findT); findT = setTimeout(paintList, 90); });
    findIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const f = rows.querySelector('.nt-row'); if (f) { e.preventDefault(); f.click(); } } });
    rootEl.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === 'n') { e.preventDefault(); newNote(); }
      else if (mod && e.key === 'f' && !e.shiftKey) { e.preventDefault(); findIn.focus(); findIn.select(); }
      else if (mod && e.key === 'e') { e.preventDefault(); mode = mode === 'read' ? 'write' : 'read'; D.state.notesMode = mode; paintMode(); }
    });

    // somebody else changed a note (Deuce added to a list, say)
    const offChange = D.on('notes-changed', (rel) => { if (quiet) return; if (rel !== cur || saveT) { paintList(); return; } const n = nodeOf(cur); if (n && n.text !== text.value && document.activeElement !== text) { text.value = n.text; preview(); paintMeta(); } paintList(); });
    const offDisk = D.on('disk', () => { if (cur && !nodeOf(cur)) open(null); else paintAll(); });
    const go = (arg) => {
      const a = String(arg || '');
      if (a === 'new') return newNote();
      if (a.startsWith('find:')) { findIn.value = a.slice(5); paintList(); return; }
      if (a.startsWith('open:')) { const n = nodeOf(a.slice(5)) ? a.slice(5) : (find(a.slice(5)) || {}).rel; if (n) open(n); }
    };
    const offGo = D.on('notes:go', go);
    paintMode(); paintAll();
    const first = shown()[0];
    open(first ? first.rel : null);
    if (ctx.arg) go(ctx.arg);
    setTimeout(() => { const f = rows.querySelector('[data-nav]') || $('[data-key="nt:new"]'); if (ctx.mode === 'run') D.nav.focus(f); }, 40);
    ctx.legend([['a', 'Open'], ['b', 'Back']]);
    return {
      onAction(a) {
        if (a === 'b' && (document.activeElement === text || document.activeElement === title)) {
          document.activeElement.blur(); flush();
          const r = rows.querySelector('.nt-row.on') || rows.querySelector('[data-nav]');
          if (r) D.nav.focus(r);
          rootEl.classList.remove('page-open');
          return true;
        }
        return false;
      },
      unmount() { flush(); offChange(); offDisk(); offGo(); },
    };
  } });
})();
