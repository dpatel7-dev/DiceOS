// DiceLink: use this PC from your laptop, anywhere (js/link.js does the work). This is its window: turn
// it on, pair a laptop with a code, see who's connected, and set up waking it from far away.
(function () {
  'use strict';
  const D = window.Dice, h = D.h, esc = D.esc, G = D.G;
  const real = () => !!(D.sys && D.sys.info && !D.sys.info.emulated);
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 10 ? 'just now' : s < 60 ? s + ' s ago' : Math.round(s / 60) + ' min ago'; };

  D.register({ id: 'dicelink', mount(root, ctx) {
    const LK = D.link;
    root.classList.add('dl');
    root.innerHTML = '<div class="dl-scroll" data-scroll="40"><header class="dl-top"><span class="dl-ping"></span><div><h2>DiceLink</h2><p>Use this PC from your laptop, anywhere in the world: a sharp picture, sound, your keyboard and mouse.</p></div></header><div class="dl-body"></div></div>';
    const pic = G.mascot && G.mascot('dicelink'); if (pic) { pic.className = 'dl-pic'; root.querySelector('.dl-ping').appendChild(pic); }
    const body = root.querySelector('.dl-body');
    let wakeInfo = null;
    function sw(on, set, key, label) {
      const b = h('<button class="switch ' + (on ? 'on' : '') + '" data-nav data-key="' + key + '" role="switch" aria-checked="' + on + '" aria-label="' + esc(label) + '"></button>');
      b.onclick = () => { on = !on; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); set(on); };
      return b;
    }
    function line(cmd, key) {
      const el = h('<div class="dl-cmd"><code></code><button class="b small" data-nav data-key="' + key + '">' + D.glyph('copy', 2) + 'Copy</button></div>');
      el.querySelector('code').textContent = cmd;
      el.querySelector('button').onclick = () => { D.copy(cmd); el.querySelector('button').lastChild.textContent = 'Copied'; setTimeout(() => { if (el.isConnected) el.querySelector('button').lastChild.textContent = 'Copy'; }, 1400); };
      return el;
    }
    function card(title, sub) {
      const c = h('<section class="dl-card"><h3></h3>' + (sub ? '<p class="dl-sub"></p>' : '') + '</section>');
      c.querySelector('h3').textContent = title;
      if (sub) c.querySelector('.dl-sub').textContent = sub;
      body.appendChild(c);
      return c;
    }
    function paint() {
      const c = LK.conf(), S = LK.state, keep = D.nav.el && body.contains(D.nav.el) ? D.nav.el.dataset.key : null;
      body.replaceChildren();
      // on or off, and how it's going
      const top = card('');
      top.classList.add('dl-main');
      const status = !c.on ? 'Off. Turn it on to use this PC from far away.' : S.error ? 'Can\'t reach the website: ' + S.error : S.last ? 'On. Your laptop can connect (checked in ' + ago(S.last) + ').' : 'Turning on…';
      const row = h('<div class="dl-row"><div><b>DiceLink</b><span class="dl-st"></span></div></div>');
      row.querySelector('.dl-st').textContent = status;
      row.querySelector('.dl-st').classList.toggle('bad', !!(c.on && S.error));
      row.querySelector('.dl-st').classList.toggle('ok', !!(c.on && !S.error && S.last));
      row.appendChild(sw(!!c.on, (on) => LK.turn(on), 'dl:on', 'DiceLink'));
      top.appendChild(row);
      // who's here
      if (S.session) {
        const s = S.session, now = h('<div class="dl-now"><span class="dl-live"></span><div><b></b><span></span></div><button class="b small danger" data-nav data-key="dl:end">Disconnect</button></div>');
        now.querySelector('b').textContent = s.state === 'connected' ? s.from + ' is using this PC' : s.from + ' is connecting…';
        now.querySelector('div span').textContent = s.state === 'connected' ? 'Since ' + new Date(s.since).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' · picture: ' + s.quality : 'Saying hello';
        now.querySelector('button').onclick = () => LK.end('Someone at the PC pressed Disconnect.');
        top.appendChild(now);
      }
      // in a browser: someone here shares first
      if (c.on && !real()) {
        const sh = h('<div class="dl-share"><p class="muted"></p><button class="b small" data-nav data-key="dl:share"></button></div>');
        sh.querySelector('p').textContent = S.shared ? 'This screen is shared: a laptop with the code can connect now. In a browser, DiceLink can click and type only inside Dice.' : 'In a browser, someone at this computer shares the screen first (the browser asks). On DiceOS it\'s automatic.';
        sh.querySelector('button').innerHTML = D.glyph(S.shared ? 'close' : 'desktop', 2) + (S.shared ? 'Stop sharing' : 'Share this screen');
        sh.querySelector('button').onclick = () => (S.shared ? LK.unshare() : LK.share().catch((e) => D.toast({ icon: 'link', c: '#ff4d5e', title: 'Not shared', text: e.message || 'The browser said no.' })));
        top.appendChild(sh);
      }
      if (!c.on) {
        const how = card('How it works');
        how.appendChild(h('<ol class="dl-steps"><li><b>Turn DiceLink on</b> here. It shows a pairing code.</li><li><b>On your laptop</b>, install dicelink (one line in Terminal) and pair it with the code.</li><li><b>From anywhere</b>, type <code>dicelink</code> on the laptop: this PC opens in a window, sharp and quick.</li></ol>'));
        how.appendChild(h('<p class="dl-sub">Everything on the way is sealed with the code, which only this PC and your laptop have. The picture goes straight between the two.</p>'));
      } else {
        // pairing a laptop
        const pair = card('Pair a laptop', 'Once on each laptop. Mac, Windows or Linux.');
        pair.appendChild(h('<p class="dl-n"><b>1</b> Install dicelink on the laptop. On a Mac or Linux, in Terminal:</p>'));
        pair.appendChild(line('curl -fsSL ' + LK.hub() + '/dicelink/install.sh | sh', 'dl:c1'));
        pair.appendChild(h('<p class="dl-n dl-in">On Windows, in PowerShell:</p>'));
        pair.appendChild(line('irm ' + LK.hub() + '/dicelink/install.ps1 | iex', 'dl:c2'));
        pair.appendChild(h('<p class="dl-n"><b>2</b> Pair it with this PC:</p>'));
        pair.appendChild(line('dicelink pair ' + c.code + ' --name="' + LK.name().replace(/"/g, '') + '"', 'dl:c3'));
        pair.appendChild(h('<p class="dl-n"><b>3</b> From anywhere, type <code>dicelink</code> and press Enter.</p>'));
        const code = h('<div class="dl-code"><span>The code</span><b></b><button class="b small" data-nav data-key="dl:new">' + D.glyph('restart', 2) + 'Make a new code</button></div>');
        code.querySelector('b').textContent = c.code;
        code.querySelector('button').onclick = async () => {
          const ok = await D.ask({ title: 'Make a new pairing code?', text: 'Laptops paired with the old code stop working here. Pair them again with the new one.', buttons: [{ label: 'Make a new code', value: true, danger: true, go: true }, { label: 'Keep this one', value: false }] });
          if (ok) LK.newCode();
        };
        pair.appendChild(code);
        pair.appendChild(h('<p class="dl-sub">The code is like a key to this PC. Only give it to your own laptops.</p>'));
      }
      // how it behaves
      const set = card('When a laptop connects');
      const nameRow = h('<label class="dl-row"><div><b>This PC\'s name</b><span>What your laptop shows.</span></div><input class="dl-name" data-nav data-key="dl:name" maxlength="40" spellcheck="false"></label>');
      const ni = nameRow.querySelector('input'); ni.value = LK.name(); ni.onchange = () => { c.name = ni.value.trim().slice(0, 40); D.save(); paint(); };
      set.appendChild(nameRow);
      const r1 = h('<div class="dl-row"><div><b>Ask me first</b><span>Someone at this PC says yes or no. Leave it off when you\'re the one far away.</span></div></div>');
      r1.appendChild(sw(!!c.ask, (on) => { c.ask = on; D.save(); }, 'dl:ask', 'Ask me first'));
      set.appendChild(r1);
      const r2 = h('<div class="dl-row"><div><b>Let them use the keyboard and mouse</b><span></span></div></div>');
      const ctlSay = () => { r2.querySelector('span').textContent = c.control !== false ? 'On: they can type and click, like sitting here.' : 'Off: they can only watch.'; };
      ctlSay();
      r2.appendChild(sw(c.control !== false, (on) => { c.control = on; D.save(); ctlSay(); }, 'dl:ctl', 'Keyboard and mouse'));
      set.appendChild(r2);
      const r3 = h('<div class="dl-row"><div><b>The picture</b><span>The laptop can change it while it\'s connected.</span></div><div class="seg" role="group" aria-label="The picture"></div></div>');
      [['sharp', 'Sharp'], ['smooth', 'Smooth'], ['saver', 'Saver']].forEach(([k, n]) => { const b = h('<button data-nav data-key="dl:q' + k + '" aria-pressed="' + (c.quality === k) + '">' + n + '</button>'); b.onclick = () => { c.quality = k; D.save(); paint(); }; r3.querySelector('.seg').appendChild(b); });
      set.appendChild(r3);
      // waking it from far away
      const wake = card('Turning it on from far away');
      // the doorbell, to try it: it rings here in a few seconds (ding-dong, and a note)
      if (c.on) {
        const bell = h('<div class="dl-row"><div><b>The doorbell</b><span>When your laptop rings it (<code>dicelink wake</code>, or <code>w</code> in dicelink), this PC wakes up from "Turn off" and says so. "Shut down completely" can only be woken by another Dice device at home, below.</span></div><button class="b small" data-nav data-key="dl:bell">Try it</button></div>');
        bell.querySelector('button').onclick = async (e) => {
          const b = e.currentTarget; b.disabled = true; b.textContent = 'Ringing…';
          try { await LK.testBell(); } catch (er) { D.toast({ icon: 'link', c: '#ff4d5e', title: 'It didn\'t ring', text: er.message }); }
          setTimeout(() => { b.disabled = false; b.textContent = 'Try it'; }, 6000);
        };
        wake.appendChild(bell);
      }
      if (!real()) wake.appendChild(h('<p class="dl-sub">On DiceOS: a Dice PC in standby (off like a TV) wakes up by itself when your laptop connects. One that\'s really off is woken by another Dice device at home, like your Raspberry Pi.</p>'));
      else {
        const w = wakeInfo;
        const card0 = w && w.card;
        const st = h('<div class="dl-row"><div><b>Wake-on-LAN</b><span class="dl-wol"></span></div></div>');
        st.querySelector('.dl-wol').textContent = !w ? 'Looking at the network card…' : !card0 ? 'No network card found.' : (card0.wired ? 'Wired card ' : 'Wi-Fi card ') + card0.mac + (w.wol === 'on' ? ': listening for a wake-up.' : w.wol === 'off' ? ': not listening yet.' : w.wol === 'unsupported' ? ': can\'t wake up from the network.' : '.') + (card0.wired ? '' : ' Waking from off needs a cable to the router.');
        if (w && w.wol === 'off') { const b = h('<button class="b small" data-nav data-key="dl:wol">Turn it on</button>'); b.onclick = async () => { const r = await D.sys.post('/api/link', { action: 'wol-on' }); D.toast({ icon: 'link', c: r.ok ? '#4fc16b' : '#ff4d5e', title: r.ok ? 'Listening for a wake-up' : 'Couldn\'t turn it on', text: r.error || 'Also turn on Wake on LAN in the PC\'s BIOS, if it has the setting.' }); look(); }; st.appendChild(b); }
        wake.appendChild(st);
        wake.appendChild(h('<p class="dl-sub">Standby (off like a TV) wakes up by itself. For a PC that\'s really off: turn on Wake on LAN in its BIOS, plug it into the router with a cable, and set a Dice device that stays on at home (like a Raspberry Pi with DiceOS) to help, below, on that device.</p>'));
        // this device helping wake others
        const help = card('Help wake another Dice PC', 'This device listens for its doorbell and wakes it. Leave it on at home.');
        (c.helps || []).forEach((x) => {
          const r = h('<div class="dl-row"><div><b></b><span></span></div><button class="b small" data-nav data-key="dl:w' + esc(x.mac) + '">Wake it now</button><button class="b small" data-nav data-key="dl:x' + esc(x.mac) + '">Stop</button></div>');
          r.querySelector('b').textContent = x.name;
          r.querySelector('span').textContent = x.mac + (x.woke ? ' · last woken ' + new Date(x.woke).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : '');
          const [wb, xb] = r.querySelectorAll('button');
          wb.onclick = async () => { const res = await LK.wakeNow(x.mac); D.toast({ icon: 'link', c: res.ok ? '#4fc16b' : '#ff4d5e', title: res.ok ? 'Sent ' + x.name + ' a wake-up' : 'Couldn\'t', text: res.error || 'It takes a few seconds to come on.' }); };
          xb.onclick = () => { LK.unhelp(x.mac); };
          help.appendChild(r);
        });
        const add = h('<button class="b small" data-nav data-key="dl:help">' + D.glyph('plus', 2) + 'Add a Dice PC to wake</button>');
        add.onclick = async () => {
          const r = await D.ask({ title: 'Which PC?', text: 'Its pairing code (on that PC: DiceLink). It has to be on and have DiceLink on right now, so it can tell this device how to wake it.', input: { label: 'Pairing code', placeholder: 'DL-' }, buttons: [{ label: 'Add it', value: true, go: true }, { label: 'Cancel', value: false }] });
          if (!r || !r.ok) return;
          D.toast({ icon: 'link', c: '#8fb6ff', title: 'Asking that PC…', text: 'A few seconds.' });
          try { const got = await LK.help(r.value); D.toast({ icon: 'link', c: '#4fc16b', title: 'This device wakes ' + got.name + ' now', text: 'When your laptop rings its doorbell.' }); } catch (e) { D.toast({ icon: 'link', c: '#ff4d5e', title: 'Couldn\'t add it', text: e.message }); }
        };
        help.appendChild(add);
      }
      if (keep) { const e = body.querySelector('[data-key="' + keep + '"]'); if (e) D.nav.focus(e, { scroll: false }); }
    }
    function look() { if (real()) D.sys.get('/api/link').then((r) => { wakeInfo = r; if (root.isConnected) paint(); }).catch(() => {}); }
    const off = D.on('link', () => { if (root.isConnected && !(document.activeElement && document.activeElement.classList.contains('dl-name'))) paint(); });
    const tick = setInterval(() => { if (root.isConnected) { const st = root.querySelector('.dl-st'); if (st && LK.state.last && LK.conf().on && !LK.state.error) st.textContent = 'On. Your laptop can connect (checked in ' + ago(LK.state.last) + ').'; } }, 5000);
    paint(); look();
    ctx.legend([]);
    return { unmount() { off(); clearInterval(tick); } };
  } });
})();
