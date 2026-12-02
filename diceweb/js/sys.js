// System mode: when DiceWeb runs on a Raspberry Pi or a PC as Dice, the computer's helper
// (Prism) puts a secret in the page (window.DICE_SYS). Then the Terminal is
// real, Files shows real files, and Settings changes real Wi-Fi, sound,
// brightness and power. Anywhere else, Dice.sys is null and DiceWeb carries
// on as a browser console.
(function () {
  'use strict';
  const D = window.Dice, info = window.DICE_SYS;
  D.sys = null;
  if (!info || !info.token) return;
  document.documentElement.classList.add('on-pi');
  const json = (r) => (r.headers.get('content-type') || '').includes('json') ? r.json() : r;
  const call = (method, path, body, raw) => fetch(path, { method, headers: Object.assign({ 'X-Dice': info.token }, raw ? {} : { 'Content-Type': 'application/json' }), body: raw ? body : body === undefined ? undefined : JSON.stringify(body) })
    .then(json).catch(() => ({ ok: false, error: 'DiceOS\'s helper isn\'t answering. Try again in a moment.' }));
  const pops = [];
  const Sys = D.sys = {
    info, settings: info.settings || {}, status: null,
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b),
    upload: (path, blob, more) => call('POST', '/api/file?path=' + encodeURIComponent(path) + (more ? '&' + new URLSearchParams(more).toString() : ''), blob, true),
    blob: (path) => fetch('/api/file?path=' + encodeURIComponent(path), { headers: { 'X-Dice': info.token } }).then((r) => (r.ok ? r.blob() : Promise.reject(new Error('Couldn\'t open it')))),
    termUrl: (cols, rows) => 'ws://' + location.host + '/api/term?token=' + encodeURIComponent(info.token) + '&cols=' + cols + '&rows=' + rows,
    linkUrl: () => 'ws://' + location.host + '/api/link/input?token=' + encodeURIComponent(info.token),
    open: (url, o) => call('POST', '/api/open', { url, app: !!(o && o.app), full: !!(o && o.full), name: (o && o.name) || '' }).then((r) => {
      if (r.ok) D.toast({ icon: o && o.full ? 'tv' : 'link', c: '#7c9cff', title: o && o.name ? 'Opening ' + o.name : 'Opening in the browser', text: 'Home on the remote (or Super + Esc) comes back to DiceOS.' });
      else D.toast({ icon: 'link', c: '#96969f', title: 'Couldn\'t open it', text: r.error || '' });
      return r;
    }),
    // A website in a window of its own, on top of the desktop. The desktop's own Chromium opens it, so it's
    // there straight away (no second browser to start up), and keeps hold of it, so Home on the remote or
    // Super + Esc closes it. (The site can't reach back into the desktop: its opener is taken away.)
    popup: (url, name) => {
      let w = null;
      try { w = window.open('about:blank', '_blank', 'popup'); } catch (e) { w = null; }
      if (!w) return Sys.open(url, { app: true, name }); // (no click to go with it: the old way)
      try { w.opener = null; } catch (e) { /* fine */ }
      w.location.href = url;
      pops.push(w);
      D.toast({ icon: 'link', c: '#7c9cff', title: name ? 'Opening ' + name : 'Opening in a window', text: 'Super + Esc, or Home on the remote, comes back to ' + D.brand + '.' });
      return Promise.resolve({ ok: true });
    },
    hasPopup: () => pops.some((w) => w && !w.closed),
    closePopup: () => {
      while (pops.length) { const w = pops.pop(); if (w && !w.closed) { try { w.close(); } catch (e) { /* gone */ } window.focus(); return true; } }
      return false;
    },
    saveSettings: (s) => { Object.assign(Sys.settings, s); return call('POST', '/api/settings', s); },
    power: (action) => {
      if (action === 'standby') return Promise.resolve(D.standby());
      // a full shut down can't be undone with the remote (a Pi turns back on with its own button, or
      // by unplugging it): so Turn off (standby) comes first
      if (action === 'shutdown') {
        return D.ask({ title: 'Turn off, or shut down completely?', text: 'Turn off is like a TV\'s off: the screen and the TV go off, and the remote\'s power button (or turning the TV on) brings DiceOS back in a second. After shutting down completely, it only comes back with the power button on the Raspberry Pi, or by unplugging it and plugging it back in.',
          buttons: [{ label: 'Turn off', value: 'standby', go: true }, { label: 'Shut down completely', value: 'shutdown', danger: true }, { label: 'Cancel', value: null }] })
          .then((v) => { if (v === 'standby') D.standby(); if (v === 'shutdown') { if (D.saveSession) D.saveSession(); D.save(true); const go = () => call('POST', '/api/power', { action }); if (D.screens) D.screens.power('shutdown', go); else go(); } return !!v; });
      }
      const words = { reboot: ['Restart the computer?', 'Everything closes and DiceOS starts again.', 'Restart'],
        'restart-desktop': ['Restart the desktop?', 'DiceOS reloads. The computer stays on.', 'Restart desktop'] }[action];
      return D.ask({ title: words[0], text: words[1], buttons: [{ label: words[2], value: true, go: true }, { label: 'Cancel', value: false }] })
        .then((ok) => { if (ok) { if (D.saveSession) D.saveSession(); D.save(true); const go = () => call('POST', '/api/power', { action }); if (D.screens) D.screens.power(action === 'reboot' ? 'restart' : 'restart-desktop', go); else go(); } return ok; });
    },
  };
  // keep an eye on Wi-Fi, sound, temperature and so on
  function poll() {
    Sys.get('/api/status').then((s) => {
      if (!s || !s.version) return;
      Sys.status = s; D.emit('sys', s);
      // DiceOS was updated underneath this screen: pick the new one up (when nothing's being typed).
      // "Updated" means Prism's version changed since this page was served (window.DICE_SYS),
      // not that it differs from DiceWeb's own number: DiceOS and DiceWeb can have different
      // version numbers, and comparing those made the screen reload every few seconds, forever.
      const newer = !!info.version && String(s.version) !== String(info.version);
      if (newer && !Sys.reloading && !(document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName))) {
        Sys.reloading = true;
        D.save(true);
        D.toast({ icon: 'restart', c: '#4fc16b', title: 'DiceOS ' + s.version + ' is in', text: 'Starting the new one…' });
        setTimeout(() => location.reload(), 2500);
      }
    });
  }
  poll();
  setInterval(poll, 5000);
  // "I'm up", to DiceOS, now and every 20 seconds: if the desktop never says so after starting (or goes
  // quiet), DiceOS starts it again (bin/dice-keepup). "drawn": a frame got drawn just now, so the screen
  // isn't just black (with the screen off, it can't be: that's fine once it has been up).
  const beat = () => {
    let drawn = false;
    requestAnimationFrame(() => { drawn = true; });
    setTimeout(() => { call('POST', '/api/desk/beat', { drawn }); }, 1200);
  };
  setTimeout(beat, 2000);
  setInterval(beat, 20000);
  // started again without the graphics chip, after it didn't come up with it: say so, once
  if (/[?&]safe=1\b/.test(location.search)) {
    setTimeout(() => D.toast({ icon: 'tv', c: '#f5c431', title: 'The screen had trouble starting',
      text: 'So DiceOS started it without the graphics chip this time. It tries the chip again after a restart.' }), 6000);
  }
})();
