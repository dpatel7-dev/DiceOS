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
  const Sys = D.sys = {
    info, settings: info.settings || {}, status: null,
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b),
    upload: (path, blob, more) => call('POST', '/api/file?path=' + encodeURIComponent(path) + (more ? '&' + new URLSearchParams(more).toString() : ''), blob, true),
    blob: (path) => fetch('/api/file?path=' + encodeURIComponent(path), { headers: { 'X-Dice': info.token } }).then((r) => (r.ok ? r.blob() : Promise.reject(new Error('Couldn\'t open it')))),
    termUrl: (cols, rows) => 'ws://' + location.host + '/api/term?token=' + encodeURIComponent(info.token) + '&cols=' + cols + '&rows=' + rows,
    linkUrl: () => 'ws://' + location.host + '/api/link/input?token=' + encodeURIComponent(info.token),
    open: (url, o) => call('POST', '/api/open', { url, app: !!(o && o.app), full: !!(o && o.full), name: (o && o.name) || '' }).then((r) => {
      if (r.ok) D.toast({ icon: o && o.full ? 'tv' : 'link', c: '#7c9cff', title: o && o.name ? 'Opening ' + o.name : o && (o.app || o.full) ? 'Opening it' : 'Opening in Lens', text: 'Hold Esc (or press Home on the remote) to come back to Dice.' });
      else D.toast({ icon: 'link', c: '#96969f', title: 'Couldn\'t open it', text: r.error || '' });
      return r;
    }),
    // Lens, DiceOS's web browser: Chromium in a window of its own on top of Dice (at url, in a new
    // tab, if given). It has its own close button; Back to Dice on its bar, holding Esc, Super + Esc
    // or Home on a remote close it too, and it keeps your tabs for next time.
    lens: (url) => call('POST', '/api/lens', url ? { url } : {}).then((r) => {
      if (r.ok) {
        let seen = 0;
        try { seen = +localStorage.getItem('dice.lens.told') || 0; localStorage.setItem('dice.lens.told', String(seen + 1)); } catch (e) { /* fine */ }
        D.toast({ icon: 'web', c: '#6b7bd8', title: 'Opening Lens', text: seen < 3 ? 'To come back to Dice: close its last tab, press Back to Dice at the top right, or hold Esc.' : 'Hold Esc to come back.' });
      } else D.toast({ icon: 'web', c: '#96969f', title: 'Couldn\'t open Lens', text: r.error || '' });
      return r;
    }),
    // (before 2.10, websites got a window from the desktop's own Chromium, with no way out but a key.
    // They go to Lens now.)
    popup: (url) => Sys.lens(url),
    hasPopup: () => false,
    closePopup: () => false,
    saveSettings: (s) => { Object.assign(Sys.settings, s); return call('POST', '/api/settings', s); },
    power: (action, opts) => {
      if (action === 'standby') return Promise.resolve(D.standby());
      if (D.ws) {
        // Dice Workstation: Restart Dice reloads it; Quit Dice stops it and closes its window. The
        // computer itself is left alone (its own menu restarts or shuts it down). On a Mac you share
        // (a school's), Leave nothing here quits and takes everything of yours with it: Dice Cloud
        // has it all first, then what this browser kept for Dice, and Dice's own settings here, go.
        const quit = action === 'shutdown', cloud = D.cloud && D.cloud.on();
        const clean = quit && opts && opts.clean;
        const buttons = clean ? [{ label: 'Leave nothing here', value: 'clean', go: true }, { label: 'Cancel', value: false }]
          : [{ label: quit ? 'Quit Dice' : 'Restart Dice', value: true, go: true }].concat(quit && cloud ? [{ label: 'Quit, and leave nothing here', value: 'clean' }] : [], [{ label: 'Cancel', value: false }]);
        const text = clean ? 'Dice saves everything to Dice Cloud, then takes your notes, Axiom, apps, look and its own settings off this computer, and quits. Next time, on any computer, bring it all back with your Dice Cloud code. (Your files in the computer\'s own folders stay where they are.)'
          : quit ? 'Your windows are saved, and come back next time you type dice in Terminal (or open Dice from your Applications).' + (cloud ? ' On a computer other people use too, Leave nothing here takes everything of yours with you.' : '')
            : 'Dice reloads, with your windows as they were. The computer stays on.';
        return D.ask({ title: clean ? 'Leave nothing on this computer?' : quit ? 'Quit Dice Workstation?' : 'Restart Dice Workstation?', text, buttons })
          .then(async (v) => {
            if (!v) return false;
            if (D.saveSession) D.saveSession(); D.save(true);
            if (!quit) { location.reload(); return true; }
            if (v === 'clean') {
              D.toast({ icon: 'cloud', c: '#4b7bec', title: 'Saving everything to Dice Cloud', text: 'Then Dice leaves.' });
              const ok = await D.cloud.sync({ force: true });
              if (!ok) {
                const anyway = await D.ask({ title: 'Dice Cloud didn\'t answer', text: (D.cloud.error || 'It needs the internet.') + ' Leaving now would lose what changed here since it last synced.', buttons: [{ label: 'Stay', value: false, go: true }, { label: 'Leave anyway', value: true, danger: true }] });
                if (!anyway) return false;
              } else {
                // (and say goodbye, so your other computers stop listing this one)
                try { await D.cloud.turnOff(); } catch (e) { /* it fades from the list by itself */ }
              }
              D.forgetHere();
            }
            call('POST', '/api/power', { action: v === 'clean' ? 'quit-clean' : 'quit' }).catch(() => {});
            setTimeout(() => {
              try { window.close(); } catch (e) { /* only some windows can close themselves */ }
              document.body.innerHTML = '<div style="position:fixed;inset:0;display:grid;place-items:center;background:#f1f0ec;color:#111113;font:500 18px/1.5 system-ui,sans-serif;text-align:center"><div><b style="font-size:26px">' +
                (v === 'clean' ? 'Dice is gone from here.' : 'Dice is closed.') + '</b><br>You can close this window. ' + (v === 'clean' ? 'Your things are safe in Dice Cloud.' : 'Type <code>dice</code> in Terminal to open it again.') + '</div></div>';
            }, 500);
            return true;
          });
      }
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
  // the graphics chip's drivers arrived while the desktop was reloading (an update): ask about the restart now
  setTimeout(() => {
    call('GET', '/api/gpu').then((g) => {
      if (!g || !g.restart || sessionStorage.getItem('dice.gpuAsked')) return;
      try { sessionStorage.setItem('dice.gpuAsked', '1'); } catch (e) { /* fine */ }
      if (D.remote && D.remote.event) D.remote.event({ restart: 'graphics', got: g.done || [] });
    }).catch(() => {});
  }, 15000);
  setInterval(beat, 20000);
  // apps meant to open in windows, but they don't: say why straight away, with the fix, instead of
  // leaving it in Settings, Screen (once each time DiceOS starts, and not while that's what's being fixed)
  setTimeout(() => {
    call('GET', '/api/windows').then((w) => {
      if (D.ws || !w || !w.why || w.why === 'on' || w.why === 'off' || w.busy || sessionStorage.getItem('dice.winAsked')) return;
      try { sessionStorage.setItem('dice.winAsked', '1'); } catch (e) { /* fine */ }
      const act = w.why === 'restart' ? ['Restart the desktop', () => call('POST', '/api/power', { action: 'restart-desktop' })]
        : w.can_get ? [w.why === 'old' ? 'Get the newer one' : 'Get it', () => call('POST', '/api/windows', { action: 'get' }).then(() => D.toast({ icon: 'store', c: '#3a9be8', title: 'Getting labwc', text: 'It asks to restart the desktop when it\'s in.' }))]
          : w.why === 'failed' ? ['Try again', () => call('POST', '/api/windows', { action: 'retry' }).then(() => call('POST', '/api/power', { action: 'restart-desktop' }))] : null;
      // (nothing DiceOS can do about it from here: say so once, not every start)
      try { if (!act && localStorage.getItem('dice.winTold') === w.why) return; localStorage.setItem('dice.winTold', w.why); } catch (e) { /* fine */ }
      const said = w.said && w.said.length ? ' What it said: ' + w.said.join(' / ') : '';
      D.ask({ title: 'Apps aren\'t opening in windows yet', text: w.text + said + (act ? '' : ' Settings, Screen has the details.'),
        buttons: (act ? [{ label: act[0], value: true, go: true }] : []).concat([{ label: act ? 'Not now' : 'OK', value: false }]) })
        .then((ok) => { if (ok && act) { if (D.saveSession) D.saveSession(); D.save(true); act[1](); } });
    }).catch(() => {});
  }, 9000);
  // started again without the graphics chip, after it didn't come up with it: say so, once
  if (/[?&]safe=1\b/.test(location.search)) {
    setTimeout(() => D.toast({ icon: 'tv', c: '#f5c431', title: 'The screen had trouble starting',
      text: 'So DiceOS started it without the graphics chip this time. It tries the chip again after a restart.' }), 6000);
  }
})();
