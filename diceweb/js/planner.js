// The planner page: Axiom on its own, for anyone with a browser (a school Mac, a Chromebook, a phone).
// The website serves it at /planner, with nothing else of DiceWeb around it: classes, homework, tests,
// the calendar, notes, study sessions and reminders. It installs as an app (no administrator, wherever
// the browser allows it), works with no internet once it has opened, and Dice Cloud keeps it the same
// on every computer: your Dice PC, DiceWeb, Dice Workstation and your phone.
(function () {
  'use strict';
  const D = window.Dice, h = D.h, esc = D.esc;
  if (!D.plannerPage) return;
  const P = D.planner = {};
  let installEvent = null;
  // (Chrome and Edge say when the page can be installed; the button only shows then)
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; paintSide(); });
  addEventListener('appinstalled', () => { installEvent = null; D.toast({ icon: 'calendar', c: '#d4a857', title: 'Axiom is installed', text: 'It\'s with your other apps now, and opens with no internet too.' }); paintSide(); });

  const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const apple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const safari = () => /Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg|CriOS|FxiOS/.test(navigator.userAgent);

  // what the planner adds to Axiom's side: install it, keep it in sync, and DiceWeb itself
  let side = null;
  function paintSide() {
    if (!side) return;
    side.replaceChildren();
    if (!installed()) {
      if (installEvent) side.appendChild(btn('pl:install', 'plus', 'Install as an app', install));
      else if (apple() || safari()) side.appendChild(btn('pl:install', 'plus', 'Add to your apps', howTo));
    }
    const on = D.cloud && D.cloud.on && D.cloud.on();
    side.appendChild(btn('pl:sync', 'cloud', on ? 'Synced' : 'Sync', sync, on));
    const full = h('<a class="pl-btn" data-nav data-key="pl:dice" href="/diceweb/">' + D.glyph('desktop', 2) + '<span>DiceWeb</span></a>');
    full.title = 'The whole Dice desktop, in this browser';
    side.appendChild(full);
  }
  function btn(key, icon, label, run, lit) {
    const b = h('<button class="pl-btn' + (lit ? ' on' : '') + '" data-nav data-key="' + key + '">' + D.glyph(icon, 2) + '<span>' + esc(label) + '</span></button>');
    b.onclick = run;
    return b;
  }

  async function install() {
    if (!installEvent) return howTo();
    installEvent.prompt();
    try { await installEvent.userChoice; } catch (e) { /* closed */ }
    installEvent = null;
    paintSide();
  }
  function howTo() {
    const text = apple()
      ? 'In Safari, press Share (the square with an arrow), then Add to Home Screen. Axiom opens from there like an app, with no internet too.'
      : safari() ? 'In Safari, open the File menu and choose Add to Dock. Axiom opens from there like an app, with no internet too.'
        : 'Look for Install in your browser\'s menu (in Chrome and Edge, it\'s in the address bar or under ⋮). If there isn\'t one, this computer may not allow installing: Axiom still works here, in a tab.';
    D.ask({ title: 'Axiom, as an app', text, buttons: [{ label: 'OK', value: true, go: true }] });
  }

  // Dice Cloud, in a panel over the planner: the same Dice Cloud app as everywhere else
  function sync() {
    const over = h('<div class="pl-over" role="dialog" aria-label="Sync with Dice Cloud"><div class="pl-panel glass"><header><b>Sync with Dice Cloud</b><button class="b small" data-nav data-key="pl:done">Done</button></header>' +
      '<p class="pl-note">Your classes, homework and notes, the same on every computer you use: DiceOS, DiceWeb, Dice Workstation, or this planner on your phone.</p><div class="pl-set"></div></div></div>');
    document.body.appendChild(over);
    let inst = null;
    try { inst = D.apps.cloud.mount(over.querySelector('.pl-set'), D.ctx('cloud', 'desk', {})) || null; } catch (e) { console.error(e); }
    const done = () => { try { if (inst && inst.unmount) inst.unmount(); } catch (e) { /* gone */ } over.remove(); paintSide(); if (P.inst && P.inst.refresh) P.inst.refresh(); };
    over.querySelector('[data-key="pl:done"]').onclick = done;
    over.addEventListener('click', (e) => { if (e.target === over) done(); });
    addEventListener('keydown', function esc(e) { if (e.key === 'Escape' && over.isConnected) { removeEventListener('keydown', esc); done(); } });
  }

  P.start = function () {
    document.documentElement.classList.add('planner-page');
    document.title = 'Axiom';
    try { const l = document.querySelector('link[rel=icon]'); if (l) l.href = D.G.appIcon('calendar', 32).toDataURL('image/png'); } catch (e) { /* the die is fine */ }
    // (Axiom inside a box of the window's size, so it lays itself out for a phone the way it does in a small window)
    const host = h('<div id="planner"><div class="pl-app"></div></div>');
    document.body.appendChild(host);
    const want = new URLSearchParams(location.search).get('view') || '';
    P.inst = D.apps.calendar.mount(host.firstChild, D.ctx('calendar', 'desk', { arg: want })) || {};
    const ax = host.querySelector('.ax-side');
    if (ax) {
      side = h('<div class="pl-side" role="group" aria-label="This planner"></div>');
      const look = ax.querySelector('.ax-look');
      ax.insertBefore(side, look || null);
      paintSide();
    }
    D.on('cloud', paintSide);
    // Axiom's backdrop (and a study session's fire, rain or sea) moves with the screen, while it's showing
    const tick = (now) => { if (!document.hidden && P.inst.frame) { try { P.inst.frame(now); } catch (e) { /* next frame */ } } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
    // works with no internet: the website keeps a copy of the planner in this browser
    if ('serviceWorker' in navigator && D.onSite && /^\/planner\/?$/.test(location.pathname)) {
      navigator.serviceWorker.register('/planner-sw.js', { scope: '/planner' }).catch(() => { /* fine: it just needs the internet */ });
    }
  };
})();
