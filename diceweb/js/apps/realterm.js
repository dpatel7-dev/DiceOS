// The real shell, when DiceWeb runs as DiceOS (on a Pi or a PC): one pane of Terminal (js/apps/terminal.js
// puts them in tabs and side by side). A real shell, in a real terminal screen (js/vt.js), over Prism's
// websocket. In a browser, or the emulator, Terminal's panes are the pretend shell instead.
(function () {
  'use strict';
  const D = window.Dice;
  if (!D.sys || D.sys.info.emulated) return;
  // host: { keys(e) → true when Terminal took the key (its shortcuts), title(t), dark(), focused(pane), closed(pane) }
  D.realTerm = { pane(host) {
    const el = document.createElement('div');
    el.className = 'tx-pane tx-real';
    el.innerHTML = '<div class="rterm-in" tabindex="-1"></div><textarea class="rterm-keys" aria-label="Terminal: type here" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false"></textarea>';
    const box = el.querySelector('.rterm-in'), keys = el.querySelector('textarea');
    const enc = new TextEncoder();
    let ws = null, closed = false, cw = 8, chh = 18, stick = true;
    const raw = (s) => { if (ws && ws.readyState === 1) ws.send(enc.encode(s)); };
    // (typing to every pane at once: Terminal's broadcast passes what you type to the others too)
    const send = (s) => { raw(s); if (host.mirror) host.mirror(pane, s); };
    const vt = new DiceVT(box, { onReply: send, dark: host.dark, onTitle: (t) => { pane.title = t; host.title(pane); }, onDraw: () => { if (stick) box.scrollTop = box.scrollHeight; } });
    box.addEventListener('scroll', () => { stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 4; }, { passive: true });
    function measure() {
      const probe = document.createElement('span');
      probe.className = 'vt-probe'; probe.textContent = 'MMMMMMMMMM';
      box.appendChild(probe);
      const r = probe.getBoundingClientRect();
      cw = r.width / 10 || 8; chh = r.height || 18;
      probe.remove();
    }
    function fit() {
      if (!el.isConnected || !box.clientWidth) return;
      measure();
      const cols = Math.max(10, Math.floor((box.clientWidth - 16) / cw)), rows = Math.max(3, Math.floor((box.clientHeight - 12) / chh));
      if (vt.resize(cols, rows) && ws && ws.readyState === 1) ws.send(JSON.stringify({ resize: [vt.cols, vt.rows] }));
    }
    function connect() {
      closed = false;
      fit();
      ws = new WebSocket(D.sys.termUrl(vt.cols, vt.rows));
      ws.binaryType = 'arraybuffer';
      ws.onmessage = (e) => vt.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data));
      let opened = false;
      ws.onopen = () => { opened = true; };
      // (never connected at all is a different problem from a shell that ended: say which)
      ws.onclose = () => { if (!closed) { closed = true; vt.write('\r\n\x1b[2m[' + (opened ? 'The shell has closed.' : 'Couldn\'t reach Prism, DiceOS\'s helper, for a shell.') + ' Press Enter for a new one, or Ctrl+Shift+W to close this.]\x1b[0m\r\n'); } };
    }
    keys.addEventListener('keydown', (e) => {
      if (host.keys(e, pane)) return;
      if (e.ctrlKey && e.shiftKey && (e.key === 'C' || e.key === 'c')) { e.preventDefault(); const t = getSelection().toString(); if (t) navigator.clipboard.writeText(t).catch(() => {}); return; }
      if (e.ctrlKey && e.shiftKey && (e.key === 'V' || e.key === 'v')) return; // the paste event handles it
      if (closed && e.key === 'Enter') { e.preventDefault(); vt.reset(); connect(); return; }
      const b = vt.keyBytes(e);
      if (b !== null) { e.preventDefault(); stick = true; send(b); }
    });
    keys.addEventListener('input', () => { if (keys.value) { stick = true; send(keys.value); keys.value = ''; } });
    keys.addEventListener('paste', (e) => {
      e.preventDefault();
      const t = (e.clipboardData || window.clipboardData).getData('text');
      if (t) send(vt.paste ? '\x1b[200~' + t + '\x1b[201~' : t.replace(/\r?\n/g, '\r'));
    });
    // while you type here, every key belongs to the shell (except Ctrl+1, Ctrl+2 and Ctrl+Space)
    keys.addEventListener('focus', () => { vt.focused = true; vt.render(); host.focused(pane); D.keyHook = (e) => e.target === keys && !(e.ctrlKey && (e.key === '1' || e.key === '2')); });
    keys.addEventListener('blur', () => { vt.focused = false; vt.render(); if (D.keyHook) D.keyHook = null; });
    el.addEventListener('pointerup', () => { if (!getSelection().toString()) keys.focus({ preventScroll: true }); });
    // Ctrl+click a web address: it opens
    box.addEventListener('click', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(e.clientX, e.clientY) : null, row = r && r.startContainer.parentElement && r.startContainer.parentElement.closest('.vt-row');
      if (!row) return;
      let at = r.startOffset;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let n; (n = walker.nextNode()) && n !== r.startContainer;) at += n.nodeValue.length;
      const text = row.textContent, re = /(https?:\/\/|www\.)[^\s<>"'`]+[^\s<>"'`.,;:!?)\]]/g;
      for (let m; (m = re.exec(text));) if (at >= m.index && at <= m.index + m[0].length) { e.preventDefault(); const u = /^www\./.test(m[0]) ? 'https://' + m[0] : m[0]; if (D.sys && D.sys.open) D.sys.open(u); else window.open(u, '_blank', 'noopener'); return; }
    });
    const ro = new ResizeObserver(() => { clearTimeout(fit.t); fit.t = setTimeout(fit, 60); });
    ro.observe(box);
    const pane = {
      el, title: 'Shell', real: true,
      start() { connect(); },
      focus() { keys.focus({ preventScroll: true }); },
      fit,
      repaint() { vt.pal = null; vt.night = null; vt.render(); fit(); },
      type(cmd) { const go = () => { raw(String(cmd)); keys.focus({ preventScroll: true }); }; if (ws && ws.readyState === 1) go(); else setTimeout(go, 700); },
      run(cmd) { pane.type(String(cmd) + '\r'); },
      raw,
      clear() { send('\x0c'); },
      text: () => box.innerText,
      scroller: box,
      close() { closed = true; if (ws) ws.close(); ro.disconnect(); if (document.activeElement === keys) D.keyHook = null; },
    };
    return pane;
  } };
})();
