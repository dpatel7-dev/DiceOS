// Dice Cloud PC: a computer of your own, in the cloud.
//
// Rent a computer (a "VM") from any cloud company, with Ubuntu, and run one line on it
// (DiceOS's cloudpc/install.sh). Then add it here with its address and key, and:
//   - Dice Cloud keeps your files on it, with all the room its disk has (still locked here first);
//   - its desktop opens on the TV or the desktop (in the browser, behind a password);
//   - on the desktop, DiceGaming plays its games (with an NVIDIA graphics card: --gaming sets up the card,
//     Steam and Sunshine, and DiceGaming pairs with it by itself).
//
// Where to rent one: RENT, below (prices as of December 2026; the companies change them).
(function () {
  'use strict';
  const D = window.Dice, h = D.h, esc = D.esc;
  const LINE = 'curl -fsSL https://raw.githubusercontent.com/dpatel7-dev/DiceOS/main/cloudpc/install.sh | sudo sh -s -- --desktop';
  // computers with a graphics card that streams games (an NVIDIA card with a video encoder: not the
  // A100, H100 or H200, which have none), near the US East Coast where there's a choice
  const RENT = [
    { name: 'Google Cloud', what: 'g2-standard-4: NVIDIA L4, 4 processors, 16 GB', price: 'about $0.71 an hour', where: 'us-east4 (Virginia)',
      note: 'New projects ask for graphics card quota first (IAM, Quotas: "GPUs (all regions)").', url: 'https://cloud.google.com/compute/docs/gpus' },
    { name: 'Amazon Web Services', what: 'g4dn.xlarge: NVIDIA T4, 4 processors, 16 GB', price: 'about $0.53 an hour, Spot about $0.23', where: 'us-east-1 (Virginia)',
      note: 'New accounts ask for "Running On-Demand G and VT instances" quota first.', url: 'https://aws.amazon.com/ec2/instance-types/g4/' },
    { name: 'DigitalOcean', what: 'GPU Droplet: NVIDIA RTX 4000 Ada, 8 processors, 32 GB', price: '$0.76 an hour', where: 'the region nearest you that has it',
      note: 'The simplest pages. A switched-off Droplet still costs: destroy it (keep a snapshot) when you\'re done.', url: 'https://www.digitalocean.com/products/gpu-droplets' },
    { name: 'TensorDock', what: 'A virtual machine with an RTX A4000 or A5000', price: 'from about $0.10 to $0.20 an hour', where: 'pick a host near you',
      note: 'The cheapest. Its GeForce cards (like the 4090) need a different screen setup, so pick an RTX A-series card.', url: 'https://tensordock.com/' },
  ];

  // Setting one up for games, step by step (a tutorial): one company's own steps, then DiceOS's. The
  // names of their buttons are as they were in December 2026; they can move a little.
  const GAMING_LINE = LINE + ' --gaming';
  const GUIDES = {
    gcp: { name: 'Google Cloud', pick: 'Recommended. Sign in with your Google account. An NVIDIA L4, about $0.71 an hour.', steps: [
      ['Sign in to Google Cloud', 'Open the Google Cloud console and sign in with your Google account. At the top, pick a project, or make one called **Dice**. Graphics cards need billing turned on, so it asks for a payment card.', { link: 'https://console.cloud.google.com/' }],
      ['Ask for a graphics card', 'New projects start with none. Open **IAM & Admin**, then **Quotas & System Limits**. Search for **GPUs (all regions)**, tick it, press **Edit**, ask for **1**, and send it. Google emails you when it says yes: often in minutes, sometimes a day or two. You can close this and come back: it remembers where you are.', { link: 'https://console.cloud.google.com/iam-admin/quotas' }],
      ['Keep its address the same', 'Open **VPC network**, then **IP addresses**, and press **Reserve external static IP address**. Name it **dice-cloud-pc**, pick the region **us-east4** (Northern Virginia, the closest to the East Coast), and press **Reserve**. Without this, its address changes every time you switch it on.', { link: 'https://console.cloud.google.com/networking/addresses/list' }],
      ['Let the games through', 'Open **VPC network**, then **Firewall**, and press **Create firewall rule**. Name it **dice-games**. Targets: **All instances in the network**. Source IPv4 ranges: **0.0.0.0/0**. Under protocols and ports, tick **TCP** and type **47984,47989,48010**, then tick **UDP** and type **47998-48000**. Press **Create**.', { link: 'https://console.cloud.google.com/networking/firewalls/list' }],
      ['Make the computer', 'Open **Compute Engine**, then **VM instances**, and press **Create instance**. Name: **dice-cloud-pc**. Region: **us-east4**. Under the machine, pick **GPUs**, then **NVIDIA L4**, and **g2-standard-4**. Under OS and storage, press **Change** and pick **Ubuntu**, **Ubuntu 24.04 LTS (x86/64)**, size **100 GB** (games are big). Under Networking, tick **Allow HTTP traffic** and **Allow HTTPS traffic**, and set its external IPv4 address to **dice-cloud-pc**, the one you reserved. Press **Create**.', { link: 'https://console.cloud.google.com/compute/instances' }],
      ['Open its terminal', 'When it has a green tick in VM instances, press **SSH** on its row. A window opens where you can type commands to it.', { link: 'https://console.cloud.google.com/compute/instances' }],
    ], stop: 'In **Compute Engine**, **VM instances**, tick it and press **Stop**. Next time, press **Start** and it keeps the same address. While it\'s stopped, you pay only a little, for its disk and its address.' },
    aws: { name: 'Amazon Web Services', pick: 'An NVIDIA T4, about $0.53 an hour (less with Spot).', steps: [
      ['Sign in to AWS', 'Open the AWS console and sign in. At the top right, pick the region **US East (N. Virginia)**, the closest to the East Coast.', { link: 'https://console.aws.amazon.com/' }],
      ['Ask for a graphics card', 'New accounts start with none. Open **Service Quotas**, then **AWS services**, then **Amazon Elastic Compute Cloud (Amazon EC2)**. Find **Running On-Demand G and VT instances**, press **Request increase at account level**, and ask for **4** (four processors: one g4dn.xlarge). AWS emails you when it says yes. You can close this and come back: it remembers where you are.', { link: 'https://console.aws.amazon.com/servicequotas/' }],
      ['Make the computer', 'Open **EC2**, then **Instances**, and press **Launch instances**. Name: **dice-cloud-pc**. Image: **Ubuntu Server 24.04 LTS**. Instance type: **g4dn.xlarge**. Key pair: **Proceed without a key pair** is fine. Under Network settings press **Edit**, tick **Allow SSH**, **Allow HTTPS** and **Allow HTTP**, then press **Add security group rule** for each of these, from **Anywhere**: Custom TCP **47984**, **47989** and **48010**, and Custom UDP **47998-48000**. Storage: **100 GiB**. Press **Launch instance**.', { link: 'https://console.aws.amazon.com/ec2/home#Instances' }],
      ['Keep its address the same', 'Open **EC2**, then **Elastic IPs**, and press **Allocate Elastic IP address**, then **Allocate**. Then **Actions**, **Associate Elastic IP address**, pick **dice-cloud-pc**, and press **Associate**. Without this, its address changes every time you switch it on.', { link: 'https://console.aws.amazon.com/ec2/home#Addresses' }],
      ['Open its terminal', 'In **Instances**, tick **dice-cloud-pc**, press **Connect**, pick **EC2 Instance Connect**, and press **Connect**. A window opens where you can type commands to it.', { link: 'https://console.aws.amazon.com/ec2/home#Instances' }],
    ], stop: 'In **EC2**, **Instances**, tick it and pick **Instance state**, then **Stop instance**. Next time, **Start instance**, and it keeps the same address. While it\'s stopped, you pay only a little, for its disk and its address.' },
    do: { name: 'DigitalOcean', pick: 'The simplest pages. An NVIDIA RTX 4000 Ada, $0.76 an hour, but it costs even while switched off.', steps: [
      ['Sign in to DigitalOcean', 'Open DigitalOcean and sign in (or sign up: it asks for a payment card).', { link: 'https://cloud.digitalocean.com/' }],
      ['Make the computer', 'Press **Create**, then **GPU Droplets**. Pick the region nearest you that has **NVIDIA RTX 4000 Ada**, and that plan. Image: **Ubuntu 24.04**. Pick a root password and keep it somewhere safe. Press **Create GPU Droplet**. DigitalOcean lets everything in by itself, so there are no ports to open.', { link: 'https://cloud.digitalocean.com/gpus' }],
      ['Open its terminal', 'Open your Droplet, then **Access**, and press **Launch Droplet Console**. A window opens where you can type commands to it.', { link: 'https://cloud.digitalocean.com/droplets' }],
    ], stop: 'A switched-off Droplet still costs the whole price. So when you\'re done, take a **snapshot** of it if you want to keep its games, then **Destroy** it. Next time, make a new one from the snapshot and add it here again (its address will be new).' },
  };
  const COMMON = [
    ['Run DiceOS\'s setup on it', 'In its terminal, paste this line (right-click, then **Paste**, or **Ctrl + Shift + V**) and press **Enter**. It takes about 10 minutes, and says what it\'s doing as it goes.', { copy: GAMING_LINE }],
    ['If it says "NVIDIA\'s driver is in"', 'It stopped to get the graphics card\'s driver, which needs a restart. Type **sudo reboot** and press Enter. Wait a minute, open its terminal again (the same way as before), paste the same line again and press Enter. This time it goes all the way to **Done**. (If it already said Done, skip this.)', { copy: 'sudo reboot' }],
    ['Copy its address and key', 'At the end it shows an **Address** (starting with https://) and a **Key**. Leave that window open: the next step asks for them. If it says it couldn\'t get Sunshine or the driver, send those lines to whoever helps you with DiceOS.', null],
    ['Add it to Dice', 'Press **Add your Cloud PC**, then type the address, and then the key. A green dot means Dice can reach it. (The first visit can take a minute, while it gets its HTTPS certificate.)', { add: true }],
    ['Play', 'On your Cloud PC here, press **Play its games**. DiceGaming pairs with it by itself. Then pick **Steam Big Picture**, sign in to Steam, and install a game. Your controller, keyboard and mouse work as if the game were here.', { games: true }],
  ];
  const md = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  const guide = () => D.state.cpcGuide || (D.state.cpcGuide = { open: false, co: null, step: 0 });
  const stepsOf = (co) => GUIDES[co].steps.concat(COMMON, [['When you\'re done playing, switch it off', GUIDES[co].stop + ' The rent is between you and ' + GUIDES[co].name + ', by the hour while it\'s on.', null]]);
  const list = () => (Array.isArray(D.state.cloudpcs) ? D.state.cloudpcs : (D.state.cloudpcs = []));
  const GB = (n) => (n >= 1024 ** 4 ? (n / 1024 ** 4).toFixed(1) + ' TB' : n >= 1024 ** 3 ? Math.round(n / 1024 ** 3) + ' GB' : Math.round(n / 1048576) + ' MB');
  const clean = (u) => { u = String(u || '').trim().replace(/\/+$/, ''); return /^https?:\/\//.test(u) ? u : 'https://' + u; };
  async function status(pc) {
    try {
      const r = await fetch(pc.url + '/api/status', { headers: { 'X-Dice-Key': pc.key }, cache: 'no-store' });
      if (r.status === 401) return { ok: false, error: 'It didn\'t take the key. Check it against the end of the setup.' };
      if (!r.ok) return { ok: false, error: 'It answered ' + r.status + '.' };
      return await r.json();
    } catch (e) { return { ok: false, error: 'Can\'t reach it. Is it switched on (in your cloud company\'s page), and are ports 80 and 443 open?' }; }
  }
  D.cloudpc = { list, status };

  D.register({ id: 'cloudpc', mount(root, ctx) {
    const tv = ctx.mode === 'run';
    root.classList.add('cpc');
    root.innerHTML = '<div class="cpc-in" data-scroll="30"></div>';
    const inner = root.querySelector('.cpc-in');
    const info = {};
    let alive = true;

    function paintGuide() {
      const g = guide();
      let out = '<header class="cpc-head cpg-head"><div><h1>Set up a Cloud PC for games</h1><p>A computer with a graphics card in the cloud, playing your Steam games here. About half an hour, plus waiting for the company to say yes to a graphics card.</p></div>' +
        '<button class="b small" data-nav data-key="cpg:close">Back to my Cloud PCs</button></header>';
      if (!g.co || !GUIDES[g.co]) {
        out += '<section class="cpc-how"><h2>Pick a cloud company</h2><div class="cpc-rent">' + Object.keys(GUIDES).map((id, i) =>
          '<button class="cpc-co cpg-pick glass" data-nav data-key="cpg:co:' + id + '"' + (i === 0 ? ' data-first' : '') + '><b>' + esc(GUIDES[id].name) + '</b><small>' + esc(GUIDES[id].pick) + '</small></button>').join('') +
          '</div><p class="muted cpc-sub">Done this before? TensorDock is the cheapest (pick an RTX A-series card, and a host that gives it its own address); the steps from "Run DiceOS\'s setup" on are the same.</p></section>';
        return out;
      }
      const steps = stepsOf(g.co), n = Math.min(g.step, steps.length - 1), [title, text, x] = steps[n];
      out += '<div class="cpg"><ol class="cpg-list">' + steps.map((st, i) => '<li class="' + (i < n ? 'done' : i === n ? 'here' : '') + '"><button data-nav data-key="cpg:go:' + i + '">' + esc(st[0]) + '</button></li>').join('') + '</ol>' +
        '<section class="cpg-step glass"><small class="muted">' + esc(GUIDES[g.co].name) + ', step ' + (n + 1) + ' of ' + steps.length + '</small><span class="cpc-meter" aria-hidden="true"><i style="width:' + ((n + 1) / steps.length * 100).toFixed(1) + '%"></i></span>' +
        '<h2>' + esc(title) + '</h2><p>' + md(text) + '</p>';
      if (x && x.copy) out += '<div class="cpc-line"><code>' + esc(x.copy) + '</code><button class="b small" data-nav data-key="cpg:copy">' + D.glyph('copy', 2) + 'Copy</button></div>';
      out += '<div class="cpc-acts">' +
        (x && x.link ? '<button class="b go" data-nav data-key="cpg:link" data-first>' + D.glyph('link', 2) + 'Open ' + esc(GUIDES[g.co].name) + '</button>' : '') +
        (x && x.add ? '<button class="b go" data-nav data-key="cpc:add" data-first>' + D.glyph('plus', 2) + 'Add your Cloud PC</button>' : '') +
        (x && x.games && list().length ? '<button class="b go" data-nav data-key="cpg:games" data-first>' + D.glyph('pad', 2) + 'Play its games</button>' : '') + '</div>' +
        '<div class="cpg-nav">' + (n > 0 ? '<button class="b small" data-nav data-key="cpg:prev">Back a step</button>' : '<button class="b small" data-nav data-key="cpg:other">Pick another company</button>') +
        (n < steps.length - 1 ? '<button class="b small go" data-nav data-key="cpg:next">Done, next step</button>' : '<button class="b small go" data-nav data-key="cpg:close">Finish</button>') + '</div></section></div>';
      return out;
    }
    function paint() {
      if (!alive) return;
      const k = D.nav.el && root.contains(D.nav.el) && D.nav.el.dataset.key;
      if (guide().open) {
        inner.innerHTML = paintGuide();
        wire();
        const el = k && inner.querySelector('[data-key="' + k + '"]');
        if (el) D.nav.focus(el, { scroll: false }); else if (tv) D.nav.first(root);
        return;
      }
      const pcs = list();
      let out = '<header class="cpc-head"><span class="cpc-ico"></span><div><h1>Dice Cloud PC</h1><p>A computer of your own, in the cloud. Its desktop on your ' + (tv ? 'TV' : 'screen') + ', far more room for Dice Cloud, and (with a graphics card) its games.</p></div></header>';
      pcs.forEach((pc, i) => {
        const s = info[pc.url];
        const st = s && s.storage, frac = st && st.quota ? Math.min(1, st.used / st.quota) : 0;
        const kept = D.drive && D.drive.ownServer && D.drive.ownServer() && D.drive.server() === pc.url;
        out += '<section class="cpc-pc glass"><div class="cpc-top"><span class="cpc-dot ' + (!s ? 'wait' : s.ok === false ? 'off' : 'on') + '"></span><div><h2>' + esc(pc.name || (s && s.name) || new URL(pc.url).hostname) + '</h2><small>' + esc(pc.url.replace(/^https?:\/\//, '')) + '</small></div>' +
          '<button class="b small" data-nav data-key="cpc:more:' + i + '">' + D.glyph('dots', 2) + 'More</button></div>';
        if (!s) out += '<p class="muted">Asking it how it is…</p>';
        else if (s.ok === false) out += '<p class="cpc-err">' + esc(s.error) + '</p><div class="cpc-acts"><button class="b small" data-nav data-key="cpc:retry:' + i + '">Try again</button></div>';
        else {
          out += '<div class="cpc-facts"><span><b>' + GB(Math.max(0, st.quota - st.used)) + '</b> free for Dice Cloud</span>' + (s.cpus ? '<span><b>' + s.cpus + '</b> processors</span>' : '') + (s.gpu ? '<span><b>' + esc(s.gpu) + '</b> for games</span>' : '') + '<span>Up for <b>' + D.mins(Math.round(s.uptime / 60)) + '</b></span></div>' +
            '<span class="cpc-meter" aria-hidden="true"><i style="width:' + (frac * 100).toFixed(1) + '%"></i></span>' +
            '<div class="cpc-acts" data-row>' +
            (s.desktop ? '<button class="b go" data-nav data-key="cpc:desk:' + i + '"' + (i === 0 ? ' data-first' : '') + '>' + D.glyph('desktop', 2) + 'Open its desktop</button>' : '') +
            (kept ? '<button class="b" data-nav data-key="cpc:files:' + i + '">' + D.glyph('cloud', 2) + 'Dice Cloud is kept here</button>' : '<button class="b' + (s.desktop ? '' : ' go') + '" data-nav data-key="cpc:store:' + i + '">' + D.glyph('cloud', 2) + 'Keep Dice Cloud here</button>') +
            (s.gaming && !tv ? '<button class="b" data-nav data-key="cpc:games:' + i + '">' + D.glyph('pad', 2) + 'Play its games</button>' : '') + '</div>' +
            (s.desktop && s.login ? '<p class="muted cpc-login">Its desktop asks for a name and password: <b>' + esc(s.login.user) + '</b> and <b class="cpc-pw" data-pw="' + esc(s.login.password) + '">••••••••</b> <button class="b small" data-nav data-key="cpc:pw:' + i + '">Show</button></p>' : '') +
            (!s.desktop ? '<p class="muted">No desktop on it yet: run the setup again on it with <code>--desktop</code> at the end.</p>' : '');
        }
        out += '</section>';
      });
      out += '<section class="cpc-add"><button class="b' + (pcs.length ? '' : ' go') + '" data-nav data-key="cpg:open"' + (pcs.length ? '' : ' data-first') + '>' + D.glyph('pad', 2) + 'Set one up for games, step by step</button>' +
        '<button class="b" data-nav data-key="cpc:add">' + D.glyph('plus', 2) + 'Add your Cloud PC</button></section>';
      out += '<section class="cpc-how"><h2>' + (pcs.length ? 'Another one' : 'Getting one') + '</h2><ol class="dg-steps">' +
        '<li><b>Rent a computer in the cloud</b> from any cloud company, with <b>Ubuntu 24.04</b>. A small one (2 processors, 4 GB of memory) is plenty for a desktop and files. For games, one with an NVIDIA graphics card, by the hour (where, below), in the region nearest you.</li>' +
        '<li><b>Let in ports 80 and 443</b> in its firewall settings. For games, also TCP 47984, 47989 and 48010, and UDP 47998 to 48000.</li>' +
        '<li><b>Run this one line on it</b> (in its own terminal, or over SSH):<div class="cpc-line"><code>' + esc(LINE) + '</code><button class="b small" data-nav data-key="cpc:copy">' + D.glyph('copy', 2) + 'Copy</button></div>For games, put <code>--gaming</code> on the end. If it says it got NVIDIA\'s driver, restart that computer and run the line again: then it sets up the graphics card, Steam and Sunshine.</li>' +
        '<li><b>Add it here</b> with the address and key the setup shows at the end. For games, then pick <b>Play its games</b>: DiceGaming pairs with it by itself.</li></ol>' +
        '<p class="muted">The rent is between you and the cloud company. Switch it off in their page when you\'re not using it, and it costs less.</p></section>' +
        '<section class="cpc-how"><h2>Where to rent one for games</h2><p class="muted cpc-sub">A graphics card that can stream: NVIDIA\'s T4, L4, A10G, or an RTX card. Not the A100, H100 or H200, which have no video encoder. Prices are by the hour while it\'s on, as of December 2026.</p><div class="cpc-rent">' +
        RENT.map((r, i) => '<div class="cpc-co glass"><b>' + esc(r.name) + '</b><span>' + esc(r.what) + '</span><span class="cpc-price">' + esc(r.price) + '</span><small>Near you: ' + esc(r.where) + '. ' + esc(r.note) + '</small>' +
          '<button class="b small" data-nav data-key="cpc:rent:' + i + '">' + D.glyph('link', 2) + 'Their page</button></div>').join('') + '</div></section>';
      inner.innerHTML = out;
      const ico = inner.querySelector('.cpc-ico'); if (ico) ico.appendChild(D.G.appIconEl('cloudpc', 56));
      wire();
      const el = k && inner.querySelector('[data-key="' + k + '"]');
      if (el) D.nav.focus(el, { scroll: false }); else if (tv) D.nav.first(root);
    }
    function wire() {
      const on = (sel, f) => inner.querySelectorAll(sel).forEach((b) => { b.onclick = () => f(+b.dataset.key.split(':')[2], b); });
      on('[data-key="cpc:add"]', add);
      on('[data-key="cpc:copy"]', (n, b) => D.copy(LINE, b));
      const go = (f) => () => { f(guide()); D.save(); paint(); inner.scrollTop = 0; };
      on('[data-key="cpg:open"]', go((g) => { g.open = true; }));
      on('[data-key="cpg:close"]', go((g) => { g.open = false; }));
      on('[data-key="cpg:other"]', go((g) => { g.co = null; g.step = 0; }));
      inner.querySelectorAll('[data-key^="cpg:co:"]').forEach((b) => { b.onclick = go((g) => { g.co = b.dataset.key.slice(7); g.step = 0; }); });
      on('[data-key^="cpg:go:"]', (i) => go((g) => { g.step = i; })());
      on('[data-key="cpg:next"]', go((g) => { g.step++; }));
      on('[data-key="cpg:prev"]', go((g) => { g.step = Math.max(0, g.step - 1); }));
      on('[data-key="cpg:link"]', () => { const g = guide(), st = stepsOf(g.co)[g.step], url = st && st[2] && st[2].link; if (url) { if (D.browse) D.browse(url); else window.open(url, '_blank', 'noopener'); } });
      on('[data-key="cpg:copy"]', (n, b) => { const g = guide(), st = stepsOf(g.co)[g.step]; if (st && st[2] && st[2].copy) D.copy(st[2].copy, b); });
      on('[data-key="cpg:games"]', () => { const pc = list()[list().length - 1]; if (pc) D.launch('gaming', { arg: 'addhost:' + new URL(pc.url).hostname }); });
      on('[data-key^="cpc:rent:"]', (i) => { const r = RENT[i]; if (D.browse) D.browse(r.url); else window.open(r.url, '_blank', 'noopener'); });
      on('[data-key^="cpc:retry:"]', (i) => { delete info[list()[i].url]; paint(); look(list()[i]); });
      on('[data-key^="cpc:desk:"]', (i) => desk(list()[i]));
      on('[data-key^="cpc:store:"]', (i) => keepHere(list()[i]));
      on('[data-key^="cpc:files:"]', () => D.launch('cloud'));
      on('[data-key^="cpc:games:"]', (i) => D.launch('gaming', { arg: 'addhost:' + new URL(list()[i].url).hostname }));
      on('[data-key^="cpc:pw:"]', (i, b) => { const pw = b.parentElement.querySelector('.cpc-pw'); const shown = b.textContent === 'Hide'; pw.textContent = shown ? '••••••••' : pw.dataset.pw; b.textContent = shown ? 'Show' : 'Hide'; });
      on('[data-key^="cpc:more:"]', more);
    }
    async function look(pc) { info[pc.url] = await status(pc); paint(); }
    function desk(pc) {
      const url = pc.url + '/desktop/vnc.html?path=desktop/websockify&autoconnect=1&resize=remote&reconnect=1';
      if (D.sys) return D.sys.open(url, { app: true, full: tv, name: (pc.name || 'Cloud PC') + ' desktop' });
      window.open(url, '_blank', 'noopener');
    }
    async function keepHere(pc) {
      if (!D.drive || !D.cloud || !D.cloud.on()) return D.ask({ title: 'Turn on Dice Cloud first', text: 'Then your files can be kept on your Cloud PC.', buttons: [{ label: 'Open Dice Cloud', value: true, go: true }, { label: 'Cancel', value: false }] }).then((y) => y && D.launch('cloud'));
      const y = await D.ask({ title: 'Keep Dice Cloud on ' + (pc.name || 'your Cloud PC') + '?', text: 'Your files move there (still locked, so it can\'t open them), and all your computers use it. Links to share files come from the Dice website, so they stop working while your files are on your own server.', buttons: [{ label: 'Move my files', value: true, go: true }, { label: 'Cancel', value: false }] });
      if (!y) return;
      D.toast({ icon: 'cloud', c: '#3a9be8', title: 'Moving your files', text: 'You can keep going; it carries on.' });
      try { await D.drive.setServer(pc.url, pc.key); D.toast({ icon: 'cloud', c: '#4fc16b', title: 'Dice Cloud is on your Cloud PC', text: 'Your other computers follow.' }); } catch (e) { D.toast({ icon: 'cloud', c: '#e5534b', title: 'Couldn\'t move them', text: e.message }); }
      paint();
    }
    async function add() {
      const a = await D.ask({ title: 'Add your Cloud PC', text: 'The address the setup showed at the end (it starts with https://).', input: { label: 'Address', placeholder: 'https://203-0-113-7.sslip.io' }, buttons: [{ label: 'Next', value: true, go: true }, { label: 'Cancel', value: false }] });
      if (!a || !a.value || !a.value.trim()) return;
      const k = await D.ask({ title: 'Its key', text: 'The key the setup showed, just under the address.', input: { label: 'Key', placeholder: 'Key' }, buttons: [{ label: 'Add it', value: true, go: true }, { label: 'Cancel', value: false }] });
      if (!k || !k.value || !k.value.trim()) return;
      const pc = { url: clean(a.value), key: k.value.trim(), at: Date.now() };
      const s = await status(pc);
      if (s.ok === false) return D.toast({ icon: 'cloud', c: '#e5534b', title: 'Couldn\'t add it', text: s.error });
      pc.name = s.name || '';
      D.state.cloudpcs = list().filter((x) => x.url !== pc.url).concat(pc); D.save();
      info[pc.url] = s;
      D.toast({ icon: 'cloud', c: '#4fc16b', title: 'Added ' + (pc.name || 'your Cloud PC'), text: GB(Math.max(0, s.storage.quota - s.storage.used)) + ' of room.' });
      if (guide().open && guide().co) { const steps = stepsOf(guide().co); const play = steps.findIndex((st) => st[2] && st[2].games); if (play >= 0) guide().step = play; D.save(); }
      paint();
    }
    async function more(i) {
      const pc = list()[i];
      const v = await D.ask({ title: pc.name || pc.url, text: pc.url, buttons: [{ label: 'Rename', value: 'name', go: true }, { label: 'Take it off this list', value: 'rm', danger: true }, { label: 'Cancel', value: null }] });
      if (v === 'name') { const r = await D.ask({ title: 'Its name', input: { label: 'Name', value: pc.name || '' }, buttons: [{ label: 'Save', value: true, go: true }, { label: 'Cancel', value: false }] }); if (r && r.value && r.value.trim()) { pc.name = r.value.trim().slice(0, 40); D.save(); paint(); } }
      if (v === 'rm') {
        if (D.drive && D.drive.server && D.drive.server() === pc.url) return D.toast({ icon: 'cloud', c: '#e5534b', title: 'Dice Cloud is kept on it', text: 'Move your files back first: Dice Cloud, Where your files are kept.' });
        D.state.cloudpcs = list().filter((x) => x !== pc); D.save(); paint();
      }
    }
    if (String(ctx.arg || '') === 'guide') guide().open = true;
    paint();
    list().forEach(look);
    const t = setInterval(() => { if (root.isConnected) list().forEach(look); }, 60000);
    ctx.legend([['a', 'Select'], ['b', 'Back']]);
    return { unmount() { alive = false; clearInterval(t); } };
  } });
})();
