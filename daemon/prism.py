#!/usr/bin/env python3
"""
Prism: DiceOS's system helper (called diced before 2.9.3). Runs on the Pi or PC as a system service and
serves the DiceOS desktop (DiceWeb, in "system" mode) to the screen's browser,
plus a small API that does the real things: Wi-Fi, Bluetooth, sound,
brightness, files, screenshots, a real Terminal, opening the web browser,
power, updates, and the TV's own remote through the HDMI cable (HDMI-CEC).

Only the computer itself can reach it (it listens on 127.0.0.1). Every API call
needs a secret that changes each time Prism starts; only the desktop page
Prism serves is told it. Calls from websites are refused (they can't add the
secret's header, and the Host and Origin must be this machine).

Standard library only.  python3 prism.py --help
"""

import argparse
import base64
import glob
import queue
import hashlib
import json
import mimetypes
import os
import re
import secrets
import shutil
import signal
import socket
import stat
import struct
import subprocess
import sys
import threading
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Dice Workstation runs on Windows too, where there's no pwd, no getuid and no pty: dicewin.py stands in
# for them (as you, the one person it runs as). Everything else is the same Prism.
WINDOWS = os.name == 'nt'
if WINDOWS:
    import dicewin
    pwd = dicewin.pwd
    if not hasattr(os, 'getuid'):
        os.getuid = lambda: dicewin.UID  # (never 0: on Windows Prism is never an administrator's)
else:
    import pwd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
# Dice Workstation: this same desktop as an app on a computer that isn't running DiceOS (a Mac at school,
# say), started by the `dice` command (workstation/). It runs as you, never as root, keeps to your own
# home folder, and leaves the computer's own settings (Wi-Fi, power, apps, updates of the system) to the
# computer: links open in its own browser, and nothing goes round what its administrator has set.
WORKSTATION = os.environ.get('DICE_WORKSTATION') == '1'
# Dice Workstation's own key (in ~/.dice-workstation/key, only its owner can read it): the desktop page,
# with its token, only opens for someone who has it. On a Mac that several people use at once, the others
# can reach 127.0.0.1 too, and they shouldn't get into your Dice (or your files).
WS_KEY = ''
# what a Workstation never does: these change the computer itself (its Wi-Fi, name, DNS, drivers, installed
# programs, password, screen), which is its own business, and its rules'
WS_HANDS_OFF = {'/api/wifi', '/api/bluetooth', '/api/brightness', '/api/shield', '/api/gpu', '/api/windows', '/api/apps', '/api/cec',
                '/api/device', '/api/kvm', '/api/tuner', '/api/voice', '/api/games', '/api/brain', '/api/remote', '/api/password', '/api/ha'}
WS_TICKETS = {}  # one-time tickets for the launcher's link (a key in an address would show in the list of programs)


def _version():
    """DiceOS's version, from the VERSION file next to the daemon folder."""
    try:
        with open(os.path.join(ROOT, 'VERSION')) as f:
            return f.read().strip() or '0'
    except OSError:
        return '0'


VERSION = _version()
DEFAULTS = {
    'web': os.path.join(ROOT, 'diceweb'),
    'settings': '/etc/dice/settings.json',
    'port': 7070,
}
TOKEN = secrets.token_urlsafe(24)
MAX_UPLOAD = 200 * 1024 * 1024


# ---------------------------------------------------------------------------
# little helpers

def run(cmd, user=None, timeout=15, env=None, input_text=None):
    """Run a command; return (code, output). Never raises for a missing program."""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env, input=input_text,
                           preexec_fn=demote(user) if user and not WINDOWS else None)
        return p.returncode, (p.stdout + p.stderr).strip()
    except FileNotFoundError:
        return 127, cmd[0] + ' is not installed'
    except subprocess.TimeoutExpired:
        return 124, cmd[0] + ' took too long'
    except Exception as e:  # noqa: BLE001 - report anything else as a failure
        return 1, str(e)


def has(prog):
    return shutil.which(prog) is not None


def demote(user):
    """For running things as the person using the Pi rather than as root."""
    def go():
        if os.getuid() != 0 or not user:
            return
        pw = pwd.getpwnam(user)
        os.initgroups(user, pw.pw_gid)
        os.setgid(pw.pw_gid)
        os.setuid(pw.pw_uid)
    return go


def desktop_user():
    """Whoever owns the desktop: the person signed in on the screen, else UID 1000."""
    forced = os.environ.get('DICE_USER')
    if forced:
        return forced
    if os.getuid() != 0:
        return pwd.getpwuid(os.getuid()).pw_name
    try:
        return pwd.getpwuid(1000).pw_name
    except KeyError:
        return 'root'


def user_env(user):
    pw = pwd.getpwnam(user)
    run_dir = '/run/user/%d' % pw.pw_uid
    # (Raspberry Pi OS's first user starts with no login shell: the Terminal still needs one)
    shell = pw.pw_shell if pw.pw_shell and not pw.pw_shell.endswith(('/nologin', '/false')) else '/bin/bash'
    env = {'HOME': pw.pw_dir, 'USER': user, 'LOGNAME': user, 'SHELL': shell,
           'PATH': '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'LANG': os.environ.get('LANG', 'C.UTF-8'),
           'TERM': 'xterm-256color', 'COLORTERM': 'truecolor'}
    env['BROWSER'] = os.path.join(ROOT, 'bin', 'dice-open')  # links from any app open in Lens
    if os.path.isdir(run_dir):
        env['XDG_RUNTIME_DIR'] = run_dir
        env['DBUS_SESSION_BUS_ADDRESS'] = 'unix:path=%s/bus' % run_dir
        for name in sorted(os.listdir(run_dir)):
            if name.startswith('wayland-') and not name.endswith('.lock'):
                env['WAYLAND_DISPLAY'] = name
                break
        # where the desktop's screen is, as dice-session wrote it from inside the compositor: Wayland, and X11
        # (Xwayland) for the apps that only speak X11 (lots of Flathub's games, Steam, older apps)
        for line in read(os.path.join(run_dir, 'dice-display')).splitlines():
            k, _, v = line.partition('=')
            if k in ('WAYLAND_DISPLAY', 'DISPLAY') and re.fullmatch(r'[A-Za-z0-9:._-]{1,40}', v):
                env[k] = v
        if 'DISPLAY' not in env and os.path.exists('/tmp/.X11-unix/X0'):
            env['DISPLAY'] = ':0'
        env['XDG_SESSION_TYPE'] = 'wayland'
    return env


def person(user):
    """(uid, gid) of the person at the desktop, for files Prism (root) makes for them; None for root."""
    if not user or user == 'root':
        return None
    try:
        pw = pwd.getpwnam(user)
        return (pw.pw_uid, pw.pw_gid)
    except KeyError:
        return None


def compositor(user=None):
    """'labwc' (apps in windows) or 'cage' (one thing at a time, full screen), as dice-session wrote it."""
    try:
        uid = pwd.getpwnam(user or desktop_user()).pw_uid
    except KeyError:
        return 'cage'
    for line in read('/run/user/%d/dice-display' % uid).splitlines():
        k, _, v = line.partition('=')
        if k == 'COMPOSITOR' and v in ('labwc', 'cage'):
            return v
    return 'cage'


def read(path, default=''):
    try:
        with open(path) as f:
            return f.read()
    except OSError:
        return default


# Updates: Check now runs bin/dice-update as dice-update-now; the weekly check is dice-update.service.
# Both write the same log, which Settings shows.
UPDATE_UNITS = ('dice-update-now.service', 'dice-update.service')


def ws_root():
    return os.environ.get('DICE_WS_ROOT') or os.path.expanduser('~/.dice-workstation')


def ws_forget():
    """Dice Workstation's own things on this computer, as if it was never used: its settings, logs and
    update log (not the app, its Python, its key, or anything of yours)."""
    root = ws_root()
    for name in ('settings.json', 'update.log', 'port'):
        try:
            os.remove(os.path.join(root, name))
        except OSError:
            pass
    shutil.rmtree(os.path.join(root, 'logs'), ignore_errors=True)


# -- the Gateway: what of yours can be reached from here ---------------------------------------
# DiceLink (the suite's app for using your Dice PC from a laptop) keeps your Dice PCs in
# ~/.dicelink/config.json. The Gateway shows their names (never their codes), and asks dicelink
# to turn one on or connect to it: its own window opens, as when you type it in Terminal.

def dicelink_bin():
    for p in (shutil.which('dicelink'), os.path.expanduser('~/.local/bin/dicelink'), os.path.expanduser('~/bin/dicelink'),
              '/opt/homebrew/bin/dicelink', '/usr/local/bin/dicelink', os.path.expanduser('~/.dicelink/bin/dicelink.cmd')):
        if p and os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None


def dicelink_pcs():
    home = os.environ.get('DICELINK_HOME') or os.path.expanduser('~/.dicelink')
    try:
        with open(os.path.join(home, 'config.json')) as f:
            c = json.load(f)
    except (OSError, ValueError):
        return []
    pcs = c.get('pcs') if isinstance(c, dict) else None
    return [p['name'][:60] for p in (pcs if isinstance(pcs, list) else []) if isinstance(p, dict) and isinstance(p.get('name'), str)][:20]


def gateway_status():
    return {'ok': True, 'dicelink': bool(dicelink_bin()), 'pcs': dicelink_pcs() if WORKSTATION or os.getuid() != 0 else []}


def gateway_act(act, name):
    """dicelink wake/connect <one of your PCs>, in the background (its window opens by itself)."""
    if not WORKSTATION and os.getuid() == 0:
        return {'ok': False, 'error': 'That\'s for a laptop: on a Dice PC, DiceLink is the other end.'}
    b = dicelink_bin()
    if not b:
        return {'ok': False, 'error': 'DiceLink isn\'t on this computer. Get it with pca (dicelink), then pair your Dice PC.'}
    if act not in ('wake', 'connect'):
        return {'ok': False, 'error': 'Unknown action.'}
    if name not in dicelink_pcs():
        return {'ok': False, 'error': 'DiceLink doesn\'t know a PC called that.'}
    log = os.path.join(ws_root(), 'logs', 'dicelink.log') if WORKSTATION else os.devnull
    try:
        if WORKSTATION:
            os.makedirs(os.path.dirname(log), exist_ok=True)
        with open(log, 'a') as f:
            subprocess.Popen([b, act, name], stdin=subprocess.DEVNULL, stdout=f, stderr=subprocess.STDOUT, start_new_session=True)
    except OSError as e:
        return {'ok': False, 'error': 'DiceLink didn\'t start: %s' % e}
    return {'ok': True}


def update_log():
    if WORKSTATION:
        return os.path.join(ws_root(), 'update.log')
    return '/var/log/dice-update.log' if os.getuid() == 0 else os.path.expanduser('~/.dice-update.log')


def load_settings(path):
    try:
        with open(path) as f:
            data = json.load(f)
            return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_settings(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, path)


# -- Dice Home's Home Assistant token: its own file, readable only by this helper --
def ha_token_path(settings_path):
    return os.path.join(os.path.dirname(settings_path), 'ha-token')


def save_ha_token(settings_path, token):
    path = ha_token_path(settings_path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path + '.tmp', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        f.write(token.strip())
    os.replace(path + '.tmp', path)


def public_settings(settings_path):
    """The settings the desktop may see: never the token, just whether there is one."""
    s = load_settings(settings_path)
    s.pop('ha_token', None)
    s['ha_token_set'] = bool(read(ha_token_path(settings_path)).strip())
    return s


HA_PATH = re.compile(r'/api/(states|services/[a-z_]+/[a-z_]+)')


def ha_call(settings_path, b):
    """Dice Home's buttons: asks Home Assistant (on your network) for the desktop, so
    Home Assistant doesn't need to let other web pages in, and the token stays here."""
    base = str(load_settings(settings_path).get('homeassistant') or '').rstrip('/')
    token = read(ha_token_path(settings_path)).strip()
    if not re.fullmatch(r'https?://[^\s/]+(/\S*)?', base) or not token:
        return {'ok': False, 'error': 'Add your Home Assistant address and token in Dice Home first.'}
    path = str(b.get('path') or '')
    if not HA_PATH.fullmatch(path):
        return {'ok': False, 'error': 'Not something Dice Home asks for.'}
    post = path.startswith('/api/services/')
    body = b.get('body') if isinstance(b.get('body'), dict) else {}
    req = urllib.request.Request(base + path, data=json.dumps(body).encode() if post else None, method='POST' if post else 'GET',
                                 headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            return {'ok': True, 'data': json.loads(r.read(4_000_000) or b'null')}
    except urllib.error.HTTPError as e:
        return {'ok': False, 'error': 'Home Assistant said no (%d). Check the token in Dice Home.' % e.code if e.code in (401, 403) else 'Home Assistant answered %d.' % e.code}
    except (urllib.error.URLError, OSError, ValueError):
        return {'ok': False, 'error': 'Couldn\'t reach Home Assistant at %s.' % base}


# ---------------------------------------------------------------------------
# the system: what the desktop can see and change


def model():
    """What the computer is: the Pi's own name for itself, or a PC's maker and model."""
    if WINDOWS:
        return 'Windows PC'
    if sys.platform == 'darwin':
        code, out = run(['sysctl', '-n', 'hw.model'], timeout=4)
        return 'Mac' + (' (%s)' % out.strip() if code == 0 and out.strip() else '')
    pi = read('/proc/device-tree/model').strip('\x00 \n')
    if pi:
        return pi
    vendor = read('/sys/class/dmi/id/sys_vendor').strip()
    name = read('/sys/class/dmi/id/product_name').strip()
    junk = ('to be filled', 'default string', 'system product name', 'system manufacturer', 'o.e.m.')
    parts = [p for p in (vendor, name) if p and not any(j in p.lower() for j in junk)]
    if parts and len(parts) == 2 and parts[1].lower().startswith(parts[0].lower()):
        parts = parts[1:]
    return ' '.join(parts) or 'PC'

# ---------------------------------------------------------------------------
# Real apps: Linux apps from Flathub, installed with Flatpak for everyone on this computer,
# and opened on top of Dice. Home on a remote (or Super + Esc on a keyboard) closes the
# one on top, and Dice is back. Games from your own gaming PC come the same way, through
# Moonlight (DiceGaming).
APP_ID = re.compile(r'^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+){2,}$')
HOST = re.compile(r'^[A-Za-z0-9._:\-\[\]%]{1,100}$')
MOONLIGHT = 'com.moonlight_stream.Moonlight'
XML_LANG = '{http://www.w3.org/XML/1998/namespace}lang'


def parse_appstream(path):
    """The apps Flathub has for this kind of computer, from Flatpak's own copy of its list
    (appstream.xml or .xml.gz): id, name, one line about it, its categories."""
    import gzip
    import xml.etree.ElementTree as ET
    out = []
    with (gzip.open if path.endswith('.gz') else open)(path, 'rb') as f:
        for _, el in ET.iterparse(f, events=('end',)):
            if el.tag != 'component':
                continue
            if el.get('type') in ('desktop-application', 'desktop', 'console-application'):
                cid = (el.findtext('id') or '').strip()
                if cid.endswith('.desktop'):
                    cid = cid[:-8]
                plain = lambda tag: next(((e.text or '').strip() for e in el.findall(tag) if not e.get(XML_LANG)), '')
                name, summary = plain('name'), plain('summary')
                if APP_ID.match(cid) and name and el.get('type') != 'console-application':
                    out.append({'id': cid, 'name': name[:60], 'summary': summary[:160],
                                'cats': [c.text for c in el.findall('categories/category') if c.text][:6],
                                'icon': any(i.get('type') == 'cached' for i in el.findall('icon'))})
            el.clear()
    return out


# An antenna tuner on your network (HDHomeRun): free local channels (ABC, CBS, NBC, FOX, PBS…)
# from an antenna, played full screen with mpv (or VLC from the Store). Only local addresses.
def local_host(host):
    host = (host or '').strip().lower()
    if not re.fullmatch(r'[a-z0-9.\-]{1,80}', host):
        return False
    if host.endswith('.local') or host.endswith('.lan') or '.' not in host:
        return True
    return bool(re.fullmatch(r'(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+', host))


def tuner_lineup(host):
    if not local_host(host):
        return {'ok': False, 'error': 'That isn\'t a tuner on your home network.'}
    try:
        with urllib.request.urlopen('http://%s/lineup.json' % host, timeout=8) as r:
            lineup = json.loads(r.read(2 * 1024 * 1024))
        chans = [{'num': str(c.get('GuideNumber', '')), 'name': str(c.get('GuideName', '')), 'url': str(c.get('URL', '')), 'hd': bool(c.get('HD'))}
                 for c in lineup if isinstance(c, dict) and c.get('URL')]
        return {'ok': True, 'channels': chans}
    except (OSError, ValueError, urllib.error.URLError) as e:
        return {'ok': False, 'error': 'The tuner didn\'t answer (%s).' % (getattr(e, 'reason', None) or e)}


# Deuce looks up a few things (which channel a game is on) from sites browsers can't always
# reach directly; only these, and only to read.
LOOKUP_HOSTS = ('site.api.espn.com', 'api.dictionaryapi.dev')


def lookup(url):
    try:
        u = urllib.parse.urlsplit(url or '')
    except ValueError:
        return {'ok': False, 'error': 'That isn\'t an address.'}
    if u.scheme != 'https' or u.hostname not in LOOKUP_HOSTS:
        return {'ok': False, 'error': 'Deuce only looks things up from a few places.'}
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'DiceOS/' + VERSION, 'Accept': 'application/json'})
        with urllib.request.urlopen(req, timeout=12) as r:
            body = r.read(3 * 1024 * 1024)
        return {'ok': True, 'data': json.loads(body)}
    except (OSError, ValueError, urllib.error.URLError) as e:
        return {'ok': False, 'error': 'Couldn\'t look it up (%s).' % (getattr(e, 'reason', None) or e)}


def fetch_calendar(url, limit=8 * 1024 * 1024):
    """A calendar Axiom subscribes to (a webcal:// or https:// link to an .ics file). Most calendar
    sites don't let web pages fetch them, so DiceWeb asks Dice. It only hands back calendars."""
    url = str(url or '').strip()
    if re.match(r'^webcals?://', url, re.I):
        url = 'https://' + re.sub(r'^webcals?://', '', url, flags=re.I)
    try:
        u = urllib.parse.urlsplit(url)
    except ValueError:
        return {'ok': False, 'error': 'That isn\'t a web address.'}
    if u.scheme not in ('http', 'https') or not u.hostname:
        return {'ok': False, 'error': 'That isn\'t a web address.'}
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'DiceOS/' + VERSION + ' (Axiom calendar)', 'Accept': 'text/calendar, text/plain;q=0.8, */*;q=0.5'})
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read(limit + 1)
    except (OSError, ValueError, urllib.error.URLError) as e:
        return {'ok': False, 'error': 'Couldn\'t get it (%s).' % (getattr(e, 'reason', None) or e)}
    if len(body) > limit:
        return {'ok': False, 'error': 'That calendar is too big (over 8 MB).'}
    text = body.decode('utf-8', 'replace').lstrip('\ufeff')
    if 'BEGIN:VCALENDAR' not in text[:4000].upper():
        return {'ok': False, 'error': 'That address isn\'t a calendar. Look for a link ending in .ics, or one that starts with webcal://.'}
    return {'ok': True, 'text': text}


# ---------------------------------------------------------------------------
# Shield, for the whole computer: ad and tracker addresses go nowhere, for every app
# (the browser part is the extension in shield/). It keeps one part of /etc/hosts
# between two marker lines and never touches the rest.

SHIELD_LIST_URL = 'https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts'
SHIELD_NAME = re.compile(r'^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)+$')
# never blocked, whatever a list says: what DiceOS itself needs to update and install
SHIELD_NEVER = re.compile(r'(^|\.)(pythonanywhere\.com|github\.com|githubusercontent\.com|flathub\.org|debian\.org|raspberrypi\.(com|org)|ubuntu\.com|localhost|local|localdomain)$')


class Shield:
    START = '# >>> DiceOS Shield: ad and tracker addresses (Settings, Shield). DiceOS rewrites this part. >>>'
    END = '# <<< DiceOS Shield <<<'

    def __init__(self, settings_path, hosts='/etc/hosts', store='/var/lib/dice/shield', builtin=None):
        self.settings_path = settings_path
        self.hosts = hosts
        self.store = store
        self.builtin_path = builtin or os.path.join(ROOT, 'shield', 'domains.txt')
        self.lock = threading.Lock()
        self.busy = False
        self.error = ''

    def cfg(self):
        c = load_settings(self.settings_path).get('shield')
        c = dict(c) if isinstance(c, dict) else {}
        c['system'] = c.get('system', True) is not False
        c['allow'] = [a for a in c.get('allow', []) if isinstance(a, str) and SHIELD_NAME.match(a)][:2000]
        return c

    @staticmethod
    def names_in(text):
        """The addresses in a hosts-style list ("0.0.0.0 ads.example.com") or a plain one."""
        out = set()
        for line in text.splitlines():
            line = line.split('#', 1)[0].strip().lower()
            if not line:
                continue
            parts = line.split()
            if len(parts) >= 2 and parts[0] in ('0.0.0.0', '127.0.0.1', '::', '::1'):
                names = parts[1:]
            elif len(parts) == 1:
                names = parts
            else:
                continue
            for n in names:
                n = n.rstrip('.')
                if SHIELD_NAME.match(n) and not SHIELD_NEVER.search(n) and not re.fullmatch(r'[\d.]+', n) and len(n) < 250:
                    out.add(n)
        return out

    def builtin(self):
        return self.names_in(read(self.builtin_path))

    def big(self):
        return self.names_in(read(os.path.join(self.store, 'hosts.txt')))

    def wanted(self, c=None):
        c = c or self.cfg()
        if not c['system']:
            return []
        allow = set(c['allow'])
        names = (self.builtin() | self.big())
        return sorted(n for n in names if n not in allow and not any(n.endswith('.' + a) for a in allow))

    def ours(self):
        """How many addresses are in our part of the hosts file now."""
        inside, n = False, 0
        for line in read(self.hosts).splitlines():
            if line.strip() == self.START:
                inside = True
            elif line.strip() == self.END:
                inside = False
            elif inside and line.startswith('0.0.0.0 '):
                n += 1
        return n

    def write(self, names):
        with self.lock:
            text = read(self.hosts)
            keep, inside = [], False
            for line in text.splitlines():
                if line.strip() == self.START:
                    inside = True
                    continue
                if line.strip() == self.END:
                    inside = False
                    continue
                if not inside:
                    keep.append(line)
            while keep and not keep[-1].strip():
                keep.pop()
            out = '\n'.join(keep) + '\n'
            if names:
                out += '\n' + self.START + '\n' + ''.join('0.0.0.0 %s\n' % n for n in names) + self.END + '\n'
            if out == text:
                return False
            tmp = self.hosts + '.dice-new'
            with open(tmp, 'w') as f:
                f.write(out)
            try:
                os.chmod(tmp, 0o644)
            except OSError:
                pass
            try:
                os.replace(tmp, self.hosts)
            except OSError:  # /etc/hosts can be a mount of its own: write it in place
                with open(self.hosts, 'w') as f:
                    f.write(out)
                os.remove(tmp)
            return True

    def apply(self):
        try:
            self.write(self.wanted())
            self.error = ''
        except OSError as e:
            self.error = 'Couldn\'t change the hosts file (%s).' % e
        return self.state()

    def state(self):
        c = self.cfg()
        p = os.path.join(self.store, 'hosts.txt')
        try:
            updated = int(os.path.getmtime(p))
        except OSError:
            updated = 0
        return {'ok': not self.error, 'error': self.error or None, 'system': c['system'], 'blocking': self.ours(), 'builtin': len(self.builtin()),
                'big': len(self.big()), 'updated': updated, 'allow': c['allow'], 'busy': self.busy}

    def update(self, url=SHIELD_LIST_URL):
        """Fetch the big list again (StevenBlack's, about 100,000 addresses), then use it."""
        self.busy = True
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'DiceOS/' + VERSION})
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read(30 * 1024 * 1024).decode('utf-8', 'replace')
            names = self.names_in(body)
            if len(names) < 1000:
                raise ValueError('the list looked too short')
            os.makedirs(self.store, exist_ok=True)
            tmp = os.path.join(self.store, 'hosts.txt.new')
            with open(tmp, 'w') as f:
                f.write(''.join('0.0.0.0 %s\n' % n for n in sorted(names)))
            os.replace(tmp, os.path.join(self.store, 'hosts.txt'))
            self.error = ''
            return self.apply()
        except (OSError, ValueError, urllib.error.URLError) as e:
            self.error = 'Couldn\'t get the list just now (%s). Shield keeps using the one it has.' % (getattr(e, 'reason', None) or e)
            return self.state()
        finally:
            self.busy = False

    def change(self, b):
        s = load_settings(self.settings_path)
        c = self.cfg()
        if isinstance(b.get('system'), bool):
            c['system'] = b['system']
        site = str(b.get('site') or '').strip().lower()
        if b.get('action') in ('allow', 'unallow'):
            if not SHIELD_NAME.match(site):
                return dict(self.state(), ok=False, error='That isn\'t an address, like ads.example.com.')
            c['allow'] = [a for a in c['allow'] if a != site] + ([site] if b['action'] == 'allow' else [])
        s['shield'] = {'system': c['system'], 'allow': c['allow']}
        save_settings(self.settings_path, s)
        if b.get('action') == 'update':
            return self.update()
        return self.apply()

    def start(self):
        def loop():
            self.apply()
            while True:
                try:
                    p = os.path.join(self.store, 'hosts.txt')
                    old = (time.time() - os.path.getmtime(p)) if os.path.exists(p) else 1e9
                    if self.cfg()['system'] and old > 7 * 86400:
                        self.update()
                except OSError:
                    pass
                time.sleep(6 * 3600 if os.path.exists(os.path.join(self.store, 'hosts.txt')) else 15 * 60)
        threading.Thread(target=loop, daemon=True).start()


# ---------------------------------------------------------------------------
# Deuce's answers: questions it can't do itself ("why is the sky blue?") are looked up on
# the web (DuckDuckGo and Wikipedia, no key), the best pages are read, and an AI you pick
# (Settings, Deuce) explains them with numbered sources, like scout. Without an AI, Deuce
# answers from Wikipedia and the search results. The key stays in its own file, here.

AI_PROVIDERS = {
    'groq': ('Groq', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', 'https://console.groq.com/keys'),
    'openrouter': ('OpenRouter', 'https://openrouter.ai/api/v1', 'meta-llama/llama-3.3-70b-instruct:free', 'https://openrouter.ai/keys'),
    'google': ('Google AI Studio', 'https://generativelanguage.googleapis.com/v1beta/openai', 'gemini-2.5-flash', 'https://aistudio.google.com/apikey'),
    'mistral': ('Mistral', 'https://api.mistral.ai/v1', 'mistral-small-latest', 'https://console.mistral.ai/api-keys'),
    'cerebras': ('Cerebras', 'https://api.cerebras.ai/v1', 'llama-3.3-70b', 'https://cloud.cerebras.ai'),
    'openai': ('OpenAI', 'https://api.openai.com/v1', 'gpt-4o-mini', 'https://platform.openai.com/api-keys'),
    'ollama': ('Ollama, on this computer', 'http://127.0.0.1:11434/v1', 'llama3.2', 'https://ollama.com/download'),
}


def strip_html(html):
    html = re.sub(r'(?is)<(script|style|noscript|svg|nav|footer|header|form|aside)\b.*?</\1>', ' ', html)
    html = re.sub(r'(?is)<br\s*/?>|</p>|</li>|</h\d>|</div>', '\n', html)
    text = re.sub(r'(?s)<[^>]+>', ' ', html)
    text = __import__('html').unescape(text)
    text = re.sub(r'[ \t\r\f\v]+', ' ', text)
    lines = [l.strip() for l in text.split('\n')]
    return '\n'.join(l for l in lines if len(l) > 40)


def parse_duck(html):
    """DuckDuckGo's plain results page: [{title, url, snippet}], with its own ads left out."""
    out = []
    for m in re.finditer(r'(?is)<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>(.*?)</a>(.*?)(?=<a[^>]+class="result__a"|$)', html):
        href, title, rest = m.group(1), m.group(2), m.group(3)
        href = __import__('html').unescape(href)
        if 'duckduckgo.com/y.js' in href:
            continue
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(href).query)
        url = q.get('uddg', [href])[0]
        if url.startswith('//'):
            url = 'https:' + url
        if not re.match(r'^https?://', url):
            continue
        sn = re.search(r'(?is)class="result__snippet"[^>]*>(.*?)</a>', rest)
        clean = lambda s: re.sub(r'\s+', ' ', __import__('html').unescape(re.sub(r'(?s)<[^>]+>', '', s or ''))).strip()
        out.append({'title': clean(title)[:160], 'url': url, 'snippet': clean(sn.group(1) if sn else '')[:400]})
    return out


def site_of(url):
    return (urllib.parse.urlsplit(url).hostname or '').lower().replace('www.', '', 1)


class Answers:
    def __init__(self, settings_path, fetch=None):
        self.settings_path = settings_path
        self.fetch = fetch or self._fetch

    def _fetch(self, url, data=None, headers=None, limit=900 * 1024, timeout=12):
        h = {'User-Agent': 'Mozilla/5.0 (X11; Linux) DiceOS/%s Deuce' % VERSION, 'Accept-Language': 'en-US,en;q=0.8'}
        h.update(headers or {})
        req = urllib.request.Request(url, data=data, headers=h)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            ctype = r.headers.get('Content-Type', '')
            return r.read(limit).decode('utf-8', 'replace'), ctype

    # -- the AI you picked --
    def key_path(self):
        return os.path.join(os.path.dirname(self.settings_path), 'deuce-ai.json')

    def ai(self):
        try:
            with open(self.key_path()) as f:
                c = json.load(f)
            return c if isinstance(c, dict) and c.get('provider') in AI_PROVIDERS else None
        except (OSError, ValueError):
            return None

    def ai_public(self):
        c = self.ai()
        return {'ok': True, 'providers': [{'id': k, 'name': v[0], 'model': v[2], 'keyUrl': v[3], 'noKey': k == 'ollama'} for k, v in AI_PROVIDERS.items()],
                'provider': c and c['provider'], 'model': c and c.get('model'), 'set': bool(c)}

    def set_ai(self, b):
        prov = b.get('provider')
        if not prov:
            try:
                os.remove(self.key_path())
            except OSError:
                pass
            return self.ai_public()
        if prov not in AI_PROVIDERS:
            return dict(self.ai_public(), ok=False, error='Pick one of the AIs listed.')
        key = str(b.get('key') or '').strip()
        old = self.ai()
        if not key and old and old['provider'] == prov:
            key = old.get('key', '')
        if prov != 'ollama' and not re.fullmatch(r'[\x21-\x7e]{8,300}', key):
            return dict(self.ai_public(), ok=False, error='Paste the key from ' + AI_PROVIDERS[prov][0] + '.')
        model = str(b.get('model') or '').strip()[:120] or AI_PROVIDERS[prov][2]
        os.makedirs(os.path.dirname(self.key_path()), exist_ok=True)
        fd = os.open(self.key_path(), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump({'provider': prov, 'key': key, 'model': model}, f)
        return self.ai_public()

    # -- looking it up --
    def search(self, q):
        found = []
        try:
            body, _ = self.fetch('https://html.duckduckgo.com/html/?q=' + urllib.parse.quote(q) + '&kl=us-en')
            found = parse_duck(body)[:8]
        except (OSError, ValueError, urllib.error.URLError):
            pass
        wiki = None
        try:
            body, _ = self.fetch('https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=1&srsearch=' + urllib.parse.quote(q))
            hit = (json.loads(body).get('query', {}).get('search') or [None])[0]
            if hit:
                title = hit['title']
                body, _ = self.fetch('https://en.wikipedia.org/api/rest_v1/page/summary/' + urllib.parse.quote(title.replace(' ', '_')))
                s = json.loads(body)
                if s.get('extract') and s.get('type') != 'disambiguation':
                    wiki = {'title': s.get('title', title) + ' - Wikipedia', 'url': ((s.get('content_urls') or {}).get('desktop') or {}).get('page') or 'https://en.wikipedia.org/wiki/' + urllib.parse.quote(title.replace(' ', '_')),
                            'snippet': s['extract'][:600], 'text': s['extract']}
        except (OSError, ValueError, KeyError, urllib.error.URLError):
            pass
        picks = [r for r in found if site_of(r['url']) != 'en.wikipedia.org']
        if wiki:
            picks.insert(min(1, len(picks)), wiki)
        seen, out = set(), []
        for r in picks:
            if r['url'] in seen:
                continue
            seen.add(r['url'])
            out.append(r)
        return out[:6]

    def read_pages(self, results, n=4):
        def one(r):
            if r.get('text'):
                return
            try:
                body, ctype = self.fetch(r['url'], limit=700 * 1024, timeout=8)
                if 'html' in ctype or not ctype:
                    r['text'] = strip_html(body)[:3500]
            except (OSError, ValueError, urllib.error.URLError):
                pass
        threads = [threading.Thread(target=one, args=(r,), daemon=True) for r in results[:n]]
        for t in threads:
            t.start()
        for t in threads:
            t.join(10)

    def ask(self, q, history=None):
        q = re.sub(r'\s+', ' ', str(q or '')).strip()[:500]
        if not q:
            return {'ok': False, 'error': 'Ask something.'}
        results = self.search(q)
        if not results:
            return {'ok': False, 'error': 'I couldn\'t search the web just now. Is the internet on?'}
        self.read_pages(results)
        sources = [{'n': i + 1, 'title': r['title'], 'url': r['url'], 'site': site_of(r['url'])} for i, r in enumerate(results)]
        c = self.ai()
        if c:
            try:
                return {'ok': True, 'answer': self.explain(c, q, results, history or []), 'sources': sources, 'ai': AI_PROVIDERS[c['provider']][0]}
            except (OSError, ValueError, KeyError, IndexError, urllib.error.URLError) as e:
                err = getattr(e, 'code', None)
                note = 'Your AI said no (%s): check the key in Settings, Deuce.' % err if err in (401, 403) else 'Your AI didn\'t answer just now, so this is from the search.'
                return {'ok': True, 'answer': self.plain(results), 'sources': sources, 'ai': None, 'note': note}
        return {'ok': True, 'answer': self.plain(results), 'sources': sources, 'ai': None}

    @staticmethod
    def plain(results):
        """Without an AI: Wikipedia's first sentences, then what the top results say."""
        out = []
        for i, r in enumerate(results):
            text = r.get('snippet') or ''
            if not text:
                continue
            if 'wikipedia.org' in r['url']:
                text = ' '.join(re.split(r'(?<=[.!?])\s+', text)[:3])
            out.append('%s [%d]' % (text.strip(), i + 1))
            if len(out) >= (2 if 'wikipedia.org' in r['url'] else 3):
                break
        return '\n\n'.join(out)

    def explain(self, c, q, results, history):
        prov = AI_PROVIDERS[c['provider']]
        src = '\n\n'.join('[%d] %s (%s)\n%s' % (i + 1, r['title'], r['url'], (r.get('text') or r.get('snippet') or '')[:3000]) for i, r in enumerate(results))
        msgs = [{'role': 'system', 'content': 'You are Deuce, the helper built into DiceOS. Answer in plain, friendly words a beginner understands: a short paragraph, '
                 'or a few short bullet points when that is clearer. Take facts only from the numbered sources and put the number in square brackets after '
                 'each fact, like [1]. If the sources don\'t answer it, say so in one sentence. No headings. Today is %s.' % time.strftime('%A, %B %d, %Y')}]
        for h in history[-3:]:
            if isinstance(h, dict) and h.get('q') and h.get('a'):
                msgs += [{'role': 'user', 'content': str(h['q'])[:500]}, {'role': 'assistant', 'content': str(h['a'])[:1500]}]
        msgs.append({'role': 'user', 'content': 'Sources:\n\n' + src + '\n\nQuestion: ' + q})
        data = json.dumps({'model': c.get('model') or prov[2], 'messages': msgs, 'temperature': 0.3, 'max_tokens': 700}).encode()
        headers = {'Content-Type': 'application/json'}
        if c.get('key'):
            headers['Authorization'] = 'Bearer ' + c['key']
        if c['provider'] == 'openrouter':
            headers['HTTP-Referer'] = 'https://github.com/dpatel7-dev/DiceOS'
            headers['X-Title'] = 'DiceOS Deuce'
        body, _ = self.fetch(prov[1].rstrip('/') + '/chat/completions', data=data, headers=headers, timeout=45)
        text = json.loads(body)['choices'][0]['message']['content'].strip()
        if not text:
            raise ValueError('empty')
        return text[:4000]


# ---------------------------------------------------------------------------
# Deuce's brain: a language model running on this computer (Ollama, listening only on 127.0.0.1), so
# Deuce understands whatever you say, follows a conversation, and uses DiceOS's abilities as tools.
# Nothing you say leaves the computer. The model is picked for the computer it's on.
OLLAMA = 'http://127.0.0.1:11434'
OLLAMA_URL = 'https://ollama.com/download/ollama-linux-%s.tar.zst'
# (tag, name, about how big a download in GB, how much memory it wants, what it's like)
BRAIN_MODELS = [
    ('qwen3.5:2b', 'Quick', 2.0, 4, 'Fast on small computers. Good at doing things; plain answers.'),
    ('qwen3.5:4b', 'Smart', 3.4, 7, 'The one for a Raspberry Pi 5 with 8 GB. Follows a conversation and answers well.'),
    ('qwen3.5:9b', 'Smarter', 6.6, 14, 'For a PC with 16 GB of memory, or a graphics card with 8 GB.'),
    ('qwen3.5:27b', 'Very smart', 17, 22, 'For a graphics card with 24 GB.'),
    ('qwen3.5:35b', 'Smartest', 24, 40, 'For a PC with 48 GB of memory or more: quick for its size.'),
]
BRAIN_TAGS = [m[0] for m in BRAIN_MODELS]


def machine():
    """How much this computer can think with: memory, a graphics card's memory, and whether it's a Pi."""
    hw = {'ram': 0.0, 'vram': 0.0, 'gpu': None, 'pi': False, 'arch': os.uname().machine}
    try:
        with open('/proc/meminfo') as f:
            for line in f:
                if line.startswith('MemTotal:'):
                    hw['ram'] = round(int(line.split()[1]) / 1048576, 1)
    except (OSError, ValueError, IndexError):
        pass
    try:
        with open('/proc/device-tree/model', 'rb') as f:
            hw['pi'] = b'Raspberry Pi' in f.read()
    except OSError:
        pass
    if shutil.which('nvidia-smi'):
        try:
            out = subprocess.run(['nvidia-smi', '--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], capture_output=True, text=True, timeout=5).stdout
            name, mb = out.strip().splitlines()[0].rsplit(',', 1)
            hw['gpu'], hw['vram'] = name.strip(), round(int(mb) / 1024, 1)
        except (OSError, ValueError, IndexError, subprocess.SubprocessError):
            pass
    if not hw['gpu']:
        for p in glob.glob('/sys/class/drm/card*/device/mem_info_vram_total'):
            try:
                with open(p) as f:
                    v = int(f.read().strip()) / 1073741824
                if v >= 2:
                    hw['gpu'], hw['vram'] = 'AMD graphics', round(v, 1)
                    break
            except (OSError, ValueError):
                pass
    return hw


# gossip (the DiceOS app) talks to gossip's relay through here: the page runs at 127.0.0.1, and the relay
# (a plain website, djp7.pythonanywhere.com/api) doesn't answer other websites' pages. Only sealed
# envelopes and public keys pass through; Prism doesn't keep any of it.
GOSSIP_RELAY = os.environ.get('DICE_GOSSIP_RELAY', 'https://djp7.pythonanywhere.com/api')


def gossip_relay(m, url=None):
    if not isinstance(m, dict) or not isinstance(m.get('t'), str) or not re.fullmatch(r'[a-z]{2,12}', m['t']):
        return {'t': 'err', 'code': 'bad_request', 'msg': 'Malformed request'}
    data = json.dumps(m, separators=(',', ':')).encode()
    req = urllib.request.Request(url or GOSSIP_RELAY, data=data, method='POST', headers={'Content-Type': 'application/json', 'User-Agent': 'DiceOS gossip'})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return json.loads(r.read(4 * 1024 * 1024).decode('utf-8'))
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read(65536).decode('utf-8'))
        except Exception:
            return {'t': 'err', 'code': 'network', 'msg': 'gossip\'s relay answered %d.' % e.code}
    except Exception:
        return {'t': 'err', 'code': 'network', 'msg': 'gossip\'s relay can\'t be reached right now.'}


def is_private_url(url):
    """True for an address on this computer or this network (Deuce reads the web, not your router)."""
    import ipaddress
    host = urllib.parse.urlsplit(url).hostname or ''
    if not host or host == 'localhost' or host.endswith('.local') or host.endswith('.lan') or '.' not in host and ':' not in host:
        return True
    try:
        addrs = {ai[4][0] for ai in socket.getaddrinfo(host, None)}
    except (OSError, UnicodeError):
        return True
    for a in addrs:
        ip = ipaddress.ip_address(a.split('%')[0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            return True
    return False


def brain_pick(hw):
    """The best model this computer runs at a speed you'd wait for."""
    ram, vram = hw.get('ram') or 0, hw.get('vram') or 0
    if hw.get('pi'):
        return 'qwen3.5:4b' if ram >= 7 else 'qwen3.5:2b'
    if vram >= 22:
        return 'qwen3.5:35b' if vram >= 26 or ram >= 32 else 'qwen3.5:27b'
    if ram >= 46:
        return 'qwen3.5:35b'
    if vram >= 7.5 or ram >= 14:
        return 'qwen3.5:9b'
    if ram >= 7 or vram >= 4:
        return 'qwen3.5:4b'
    return 'qwen3.5:2b'


class Brain:
    """Ollama on this computer: setting it up, fetching a model, and passing Deuce's conversations to it."""

    def __init__(self, settings_path, http=None, runner=None):
        self.settings_path = settings_path
        self.http = http or self._http
        self.run = runner or (lambda cmd: subprocess.run(cmd, capture_output=True, text=True, timeout=600))
        self.busy = None      # {'what': 'install'|'pull', 'text': ..., 'pct': 0-100}
        self.error = None
        self.hw = None
        self.lock = threading.Lock()

    @staticmethod
    def _http(path, body=None, method=None, timeout=10, stream=False):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(OLLAMA + path, data=data, method=method or ('POST' if data else 'GET'), headers={'Content-Type': 'application/json'})
        r = urllib.request.urlopen(req, timeout=timeout)
        if stream:
            return r
        with r:
            return json.loads(r.read().decode() or '{}')

    def cfg(self):
        b = load_settings(self.settings_path).get('brain')
        return b if isinstance(b, dict) else {}

    def save(self, **kw):
        s = load_settings(self.settings_path)
        b = s.get('brain') if isinstance(s.get('brain'), dict) else {}
        b.update(kw)
        s['brain'] = b
        save_settings(self.settings_path, s)

    def machine(self):
        if self.hw is None:
            self.hw = machine()
        return self.hw

    def models(self):
        try:
            return [m.get('name') or m.get('model') for m in self.http('/api/tags', timeout=3).get('models', [])]
        except (OSError, ValueError, urllib.error.URLError):
            return None

    def model(self):
        """The model Deuce talks to: the one you picked, if it's here, else the best one that's here."""
        have = self.models() or []
        want = self.cfg().get('model')
        if want in have:
            return want
        for tag in reversed(BRAIN_TAGS):
            if tag in have:
                return tag
        return have[0] if have else None

    def state(self):
        hw = self.machine()
        have = self.models()
        running = have is not None
        try:
            version = self.http('/api/version', timeout=2).get('version') if running else None
        except (OSError, ValueError, urllib.error.URLError):
            version = None
        pick = brain_pick(hw)
        model = self.model() if running else None
        mem = max(hw['ram'], hw['vram'] * 1.15)
        return {'ok': True, 'installed': running or bool(shutil.which('ollama')), 'running': running, 'version': version, 'models': have or [],
                'model': model, 'ready': bool(model), 'chosen': self.cfg().get('model'), 'recommended': pick, 'busy': self.busy, 'error': self.error,
                'machine': {'ram': hw['ram'], 'gpu': hw['gpu'], 'vram': hw['vram'], 'pi': hw['pi']},
                'choices': [{'tag': t, 'name': n, 'size': s, 'need': need, 'about': about, 'fits': mem >= need * 0.9, 'here': t in (have or [])}
                            for t, n, s, need, about in BRAIN_MODELS]}

    # -- setting it up --
    def start_install(self, model=None):
        with self.lock:
            if self.busy:
                return self.state()
            self.busy, self.error = {'what': 'install', 'text': 'Starting', 'pct': 0}, None
        threading.Thread(target=self.install, args=(model,), daemon=True).start()
        return self.state()

    def install(self, model=None):
        try:
            if self.models() is None:
                arch = {'x86_64': 'amd64', 'aarch64': 'arm64', 'arm64': 'arm64'}.get(os.uname().machine)
                if not arch:
                    raise ValueError('Ollama doesn\'t run on this computer\'s kind of processor (%s).' % os.uname().machine)
                path = '/var/cache/dice/ollama.tar.zst'
                os.makedirs(os.path.dirname(path), exist_ok=True)
                self.busy = {'what': 'install', 'text': 'Downloading the brain\'s engine (Ollama)', 'pct': 0}
                req = urllib.request.Request(OLLAMA_URL % arch, headers={'User-Agent': 'DiceOS/%s' % VERSION})
                with urllib.request.urlopen(req, timeout=30) as r, open(path + '.part', 'wb') as f:
                    total, got = int(r.headers.get('Content-Length') or 0), 0
                    while True:
                        chunk = r.read(1 << 20)
                        if not chunk:
                            break
                        f.write(chunk)
                        got += len(chunk)
                        if total:
                            self.busy = {'what': 'install', 'text': 'Downloading the brain\'s engine (Ollama)', 'pct': round(got * 100 / total)}
                os.replace(path + '.part', path)
                self.busy = {'what': 'install', 'text': 'Putting it in place', 'pct': 100}
                r = self.run([os.path.join(ROOT, 'bin', 'dice-brain'), 'setup', path])
                if r.returncode != 0:
                    raise ValueError((r.stderr or r.stdout or 'Setting it up didn\'t work.').strip().splitlines()[-1])
                for _ in range(30):
                    if self.models() is not None:
                        break
                    time.sleep(1)
                else:
                    raise ValueError('Ollama didn\'t start. Try again, or restart the computer.')
            self.busy = None
            self.pull(model or self.cfg().get('model') or brain_pick(self.machine()))
        except (OSError, ValueError, urllib.error.URLError) as e:
            self.error = str(e) or 'Setting up the brain didn\'t work. Is the internet on?'
            self.busy = None

    def start_pull(self, tag):
        if tag not in BRAIN_TAGS:
            return dict(self.state(), ok=False, error='Pick one of the models listed.')
        with self.lock:
            if self.busy:
                return self.state()
            self.busy, self.error = {'what': 'pull', 'text': 'Starting', 'pct': 0, 'model': tag}, None
        threading.Thread(target=self.pull, args=(tag,), daemon=True).start()
        return self.state()

    def pull(self, tag):
        """Fetch a model (a few GB, once), showing how far along it is."""
        try:
            name = dict((m[0], m[1]) for m in BRAIN_MODELS).get(tag, tag)
            self.busy = {'what': 'pull', 'text': 'Downloading ' + name, 'pct': 0, 'model': tag}
            with self.http('/api/pull', {'model': tag, 'stream': True}, timeout=60, stream=True) as r:
                for line in r:
                    try:
                        p = json.loads(line)
                    except ValueError:
                        continue
                    if p.get('error'):
                        raise ValueError(p['error'])
                    pct = round(p['completed'] * 100 / p['total']) if p.get('total') and p.get('completed') else self.busy.get('pct', 0)
                    self.busy = {'what': 'pull', 'text': 'Downloading ' + name if 'pull' in str(p.get('status')) or p.get('total') else 'Getting ' + name + ' ready', 'pct': pct, 'model': tag}
            self.save(model=tag)
            self.busy = None
            self.warm()
        except (OSError, ValueError, urllib.error.URLError) as e:
            self.error = 'Couldn\'t fetch the model: %s' % (str(e) or 'is the internet on?')
            self.busy = None

    def choose(self, tag):
        if tag not in BRAIN_TAGS:
            return dict(self.state(), ok=False, error='Pick one of the models listed.')
        if tag not in (self.models() or []):
            return self.start_pull(tag)
        self.save(model=tag)
        threading.Thread(target=self.warm, daemon=True).start()
        return self.state()

    def remove(self, tag):
        if tag not in (self.models() or []):
            return self.state()
        try:
            self.http('/api/delete', {'model': tag}, method='DELETE')
        except (OSError, ValueError, urllib.error.URLError):
            pass
        return self.state()

    def warm(self):
        """Load the model now, so the first thing you ask isn't slow."""
        m = self.model()
        if m:
            try:
                self.http('/api/generate', {'model': m, 'prompt': '', 'keep_alive': '30m'}, timeout=300)
            except (OSError, ValueError, urllib.error.URLError):
                pass

    # -- talking --
    def chat(self, b):
        """Deuce's conversation, passed to the model; its answer comes back a few words at a time (an open stream)."""
        model = self.model()
        if not model:
            raise ValueError('Deuce\'s brain isn\'t set up yet. Settings, Deuce.')
        msgs = []
        for m in (b.get('messages') or [])[-40:]:
            if not isinstance(m, dict) or m.get('role') not in ('system', 'user', 'assistant', 'tool'):
                continue
            out = {'role': m['role'], 'content': str(m.get('content') or '')[:24000]}
            if m['role'] == 'assistant' and isinstance(m.get('tool_calls'), list):
                out['tool_calls'] = m['tool_calls'][:6]
            if m['role'] == 'tool' and m.get('tool_name'):
                out['tool_name'] = str(m['tool_name'])[:60]
            msgs.append(out)
        body = {'model': model, 'messages': msgs, 'stream': True, 'think': bool(b.get('think')), 'keep_alive': '30m',
                'options': {'temperature': 0.4, 'num_ctx': 8192}}
        if isinstance(b.get('tools'), list):
            body['tools'] = b['tools'][:16]
        if isinstance(b.get('format'), dict):
            body['format'] = b['format']
        return self.http('/api/chat', body, timeout=300, stream=True)


# ---------------------------------------------------------------------------
# Lens is the computer's web browser: Chromium, in a window of its own on top of the Dice
# desktop, with Dice's colours (lens-theme/), Dice's start page in every new tab, and a Back
# to Dice button (lens/). Links from any app (dice-open, which is x-www-browser and the
# default for web addresses) open in it. Going back to Dice is closing it: its last tab, its
# own close button, Back to Dice, Home on a remote, Super + Esc, or holding Esc. It opens your
# tabs again next time.
LENS_ID = 'pnchgcbepahgakaokcdjcpeokjdkhgce'  # (fixed by the "key" in lens/manifest.json)
SHIELD_ID = 'nmkeopapfggeaaedhjnnjgejekhcffng'  # (and Shield's, by the "key" in shield/manifest.json)
# dice-open shows this small secret, which only the person at the desktop can read.
OPEN_TOKEN = secrets.token_urlsafe(18)


def extension_copy(name, dest, owner=None, root=ROOT):
    """The person's own copy of one of DiceOS's Chromium extensions, at dest. Chromium writes into an
    unpacked extension's folder (Shield's rules, indexed for its own version), and /opt/dice isn't the
    person's to write: from the system's copy, Lens couldn't load Shield at all ("Internal Error while
    parsing rules"). Made again when DiceOS changes it. None if there's no such extension."""
    src = os.path.join(root, name)
    man = os.path.join(src, 'manifest.json')
    if not os.path.isfile(man):
        return None
    want = '%s:%d' % (VERSION, int(os.path.getmtime(man)))
    stamp = os.path.join(dest, '.dice-version')
    if read(stamp).strip() == want and os.path.isfile(os.path.join(dest, 'manifest.json')):
        return dest
    shutil.rmtree(dest, ignore_errors=True)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    shutil.copytree(src, dest, ignore=shutil.ignore_patterns('_metadata', '.dice-version'))
    with open(stamp, 'w') as f:
        f.write(want + '\n')
    if owner:
        for top, dirs, files in os.walk(os.path.dirname(dest)):
            for x in [top] + [os.path.join(top, d) for d in dirs] + [os.path.join(top, f) for f in files]:
                try:
                    os.chown(x, *owner)
                except OSError:
                    pass
    return dest


def extension_args(app=False, home=None, owner=None, fresh=True):
    """Chromium's switches for Shield (and, in Lens's windows, Lens's button and colours). With home: the
    person's own copies (~/.config/dice/ext/lens/...), made again only if fresh (not while Lens is open)."""
    names = ['shield'] + ([] if app else ['lens', 'lens-theme'])
    exts = []
    for n in names:
        if home:
            dest = os.path.join(home, '.config', 'dice', 'ext', 'lens', n)
            try:
                got = extension_copy(n, dest, owner) if fresh else (dest if os.path.isfile(os.path.join(dest, 'manifest.json')) else None)
            except OSError:
                got = None
            if got:
                exts.append(got)
                continue
        if os.path.isfile(os.path.join(ROOT, n, 'manifest.json')):
            exts.append(os.path.join(ROOT, n))
    if not exts:
        return []
    return ['--load-extension=' + ','.join(exts), '--disable-features=DisableLoadExtensionCommandLineSwitch']


# Lens's switches: no first-run questions, no asking to be the default (it is), passwords kept
# by Chromium itself, no "didn't shut down correctly" bubble, sound and video without a click first
# (--class=dice-lens: Lens's windows' name for labwc, whose rule opens each as a window, not filling
# the screen, whatever size Lens last had: labwc/rc.xml)
LENS_ARGS = ['--class=dice-lens', '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--hide-crash-restore-bubble',
             '--disable-session-crashed-bubble', '--autoplay-policy=no-user-gesture-required', '--check-for-update-interval=31536000']


def gpu_args(settings_path):
    """Draw with the graphics chip, like the desktop does (unless Settings, Screen has turned it off)."""
    scr = load_settings(settings_path).get('screen')
    if isinstance(scr, dict) and scr.get('gpu') is False:
        return ['--disable-gpu-rasterization']
    return ['--ignore-gpu-blocklist', '--enable-gpu-rasterization']


def lens_prefs(profile, downloads, owner=None, windowed=False):
    """Lens's own settings, before it starts: its own frame (tabs in the title bar, with a close
    button), and downloads straight into Downloads. Only what isn't set already. owner: (uid, gid)
    for what it makes, since Prism runs as root and Lens as the person. windowed: the first time Lens
    opens with apps in windows, it forgets the size it had full screen (one at a time, before 2.11), so
    it opens as a window rather than filling the screen; after that, it keeps whatever size you give it."""
    path = os.path.join(profile, 'Default', 'Preferences')
    try:
        with open(path) as f:
            prefs = json.load(f)
        if not isinstance(prefs, dict):
            prefs = {}
    except (OSError, ValueError):
        prefs = {}
    want = {('browser', 'custom_chrome_frame'): True, ('browser', 'has_seen_welcome_page'): True,
            ('session', 'restore_on_startup'): 1, ('download', 'prompt_for_download'): False,
            ('download', 'default_directory'): downloads}
    changed = False
    for (a, b), v in want.items():
        sec = prefs.setdefault(a, {})
        if isinstance(sec, dict) and b not in sec:
            sec[b] = v
            changed = True
    stamp = os.path.join(profile, '.dice-windowed')
    if windowed and not os.path.exists(stamp):
        br = prefs.get('browser')
        if isinstance(br, dict) and br.pop('window_placement', None) is not None:
            changed = True
        os.makedirs(profile, exist_ok=True)
        open(stamp, 'w').close()
        if owner:
            try:
                os.chown(stamp, *owner)
            except OSError:
                pass
    if changed:
        made = [d for d in (os.path.dirname(profile), profile, os.path.dirname(path)) if not os.path.isdir(d)]
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w') as f:
            json.dump(prefs, f)
        if owner:
            for d in made + [path]:
                try:
                    os.chown(d, *owner)
                except OSError:
                    pass
    return changed


def write_open_token(user, path='/run/dice/open-token'):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            f.write(OPEN_TOKEN)
        if os.getuid() == 0 and user != 'root':
            pw = pwd.getpwnam(user)
            os.chown(path, pw.pw_uid, pw.pw_gid)
        return True
    except (OSError, KeyError):
        return False


# ---------------------------------------------------------------------------
# The graphics chip. A Raspberry Pi's (v3d) only draws with Mesa's drivers, and before 2.11 DiceOS
# on a Pi never got them (only PCs did): everything, the desktop and every game, was drawn by the
# processor (the desktop at 7 frames a second, games at 3, typing that stuck). Prism checks, and gets
# what's missing by itself; the next start uses them.
GRAPHICS_PKGS = ('libgl1-mesa-dri', 'libegl-mesa0', 'libgles2', 'libgbm1', 'mesa-vulkan-drivers')
# what DiceOS's screen itself needs: windows for apps (labwc), and X11 for the apps that only speak it
SESSION_PKGS = ('labwc', 'xwayland')


def gpu_check(dev='/dev/dri', drm='/sys/class/drm', libs=('/usr/lib',), user=None):
    """Is the graphics chip doing the drawing? {'ok', 'why', 'driver', ...}, in plain words."""
    try:
        nodes = sorted(os.listdir(dev))
    except OSError:
        nodes = []
    render = [n for n in nodes if n.startswith('renderD')]
    driver = ''
    for n in render[:1] or [n for n in nodes if n.startswith('card')][:1]:
        try:
            driver = os.path.basename(os.readlink(os.path.join(drm, n, 'device', 'driver')))
        except OSError:
            pass
    mesa = any(glob.glob(os.path.join(l, pat)) for l in libs
               for pat in ('*/dri/*_dri.so', 'dri/*_dri.so', '*/libgallium*.so', '*/dri/libdril_dri.so'))
    access = True
    if user and user != 'root':
        try:
            import grp
            want = [g for g in ('render', 'video') if any(x.gr_name == g for x in grp.getgrall())]
            pw = pwd.getpwnam(user)
            mine = {x.gr_name for x in grp.getgrall() if user in x.gr_mem} | {grp.getgrgid(pw.pw_gid).gr_name}
            access = all(g in mine for g in want)
        except (KeyError, ImportError):
            pass
    out = {'driver': driver, 'render': bool(render), 'drivers': mesa, 'access': access}
    if not nodes:
        out.update(ok=False, why='no-chip', text='This computer isn\'t showing a graphics chip to DiceOS.')
    elif not mesa:
        out.update(ok=False, why='no-drivers', text='The graphics drivers aren\'t installed, so the processor draws everything.')
    elif not access:
        out.update(ok=False, why='no-access', text='You aren\'t allowed to use the graphics chip yet.')
    elif not render:
        out.update(ok=False, why='no-render', text='The graphics chip only shows the picture here; it can\'t draw.')
    else:
        out.update(ok=True, why='', text='The graphics chip is drawing' + (' (%s).' % driver if driver else '.'))
    return out


def drawing_now(home=None, proc='/proc'):
    """Who's really drawing, right now: {'screen': ..., 'desktop': ...}, each 'chip' or 'processor' (None if
    it isn't running). The screen is the compositor (labwc or cage); the desktop is the Chromium showing
    DiceWeb. A program drawing with the graphics chip has Mesa's driver loaded (a *_dri.so, or libgallium);
    Chromium without it draws with SwiftShader, on the processor."""
    if home is None:
        try:
            home = pwd.getpwnam(desktop_user()).pw_dir
        except KeyError:
            home = ''
    shell = '--user-data-dir=%s/.config/dice/shell' % home
    out = {'screen': None, 'desktop': None}
    try:
        names = os.listdir(proc)
    except OSError:
        return out
    chip = re.compile(r'_dri\.so|libgallium|libdril')
    for d in names:
        if not d.isdigit():
            continue
        base = os.path.join(proc, d)
        comm = read(os.path.join(base, 'comm')).strip()
        if comm in ('labwc', 'cage') and out['screen'] is None:
            out['screen'] = 'chip' if chip.search(read(os.path.join(base, 'maps'))) else 'processor'
            continue
        if out['desktop'] is None and comm.startswith('chrom'):
            try:
                with open(os.path.join(base, 'cmdline'), 'rb') as f:
                    args = f.read().decode('utf-8', 'replace').split('\0')
            except OSError:
                continue
            if '--type=gpu-process' in args and shell in args:
                m = read(os.path.join(base, 'maps'))
                out['desktop'] = 'chip' if chip.search(m) else 'processor'
    return out


def missing_packages(names, run_=None):
    """Of these packages, the ones this computer can get and hasn't got."""
    run_ = run_ or run
    out = []
    for p in names:
        if run_(['dpkg', '-s', p], timeout=10)[0] == 0:
            continue
        if run_(['apt-cache', 'show', p], timeout=20)[0] == 0:
            out.append(p)
    return out


def apt_install(want, log='/var/log/dice-packages.log'):
    """Install (or bring up to date) these packages, quietly, into the log. '' if it worked, otherwise
    what went wrong, in a sentence."""
    cmd = ['nice', '-n', '10', 'apt-get', 'install', '-y', '--no-install-recommends', '-o', 'DPkg::Lock::Timeout=600'] + list(want)
    env = dict(os.environ, DEBIAN_FRONTEND='noninteractive')
    try:
        with open(log, 'a') as f:
            f.write('%s: getting %s\n' % (time.strftime('%Y-%m-%d %H:%M'), ' '.join(want)))
            f.flush()
            # (a computer switched off in the middle of installing something has to finish that first,
            # or nothing else installs: "dpkg was interrupted")
            subprocess.call(['dpkg', '--configure', '-a'], stdout=f, stderr=subprocess.STDOUT, env=env, timeout=1800)
            code = subprocess.call(cmd, stdout=f, stderr=subprocess.STDOUT, env=env, timeout=3600)
            if code != 0:  # (its list of packages may be old)
                subprocess.call(['apt-get', 'update', '-o', 'DPkg::Lock::Timeout=600'], stdout=f, stderr=subprocess.STDOUT, env=env, timeout=1200)
                code = subprocess.call(cmd, stdout=f, stderr=subprocess.STDOUT, env=env, timeout=3600)
    except (OSError, subprocess.SubprocessError) as e:
        return 'Couldn\'t get %s: %s.' % (', '.join(want), e)
    if code == 0:
        return ''
    said = [l.strip() for l in read(log)[-6000:].splitlines() if re.match(r'^(E|Err):', l.strip())]
    return 'Couldn\'t get %s%s.' % (', '.join(want), (': ' + said[-1][:200]) if said else ' (is the computer online?)')


class Graphics:
    """Gets the graphics chip drawing: its drivers, and the right to use it. In the background,
    once the computer is online; then the next start (or Restart) uses them."""
    def __init__(self, push, log='/var/log/dice-packages.log', settings_path=None):
        self.push = push
        self.log = log
        self.settings_path = settings_path
        self.state = {'busy': False, 'done': [], 'error': '', 'restart': False}
        self.lock = threading.Lock()

    def status(self):
        user = desktop_user()
        st = gpu_check(user=user)
        st['version'] = VERSION
        st['compositor'] = compositor(user)
        st['now'] = drawing_now()
        # why the desktop might be drawing without the chip even with its drivers there
        try:
            home = pwd.getpwnam(user).pw_dir
        except KeyError:
            home = ''
        try:
            with open(os.path.join(home, '.config', 'dice', 'keepup.json')) as f:
                kept = json.load(f)
            boot = read('/proc/sys/kernel/random/boot_id').strip()
            st['safe'] = bool(kept.get('safe')) and kept.get('boot') == boot
        except (OSError, ValueError, AttributeError):
            st['safe'] = False
        scr = load_settings(self.settings_path).get('screen') if self.settings_path else None
        st['gpu_off'] = isinstance(scr, dict) and scr.get('gpu') is False
        with self.lock:
            st.update(self.state, busy=self.state['busy'])
        return st

    def fix(self, wait=False):
        with self.lock:
            if self.state['busy']:
                return self.status()
            self.state['busy'] = True
        t = threading.Thread(target=self._fix, daemon=True)
        t.start()
        if wait:
            t.join()
        return self.status()

    def _fix(self):
        try:
            got = []
            user = desktop_user()
            st = gpu_check(user=user)
            if not st['access'] and user != 'root':
                for g in ('render', 'video'):
                    run(['usermod', '-aG', g, user], timeout=20)
                got.append('the right to use the graphics chip')
            want = missing_packages(GRAPHICS_PKGS + SESSION_PKGS)
            if want:
                err = apt_install(want, self.log)
                if err:
                    with self.lock:
                        self.state['error'] = err + ' It tries again in 10 minutes.'
                    return
                got += want
            with self.lock:
                self.state.update(error='', done=got)
                if got:
                    self.state['restart'] = True
            if got:
                self.push({'restart': 'graphics', 'got': got})
        except (OSError, subprocess.SubprocessError) as e:
            with self.lock:
                self.state['error'] = str(e)
        finally:
            with self.lock:
                self.state['busy'] = False

    def keep_fixing(self):
        """In the background: until nothing's missing (every 10 minutes, so an offline start catches up)."""
        def loop():
            time.sleep(30)  # (after the desktop is up)
            while True:
                try:
                    st = gpu_check(user=desktop_user())
                    if st['ok'] and not missing_packages(SESSION_PKGS):
                        return
                    if not st['ok'] and st['why'] in ('no-chip', 'no-render') and not missing_packages(SESSION_PKGS):
                        return  # nothing to get that would help
                    self.fix(wait=True)
                    with self.lock:
                        if not self.state['error']:
                            return
                except Exception:  # noqa: BLE001 - never take Prism down over this
                    pass
                time.sleep(600)
        threading.Thread(target=loop, daemon=True).start()


# ---------------------------------------------------------------------------
# Windows for apps (labwc). bin/dice-compositor starts labwc when it's installed, new enough (older
# ones can't keep the desktop underneath the windows), "Apps open" is "In windows", and it hasn't
# stopped straight away twice since the computer started; otherwise cage: one thing at a time, full
# screen. This says which, and why, in plain words, and gets labwc when that's what's missing.
LABWC_MIN = (0, 7, 2)


def version_tuple(s):
    m = re.search(r'(\d+)\.(\d+)(?:\.(\d+))?', s or '')
    return tuple(int(x or 0) for x in m.groups()) if m else None


def screen_now(proc='/proc'):
    """The compositor really running the screen: 'labwc', 'cage', or None."""
    try:
        names = os.listdir(proc)
    except OSError:
        return None
    for d in names:
        if d.isdigit():
            c = read(os.path.join(proc, d, 'comm')).strip()
            if c in ('labwc', 'cage'):
                return c
    return None


def labwc_tries(home, boot=None):
    """How many times labwc stopped straight away since the computer started (bin/dice-compositor's count)."""
    boot = boot or read('/proc/sys/kernel/random/boot_id').strip()
    parts = read(os.path.join(home, '.config', 'dice', 'labwc-tries')).split()
    return int(parts[1]) if len(parts) >= 2 and parts[0] == boot and parts[1].isdigit() else 0


def labwc_said(user, run_=None):
    """The last few things labwc (or dice-compositor) said when it stopped, from this start's journal."""
    run_ = run_ or run
    code, out = run_(['journalctl', '-b', '--no-pager', '-o', 'cat', '-n', '600', '-u', 'dice-session@%s.service' % user], timeout=15)
    if code != 0:
        return []
    keep = [l.strip() for l in out.splitlines()
            if re.search(r'labwc|dice-compositor|\[ERROR\]|wlr_|backend|seat|xwayland', l, re.I) and not re.search(r'chrom', l, re.I)]
    return [l[:220] for l in keep[-3:]]


def windows_status(settings_path=None, user=None, run_=None, proc='/proc', home=None, boot=None):
    """Are apps opening in windows? {'ok', 'why', 'text', 'now', 'labwc', 'can_get', ...}"""
    run_ = run_ or run
    user = user or desktop_user()
    if home is None:
        try:
            home = pwd.getpwnam(user).pw_dir
        except KeyError:
            home = ''
    scr = load_settings(settings_path).get('screen') if settings_path else None
    off = isinstance(scr, dict) and scr.get('windows') is False
    now = screen_now(proc) or compositor(user)
    code, out = run_(['labwc', '--version'], timeout=5)
    have = version_tuple(out) if code == 0 else None
    code, out = run_(['apt-cache', 'policy', 'labwc'], timeout=20)
    m = re.search(r'Candidate:\s*(\S+)', out) if code == 0 else None
    cand = version_tuple(m.group(1)) if m and m.group(1) != '(none)' else None
    tries = labwc_tries(home, boot)
    v = lambda t: '.'.join(str(x) for x in t) if t else ''
    st = {'now': now, 'labwc': v(have), 'available': v(cand), 'off': off, 'tries': tries, 'said': [],
          'can_get': bool(cand and cand >= LABWC_MIN and (not have or cand > have))}
    need = v(LABWC_MIN)
    if now == 'labwc':
        st.update(ok=True, why='on', text='Apps open in windows (labwc %s).' % v(have) if have else 'Apps open in windows.')
    elif off:
        st.update(ok=False, why='off', text='Apps open full screen, because "Apps open" is set to Full screen.')
    elif not have:
        st.update(ok=False, why='missing', text='labwc, which gives apps their windows, isn\'t installed yet.'
                  + ('' if st['can_get'] else ' This computer\'s software sources don\'t have a new enough one (%s or newer: Raspberry Pi OS and Debian 13 have it).' % need))
    elif have < LABWC_MIN:
        st.update(ok=False, why='old', text='This computer has labwc %s, and windows need %s or newer.' % (v(have), need)
                  + (' A newer one (%s) is ready to get.' % v(cand) if st['can_get'] else ' Its software sources don\'t have a newer one (Raspberry Pi OS and Debian 13 do).'))
    elif tries >= 2:
        st.update(ok=False, why='failed', said=labwc_said(user, run_),
                  text='labwc stopped straight away twice when the desktop started, so DiceOS went back to full screen until the computer restarts.')
    else:
        st.update(ok=False, why='restart', text='labwc %s is ready. Restart the desktop and apps open in windows.' % v(have))
    return st


class Windows:
    """Gets labwc (apps in windows) when it's missing or too old, then asks to restart the desktop."""
    def __init__(self, push, log='/var/log/dice-packages.log', settings_path=None):
        self.push = push
        self.log = log
        self.settings_path = settings_path
        self.state = {'busy': False, 'error': ''}
        self.lock = threading.Lock()

    def status(self):
        st = windows_status(self.settings_path)
        with self.lock:
            st.update(self.state)
        return st

    def act(self, action, wait=False):
        if action == 'retry':  # forget labwc's failed tries, so the next desktop start tries it again
            user = desktop_user()
            try:
                os.remove(os.path.join(pwd.getpwnam(user).pw_dir, '.config', 'dice', 'labwc-tries'))
            except (OSError, KeyError):
                pass
            return dict(self.status(), ok=True)
        if action != 'get':
            return {'ok': False, 'error': 'Unknown action'}
        with self.lock:
            if self.state['busy']:
                return self.status()
            self.state.update(busy=True, error='')
        t = threading.Thread(target=self._get, daemon=True)
        t.start()
        if wait:
            t.join()
        return self.status()

    def _get(self):
        try:
            err = apt_install(['labwc', 'xwayland'], self.log)
            with self.lock:
                self.state['error'] = err
            if not err:
                self.act('retry')
                self.push({'restart': 'windows'})
        finally:
            with self.lock:
                self.state['busy'] = False


# Store apps that need a hand on a Raspberry Pi. Prism Launcher: by itself the Pi's graphics chip offers
# OpenGL 3.1, and Minecraft since 1.17 asks for 3.2 (Sodium for 3.3), so it would stop as it starts.
# These let it start, on the chip. (An instance's own Settings, Environment variables, can change them.)
PI_APP_ENV = {'org.prismlauncher.PrismLauncher': {'MESA_GL_VERSION_OVERRIDE': '3.3', 'MESA_GLSL_VERSION_OVERRIDE': '330'}}


def app_env_args(app_id, machine=None):
    """flatpak run's --env= arguments for this app on this computer (none, except on a Raspberry Pi)."""
    machine = model() if machine is None else machine
    if 'Raspberry Pi' not in machine:
        return []
    return ['--env=%s=%s' % kv for kv in sorted(PI_APP_ENV.get(app_id, {}).items())]


# ---------------------------------------------------------------------------
# A problem report: what someone helping needs to see, as plain text to paste anywhere (Settings,
# Power and updates, "Make a report"). No passwords, keys, network names or addresses go in it.
SECRET = re.compile(r'pass(word|wd|phrase)|\bpsk\b|secret|token|\b(api[ _-]?)?key\s*[=:]|\bssid\b|cookie|authoriz', re.I)


def scrub(line):
    line = re.sub(r'\b\d{1,3}(\.\d{1,3}){3}\b', '<address>', line)                      # IPv4
    line = re.sub(r'\b([0-9a-f]{2}:){5}[0-9a-f]{2}\b', '<device>', line, flags=re.I)       # MAC
    return '[a line with a password or key, left out]' if SECRET.search(line) else line


def journal_tail(unit, n=30, run_=None, pattern=None):
    run_ = run_ or run
    code, out = run_(['journalctl', '-b', '--no-pager', '-o', 'short-monotonic', '-n', str(n * 4), '-u', unit], timeout=15)
    if code != 0:
        return ['(no journal for %s)' % unit]
    lines = [l for l in out.splitlines() if l.strip() and not l.startswith('-- ')]
    if pattern:
        lines = [l for l in lines if re.search(pattern, l, re.I)]
    return [scrub(l[:300]) for l in lines[-n:]]


def problem_report(settings_path=None, run_=None, client=None):
    """The report, as text. client: what the desktop adds (its own errors, its version, the screen size)."""
    run_ = run_ or run
    user = desktop_user()
    rel = dict(re.findall(r'^(\w+)="?([^"\n]*)"?', read('/etc/os-release'), re.M))
    out = ['DiceOS problem report, %s' % time.strftime('%Y-%m-%d %H:%M'), '',
           'DiceOS %s on %s' % (VERSION, model()), 'System: %s, Linux %s' % (rel.get('PRETTY_NAME', '?'), os.uname().release)]
    try:
        up = float(read('/proc/uptime').split()[0])
        out.append('Up for %d minutes' % (up // 60))
    except (ValueError, IndexError):
        pass
    mem = dict(re.findall(r'^(\w+):\s+(\d+)', read('/proc/meminfo'), re.M))
    if mem.get('MemTotal'):
        out.append('Memory: %d MB of %d MB free' % (int(mem.get('MemAvailable', 0)) // 1024, int(mem['MemTotal']) // 1024))
    try:
        out.append('Processor busy (1 min): %.2f' % os.getloadavg()[0])
    except OSError:
        pass
    temp = read('/sys/class/thermal/thermal_zone0/temp').strip()
    if temp.isdigit():
        out.append('Temperature: %.0f C' % (int(temp) / 1000))
    try:
        w = windows_status(settings_path, user=user, run_=run_)
        out += ['', 'Windows: %s (screen: %s, labwc %s, available %s, stopped at start %d times)' % (
            w.get('why'), w.get('now') or '?', w.get('labwc') or 'none', w.get('available') or 'none', w.get('tries', 0)), '  ' + w.get('text', '')]
        out += ['  labwc said: ' + scrub(l) for l in w.get('said') or []]
    except Exception as e:  # noqa: BLE001 - a report never fails over one part
        out += ['', 'Windows: (couldn\'t tell: %s)' % e]
    try:
        g = gpu_check(user=user)
        now = drawing_now()
        out += ['Graphics: %s (driver %s; screen drawn by %s, desktop by %s)' % (g.get('text'), g.get('driver') or '?', now.get('screen') or '?', now.get('desktop') or '?')]
    except Exception as e:  # noqa: BLE001
        out += ['Graphics: (couldn\'t tell: %s)' % e]
    code, wifi = run_(['nmcli', '-t', '-f', 'TYPE,STATE', 'dev'], timeout=6)
    if code == 0:
        out.append('Network: ' + ', '.join(scrub(l) for l in wifi.splitlines() if l and not l.startswith('loopback')))
    if client:
        out += ['', 'The desktop: DiceWeb %s, screen %s, %s' % (client.get('version', '?'), client.get('screen', '?'), client.get('glass', '?'))]
        errs = client.get('errors') or []
        out += ['Its errors (newest last):' if errs else 'Its errors: none']
        out += ['  ' + scrub(str(e))[:300] for e in errs[-20:]]
    out += ['', '---- the desktop session ----'] + journal_tail('dice-session@%s.service' % user, 25, run_, r'error|fail|warn|labwc|cage|dice-|stopped|crash|killed')
    out += ['', '---- Prism (DiceOS\'s helper) ----'] + journal_tail('dice.service', 20, run_, r'error|fail|traceback|exception|warn')
    log = read(update_log()).strip().splitlines()
    out += ['', '---- the last update ----'] + ([scrub(l[:300]) for l in log[-12:]] or ['(none yet)'])
    return '\n'.join(out) + '\n'


CHROMIUM_KINDS = ('lens', 'web', 'tvapp')  # Lens, a web app's window, a TV app


def chromium_windows(home=None, proc='/proc'):
    """The main processes of Lens and of TV apps, found by their profiles, oldest first."""
    if home is None:
        try:
            home = pwd.getpwnam(desktop_user()).pw_dir
        except KeyError:
            return []
    lens, apps = os.path.join(home, '.config', 'dice', 'browser'), os.path.join(home, '.config', 'dice', 'apps') + os.sep
    out = []
    try:
        names = os.listdir(proc)
    except OSError:
        return []
    for d in names:
        if not d.isdigit():
            continue
        try:
            with open(os.path.join(proc, d, 'cmdline'), 'rb') as f:
                args = [a.decode('utf-8', 'replace') for a in f.read().split(b'\0') if a]
        except OSError:
            continue
        if not args or any(a.startswith('--type=') for a in args):  # (Chromium's helpers, not the browser)
            continue
        prof = next((a.split('=', 1)[1] for a in args if a.startswith('--user-data-dir=')), '')
        if prof == lens or prof.startswith(apps):
            out.append(int(d))
    return sorted(out)


class Apps:
    FLATHUB = 'https://dl.flathub.org/repo/flathub.flatpakrepo'

    def __init__(self, push=None, root='/var/lib/flatpak', wanted='/var/lib/dice/apps-wanted.json'):
        self.push = push or (lambda ev: None)
        self.root = root
        self.wanted = wanted
        self.lock = threading.Lock()
        self.parse_lock = threading.Lock()
        self.jobs = {}
        self.running = []
        self.cache = (None, [])
        self.listed = (0.0, [])

    @staticmethod
    def arch():
        m = os.uname().machine
        return {'arm64': 'aarch64', 'amd64': 'x86_64'}.get(m, m)

    def appstream(self):
        return os.path.join(self.root, 'appstream', 'flathub', self.arch(), 'active')

    def has_flatpak(self):
        return bool(shutil.which('flatpak'))

    def has_flathub(self):
        if not self.has_flatpak():
            return False
        code, out = run(['flatpak', 'remotes', '--system', '--columns=name'], timeout=15)
        return code == 0 and 'flathub' in out.split()

    def catalog(self):
        base = self.appstream()
        path = next((p for p in (os.path.join(base, 'appstream.xml.gz'), os.path.join(base, 'appstream.xml')) if os.path.exists(p)), None)
        if not path:
            return []
        stamp = (path, os.path.getmtime(path))
        if self.cache[0] != stamp:
            # (reading Flathub's list takes a Raspberry Pi a while: once, not once for every request
            # that comes in meanwhile, which used to pile up and slow everything down)
            with self.parse_lock:
                if self.cache[0] != stamp:
                    try:
                        self.cache = (stamp, parse_appstream(path))
                    except Exception:  # a half-written list: try again next time
                        return self.cache[1]
        return self.cache[1]

    def search(self, q='', cat='', limit=60):
        words = [w for w in (q or '').lower().split() if w][:5]
        out = []
        for a in self.catalog():
            if cat and cat not in a['cats']:
                continue
            if words:
                name, rest = a['name'].lower(), (a['id'] + ' ' + a['summary']).lower()
                if not all(w in name or w in rest for w in words):
                    continue
                score = (0 if name.startswith(words[0]) else 1 if words[0] in name else 2, len(a['name']))
            else:
                score = (0, a['name'].lower())
            out.append((score, a))
        out.sort(key=lambda x: x[0])
        return [a for _, a in out[:limit]]

    def icon(self, app_id):
        if not APP_ID.match(app_id or ''):
            return None
        for size in ('128x128', '64x64'):
            p = os.path.join(self.appstream(), 'icons', size, app_id + '.png')
            if os.path.exists(p):
                return p
        return None

    def installed(self, fresh=False):
        if not self.has_flatpak():
            return []
        if not fresh and time.time() - self.listed[0] < 5:
            return self.listed[1]
        code, out = run(['flatpak', 'list', '--system', '--app', '--columns=application,name,version,size'], timeout=20)
        apps = []
        if code == 0:
            for line in out.splitlines():
                bits = line.split('\t')
                if len(bits) >= 2 and APP_ID.match(bits[0]):
                    apps.append({'id': bits[0], 'name': bits[1], 'version': bits[2] if len(bits) > 2 else '', 'size': bits[3] if len(bits) > 3 else ''})
        self.listed = (time.time(), apps)
        return apps

    # -- jobs that take a while: getting set up, installing, removing ------------------------------------
    def job(self, key, title, cmds, as_user=False, timeout=1800):
        with self.lock:
            j = self.jobs.get(key)
            if j and j['state'] == 'working':
                return dict(j)
            j = self.jobs[key] = {'key': key, 'title': title, 'state': 'working', 'pct': 0, 'error': '', 'at': int(time.time())}
        threading.Thread(target=self._work, args=(j, cmds, as_user, timeout), daemon=True).start()
        return dict(j)

    def _work(self, j, cmds, as_user, timeout):
        user = desktop_user()
        env = user_env(user) if as_user and user != 'root' else dict(os.environ, DEBIAN_FRONTEND='noninteractive', LANG='C.UTF-8')
        for n, args in enumerate(cmds):
            try:
                p = subprocess.Popen(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, text=True, env=env,
                                     preexec_fn=demote(user) if as_user and user != 'root' else None)
                timer = threading.Timer(timeout, p.kill)
                timer.start()
                last = ''
                for line in p.stdout:  # (universal newlines: the progress Flatpak redraws with \r arrives line by line)
                    line = line.strip()
                    if not line:
                        continue
                    last = line
                    pct = re.findall(r'(\d{1,3})%', line)
                    if pct:
                        j['pct'] = int(min(99, (n + int(pct[-1]) / 100) / len(cmds) * 100))
                code = p.wait()
                timer.cancel()
            except OSError as e:
                code, last = 1, str(e)
            if code:
                j.update(state='failed', error=re.sub(r'^(error|warning):\s*', '', last, flags=re.I)[:300] or 'It stopped (code %d).' % code)
                return
            j['pct'] = max(j['pct'], int((n + 1) / len(cmds) * 100) - 1)
        j.update(state='done', pct=100)
        self.listed = (0.0, self.listed[1])

    def setup(self):
        cmds = []
        if not self.has_flatpak():
            cmds += [['apt-get', 'update'], ['apt-get', 'install', '-y', 'flatpak', 'xwayland']]
        cmds += [['flatpak', 'remote-add', '--system', '--if-not-exists', 'flathub', self.FLATHUB], ['flatpak', 'update', '--system', '--appstream', '-y', 'flathub']]
        return self.job('setup', 'Getting apps ready', cmds, timeout=3600)

    def install(self, app_id):
        if not APP_ID.match(app_id or ''):
            return {'state': 'failed', 'error': 'That isn\'t an app.'}
        return self.job(app_id, 'Installing', [['flatpak', 'install', '--system', '-y', '--noninteractive', 'flathub', app_id]], timeout=4 * 3600)

    def remove(self, app_id):
        if not APP_ID.match(app_id or ''):
            return {'state': 'failed', 'error': 'That isn\'t an app.'}
        return self.job(app_id, 'Removing', [['flatpak', 'uninstall', '--system', '-y', '--noninteractive', app_id]])

    # -- the apps picked on the website before DiceOS was set up (dice-boot writes the list) ------------
    # They install here, in Prism, which keeps running: the start-up service that read them stops when it's
    # done, and took any installing it had started down with it. The Store shows them as they go.
    def want(self, ids):
        ids = [a for a in ids if APP_ID.match(a or '')]
        try:
            have = json.loads(read(self.wanted) or '[]')
        except ValueError:
            have = []
        out = [a for a in have if isinstance(a, str)] + [a for a in ids if a not in have]
        os.makedirs(os.path.dirname(self.wanted), exist_ok=True)
        with open(self.wanted + '.tmp', 'w') as f:
            json.dump(out[:40], f)
        os.replace(self.wanted + '.tmp', self.wanted)
        return out

    def wait_job(self, key, poll=2.0):
        while True:
            with self.lock:
                j = dict(self.jobs.get(key) or {'state': 'done'})
            if j['state'] != 'working':
                return j
            time.sleep(poll)

    @staticmethod
    def online(host='dl.flathub.org'):
        try:
            socket.create_connection((host, 443), timeout=8).close()
            return True
        except OSError:
            return False

    def install_wanted(self):
        """One go at the list: True when there's nothing left to do."""
        try:
            ids = [a for a in json.loads(read(self.wanted) or '[]') if isinstance(a, str) and APP_ID.match(a)]
        except ValueError:
            ids = []
        if not ids:
            return True
        if not self.online():
            return False
        if not (self.has_flatpak() and self.has_flathub() and self.catalog()):
            if self.wait_job(self.setup()['key'])['state'] != 'done':
                return False
        have = {a['id'] for a in self.installed(fresh=True)}
        tries = getattr(self, 'tries', {})
        self.tries = tries
        for a in ids:
            if a not in have:
                if self.wait_job(self.install(a)['key'])['state'] != 'done':
                    tries[a] = tries.get(a, 0) + 1
                    if tries[a] < 3:  # (Flathub may not have it for this computer: Steam on a Pi)
                        continue
            left = [x for x in json.loads(read(self.wanted) or '[]') if x != a]
            with open(self.wanted + '.tmp', 'w') as f:
                json.dump(left, f)
            os.replace(self.wanted + '.tmp', self.wanted)
        return not json.loads(read(self.wanted) or '[]')

    def keep_installing(self):
        """In the background, for as long as Prism runs: picks the list up whenever there is one."""
        def loop():
            while True:
                try:
                    if os.path.exists(self.wanted) and not self.install_wanted():
                        time.sleep(60)
                        continue
                except Exception:  # never take Prism down over this
                    time.sleep(120)
                time.sleep(20)
        threading.Thread(target=loop, daemon=True).start()

    def update_all(self):
        return self.job('update', 'Updating apps', [['flatpak', 'update', '--system', '-y', '--noninteractive']], timeout=4 * 3600)

    # -- opening, and closing what's on top -------------------------------------------------------------
    def launch(self, args, name, kind, key, watch=0.0, track=True):
        """Open something on top of Dice. watch: seconds to see whether it stops straight away (and say
        why, from the last thing it printed), instead of a cheerful "Opening…" and then nothing.
        track=False: something that only passes a message on and stops (a new tab for the Lens that's open)."""
        user = desktop_user()
        env = user_env(user) if user != 'root' else dict(os.environ)
        log = None
        try:
            if watch:
                log = tempfile.TemporaryFile()
            p = subprocess.Popen(args, env=env, preexec_fn=demote(user) if user != 'root' else None, stdin=subprocess.DEVNULL,
                                 stdout=log or subprocess.DEVNULL, stderr=log or subprocess.DEVNULL, start_new_session=True)
        except OSError as e:
            return {'ok': False, 'error': str(e)}
        if track:
            with self.lock:
                self.running = [r for r in self.running if r['proc'].poll() is None]
                self.running.append({'key': key, 'name': name, 'kind': kind, 'proc': p, 'at': time.time()})
        if watch:
            try:
                code = p.wait(timeout=watch)
            except subprocess.TimeoutExpired:
                code = None
            said = ''
            if log:
                log.seek(0)
                lines = [l.strip() for l in log.read(256 * 1024).decode('utf-8', 'replace').splitlines() if l.strip()]
                log.close()
                said = next((l for l in reversed(lines) if re.search(r'error|cannot|can\'t|failed|not found|unable', l, re.I)), lines[-1] if lines else '')
            if code:
                return {'ok': False, 'error': '%s stopped straight away%s' % (name, (': ' + re.sub(r'^(error|warning):\s*', '', said, flags=re.I)[:240]) if said else '.')}
        return {'ok': True}

    def open(self, app_id):
        if not APP_ID.match(app_id or ''):
            return {'ok': False, 'error': 'That isn\'t an app.'}
        app = next((a for a in self.installed() if a['id'] == app_id), None)
        if not app:
            return {'ok': False, 'error': 'That app isn\'t installed.'}
        return self.launch(['flatpak', 'run'] + app_env_args(app_id) + [app_id], app['name'], 'app', app_id, watch=2.5)

    def front(self):
        with self.lock:
            self.running = [r for r in self.running if r['proc'].poll() is None]
            r = self.running[-1] if self.running else None
        if r:
            return {'name': r['name'], 'kind': r['kind'], 'key': r['key']}
        if chromium_windows():
            return {'name': 'Lens', 'kind': 'lens', 'key': 'lens'}
        return None

    def running_kind(self, kind):
        with self.lock:
            self.running = [r for r in self.running if r['proc'].poll() is None]
            return any(r['kind'] == kind for r in self.running)

    def close_front(self):
        """Close the app on top of Dice, if there is one. True if something closed."""
        with self.lock:
            self.running = [r for r in self.running if r['proc'].poll() is None]
            if not self.running:
                r = None
            else:
                r = self.running.pop()
        if r is None:
            # Lens, or a TV app, that Prism didn't open itself (it was open before Prism last started)
            pids = chromium_windows()
            if not pids:
                return False
            try:
                os.kill(pids[-1], signal.SIGTERM)
            except OSError:
                return False
            return True
        if r['kind'] == 'app' and self.has_flatpak():
            user = desktop_user()
            try:
                subprocess.run(['flatpak', 'kill', r['key']], env=user_env(user) if user != 'root' else None, preexec_fn=demote(user) if user != 'root' else None,
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
            except (OSError, subprocess.SubprocessError):
                pass
        pid = r['proc'].pid
        try:
            if r['kind'] in CHROMIUM_KINDS:
                # Chromium: asked to stop, it closes its own windows and keeps your tabs for next time
                # (stopping all its parts at once would leave them looking crashed)
                os.kill(pid, signal.SIGTERM)
            else:
                os.killpg(pid, signal.SIGTERM)
        except OSError:
            pass

        def finish():
            time.sleep(8 if r['kind'] in CHROMIUM_KINDS else 3)
            if r['proc'].poll() is None:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except OSError:
                    pass
        threading.Thread(target=finish, daemon=True).start()
        return True

    def status(self):
        flatpak = self.has_flatpak()
        with self.lock:
            jobs = [dict(j) for j in self.jobs.values() if j['state'] == 'working' or time.time() - j['at'] < 600]
        return {'ok': True, 'flatpak': flatpak, 'flathub': flatpak and self.has_flathub(), 'arch': self.arch(), 'catalog': len(self.catalog()),
                'installed': self.installed(), 'jobs': jobs, 'front': self.front(), 'moonlight': bool(self.moonlight())}

    # -- DiceGaming: games from your own PC, streamed with Moonlight (the PC runs Sunshine) ---------------
    def moonlight(self):
        for b in ('moonlight-qt', 'moonlight'):
            p = shutil.which(b)
            if p:
                return [p]
        if any(a['id'] == MOONLIGHT for a in self.installed()):
            return ['flatpak', 'run', MOONLIGHT]
        return None

    def as_user(self, args, timeout):
        user = desktop_user()
        try:
            r = subprocess.run(args, env=user_env(user) if user != 'root' else None, preexec_fn=demote(user) if user != 'root' else None,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, text=True, timeout=timeout)
            return r.returncode, r.stdout, r.stderr
        except subprocess.TimeoutExpired:
            return 124, '', 'Your gaming PC didn\'t answer in time. Is it on, with Sunshine running?'
        except OSError as e:
            return 1, '', str(e)

    @staticmethod
    def parse_games(out):
        """Moonlight's list of a PC's games: one name a line (or CSV, with a header row)."""
        lines = [l.strip() for l in (out or '').splitlines() if l.strip()]
        if lines and lines[0].lower().startswith('name,'):
            import csv
            return [row[0].strip() for row in csv.reader(lines[1:]) if row and row[0].strip()]
        return [l for l in lines if not re.match(r'^\d{2}:\d{2}:\d{2}', l) and not l.lower().startswith(('warning', 'error', 'info:', 'debug'))]

    def games(self, host):
        ml = self.moonlight()
        if not ml:
            return {'ok': False, 'error': 'Moonlight isn\'t installed yet.', 'need': 'moonlight'}
        if not HOST.match(host or ''):
            return {'ok': False, 'error': 'That isn\'t a computer\'s name or address.'}
        code, out, err = self.as_user(ml + ['list', host], 30)
        if code:
            why = (err or out).strip().splitlines()
            msg = why[-1] if why else 'Couldn\'t reach it.'
            return {'ok': False, 'error': msg[:240], 'paired': not re.search(r'not paired|pair', msg, re.I)}
        return {'ok': True, 'games': self.parse_games(out)}

    def pair(self, host, pin):
        ml = self.moonlight()
        if not ml:
            return {'state': 'failed', 'error': 'Moonlight isn\'t installed yet.'}
        if not HOST.match(host or '') or not re.fullmatch(r'\d{4}', pin or ''):
            return {'state': 'failed', 'error': 'That isn\'t a computer\'s name, or a 4-number PIN.'}
        return self.job('pair:' + host, 'Pairing', [ml + ['pair', host, '--pin', pin]], as_user=True, timeout=180)

    QUALITY = {'720p': ('1280x720', 10000), '1080p': ('1920x1080', 20000), '1440p': ('2560x1440', 40000), '4k': ('3840x2160', 80000)}

    def play(self, host, game, quality='1080p', fps=60):
        ml = self.moonlight()
        if not ml:
            return {'ok': False, 'error': 'Moonlight isn\'t installed yet.'}
        if not HOST.match(host or '') or not game or len(game) > 120 or '\n' in game:
            return {'ok': False, 'error': 'That isn\'t a game on a computer.'}
        res, kbps = self.QUALITY.get(quality, self.QUALITY['1080p'])
        fps = fps if fps in (30, 60, 90, 120) else 60
        return self.launch(ml + ['stream', host, game, '--resolution', res, '--fps', str(fps), '--bitrate', str(kbps * (2 if fps > 60 else 1))], game, 'game', 'game:' + host)

    def watch(self, url, name):
        """A channel from an antenna tuner, full screen on top of Dice (Home comes back)."""
        u = urllib.parse.urlsplit(url or '')
        if u.scheme != 'http' or not local_host(u.hostname or ''):
            return {'ok': False, 'error': 'Only a tuner on your home network.'}
        if shutil.which('mpv'):
            return self.launch(['mpv', '--fs', '--really-quiet', '--force-window=immediate', '--title=' + (name or 'TV'), url], name or 'TV', 'tv', url)
        if any(a['id'] == 'org.videolan.VLC' for a in self.installed()):
            return self.launch(['flatpak', 'run', 'org.videolan.VLC', '--fullscreen', url], name or 'TV', 'tv', url)
        return {'ok': False, 'error': 'Nothing to play it with yet: get VLC from the Store.', 'need': 'org.videolan.VLC'}

    def quit_game(self, host):
        ml = self.moonlight()
        if not ml or not HOST.match(host or ''):
            return {'ok': False, 'error': 'Moonlight isn\'t installed yet.'}
        code, out, err = self.as_user(ml + ['quit', host], 30)
        return {'ok': code == 0, 'error': (err or out).strip()[-240:] if code else ''}


# ---------------------------------------------------------------------------
# Deuce's ears: on DiceOS, speech is understood right on the computer (Vosk, offline, with a
# small English model), from the remote's microphone. It's set up the first time Deuce is used.
class Voice:
    ROOT = '/opt/dice/voice'
    MODEL = 'https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip'

    def __init__(self, push, apps):
        self.push = push
        self.apps = apps
        self.proc = None

    def python(self):
        return os.path.join(self.ROOT, 'bin', 'python')

    def ready(self):
        return os.path.exists(self.python()) and os.path.isdir(os.path.join(self.ROOT, 'model')) and bool(shutil.which('arecord'))

    def mics(self):
        if not shutil.which('arecord'):
            return []
        code, out = run(['arecord', '-l'], timeout=8)
        return re.findall(r'^card (\d+): [^\[]*\[([^\]]*)\], device (\d+)', out, re.M) if code == 0 else []

    def status(self):
        with self.apps.lock:
            job = dict(self.apps.jobs['voice']) if 'voice' in self.apps.jobs else None
        return {'ok': True, 'ready': self.ready(), 'mics': [m[1] for m in self.mics()], 'listening': bool(self.proc and self.proc.poll() is None), 'job': job}

    def setup(self):
        fetch = ('import io, os, shutil, urllib.request, zipfile; d = %r; z = zipfile.ZipFile(io.BytesIO(urllib.request.urlopen(%r, timeout=300).read())); '
                 'top = z.namelist()[0].split("/")[0]; z.extractall(d); shutil.rmtree(os.path.join(d, "model"), True); os.rename(os.path.join(d, top), os.path.join(d, "model"))') % (self.ROOT, self.MODEL)
        cmds = [['apt-get', 'install', '-y', 'python3-venv', 'alsa-utils'], [sys.executable, '-m', 'venv', self.ROOT],
                [os.path.join(self.ROOT, 'bin', 'pip'), 'install', '--disable-pip-version-check', 'vosk'], [sys.executable, '-c', fetch]]
        return self.apps.job('voice', 'Getting Deuce ready', cmds)

    def start(self):
        if self.proc and self.proc.poll() is None:
            return {'ok': True}
        if not self.ready():
            return {'ok': False, 'error': 'Deuce isn\'t set up on this computer yet.', 'need': 'setup'}
        mics = self.mics()
        usb = [m for m in mics if re.search(r'usb|remote|mic|audio', m[1], re.I) and not re.search(r'hdmi', m[1], re.I)]
        pick = (usb or mics or [None])[0]
        env = dict(os.environ, DICE_MIC='plughw:%s,%s' % (pick[0], pick[2]) if pick else 'default', DICE_VOICE_MODEL=os.path.join(self.ROOT, 'model'))
        try:
            self.proc = subprocess.Popen([self.python(), os.path.join(ROOT, 'bin', 'dice-listen')], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, env=env)
        except OSError as e:
            return {'ok': False, 'error': str(e)}
        p = self.proc

        def read():
            for line in p.stdout:
                try:
                    self.push({'voice': json.loads(line)})
                except ValueError:
                    pass
            p.wait()
            self.push({'voice': {'done': True}})
        threading.Thread(target=read, daemon=True).start()
        return {'ok': True}

    def stop(self):
        p = self.proc
        if p and p.poll() is None:
            p.send_signal(signal.SIGTERM)  # it finishes what it heard and says so
        return {'ok': True}

    def say(self, text):
        """Deuce's answer out loud, even with an app on top of Dice (speech-dispatcher or espeak-ng)."""
        text = re.sub(r'[\x00-\x1f]', ' ', str(text or ''))[:300].strip()
        speak = shutil.which('spd-say') or shutil.which('espeak-ng')
        if not text or not speak:
            return {'ok': False, 'error': 'Nothing to talk with (sudo apt install speech-dispatcher espeak-ng).'}
        args = [speak, '-w', '--', text] if speak.endswith('spd-say') else [speak, '-s', '165', '--', text]
        user = desktop_user()
        env = user_env(user) if user != 'root' else dict(os.environ)
        try:
            subprocess.Popen(args, env=env, preexec_fn=demote(user) if user != 'root' else None, stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        except OSError as e:
            return {'ok': False, 'error': str(e)}
        return {'ok': True}


class System:
    def __init__(self, settings_path):
        self.settings_path = settings_path
        self.remote = Remote(settings_path)
        self.monitors = Monitors()
        self.apps = Apps(self.remote.push)
        self.graphics = Graphics(self.remote.push, settings_path=settings_path)
        self.windows = Windows(self.remote.push, settings_path=settings_path)
        self.remote.intercept = lambda ev: ev.get('a') in ('home', 'menu') and self.apps.close_front()  # a TV remote's Home is CEC's "root menu"
        self.power_keys = PowerKeys(self.remote.push, home=self.apps.close_front, front=self.apps.front,
                                    voice_key=lambda: load_settings(self.settings_path).get('voice_key'))
        self.voice = Voice(self.remote.push, self.apps)
        self.shield = Shield(settings_path)
        self.answers = Answers(settings_path)
        self.brain = Brain(settings_path)
        self.link = LinkHost()
        self.standby_on = False
        self.doorbell = Doorbell(lambda: self.standby_on, lambda: self.power('wake'), lambda mac: self.link.wake(mac), self.remote.push)

    # -- status --
    def status(self):
        user = desktop_user()
        out = {'version': VERSION, 'host': socket.gethostname(), 'user': user, 'model': model(),
               'uptime': self.uptime(), 'ip': self.ip(), 'temp': self.temp(), 'mem': self.mem(), 'disk': self.disk(user), 'load': self.load(),
               'wifi': self.wifi_now(), 'volume': self.volume(), 'brightness': self.brightness(), 'battery': self.battery(),
               'remote_keys': self.power_keys.remote_keys, 'standby': self.standby_on, 'front': self.apps.front(), 'voice': self.voice.ready()}
        return out

    def uptime(self):
        if WINDOWS:
            import ctypes
            ctypes.windll.kernel32.GetTickCount64.restype = ctypes.c_ulonglong
            return int(ctypes.windll.kernel32.GetTickCount64() // 1000)
        try:
            return int(float(read('/proc/uptime', '0').split()[0]))
        except (ValueError, IndexError):
            return 0

    def ip(self):
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            s.connect(('10.255.255.255', 1))  # no packet is sent; this just picks the outgoing address
            return s.getsockname()[0]
        except OSError:
            return None
        finally:
            s.close()

    def temp(self):
        t = read('/sys/class/thermal/thermal_zone0/temp').strip()
        return round(int(t) / 1000, 1) if t.isdigit() else None

    def mem(self):
        if WINDOWS:
            return dicewin.memory()
        if sys.platform == 'darwin':
            code, out = run(['sysctl', '-n', 'hw.memsize'], timeout=4)
            _, vm = run(['vm_stat'], timeout=4)
            try:
                total = int(out.strip())
                page = int(re.search(r'page size of (\d+)', vm).group(1))
                free = sum(int(re.search(r'%s:\s+(\d+)' % k, vm).group(1)) for k in ('Pages free', 'Pages inactive', 'Pages speculative'))
                return {'total': total, 'used': max(0, total - free * page)}
            except (ValueError, AttributeError):
                return None
        info = {}
        for line in read('/proc/meminfo').splitlines():
            k, _, v = line.partition(':')
            info[k] = int(v.split()[0]) * 1024 if v.split() else 0
        total = info.get('MemTotal', 0)
        return {'total': total, 'used': total - info.get('MemAvailable', 0)} if total else None

    def disk(self, user):
        try:
            u = shutil.disk_usage(pwd.getpwnam(user).pw_dir)
            return {'total': u.total, 'used': u.used}
        except (KeyError, OSError):
            return None

    def load(self):
        try:
            return os.getloadavg()[0]
        except (OSError, AttributeError):  # (Windows has no load average)
            return None

    def battery(self):
        if WINDOWS:
            return dicewin.battery()
        if sys.platform == 'darwin':
            code, out = run(['pmset', '-g', 'batt'], timeout=4)
            m = re.search(r'(\d+)%;\s*(\w+)', out or '')
            return {'level': int(m.group(1)) / 100, 'charging': m.group(2) in ('charging', 'charged', 'finishing')} if code == 0 and m else None
        for b in sorted(os.listdir('/sys/class/power_supply')) if os.path.isdir('/sys/class/power_supply') else []:
            cap = read('/sys/class/power_supply/%s/capacity' % b).strip()
            if cap.isdigit():
                return {'level': int(cap) / 100, 'charging': read('/sys/class/power_supply/%s/status' % b).strip() == 'Charging'}
        return None

    # -- Wi-Fi (NetworkManager) --
    def wifi_now(self):
        if not has('nmcli'):
            return None
        code, out = run(['nmcli', '-t', '-f', 'ACTIVE,SSID,SIGNAL', 'dev', 'wifi'], timeout=6)
        if code:
            return None
        for line in out.splitlines():
            parts = split_nm(line)
            if len(parts) >= 3 and parts[0] == 'yes':
                return {'ssid': parts[1], 'signal': int(parts[2]) if parts[2].isdigit() else None}
        return {'ssid': None, 'signal': None}

    def wifi_radio(self):
        """Wi-Fi switched on, so networks can be found and joined. (Raspberry Pi OS starts with it
        off until a country is chosen, so the first start's list of networks was empty.)"""
        code, out = run(['nmcli', 'radio', 'wifi'], timeout=5)
        if code == 0 and out.strip() == 'disabled':
            if has('rfkill'):
                run(['rfkill', 'unblock', 'wifi'], timeout=5)
            run(['nmcli', 'radio', 'wifi', 'on'], timeout=8)
            time.sleep(3)  # a moment to find the networks around
            return True
        return False

    def wifi_list(self):
        if not has('nmcli'):
            return {'error': 'Wi-Fi settings need NetworkManager (nmcli), which isn\'t on this computer.'}
        self.wifi_radio()
        run(['nmcli', 'dev', 'wifi', 'rescan'], timeout=8)
        code, out = run(['nmcli', '-t', '-f', 'IN-USE,SSID,SIGNAL,SECURITY', 'dev', 'wifi', 'list'], timeout=10)
        if code:
            return {'error': out}
        seen, nets = set(), []
        for line in out.splitlines():
            p = split_nm(line)
            if len(p) < 4 or not p[1] or p[1] in seen:
                continue
            seen.add(p[1])
            nets.append({'ssid': p[1], 'signal': int(p[2]) if p[2].isdigit() else 0, 'secure': bool(p[3] and p[3] != '--'), 'active': p[0] == '*'})
        nets.sort(key=lambda n: (not n['active'], -n['signal']))
        return {'networks': nets}

    def wifi_connect(self, ssid, password=None):
        if not ssid:
            return {'ok': False, 'error': 'Which network?'}
        self.wifi_radio()
        cmd = ['nmcli', 'dev', 'wifi', 'connect', ssid] + (['password', password] if password else [])
        code, out = run(cmd, timeout=40)
        if code != 0 and password and re.search(r'key-mgmt|property is missing|Secrets were required', out or ''):
            # NetworkManager 1.48 and newer sometimes can't tell what kind of password a network takes
            # ("802-11-wireless-security.key-mgmt: property is missing"). So the network is made by hand,
            # saying which kind (from what the network itself announces), and then joined.
            code, out = self.wifi_join_by_hand(ssid, password)
        return {'ok': code == 0, 'error': None if code == 0 else friendly_nm(out)}

    def wifi_join_by_hand(self, ssid, password):
        code, out = run(['nmcli', '-t', '-f', 'SSID,SECURITY', 'dev', 'wifi', 'list'], timeout=10)
        sec = next((p[1] for p in (split_nm(l) for l in (out or '').splitlines()) if len(p) >= 2 and p[0] == ssid), '')
        if '802.1X' in sec:
            return 1, 'This network signs in with a name and password (a school or work network), which DiceOS can\'t join yet.'
        key = 'sae' if 'WPA3' in sec and not re.search(r'WPA[12]', sec) else 'wpa-psk'
        _, devs = run(['nmcli', '-t', '-f', 'DEVICE,TYPE', 'dev'], timeout=6)
        wifi = next((p[0] for p in (split_nm(l) for l in (devs or '').splitlines()) if len(p) >= 2 and p[1] == 'wifi'), '')
        run(['nmcli', 'connection', 'delete', 'id', ssid], timeout=10)  # (the half-made one the first try left)
        code, out = run(['nmcli', 'connection', 'add', 'type', 'wifi', 'con-name', ssid, 'ssid', ssid] + (['ifname', wifi] if wifi else [])
                        + ['wifi-sec.key-mgmt', key, 'wifi-sec.psk', password], timeout=15)
        if code != 0:
            return code, out
        return run(['nmcli', 'connection', 'up', 'id', ssid], timeout=45)

    def wifi_power(self, on):
        code, out = run(['nmcli', 'radio', 'wifi', 'on' if on else 'off'])
        return {'ok': code == 0, 'error': out if code else None}

    # -- sound (PipeWire, else ALSA) --
    def volume(self):
        if sys.platform == 'darwin':
            code, out = run(['osascript', '-e', 'get volume settings'], timeout=4)
            m = re.search(r'output volume:(\d+).*output muted:(\w+)', out or '')
            return {'level': int(m.group(1)) / 100, 'muted': m.group(2) == 'true'} if code == 0 and m else None
        user = desktop_user()
        if has('wpctl'):
            code, out = run(['wpctl', 'get-volume', '@DEFAULT_AUDIO_SINK@'], user=user, env=user_env(user) if user != 'root' else None, timeout=4)
            m = re.search(r'([\d.]+)', out or '')
            if code == 0 and m:
                return {'level': min(1.0, float(m.group(1))), 'muted': 'MUTED' in out}
        if has('amixer'):
            code, out = run(['amixer', '-M', 'get', 'Master'], timeout=4)
            m = re.search(r'\[(\d+)%\].*\[(on|off)\]', out or '')
            if code == 0 and m:
                return {'level': int(m.group(1)) / 100, 'muted': m.group(2) == 'off'}
        return None

    def set_volume(self, level=None, muted=None):
        if sys.platform == 'darwin':
            if level is not None:
                run(['osascript', '-e', 'set volume output volume %d' % round(max(0, min(1, float(level))) * 100)], timeout=4)
            if muted is not None:
                run(['osascript', '-e', 'set volume output muted %s' % ('true' if muted else 'false')], timeout=4)
            return {'ok': True, 'volume': self.volume()}
        user = desktop_user()
        if has('wpctl'):
            env = user_env(user) if user != 'root' else None
            if level is not None:
                run(['wpctl', 'set-volume', '@DEFAULT_AUDIO_SINK@', '%.2f' % max(0, min(1, float(level)))], user=user, env=env)
            if muted is not None:
                run(['wpctl', 'set-mute', '@DEFAULT_AUDIO_SINK@', '1' if muted else '0'], user=user, env=env)
        elif has('amixer'):
            if level is not None:
                run(['amixer', '-M', 'set', 'Master', '%d%%' % round(max(0, min(1, float(level))) * 100)])
            if muted is not None:
                run(['amixer', 'set', 'Master', 'mute' if muted else 'unmute'])
        else:
            return {'ok': False, 'error': 'No sound controls on this computer.'}
        return {'ok': True, 'volume': self.volume()}

    # -- screen brightness (the official touch displays and most laptops) --
    def backlight(self):
        base = '/sys/class/backlight'
        if not os.path.isdir(base):
            return None
        for name in sorted(os.listdir(base)):
            return os.path.join(base, name)
        return None

    def brightness(self):
        b = self.backlight()
        if not b:
            return None
        try:
            return int(read(b + '/brightness')) / max(1, int(read(b + '/max_brightness')))
        except ValueError:
            return None

    def set_brightness(self, level):
        b = self.backlight()
        if not b:
            return {'ok': False, 'error': 'This screen\'s brightness can\'t be changed from here.'}
        top = int(read(b + '/max_brightness') or 255)
        value = max(1, round(max(0.05, min(1, float(level))) * top))
        try:
            with open(b + '/brightness', 'w') as f:
                f.write(str(value))
            return {'ok': True}
        except OSError as e:
            return {'ok': False, 'error': str(e)}

    # -- power --
    def screen(self, on):
        """The picture on or off (DiceOS keeps running): wlopm, if it's installed."""
        if not shutil.which('wlopm'):
            return False
        user = desktop_user()
        try:
            r = subprocess.run(['wlopm', '--on' if on else '--off', '*'], env=user_env(user) if user != 'root' else None,
                               preexec_fn=demote(user) if user != 'root' else None, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=8)
            return r.returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def power(self, action):
        if WORKSTATION:
            # the computer is someone else's to switch off (its own menu does that): Dice only reloads itself
            if action in ('restart-desktop', 'standby', 'wake'):
                return {'ok': True, 'reload': action == 'restart-desktop'}
            if action in ('quit', 'quit-clean'):
                # Quit Dice: the helper stops (just after this answer), and the window closes itself.
                # quit-clean (Leave nothing here, on a Mac you share): Dice's own settings and logs on
                # this computer go too; the page has cleared what the browser kept, after Dice Cloud
                # had it all. The app itself, its key and your own files stay.
                if action == 'quit-clean':
                    ws_forget()
                threading.Thread(target=lambda: (time.sleep(0.6), os._exit(0)), daemon=True).start()
                return {'ok': True, 'quit': True}
            return {'ok': False, 'error': 'Dice Workstation doesn\'t restart or switch off the computer: its own menu does that.'}
        # standby: what a TV calls off. The screen goes dark and the TV turns off (over HDMI), but
        # DiceOS keeps running, so the remote's power button (or the TV turning on) brings it back.
        # After a real shut down, only the Pi's own button (or unplugging it) can.
        if action == 'standby':
            self.standby_on = True
            tv = self.remote.send('tv-off') if self.remote.available else {'ok': False}
            return {'ok': True, 'screen': self.screen(False), 'tv': tv.get('ok', False)}
        if action == 'wake':
            was, self.standby_on = self.standby_on, False
            self.screen(True)
            if self.remote.available:
                self.remote.send('tv-on')
                self.remote.send('active')
            return {'ok': True, 'was': was}
        cmds = {'shutdown': ['systemctl', 'poweroff'], 'reboot': ['systemctl', 'reboot'], 'restart-desktop': ['systemctl', 'restart', 'dice-session@%s.service' % desktop_user()]}
        if action not in cmds:
            return {'ok': False, 'error': 'Unknown action'}
        threading.Timer(0.6, lambda: run(cmds[action])).start()
        return {'ok': True}

    # -- opening the real web browser over the desktop --
    def windowed(self):
        return compositor() == 'labwc'

    def chromium(self):
        """The browser, the person it runs as, their environment and home."""
        user = desktop_user()
        env = user_env(user) if user != 'root' else dict(os.environ)
        return shutil.which('chromium') or shutil.which('chromium-browser'), user, env, env.get('HOME', '/tmp')

    # -- Lens, the web browser --
    def outside(self, url):
        """A Workstation: the computer's own way of opening an address (its own browser)."""
        opener = 'open' if sys.platform == 'darwin' else 'xdg-open'
        if not re.match(r'^https?://', str(url or '')):
            return {'ok': False, 'error': 'Only web addresses (http or https) open.'}
        if WINDOWS:
            try:
                dicewin.open_url(url)
            except OSError as e:
                return {'ok': False, 'error': 'Windows couldn\'t open that: %s' % e}
            return {'ok': True, 'outside': True}
        if not has(opener):
            return {'ok': False, 'error': 'This computer has no way to open web addresses here.'}
        subprocess.Popen([opener, url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        return {'ok': True, 'outside': True}

    def lens(self, url=None):
        """Open Lens on top of Dice (at url, in a new tab, if given). If it's open already, the
        address goes to it as a new tab, straight away."""
        if WORKSTATION:
            return self.outside(url or 'https://duckduckgo.com/') if not url or re.match(r'^https?://', url) else {'ok': False, 'error': 'Only web addresses (http or https) open.'}
        if url is not None and not re.match(r'^https?://', url or ''):
            return {'ok': False, 'error': 'Only web addresses (http or https) open in Lens.'}
        browser, user, env, home = self.chromium()
        if not browser:
            return {'ok': False, 'error': 'No web browser is installed (sudo apt install chromium).'}
        profile = '%s/.config/dice/browser' % home  # (the same profile SereneTab's windows had: you stay signed in)
        owner = person(user)
        running = self.apps.running_kind('lens')
        args = [browser, '--ozone-platform=wayland', '--user-data-dir=' + profile] + LENS_ARGS + gpu_args(self.settings_path) + extension_args(home=home, owner=owner, fresh=not running)
        if running:
            # (Chromium hands it to the Lens that's open and stops)
            return self.apps.launch(args + [url or 'http://127.0.0.1:7070/?lens=1'], 'Lens', 'lens-tab', 'lens', track=False)
        if owner:
            try:
                lens_prefs(profile, os.path.join(home, 'Downloads'), owner, windowed=self.windowed())
            except OSError:
                pass
        # your tabs from last time, and this one
        return self.apps.launch(args + ['--restore-last-session'] + ([url] if url else []), 'Lens', 'lens', 'lens')

    def open_url(self, url, app=False, name=None, full=False):
        """A website: in Lens, or as an app (no address bar: a web app you installed, a cloud gaming
        service), or full screen as a TV app (Netflix, YouTube TV, DAZN…)."""
        if not re.match(r'^https?://', url or ''):
            return {'ok': False, 'error': 'Only web addresses (http or https) can be opened.'}
        if WORKSTATION:
            return self.outside(url)
        if not app and not full:
            return self.lens(url)
        browser, user, env, home = self.chromium()
        if not browser:
            return {'ok': False, 'error': 'No web browser is installed (sudo apt install chromium).'}
        host = urllib.parse.urlsplit(url).hostname or url
        profile = '%s/.config/dice/browser' % home
        if full:
            # its own profile, so it runs as its own app (you sign in once, inside it). Home on the remote,
            # Super + Esc, or holding Esc closes it.
            profile = '%s/.config/dice/apps/%s' % (home, re.sub(r'[^a-z0-9.-]', '', host.lower())[:60] or 'app')
        args = [browser, '--ozone-platform=wayland', '--user-data-dir=' + profile, '--no-first-run', '--password-store=basic',
                '--autoplay-policy=no-user-gesture-required'] + gpu_args(self.settings_path) + extension_args(app=True, home=home, owner=person(user))
        if full and self.windowed():
            # with apps in windows: a big window of its own, with a title bar and a close button (its
            # video goes full screen with the site's own button, and Esc brings it back)
            args += ['--app=' + url, '--start-maximized']
        else:
            args += ['--app=' + url, '--start-fullscreen', '--kiosk'] if full else ['--app=' + url]
        return self.apps.launch(args, (name or host)[:60], 'tvapp' if full else 'web', url)

    # -- a link from another app: it opens in Lens --
    def browse(self, url):
        url = str(url or '').strip()
        if not re.match(r'^https?://[^\s]+$', url) or len(url) > 4000:
            return {'ok': False, 'error': 'Only web addresses (http or https) open in Lens.'}
        return self.lens(url)

    # -- Bluetooth (bluetoothctl, from BlueZ): controllers, headphones and speakers --
    def bt(self, args, timeout=10):
        return run(['bluetoothctl'] + args, timeout=timeout)

    def bluetooth(self):
        if not has('bluetoothctl'):
            return {'ok': False, 'error': "Bluetooth isn't installed. In Terminal: sudo apt install bluez"}
        code, out = self.bt(['show'], timeout=6)
        if code != 0 or 'No default controller' in out or 'Controller' not in out:
            return {'ok': True, 'adapter': False, 'powered': False, 'devices': []}
        powered = 'Powered: yes' in out
        devices = []
        if powered:
            _, out = self.bt(['devices'], timeout=6)
            for d in parse_bt_devices(out)[:40]:
                _, info = self.bt(['info', d['mac']], timeout=4)
                d.update(parse_bt_info(info))
                devices.append(d)
        devices.sort(key=lambda d: (not d['connected'], not d['paired'], d['name'].lower()))
        return {'ok': True, 'adapter': True, 'powered': powered, 'devices': devices}

    def bluetooth_do(self, action, mac=None):
        if not has('bluetoothctl'):
            return self.bluetooth()
        mac = str(mac or '').upper()
        if action in ('pair', 'connect', 'disconnect', 'remove') and not BT_MAC.match(mac):
            return {'ok': False, 'error': "That isn't a Bluetooth device."}
        if action in ('on', 'off'):
            if action == 'on':
                run(['rfkill', 'unblock', 'bluetooth'], timeout=4)
            code, out = self.bt(['power', action], timeout=8)
        elif action == 'scan':
            self.bt(['--timeout', '10', 'scan', 'on'], timeout=16)
            code, out = 0, ''  # finding nothing new isn't a failure
        elif action == 'pair':
            # controllers and headphones pair with no code to type ("just works")
            code, out = self.bt(['--agent', 'NoInputNoOutput', '--timeout', '25', 'pair', mac], timeout=32)
            if bt_worked(code, out) or 'AlreadyExists' in out:
                self.bt(['trust', mac], timeout=6)  # so it connects by itself next time
                code, out = self.bt(['--timeout', '15', 'connect', mac], timeout=20)
        elif action in ('connect', 'disconnect', 'remove'):
            code, out = self.bt(['--timeout', '15', action, mac], timeout=20)
        else:
            return {'ok': False, 'error': 'Unknown action'}
        state = self.bluetooth()
        if not bt_worked(code, out):
            state['ok'] = False
            state['error'] = friendly_bt(out)
        return state

    # -- screenshots (grim), into ~/Pictures/Screenshots --
    def screenshot(self):
        user = desktop_user()
        if not has('grim'):
            return {'ok': False, 'error': 'Screenshots need grim. In Terminal: sudo apt install grim'}
        env = user_env(user) if user != 'root' else dict(os.environ)
        if not env.get('WAYLAND_DISPLAY'):
            return {'ok': False, 'error': "The screen isn't running."}
        files = Files(user)
        folder = os.path.join(files.home, 'Pictures', 'Screenshots')
        for d in (os.path.dirname(folder), folder):
            if not os.path.isdir(d):
                os.makedirs(d, exist_ok=True)
                files.chown(d)
        path = os.path.join(folder, time.strftime('Screenshot %Y-%m-%d at %H.%M.%S.png'))
        code, out = run(['grim', path], user=user if user != 'root' else None, env=env, timeout=15)
        if code != 0 or not os.path.exists(path):
            return {'ok': False, 'error': out or "grim couldn't take it."}
        files.chown(path)
        return {'ok': True, 'path': files.show(path)}

    # -- updates --
    def update(self, systemd=None):
        if WORKSTATION:
            # the same line that installed it, again (it updates in place, then starts the new one)
            site = os.environ.get('DICE_SITE', 'https://djp7.pythonanywhere.com').rstrip('/')
            log = update_log()
            with open(log, 'w') as f:
                f.write('Looking for a newer Dice Workstation...\n')
                f.flush()
                # (from the website, or from GitHub if the website doesn't answer; downloaded whole before it runs)
                subprocess.Popen(['/bin/sh', '-c', 's=$(curl -fsSL "$0/workstation/install.sh") || s=$(curl -fsSL "$1") || { echo "Couldn\'t reach the website or GitHub. Is the internet working?"; exit 1; }; '
                                  'printf \'%s\\n\' "$s" | DICE_WS_UPDATE=1 DICE_SITE="$0" sh', site, 'https://raw.githubusercontent.com/dpatel7-dev/DiceOS/main/workstation/install.sh'],
                                 stdout=f, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
            return {'ok': True}
        tool = os.path.join(ROOT, 'bin', 'dice-update')
        if not os.path.exists(tool):
            return {'ok': False, 'error': 'The updater is missing.'}
        log = update_log()
        if systemd is None:
            systemd = os.getuid() == 0 and os.path.isdir('/run/systemd/system') and bool(shutil.which('systemd-run'))
        if systemd:
            # one at a time: one that's going already (the weekly check, or Check now a moment ago) is the
            # one Settings shows, since both write the same log
            for unit in UPDATE_UNITS:
                if run(['systemctl', 'show', '-p', 'ActiveState', '--value', unit], timeout=10)[1] in ('active', 'activating'):
                    return {'ok': True, 'running': True}
            open(log, 'w').close()
            # in a unit of its own: an update ends by restarting Prism, and whatever Prism started itself
            # stops with it (so before 2.9.4 an update from Settings never got to say "Done")
            code, _ = run(['systemd-run', '--unit=' + UPDATE_UNITS[0], '--collect', '--quiet',
                           '/bin/sh', '-c', 'exec "$0" >"$1" 2>&1', tool, log], timeout=20)
            if code == 0:
                return {'ok': True}
        with open(log, 'w') as f:
            subprocess.Popen([tool], stdout=f, stderr=subprocess.STDOUT, start_new_session=True)
        return {'ok': True}


# -- the TV's own remote, through the HDMI cable (HDMI-CEC) ------------------------------------------
# cec-client (from libcec, what Kodi uses too) talks to the TV. Each button pressed on
# the TV's remote comes out as a line like "key pressed: up (1) ...", which becomes one
# of DiceWeb's buttons and goes to the desktop through /api/events.
CEC_KEYS = {0x00: 'a', 0x01: 'up', 0x02: 'down', 0x03: 'left', 0x04: 'right', 0x09: 'menu', 0x0A: 'quick', 0x0B: 'menu', 0x0D: 'b',
            0x10: 'menu', 0x11: 'x', 0x30: 'rb', 0x31: 'lb', 0x35: 'x', 0x41: 'volup', 0x42: 'voldown', 0x43: 'mute',
            0x44: 'play', 0x45: 'stop', 0x46: 'play', 0x48: 'rew', 0x49: 'ff', 0x4B: 'next', 0x4C: 'prev', 0x53: 'guide',
            0x71: 'blue', 0x72: 'red', 0x73: 'green', 0x74: 'yellow', 0x91: 'b'}
CEC_KEYS.update({0x20 + n: 'd%d' % n for n in range(10)})
CEC_KEY_LINE = re.compile(r'key pressed: (.+?) \(([0-9a-f]{1,2})\)', re.I)
CEC_CMDS = {'tv-on': 'on 0', 'tv-off': 'standby 0', 'active': 'as', 'volup': 'volup', 'voldown': 'voldown', 'mute': 'mute'}


def parse_cec_key(line):
    """A 'key pressed' line from cec-client, as (DiceWeb button, the key's name), or None."""
    m = CEC_KEY_LINE.search(line or '')
    if not m:
        return None
    a = CEC_KEYS.get(int(m.group(2), 16))
    return (a, m.group(1).strip()) if a else None


# ---- this computer's own details, after it's set up: its name, time zone, keyboard, Wi-Fi country,
#      SSH and updates. Changing them uses dice-boot's own apply(), the same as a dice.json at start-up.
_boot = None


def boot_module():
    global _boot
    if _boot is None:
        import importlib.machinery
        import importlib.util
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'bin', 'dice-boot')
        loader = importlib.machinery.SourceFileLoader('dice_boot', path)
        spec = importlib.util.spec_from_loader('dice_boot', loader)
        mod = importlib.util.module_from_spec(spec)
        loader.exec_module(mod)
        _boot = mod
    return _boot


def device_info(settings_path):
    s = load_settings(settings_path)
    code, tz = run(['timedatectl', 'show', '-p', 'Timezone', '--value'], timeout=5)
    if code != 0 or not tz:
        tz = read('/etc/timezone').strip() or os.path.realpath('/etc/localtime').split('zoneinfo/')[-1]
    kb = dict(re.findall(r'^(XKBLAYOUT|XKBVARIANT)="?([^"\n]*)"?', read('/etc/default/keyboard'), re.M))
    keyboard = (kb.get('XKBLAYOUT') or 'us') + ('(%s)' % kb['XKBVARIANT'] if kb.get('XKBVARIANT') else '')
    code, reg = run(['iw', 'reg', 'get'], timeout=5)
    m = re.search(r'country ([A-Z]{2})', reg or '') if code == 0 else None
    enabled = lambda unit: run(['systemctl', 'is-enabled', unit], timeout=5)[1].strip() == 'enabled'
    return {'ok': True, 'computer': socket.gethostname(), 'timezone': tz, 'keyboard': keyboard, 'wifi_country': m.group(1) if m and m.group(1) != '00' else '',
            'ssh': enabled('ssh'), 'updates': enabled('dice-update.timer'), 'password_set': bool(s.get('password_set')), 'user': desktop_user()}


def device_change(settings_path, b):
    """Settings, This computer: change some details, or use a whole dice.json."""
    cfg = {}
    for k in ('computer', 'timezone', 'keyboard', 'name', 'look', 'world', 'buddy', 'boot', 'start', 'homeassistant', 'screen', 'updates', 'ssh', 'password', 'suite',
              'looks', 'accent', 'text', 'clock', 'units', 'sounds', 'nightlight', 'motion', 'ambient', 'deuce', 'tv', 'desk'):
        if k in b:
            cfg[k] = b[k]
    if isinstance(b.get('wifi'), dict):
        cfg['wifi'] = {k: v for k, v in b['wifi'].items() if k in ('ssid', 'password', 'country', 'hidden')}
    if cfg.get('looks') == 'heaven':  # Traced mode's old name
        cfg['looks'] = 'traced'
    if 'computer' in cfg:
        cfg['computer'] = str(cfg['computer'] or '').strip().lower()
        if not cfg['computer']:
            del cfg['computer']
    if not cfg:
        return {'ok': False, 'error': 'Nothing to change.'}
    boot = boot_module()
    boot.SETTINGS = settings_path
    done, problems = boot.apply(cfg, quiet=True)
    return {'ok': not problems or bool(done), 'done': done, 'problems': problems, 'device': device_info(settings_path)}


# ---- a PC's screens: the video half of a KVM switch, over DDC/CI ---------------------------------
# A monitor's own computer link (DDC/CI, in every HDMI and DisplayPort cable) can ask it to show
# another of its inputs: VCP code 0x60, "Input Source". ddcutil does the asking. (A TV doesn't
# speak it: a TV is switched with HDMI-CEC, above.)
INPUT_NAMES = {0x01: 'VGA 1', 0x02: 'VGA 2', 0x03: 'DVI 1', 0x04: 'DVI 2', 0x05: 'Composite 1', 0x06: 'Composite 2', 0x07: 'S-Video 1', 0x08: 'S-Video 2',
               0x09: 'Tuner 1', 0x0A: 'Tuner 2', 0x0B: 'Tuner 3', 0x0C: 'Component 1', 0x0D: 'Component 2', 0x0E: 'Component 3', 0x0F: 'DisplayPort 1',
               0x10: 'DisplayPort 2', 0x11: 'HDMI 1', 0x12: 'HDMI 2', 0x13: 'HDMI 3', 0x14: 'HDMI 4', 0x1B: 'USB-C'}


class Monitors:
    """The screens plugged into this computer, and which of their inputs they show."""
    def __init__(self):
        self.found = (0.0, [])
        self.home = {}  # screen number -> the input DiceOS is on, to come back to
        self.lock = threading.Lock()

    def why(self):
        if not has('ddcutil'):
            return 'ddcutil isn\'t installed. In Terminal: sudo apt install ddcutil'
        if not glob.glob('/dev/i2c-*'):
            return 'This computer can\'t talk to its screens yet. In Terminal: sudo modprobe i2c-dev'
        return ''

    @staticmethod
    def parse_detect(text):
        """`ddcutil detect --brief`: Display 1 / I2C bus: /dev/i2c-4 / DRM connector: card1-HDMI-A-1 / Monitor: DEL:DELL U2720Q:SERIAL"""
        out, cur = [], None
        for line in text.splitlines():
            m = re.match(r'\s*Display (\d+)\s*$', line)
            if m:
                cur = {'n': int(m.group(1)), 'bus': '', 'connector': '', 'name': 'Screen ' + m.group(1)}
                out.append(cur)
                continue
            if re.match(r'\s*Invalid display', line):
                cur = None
                continue
            m = re.match(r'\s*(I2C bus|DRM connector|Monitor):\s*(.+)', line)
            if m and cur:
                k, v = m.group(1), m.group(2).strip()
                if k == 'I2C bus':
                    cur['bus'] = v
                elif k == 'DRM connector':
                    cur['connector'] = v
                else:
                    parts = v.split(':')
                    if len(parts) >= 2 and parts[1].strip():
                        cur['name'] = parts[1].strip()
        return out

    @staticmethod
    def parse_caps(text):
        """The input codes a screen lists for VCP 60 in `ddcutil capabilities`."""
        codes, inside = [], False
        for line in text.splitlines():
            if re.match(r'\s*Feature:\s*60\b', line):
                inside = True
                continue
            if inside and re.match(r'\s*Feature:', line):
                break
            m = re.match(r'\s*([0-9a-fA-F]{2}):\s*(.*)', line) if inside else None
            if m:
                codes.append(int(m.group(1), 16))
        return codes

    @staticmethod
    def parse_current(text):
        """`ddcutil getvcp 60 --terse`: VCP 60 SNC x0f (or the long form: ... (sl=0x0f))"""
        m = re.search(r'VCP 60 SNC x([0-9a-fA-F]+)', text) or re.search(r'sl=0x([0-9a-fA-F]+)', text)
        return int(m.group(1), 16) & 0xFF if m else None

    def list(self, fresh=False):
        problem = self.why()
        if problem:
            return {'ok': False, 'error': problem, 'screens': []}
        with self.lock:
            if fresh or time.time() - self.found[0] > 300:
                code, out = run(['ddcutil', 'detect', '--brief'], timeout=25)
                screens = self.parse_detect(out) if code == 0 else []
                for s in screens:
                    code, caps = run(['ddcutil', '--display', str(s['n']), 'capabilities'], timeout=20)
                    s['codes'] = self.parse_caps(caps) if code == 0 else []
                self.found = (time.time(), screens)
            screens = [dict(s) for s in self.found[1]]
        for s in screens:
            code, out = run(['ddcutil', '--display', str(s['n']), 'getvcp', '60', '--terse'], timeout=10)
            cur = self.parse_current(out) if code == 0 else None
            s['current'] = cur
            if cur and s['n'] not in self.home:
                self.home[s['n']] = cur  # where DiceOS is: what "come back" goes to
            here = self.home.get(s['n'])
            codes = s.pop('codes', None) or ([cur] if cur else [])
            s['inputs'] = [{'code': c, 'name': INPUT_NAMES.get(c, 'Input %02X' % c), 'here': c == here, 'on': c == cur} for c in codes]
        return {'ok': True, 'screens': screens}

    def switch(self, n, code):
        """Show another input on screen n. (Asked of the screen while it still shows DiceOS, so it hears.)"""
        problem = self.why()
        if problem:
            return {'ok': False, 'error': problem}
        if not isinstance(n, int) or not 1 <= n <= 16 or not isinstance(code, int) or not 1 <= code <= 0xFF:
            return {'ok': False, 'error': 'That isn\'t a screen\'s input.'}
        if n not in self.home:
            c, out = run(['ddcutil', '--display', str(n), 'getvcp', '60', '--terse'], timeout=10)
            cur = self.parse_current(out) if c == 0 else None
            if cur:
                self.home[n] = cur
        c, out = run(['ddcutil', '--display', str(n), '--noverify', 'setvcp', '60', '0x%02x' % code], timeout=15)
        if c != 0:
            return {'ok': False, 'error': 'The screen didn\'t switch: ' + (out.splitlines() or [''])[-1]}
        return {'ok': True, 'home': self.home.get(n)}

    def back(self):
        """Every screen back to DiceOS. Most screens still hear this while they show something else."""
        done = []
        for n, code in list(self.home.items()):
            c, _ = run(['ddcutil', '--display', str(n), '--noverify', 'setvcp', '60', '0x%02x' % code], timeout=15)
            if c == 0:
                done.append(n)
        return {'ok': bool(done) or not self.home, 'screens': done}


class Remote:
    """Keeps cec-client running while there's an HDMI-CEC port, and passes the presses on."""
    def __init__(self, settings_path):
        self.settings_path = settings_path
        self.intercept = None
        self.la = 4  # this computer's address on the HDMI bus (cec-client says which when it starts)
        self.scan_buf = None
        self.scan_done = threading.Event()
        self.found = (0.0, [])
        self.proc = None
        self.available = False
        self.tv = None
        self.why = ''
        self.subs = set()
        self.lock = threading.Lock()
        self.last = (None, 0.0)
        self.started = False

    def ports(self):
        return glob.glob('/dev/cec[0-9]*') + glob.glob('/dev/serial/by-id/*Pulse-Eight*')

    def start(self):
        if self.started:
            return
        self.started = True
        if not has('cec-client'):
            self.why = "cec-client isn't installed. In Terminal: sudo apt install cec-utils"
            return
        if not self.ports():
            self.why = 'This computer\'s HDMI has no CEC.'
            return
        threading.Thread(target=self.run, daemon=True).start()

    def state(self):
        return {'ok': True, 'available': self.available, 'tv': self.tv, 'why': self.why}

    # -- other HDMI things on the TV: a games console, a cable box. Dice can switch the TV to them,
    #    pass the remote's buttons on to them, and come back (a KVM switch, over the HDMI cable)
    def heard(self, line):
        m = re.search(r'logical address\(es\) = .*?\((\d+)\)', line)
        if m:
            self.la = int(m.group(1))
        m = re.search(r"TV \(0\): power status changed from '([^']+)' to '([^']+)'", line)
        if m:
            self.push({'tv': 'on' if m.group(2) == 'on' else 'standby'})
        if self.scan_buf is not None:
            self.scan_buf.append(line)
            if 'currently active source' in line:
                self.scan_done.set()

    @staticmethod
    def parse_scan(lines):
        devs, cur = [], None
        for line in lines:
            m = re.match(r'\s*device #(\d+):\s*(.+)', line)
            if m:
                cur = {'la': int(m.group(1)), 'kind': m.group(2).strip(), 'name': m.group(2).strip(), 'pa': '', 'vendor': '', 'power': '', 'active': False}
                devs.append(cur)
                continue
            m = re.match(r'\s*(address|active source|vendor|osd string|power status):\s*(.*)', line)
            if m and cur:
                k, v = m.group(1), m.group(2).strip()
                if k == 'address':
                    cur['pa'] = v
                elif k == 'active source':
                    cur['active'] = v == 'yes'
                elif k == 'vendor':
                    cur['vendor'] = v
                elif k == 'osd string' and v:
                    cur['name'] = v
                elif k == 'power status':
                    cur['power'] = v
        return devs

    def scan(self):
        if not self.available:
            return {'ok': False, 'error': self.why or 'The TV isn\'t answering over HDMI.', 'devices': []}
        if time.time() - self.found[0] < 30:
            return {'ok': True, 'devices': self.found[1]}
        self.scan_buf = []
        self.scan_done.clear()
        self.raw('scan')
        self.scan_done.wait(12)
        lines, self.scan_buf = self.scan_buf or [], None
        devs = [d for d in self.parse_scan(lines) if d['la'] not in (self.la, 15)]
        self.found = (time.time(), devs)
        return {'ok': True, 'devices': devs, 'me': self.la}

    def raw(self, line):
        p = self.proc
        if not p or p.poll() is not None:
            return {'ok': False, 'error': 'The TV isn\'t answering.'}
        try:
            p.stdin.write(line + '\n')
            p.stdin.flush()
            return {'ok': True}
        except (OSError, ValueError) as e:
            return {'ok': False, 'error': str(e)}

    def switch(self, pa):
        """Ask the TV to show the thing at this HDMI address (Set Stream Path)."""
        m = re.fullmatch(r'(\d)\.(\d)\.(\d)\.(\d)', pa or '')
        if not m:
            return {'ok': False, 'error': 'That isn\'t an HDMI address.'}
        a, b, c, d = (int(x) for x in m.groups())
        return self.raw('tx %XF:86:%X%X:%X%X' % (self.la, a, b, c, d))

    UI = {'a': 0x00, 'up': 0x01, 'down': 0x02, 'left': 0x03, 'right': 0x04, 'menu': 0x09, 'b': 0x0D, 'rb': 0x30, 'lb': 0x31, 'x': 0x35,
          'power': 0x40, 'volup': 0x41, 'voldown': 0x42, 'mute': 0x43, 'play': 0x44, 'stop': 0x45, 'pause': 0x46, 'rew': 0x48, 'ff': 0x49,
          'next': 0x4B, 'prev': 0x4C, 'guide': 0x53, 'blue': 0x71, 'red': 0x72, 'green': 0x73, 'yellow': 0x74}

    def key(self, la, a):
        """A remote button, passed on to another HDMI thing (User Control Pressed, then Released)."""
        code = self.UI.get(a)
        if code is None and re.fullmatch(r'd\d', a or ''):
            code = 0x20 + int(a[1])
        if code is None or not isinstance(la, int) or not 0 <= la <= 14:
            return {'ok': False, 'error': 'That button can\'t be passed on.'}
        r = self.raw('tx %X%X:44:%02X' % (self.la, la, code))
        self.raw('tx %X%X:45' % (self.la, la))
        return r

    def send(self, cmd):
        line = CEC_CMDS.get(cmd)
        if not line:
            return {'ok': False, 'error': 'Unknown command'}
        p = self.proc
        if not p or p.poll() is not None:
            return {'ok': False, 'error': 'The TV isn\'t answering.'}
        try:
            p.stdin.write(line + '\n')
            p.stdin.flush()
            return {'ok': True}
        except (OSError, ValueError) as e:
            return {'ok': False, 'error': str(e)}

    def push(self, ev):
        with self.lock:
            subs = list(self.subs)
        for q in subs:
            try:
                q.put_nowait(ev)
            except queue.Full:
                pass

    def press(self, line):
        k = parse_cec_key(line)
        if not k:
            return None
        now = time.monotonic()
        if self.last[0] == k[0] and now - self.last[1] < 0.06:  # the same press, said twice
            return None
        self.last = (k[0], now)
        ev = {'a': k[0], 'key': k[1]}
        if self.intercept and self.intercept(ev):  # Home while an app is open on top: Prism closes it
            return ev
        self.push(ev)
        return ev

    def run(self):
        while True:
            try:
                self.proc = subprocess.Popen(['cec-client', '-t', 'p', '-o', 'DiceOS', '-d', '16'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                             stderr=subprocess.STDOUT, text=True, bufsize=1)
                woke = False
                for line in self.proc.stdout:
                    if not self.available and ('connection opened' in line or 'CEC client registered' in line):
                        self.available, self.why = True, ''
                        self.push({'cec': self.state()})
                    if self.available and not woke:
                        woke = True
                        if load_settings(self.settings_path).get('cec_tv_on', True):
                            self.send('tv-on')
                            self.send('active')
                    m = re.search(r'TV \(0\).*?(?:vendor|OSD name)[^\']*\'([^\']+)\'', line)
                    if m:
                        self.tv = m.group(1)
                    self.heard(line)
                    self.press(line)
                self.proc.wait()
            except OSError as e:
                self.why = str(e)
            if self.available:
                self.available = False
                self.push({'cec': self.state()})
            self.why = self.why or 'No TV answered. Is CEC on in the TV\'s settings?'
            time.sleep(15)  # try again: the TV may have been off


# The power button on an air mouse or a media keyboard is an ordinary key (KEY_POWER).
# Left alone, the system would turn the whole computer off when it's pressed, so
# DiceOS tells logind to ignore it (system/logind-dice.conf) and catches it here
# instead, passing it to the desktop like a remote button: there it sleeps, or asks.
# (Holding it for 5 seconds still turns the computer off, through logind.)
POWER_KEYS = {116: 'Power', 142: 'Sleep', 143: 'WakeUp'}  # KEY_POWER, KEY_SLEEP, KEY_WAKEUP
HOME_KEY, KEY_ESC, KEY_LEFTMETA, KEY_RIGHTMETA = 172, 1, 125, 126  # KEY_HOMEPAGE (a remote's Home), and Super + Esc
ESC_HOLD = 0.8  # seconds: holding Esc this long closes Lens (or a TV app) and Dice is back
# a remote's own buttons, read straight from it (the browser doesn't see them all, or sees them as
# "go back a page"): Back, Home, and the microphone button (which remotes send as one of these)
KEY_BACK, KEY_SEARCH, KEY_VOICECOMMAND, KEY_ASSISTANT = 158, 217, 582, 583
REMOTE_KEYS = {KEY_BACK: 'b', HOME_KEY: 'home', KEY_SEARCH: 'voice', KEY_VOICECOMMAND: 'voice', KEY_ASSISTANT: 'voice'}
EV_KEY = 1
INPUT_EVENT = struct.Struct('llHHi')  # struct input_event: a time, then type, code and value


def kernel_long_bits():
    """How many bits the kernel's long has (a Pi can run a 64-bit kernel under 32-bit programs)."""
    m = os.uname().machine.lower()
    return 64 if m.endswith('64') or m in ('aarch64', 'x86_64', 's390x') else 32


def key_bits(text, bits=None):
    """The set of key codes a device has, from /sys/class/input/eventN/device/capabilities/key.

    That file is hex words, each the size of the kernel's long, most significant first
    (a Power Button reads '10000000000000 0' on a 64-bit kernel: bit 116, KEY_POWER)."""
    words = (text or '').split()
    if not words:
        return set()
    bits = bits or kernel_long_bits()
    out = set()
    for i, w in enumerate(reversed(words)):
        try:
            v = int(w, 16)
        except ValueError:
            return set()
        n = 0
        while v:
            if v & 1:
                out.add(i * bits + n)
            v >>= 1
            n += 1
    return out


def parse_input_events(data):
    """(code, value) for each key event in raw bytes read from /dev/input/eventN."""
    out = []
    size = INPUT_EVENT.size
    for i in range(0, len(data) - size + 1, size):
        _, _, typ, code, value = INPUT_EVENT.unpack_from(data, i)
        if typ == EV_KEY:
            out.append((code, value))
    return out


class PowerKeys:
    """Watches every keyboard-like device that has a power or sleep key (air mice, media
    keyboards, some remotes) and sends a 'power' button to the desktop when one is pressed."""
    def __init__(self, push, root='/dev/input', home=None, front=None, voice_key=None):
        self.push = push
        self.root = root
        self.home = home  # called for Home on a remote, or Super + Esc: closes an app that's on top of Dice
        self.front = front or (lambda: None)  # what's open on top of Dice, if anything
        self.voice_key = voice_key or (lambda: None)  # a button taught in Settings, for remotes that send something else
        self.fds = {}
        self.started = False
        self.last = 0.0
        self.meta = set()
        self.swallow = set()
        self.learn = 0.0
        self.remote_keys = False
        self.esc_at = 0.0       # when Esc went down (holding it closes Lens, or a TV app, on top)
        self.esc_done = False

    def devices(self):
        out = []
        for path in sorted(glob.glob(os.path.join(self.root, 'event*'))):
            cap = '/sys/class/input/%s/device/capabilities/key' % os.path.basename(path)
            try:
                with open(cap) as f:
                    bits = key_bits(f.read())
                if bits & set(POWER_KEYS) or bits & set(REMOTE_KEYS) or (self.home and {KEY_ESC, KEY_LEFTMETA} <= bits):
                    out.append(path)
                    if bits & set(REMOTE_KEYS):
                        self.remote_keys = True
            except OSError:
                continue
        return out

    def start(self):
        if self.started or not os.path.isdir(self.root):
            return
        self.started = True
        threading.Thread(target=self.run, daemon=True).start()

    def handle(self, data):
        for code, value in parse_input_events(data):
            if code in (KEY_LEFTMETA, KEY_RIGHTMETA):
                (self.meta.add if value else self.meta.discard)(code)
                continue
            if self.learn and value == 1 and time.monotonic() < self.learn and code not in (KEY_LEFTMETA, KEY_RIGHTMETA):
                self.learn = 0.0
                self.push({'learned': code})
                continue
            taught = self.voice_key()
            if code in REMOTE_KEYS or (taught and code == taught):
                a = 'voice' if code == taught else REMOTE_KEYS[code]
                if value == 2:  # held: repeats aren't new presses
                    continue
                if value == 1 and a == 'home' and self.home and self.home():
                    self.swallow.add(code)  # Home closed the app on top: that's all it does
                    continue
                if value == 0 and code in self.swallow:
                    self.swallow.discard(code)
                    continue
                if a == 'b' and self.front():
                    continue  # the app on top has its own Back
                self.push({'a': a, 'down': value == 1, 'key': 'remote'})
                continue
            if self.home and code == KEY_ESC:
                now = time.monotonic()
                if value == 1:
                    self.esc_at, self.esc_done = now, False
                    if self.meta:
                        self.esc_done = True
                        if not self.home():  # nothing of Prism's on top: maybe a website's window from the desktop
                            self.push({'closepop': True})
                        continue
                elif self.esc_at and not self.esc_done and now - self.esc_at >= ESC_HOLD:
                    # held (its repeats, or letting go late): back to Dice from Lens or a TV app. Not from
                    # other apps, where a game might want Esc held down.
                    self.esc_done = True
                    f = self.front()
                    if f and f.get('kind') in CHROMIUM_KINDS:
                        self.home()
                if value == 0:
                    self.esc_at = 0.0
                continue
            if code in POWER_KEYS and value == 1:
                now = time.monotonic()
                if now - self.last < 0.5:  # one press can come from two devices at once
                    continue
                self.last = now
                self.push({'a': 'power', 'key': POWER_KEYS[code]})

    def run(self):
        import select
        scanned = 0.0
        while True:
            now = time.monotonic()
            if now - scanned > 10:  # Bluetooth remotes come and go
                scanned = now
                for path in self.devices():
                    if path not in self.fds:
                        try:
                            self.fds[path] = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
                        except OSError:
                            pass
            if not self.fds:
                time.sleep(5)
                continue
            try:
                ready, _, _ = select.select(list(self.fds.values()), [], [], 5)
            except (OSError, ValueError):
                ready = []
            for fd in ready:
                try:
                    data = os.read(fd, INPUT_EVENT.size * 64)
                except BlockingIOError:
                    continue
                except OSError:
                    data = b''
                if not data:  # the device went away
                    for path, f in list(self.fds.items()):
                        if f == fd:
                            del self.fds[path]
                    try:
                        os.close(fd)
                    except OSError:
                        pass
                    continue
                self.handle(data)


BT_MAC = re.compile(r'^[0-9A-F]{2}(?::[0-9A-F]{2}){5}$')


def parse_bt_devices(text):
    """The 'Device AA:BB:CC:DD:EE:FF Name' lines bluetoothctl lists."""
    out, seen = [], set()
    for line in (text or '').splitlines():
        m = re.match(r'^\s*Device ([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})\s*(.*)$', line)
        if m and m.group(1).upper() not in seen:
            seen.add(m.group(1).upper())
            out.append({'mac': m.group(1).upper(), 'name': m.group(2).strip() or m.group(1).upper()})
    return out


def parse_bt_info(text):
    """The useful lines of 'bluetoothctl info'."""
    info = {'paired': False, 'connected': False, 'trusted': False, 'icon': '', 'battery': None}
    for line in (text or '').splitlines():
        k, _, v = line.strip().partition(': ')
        v = v.strip()
        if k in ('Paired', 'Connected', 'Trusted'):
            info[k.lower()] = v == 'yes'
        elif k == 'Icon':
            info['icon'] = v
        elif k in ('Name', 'Alias') and v and 'name' not in info:
            info['name'] = v
        elif k == 'Battery Percentage':
            m = re.search(r'\((\d+)\)', v)
            if m:
                info['battery'] = int(m.group(1))
    return info


def bt_worked(code, out):
    out = out or ''
    if re.search(r'successful|Changing power \w+ succeeded|Device has been removed', out):
        return True
    return code == 0 and not re.search(r'Failed|Error|not available|Unable', out)


def friendly_bt(out):
    out = out or ''
    if re.search(r'Authentication(Failed|Canceled|Rejected)', out):
        return "It didn't pair. Put it in pairing mode again (its light flashing fast), then press Pair."
    if re.search(r'not available|DoesNotExist', out):
        return "That device isn't nearby any more. Look for devices again."
    if re.search(r'ConnectionAttemptFailed|Failed to connect|br-connection', out):
        return "It didn't connect. Is it switched on and close by?"
    if re.search(r'Blocked|rfkill|NotReady', out):
        return 'Bluetooth is switched off on this computer.'
    lines = [l for l in out.splitlines() if l.strip() and not l.startswith('[')]
    return (lines[-1] if lines else 'Bluetooth said no.')[:160]


def split_nm(line):
    """nmcli -t output: fields split by ':' with '\\:' meaning a real colon."""
    out, cur, i = [], '', 0
    while i < len(line):
        ch = line[i]
        if ch == '\\' and i + 1 < len(line):
            cur += line[i + 1]
            i += 2
            continue
        if ch == ':':
            out.append(cur)
            cur = ''
        else:
            cur += ch
        i += 1
    out.append(cur)
    return out


def friendly_nm(text):
    t = text or ''
    if 'name and password' in t:
        return t
    if 'Secrets were required' in t or 'password' in t.lower() or 'psk: property is invalid' in t:
        return 'That password didn\'t work.'
    if 'key-mgmt' in t:
        return 'DiceOS couldn\'t tell what kind of password this network takes. Try again; if it still won\'t join, restart the computer.'
    if 'No network with SSID' in t:
        return 'That network isn\'t in range.'
    return t.replace('Error: ', '') or 'It didn\'t connect.'


# ---------------------------------------------------------------------------
# files: only inside your home folder and plugged-in drives

class Files:
    def __init__(self, user):
        self.user = user
        self.home = os.path.realpath(pwd.getpwnam(user).pw_dir) if user != 'root' or os.getuid() == 0 else os.path.expanduser('~')
        self.roots = [self.home, '/media', '/mnt', '/Volumes']
        if WINDOWS:  # (paths with /, like everywhere else in Dice; USB sticks are drives of their own)
            self.home = dicewin.fwd(self.home)
            self.roots = [self.home] + dicewin.drive_roots()

    def resolve(self, path):
        path = (path or '~').strip()
        if path == '~' or path.startswith('~/') or (WINDOWS and path.startswith('~\\')):
            path = self.home + path[1:]
        if not os.path.isabs(path):
            path = os.path.join(self.home, path)
        real = os.path.realpath(path)
        if WINDOWS:
            real = dicewin.fwd(real)
            for r in self.roots:
                if dicewin.under(real, r):
                    return real
            raise PermissionError('Dice can only open things in your home folder and on USB drives.')
        for r in self.roots:
            if real == r or real.startswith(r.rstrip('/') + '/'):
                return real
        raise PermissionError('DiceOS can only open things in your home folder and on plugged-in drives.')

    def show(self, real):
        if WINDOWS:
            real = dicewin.fwd(real)
            return '~' + real[len(self.home):] if dicewin.under(real, self.home) else real
        return '~' + real[len(self.home):] if real == self.home or real.startswith(self.home + '/') else real

    def chown(self, path):
        if os.getuid() == 0 and self.user != 'root':
            pw = pwd.getpwnam(self.user)
            try:
                os.chown(path, pw.pw_uid, pw.pw_gid)
            except OSError:
                pass

    def list(self, path):
        real = self.resolve(path)
        items = []
        with os.scandir(real) as it:
            for e in it:
                if e.name.startswith('.'):
                    continue
                try:
                    st = e.stat()
                    if WINDOWS and getattr(st, 'st_file_attributes', 0) & 0x6:  # hidden or system (NTUSER.DAT, desktop.ini…)
                        continue
                    items.append({'name': e.name, 'dir': e.is_dir(), 'size': st.st_size, 'mtime': int(st.st_mtime)})
                except OSError:
                    continue
        items.sort(key=lambda x: (not x['dir'], x['name'].lower()))
        drives = dicewin.drives() if WINDOWS else []
        for base in () if WINDOWS else ('/media', '/mnt'):
            if os.path.isdir(base):
                for root, dirs, _ in os.walk(base):
                    for d in dirs:
                        p = os.path.join(root, d)
                        if os.path.ismount(p):
                            drives.append({'name': d, 'path': p})
                    if root.count('/') > 2:
                        dirs[:] = []
        return {'path': self.show(real), 'real': real, 'home': self.home, 'items': items, 'drives': drives}

    SKIP = {'node_modules', '__pycache__', 'snap', 'venv', '.venv'}

    def tree(self, path, limit=5000):
        """Every file under a folder (for Dice Cloud's folder on this computer): its path inside the
        folder, size and time. Hidden things and half-written files are left out."""
        real = self.resolve(path)
        if not os.path.isdir(real):
            os.makedirs(real, exist_ok=True)
            self.chown(real)
        out = []
        for root, dirs, files in os.walk(real):
            dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in self.SKIP and not os.path.islink(os.path.join(root, d)))
            for n in sorted(files):
                if n.startswith('.') or n.endswith('.dice-part'):
                    continue
                p = os.path.join(root, n)
                try:
                    st = os.lstat(p)
                except OSError:
                    continue
                if not stat.S_ISREG(st.st_mode):
                    continue
                out.append({'path': os.path.relpath(p, real), 'size': st.st_size, 'mtime': int(st.st_mtime)})
                if len(out) >= limit:
                    return {'ok': True, 'path': self.show(real), 'files': out, 'more': True}
        return {'ok': True, 'path': self.show(real), 'files': out, 'more': False}

    def find(self, query, limit=20, budget=6000):
        """Files and folders in your home folder whose names contain the words, best first
        (for the Dice Bar). Hidden folders and the usual heavy ones are skipped, links aren't
        followed, and it stops after looking at a few thousand things."""
        words = [w for w in (query or '').lower().split() if w][:4]
        if not words:
            return []
        found, seen = [], 0
        for root, dirs, names in os.walk(self.home, followlinks=False):
            dirs[:] = sorted(d for d in dirs if not d.startswith('.') and d not in self.SKIP)
            if root.count(os.sep) - self.home.count(os.sep) >= 6:
                dirs[:] = []
            for n, is_dir in [(d, True) for d in dirs] + [(f, False) for f in names if not f.startswith('.')]:
                seen += 1
                low = n.lower()
                if all(w in low for w in words):
                    full = os.path.join(root, n)
                    score = (0 if low.startswith(words[0]) else 1, full.count(os.sep), len(n))
                    found.append((score, {'name': n, 'path': self.show(full), 'dir': is_dir}))
            if seen > budget:
                break
        found.sort(key=lambda x: x[0])
        return [f for _, f in found[:limit]]

    def mkdir(self, path):
        real = self.resolve(path)
        os.makedirs(real, exist_ok=False)
        self.chown(real)

    def rename(self, path, to):
        src = self.resolve(path)
        if '/' in to or not to.strip() or to in ('.', '..') or (WINDOWS and re.search(r'[\\\\:*?"<>|]', to)):
            raise ValueError('That name won\'t work.')
        dst = os.path.join(os.path.dirname(src), to.strip())
        self.resolve(dst)
        if os.path.exists(dst):
            raise FileExistsError('Something called %s is already there.' % to)
        os.rename(src, dst)

    # The Trash is the usual one for Linux (the freedesktop.org one): the thing goes in
    # Trash/files, and a little .trashinfo note in Trash/info says where it came from and
    # when, so it can go back (and other Linux apps understand it too).
    def bin(self):
        base = os.path.join(self.home, '.local', 'share', 'Trash')
        for d in ('files', 'info'):
            os.makedirs(os.path.join(base, d), exist_ok=True)
        if WINDOWS:
            base = dicewin.fwd(base)
            return base + '/files', base + '/info'
        return os.path.join(base, 'files'), os.path.join(base, 'info')

    @staticmethod
    def free_name(folder, name):
        stem, ext = os.path.splitext(name)
        if name.startswith('.') and not ext:
            stem, ext = name, ''
        dst, n = os.path.join(folder, name), 1
        while os.path.lexists(dst):
            n += 1
            dst = os.path.join(folder, '%s (%d)%s' % (stem, n, ext))
        return dst

    def trash(self, path):
        src = self.resolve(path)
        if src == self.home:
            raise PermissionError('DiceOS won\'t put your whole home folder in the Trash.')
        files_dir, info_dir = self.bin()
        if src == files_dir or src.startswith(files_dir + '/'):
            raise PermissionError('That\'s already in the Trash.')
        dst = self.free_name(files_dir, os.path.basename(src))
        with open(os.path.join(info_dir, os.path.basename(dst) + '.trashinfo'), 'w') as f:
            f.write('[Trash Info]\nPath=%s\nDeletionDate=%s\n' % (urllib.parse.quote(src), time.strftime('%Y-%m-%dT%H:%M:%S')))
        shutil.move(src, dst)
        return os.path.basename(dst)

    def trash_info(self, name):
        _, info_dir = self.bin()
        out = {}
        try:
            with open(os.path.join(info_dir, name + '.trashinfo')) as f:
                for line in f:
                    k, _, v = line.strip().partition('=')
                    if k == 'Path':
                        out['from'] = urllib.parse.unquote(v)
                    elif k == 'DeletionDate':
                        try:
                            out['at'] = int(time.mktime(time.strptime(v[:19], '%Y-%m-%dT%H:%M:%S')))
                        except ValueError:
                            pass
        except OSError:
            pass
        return out

    @staticmethod
    def size_of(path):
        if not os.path.isdir(path) or os.path.islink(path):
            try:
                return os.lstat(path).st_size
            except OSError:
                return 0
        total = 0
        for root, _, names in os.walk(path):
            for n in names:
                try:
                    total += os.lstat(os.path.join(root, n)).st_size
                except OSError:
                    pass
        return total

    def trash_list(self):
        files_dir, _ = self.bin()
        items = []
        for e in os.scandir(files_dir):
            info = self.trash_info(e.name)
            try:
                mtime = int(e.stat(follow_symlinks=False).st_mtime)
            except OSError:
                mtime = 0
            frm = info.get('from', '')
            items.append({'name': e.name, 'dir': e.is_dir(follow_symlinks=False), 'size': self.size_of(e.path), 'mtime': info.get('at', mtime),
                          'from': self.show(frm) if frm else ''})
        items.sort(key=lambda x: -x['mtime'])
        return items

    def in_bin(self, name):
        files_dir, _ = self.bin()
        if not name or '/' in name or name in ('.', '..'):
            raise ValueError('That isn\'t in the Trash.')
        p = os.path.join(files_dir, name)
        if not os.path.lexists(p):
            raise FileNotFoundError('That isn\'t in the Trash any more.')
        return p

    def restore(self, name):
        src = self.in_bin(name)
        frm = self.trash_info(name).get('from') or os.path.join(self.home, name)
        folder = os.path.dirname(frm)
        try:
            folder = self.resolve(folder)
        except PermissionError:
            folder = self.home
        if not os.path.isdir(folder):
            folder = self.home  # its folder's gone: it comes back to Home
        dst = self.free_name(folder, os.path.basename(frm))
        shutil.move(src, dst)
        try:
            os.remove(os.path.join(self.bin()[1], name + '.trashinfo'))
        except OSError:
            pass
        return self.show(dst)

    def forget(self, name=None):
        """Gone for good: one thing from the Trash, or (no name) all of it."""
        files_dir, info_dir = self.bin()
        names = [name] if name else os.listdir(files_dir)
        for n in names:
            p = self.in_bin(n)
            if os.path.isdir(p) and not os.path.islink(p):
                shutil.rmtree(p)
            else:
                os.remove(p)
            try:
                os.remove(os.path.join(info_dir, n + '.trashinfo'))
            except OSError:
                pass
        return len(names)

    def move(self, path, to_dir):
        src, dst_dir = self.resolve(path), self.resolve(to_dir)
        if not os.path.isdir(dst_dir):
            raise NotADirectoryError('That folder isn\'t there.')
        if dst_dir == src or dst_dir.startswith(src + '/'):
            raise ValueError('A folder can\'t go inside itself.')
        if os.path.dirname(src) == dst_dir:
            return self.show(src)
        dst = os.path.join(dst_dir, os.path.basename(src))
        if os.path.lexists(dst):
            raise FileExistsError('Something called %s is already there.' % os.path.basename(src))
        shutil.move(src, dst)
        return self.show(dst)

    def usage(self):
        u = shutil.disk_usage(self.home)
        return {'used': u.used, 'quota': u.total, 'free': u.free, 'trash': self.size_of(self.bin()[0])}

    def copy(self, path, to_dir):
        src, dst_dir = self.resolve(path), self.resolve(to_dir)
        if dst_dir == src or dst_dir.startswith(src + '/'):
            raise ValueError('A folder can\'t go inside itself.')
        dst = os.path.join(dst_dir, os.path.basename(src))
        if os.path.dirname(src) == dst_dir:  # a copy next to it
            stem, ext = os.path.splitext(os.path.basename(src))
            dst = self.free_name(dst_dir, stem + ' copy' + ext)
        elif os.path.exists(dst):
            raise FileExistsError('Something with that name is already there.')
        (shutil.copytree if os.path.isdir(src) else shutil.copy2)(src, dst)
        for root, dirs, names in os.walk(dst) if os.path.isdir(dst) else [(os.path.dirname(dst), [], [os.path.basename(dst)])]:
            for n in dirs + names:
                self.chown(os.path.join(root, n))
        self.chown(dst)
        return self.show(dst)

    def write(self, path, data, mtime=None, make_dirs=False):
        real = self.resolve(path)
        if os.path.isdir(real):
            raise IsADirectoryError('That\'s a folder.')
        if make_dirs:  # (Dice Cloud's folder on this computer: its folders come as their files do)
            parent = os.path.dirname(real)
            if not os.path.isdir(parent):
                os.makedirs(parent, exist_ok=True)
                d = parent
                while d.startswith(self.home + os.sep) and d != self.home:
                    self.chown(d)
                    d = os.path.dirname(d)
        tmp = real + '.dice-part'
        with open(tmp, 'wb') as f:
            f.write(data)
        os.replace(tmp, real)
        if mtime:
            os.utime(real, (mtime, mtime))
        self.chown(real)
        return {'ok': True, 'mtime': int(os.stat(real).st_mtime), 'size': len(data)}


# ---------------------------------------------------------------------------
# ---- DiceLink: this PC from anywhere ------------------------------------------------------------
# DiceWeb's DiceLink app shows the screen to your laptop (WebRTC) and does the rest here:
#   the keys and the mouse from the laptop, typed into DiceOS through a virtual keyboard and mouse (uinput),
#   Wake-on-LAN: this PC's network card and whether it listens for it, and waking another PC (for a
#   laptop far away that rang the doorbell; DiceWeb hears it at the website and asks here).

# Linux key numbers (linux/input-event-codes.h), by the name a browser gives each key (KeyboardEvent.code)
LINK_KEYS = {
    'Escape': 1, 'Digit1': 2, 'Digit2': 3, 'Digit3': 4, 'Digit4': 5, 'Digit5': 6, 'Digit6': 7, 'Digit7': 8, 'Digit8': 9, 'Digit9': 10, 'Digit0': 11,
    'Minus': 12, 'Equal': 13, 'Backspace': 14, 'Tab': 15, 'KeyQ': 16, 'KeyW': 17, 'KeyE': 18, 'KeyR': 19, 'KeyT': 20, 'KeyY': 21, 'KeyU': 22, 'KeyI': 23,
    'KeyO': 24, 'KeyP': 25, 'BracketLeft': 26, 'BracketRight': 27, 'Enter': 28, 'ControlLeft': 29, 'KeyA': 30, 'KeyS': 31, 'KeyD': 32, 'KeyF': 33,
    'KeyG': 34, 'KeyH': 35, 'KeyJ': 36, 'KeyK': 37, 'KeyL': 38, 'Semicolon': 39, 'Quote': 40, 'Backquote': 41, 'ShiftLeft': 42, 'Backslash': 43,
    'KeyZ': 44, 'KeyX': 45, 'KeyC': 46, 'KeyV': 47, 'KeyB': 48, 'KeyN': 49, 'KeyM': 50, 'Comma': 51, 'Period': 52, 'Slash': 53, 'ShiftRight': 54,
    'NumpadMultiply': 55, 'AltLeft': 56, 'Space': 57, 'CapsLock': 58, 'F1': 59, 'F2': 60, 'F3': 61, 'F4': 62, 'F5': 63, 'F6': 64, 'F7': 65, 'F8': 66,
    'F9': 67, 'F10': 68, 'NumLock': 69, 'ScrollLock': 70, 'Numpad7': 71, 'Numpad8': 72, 'Numpad9': 73, 'NumpadSubtract': 74, 'Numpad4': 75,
    'Numpad5': 76, 'Numpad6': 77, 'NumpadAdd': 78, 'Numpad1': 79, 'Numpad2': 80, 'Numpad3': 81, 'Numpad0': 82, 'NumpadDecimal': 83,
    'IntlBackslash': 86, 'F11': 87, 'F12': 88, 'NumpadEnter': 96, 'ControlRight': 97, 'NumpadDivide': 98, 'PrintScreen': 99, 'AltRight': 100,
    'Home': 102, 'ArrowUp': 103, 'PageUp': 104, 'ArrowLeft': 105, 'ArrowRight': 106, 'End': 107, 'ArrowDown': 108, 'PageDown': 109,
    'Insert': 110, 'Delete': 111, 'AudioVolumeMute': 113, 'AudioVolumeDown': 114, 'AudioVolumeUp': 115, 'Pause': 119, 'MetaLeft': 125,
    'MetaRight': 126, 'ContextMenu': 127, 'MediaPlayPause': 164, 'MediaTrackNext': 163, 'MediaTrackPrevious': 165, 'MediaStop': 166,
}
# typing a whole paragraph: each character as a key (and Shift), on a US keyboard
_LINK_PLAIN = dict(zip('abcdefghijklmnopqrstuvwxyz', ['Key' + c for c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ']))
_LINK_PLAIN.update({'1': 'Digit1', '2': 'Digit2', '3': 'Digit3', '4': 'Digit4', '5': 'Digit5', '6': 'Digit6', '7': 'Digit7', '8': 'Digit8', '9': 'Digit9', '0': 'Digit0',
                    ' ': 'Space', '\n': 'Enter', '\t': 'Tab', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', ';': 'Semicolon', "'": 'Quote',
                    '`': 'Backquote', '\\': 'Backslash', ',': 'Comma', '.': 'Period', '/': 'Slash'})
_LINK_SHIFT = dict(zip('ABCDEFGHIJKLMNOPQRSTUVWXYZ', ['Key' + c for c in 'ABCDEFGHIJKLMNOPQRSTUVWXYZ']))
_LINK_SHIFT.update({'!': 'Digit1', '@': 'Digit2', '#': 'Digit3', '$': 'Digit4', '%': 'Digit5', '^': 'Digit6', '&': 'Digit7', '*': 'Digit8', '(': 'Digit9', ')': 'Digit0',
                    '_': 'Minus', '+': 'Equal', '{': 'BracketLeft', '}': 'BracketRight', ':': 'Semicolon', '"': 'Quote', '~': 'Backquote', '|': 'Backslash',
                    '<': 'Comma', '>': 'Period', '?': 'Slash'})
EV_SYN, EV_KEY, EV_REL, EV_ABS = 0, 1, 2, 3
BTN_LEFT, BTN_RIGHT, BTN_MIDDLE = 0x110, 0x111, 0x112
REL_HWHEEL, REL_WHEEL, REL_WHEEL_HI_RES, REL_HWHEEL_HI_RES = 6, 8, 11, 12
UI_SET_EVBIT, UI_SET_KEYBIT, UI_SET_RELBIT, UI_SET_ABSBIT, UI_DEV_CREATE, UI_DEV_DESTROY = 0x40045564, 0x40045565, 0x40045566, 0x40045567, 0x5501, 0x5502
ABS_MAX = 32767


def wol_packet(mac):
    """Wake-on-LAN's "magic packet": six 0xFF bytes, then the MAC address sixteen times."""
    raw = bytes.fromhex(re.sub(r'[^0-9a-fA-F]', '', mac or ''))
    if len(raw) != 6:
        raise ValueError('That isn\'t a network card\'s address (like a4:bb:6d:12:34:56).')
    return b'\xff' * 6 + raw * 16


def link_text_keys(text):
    """A paragraph as key presses: [(code, shift)], skipping what a US keyboard can't type."""
    out = []
    for ch in str(text)[:2000]:
        if ch in _LINK_PLAIN:
            out.append((_LINK_PLAIN[ch], False))
        elif ch in _LINK_SHIFT:
            out.append((_LINK_SHIFT[ch], True))
    return out


class LinkInput:
    """A virtual mouse (pointing anywhere on the screen at once, like a tablet) and keyboard."""

    def __init__(self, dev='/dev/uinput'):
        self.dev = dev
        self.mouse = self.keys = None
        self.held = set()
        self.wheel = [0.0, 0.0]

    @staticmethod
    def available(dev='/dev/uinput'):
        return os.path.exists(dev) and os.access(dev, os.W_OK)

    def _make(self, name, setup):
        import fcntl
        fd = os.open(self.dev, os.O_WRONLY | os.O_NONBLOCK)
        try:
            setup(fd, fcntl)
            absmax = [0] * 64
            absmin = [0] * 64
            if name.endswith('pointer'):
                absmax[0] = absmax[1] = ABS_MAX
            # struct uinput_user_dev: name[80], input_id (bustype, vendor, product, version), ff_effects_max, absmax/min/fuzz/flat[64]
            data = struct.pack('80sHHHHi', name.encode()[:79], 0x06, 0x1d1c, 0x4c4b, 1, 0) + struct.pack('64i', *absmax) + struct.pack('64i', *absmin) + struct.pack('64i', *([0] * 64)) * 2
            os.write(fd, data)
            fcntl.ioctl(fd, UI_DEV_CREATE)
        except OSError:
            os.close(fd)
            raise
        return fd

    def open(self):
        if self.mouse is not None:
            return
        if not os.path.exists(self.dev):
            run(['modprobe', 'uinput'])
        def mouse(fd, fcntl):
            for ev in (EV_KEY, EV_ABS, EV_REL, EV_SYN):
                fcntl.ioctl(fd, UI_SET_EVBIT, ev)
            for b in (BTN_LEFT, BTN_RIGHT, BTN_MIDDLE):
                fcntl.ioctl(fd, UI_SET_KEYBIT, b)
            for a in (0, 1):
                fcntl.ioctl(fd, UI_SET_ABSBIT, a)
            for r in (REL_WHEEL, REL_HWHEEL, REL_WHEEL_HI_RES, REL_HWHEEL_HI_RES):
                fcntl.ioctl(fd, UI_SET_RELBIT, r)
        def keyboard(fd, fcntl):
            for ev in (EV_KEY, EV_SYN):
                fcntl.ioctl(fd, UI_SET_EVBIT, ev)
            for k in sorted(set(LINK_KEYS.values())):
                fcntl.ioctl(fd, UI_SET_KEYBIT, k)
        self.mouse = self._make('DiceLink pointer', mouse)
        self.keys = self._make('DiceLink keyboard', keyboard)

    def _emit(self, fd, events):
        now = time.time()
        sec, usec = int(now), int((now % 1) * 1e6)
        data = b''.join(struct.pack('llHHi', sec, usec, t, c, v) for t, c, v in events + [(EV_SYN, 0, 0)])
        os.write(fd, data)

    def handle(self, m):
        """One message from the laptop: {t: m|b|w|k|txt, ...}."""
        t = m.get('t')
        if t in ('m', 'b') and m.get('x') is not None:
            x = int(max(0.0, min(1.0, float(m.get('x', 0)))) * ABS_MAX)
            y = int(max(0.0, min(1.0, float(m.get('y', 0)))) * ABS_MAX)
            self._emit(self.mouse, [(EV_ABS, 0, x), (EV_ABS, 1, y)])
        if t == 'b':
            btn = (BTN_LEFT, BTN_MIDDLE, BTN_RIGHT)[int(m.get('b', 0)) % 3]
            self._emit(self.mouse, [(EV_KEY, btn, 1 if m.get('d') else 0)])
        elif t == 'w':
            # browsers count in pixels: 120 hi-res units are one notch (about 100 pixels)
            dy, dx = -float(m.get('dy', 0)), float(m.get('dx', 0))
            ev = []
            if dy:
                ev.append((EV_REL, REL_WHEEL_HI_RES, int(dy * 1.2)))
                self.wheel[1] += dy
                notches = int(self.wheel[1] / 100)
                if notches:
                    ev.append((EV_REL, REL_WHEEL, notches))
                    self.wheel[1] -= notches * 100
            if dx:
                ev.append((EV_REL, REL_HWHEEL_HI_RES, int(dx * 1.2)))
                self.wheel[0] += dx
                notches = int(self.wheel[0] / 100)
                if notches:
                    ev.append((EV_REL, REL_HWHEEL, notches))
                    self.wheel[0] -= notches * 100
            if ev:
                self._emit(self.mouse, ev)
        elif t == 'k':
            code = LINK_KEYS.get(str(m.get('c', '')))
            if code is None:
                return
            d = int(m.get('d', 0))
            if d == 0:
                self.held.discard(code)
            else:
                self.held.add(code)
            self._emit(self.keys, [(EV_KEY, code, d)])
        elif t == 'txt':
            shift = LINK_KEYS['ShiftLeft']
            for name, up in link_text_keys(m.get('s', '')):
                k = LINK_KEYS[name]
                self._emit(self.keys, ([(EV_KEY, shift, 1)] if up else []) + [(EV_KEY, k, 1)])
                self._emit(self.keys, [(EV_KEY, k, 0)] + ([(EV_KEY, shift, 0)] if up else []))
                time.sleep(0.004)

    def close(self):
        import fcntl
        # nothing stays held down when the laptop goes
        for code in list(self.held):
            try:
                self._emit(self.keys, [(EV_KEY, code, 0)])
            except OSError:
                pass
        self.held.clear()
        for fd in (self.mouse, self.keys):
            if fd is not None:
                try:
                    fcntl.ioctl(fd, UI_DEV_DESTROY)
                except OSError:
                    pass
                os.close(fd)
        self.mouse = self.keys = None


class Doorbell:
    """DiceLink's doorbell, listened for by Prism itself. The desktop's page listens too, but Chromium
    can slow a page right down while the screen is off, and "off like a TV" is exactly when the
    doorbell matters. The page tells Prism which mailbox is this PC's (only its address, never the
    pairing code) and which PCs this device helps wake (their mailbox and network card)."""
    MAILBOX = re.compile(r'^[0-9a-f]{32}$')

    def __init__(self, asleep, wake, wol, push):
        self.asleep, self.wake, self.wol, self.push = asleep, wake, wol, push
        self.host, self.helps, self.hid, self.hub = '', [], '', 'https://djp7.pythonanywhere.com'
        self.lock = threading.Lock()
        self.thread = None
        self.next_host = 0.0
        self.next_help = 0.0

    def set(self, b):
        host = str(b.get('host') or '')
        hub = str(b.get('hub') or self.hub).rstrip('/')
        u = urllib.parse.urlsplit(hub)
        local = u.scheme == 'http' and u.hostname in ('127.0.0.1', 'localhost')  # (a copy of the website, for trying things out)
        if (host and not self.MAILBOX.match(host)) or not (u.scheme == 'https' or local) or not u.hostname or u.path or u.query:
            return {'ok': False, 'error': 'That doesn\'t look like DiceLink.'}
        helps = []
        for h in (b.get('helpers') or [])[:8]:
            if isinstance(h, dict) and self.MAILBOX.match(str(h.get('id') or '')) and re.fullmatch(r'([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}', str(h.get('mac') or '')):
                old = next((x for x in self.helps if x['id'] == h['id']), None)
                helps.append({'id': h['id'], 'mac': h['mac'], 'name': str(h.get('name') or 'a PC')[:40], 'last': old['last'] if old else None})
        hid = str(b.get('hid') or '')
        if helps and not re.fullmatch(r'[A-Za-z0-9_-]{4,24}', hid):
            return {'ok': False, 'error': 'That doesn\'t look like DiceLink.'}
        with self.lock:
            self.host, self.helps, self.hid, self.hub = host, helps, hid, hub
            self.next_host = self.next_help = 0.0
            if (host or helps) and not (self.thread and self.thread.is_alive()):
                self.thread = threading.Thread(target=self.loop, daemon=True)
                self.thread.start()
        return {'ok': True}

    def get(self, path):
        req = urllib.request.Request(self.hub + path, headers={'User-Agent': 'DiceOS/' + VERSION, 'Accept': 'application/json'})
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read(64 * 1024))

    def check(self, now=None):
        """One look at the doorbells; returns what it did (for the tests)."""
        now = now or time.time()
        did = []
        with self.lock:
            host, helps, hid = self.host, list(self.helps), self.hid
        # this PC's own doorbell, while it's "off" like a TV (the page handles it while it's on)
        if host and self.asleep() and now >= self.next_host:
            self.next_host = now + 6
            try:
                st = self.get('/dice/link/%s/state' % host)
                if st.get('wake'):
                    self.wake()
                    self.push({'link': {'t': 'rang', 'at': int(st.get('at') or 0)}})
                    did.append('rang')
            except (OSError, ValueError, urllib.error.URLError):
                pass
        # PCs this device helps wake: one that's really off gets a Wake-on-LAN packet
        if helps and now >= self.next_help:
            self.next_help = now + 10
            for h in helps:
                try:
                    r = self.get('/dice/link/%s/wake?helper=%s' % (h['id'], hid))
                except (OSError, ValueError, urllib.error.URLError):
                    continue
                at = int(r.get('at') or 0)
                if r.get('wake') and at and at != h['last'] and not (r.get('on') and not r.get('asleep')):
                    h['last'] = at
                    self.wol(h['mac'])
                    self.push({'link': {'t': 'woke', 'mac': h['mac'], 'name': h['name'], 'at': at}})
                    did.append('woke:' + h['mac'])
        return did

    def loop(self):
        while True:
            with self.lock:
                if not self.host and not self.helps:
                    self.thread = None
                    return
            self.check()
            time.sleep(2)


class LinkHost:
    """This PC's network card, for Wake-on-LAN, and waking other PCs."""

    def __init__(self, net='/sys/class/net'):
        self.net = net

    def card(self):
        """The wired network card if there is one (Wake-on-LAN needs a cable), else the one in use."""
        found = []
        try:
            names = sorted(os.listdir(self.net))
        except OSError:
            names = []
        for name in names:
            base = os.path.join(self.net, name)
            if name == 'lo' or not os.path.exists(os.path.join(base, 'device')):
                continue
            mac = read(os.path.join(base, 'address'), '').strip()
            if not mac or mac == '00:00:00:00:00:00':
                continue
            wired = not os.path.exists(os.path.join(base, 'wireless')) and not os.path.exists(os.path.join(base, 'phy80211'))
            up = read(os.path.join(base, 'operstate'), '').strip() == 'up'
            found.append((not wired, not up, name, mac, wired))
        if not found:
            return None
        found.sort()
        _, _, name, mac, wired = found[0]
        return {'iface': name, 'mac': mac, 'wired': wired}

    def state(self):
        c = self.card()
        out = {'ok': True, 'input': LinkInput.available() or os.path.exists('/dev/uinput') or os.getuid() == 0, 'card': c, 'wol': 'unknown'}
        if c and shutil.which('ethtool'):
            try:
                r = subprocess.run(['ethtool', c['iface']], capture_output=True, text=True, timeout=4)
                m = re.search(r'^\s*Wake-on:\s*(\S+)', r.stdout, re.M)
                s = re.search(r'^\s*Supports Wake-on:\s*(\S+)', r.stdout, re.M)
                if m:
                    out['wol'] = 'on' if 'g' in m.group(1) else 'off'
                if s and 'g' not in s.group(1):
                    out['wol'] = 'unsupported'
            except (OSError, subprocess.SubprocessError):
                pass
        return out

    def wol_on(self):
        c = self.card()
        if not c:
            return {'ok': False, 'error': 'No network card found.'}
        if not shutil.which('ethtool'):
            return {'ok': False, 'error': 'ethtool isn\'t installed (sudo apt install ethtool).'}
        code, _ = run(['ethtool', '-s', c['iface'], 'wol', 'g'])
        return {'ok': code == 0, 'error': None if code == 0 else 'This network card won\'t listen for Wake-on-LAN. Turn it on in the BIOS (Wake on LAN, or Power on by PCI-E).'}

    def wake(self, mac, ip=None):
        """Send the magic packet to every network this computer is on, a few times."""
        import socket as so
        pkt = wol_packet(mac)
        sent = 0
        targets = ['255.255.255.255']
        if ip and re.fullmatch(r'\d+\.\d+\.\d+\.\d+', str(ip)):
            targets.append(str(ip))
        for addr in self.broadcasts():
            if addr not in targets:
                targets.append(addr)
        s = so.socket(so.AF_INET, so.SOCK_DGRAM)
        try:
            s.setsockopt(so.SOL_SOCKET, so.SO_BROADCAST, 1)
            for _ in range(3):
                for t in targets:
                    for port in (9, 7):
                        try:
                            s.sendto(pkt, (t, port))
                            sent += 1
                        except OSError:
                            pass
                time.sleep(0.15)
        finally:
            s.close()
        return {'ok': sent > 0, 'sent': sent}

    def broadcasts(self):
        out = []
        try:
            r = subprocess.run(['ip', '-4', '-o', 'addr', 'show'], capture_output=True, text=True, timeout=3)
            for m in re.finditer(r'\bbrd\s+(\d+\.\d+\.\d+\.\d+)', r.stdout):
                if m.group(1) not in out:
                    out.append(m.group(1))
        except (OSError, subprocess.SubprocessError):
            pass
        return out


def link_input_session(sock, inp):
    """The laptop's keys and mouse, a JSON message per WebSocket frame, until it goes."""
    try:
        inp.open()
    except OSError as e:
        sock.sendall(ws_frame(json.dumps({'ok': False, 'error': 'DiceOS can\'t make a virtual keyboard here (%s).' % e.strerror}).encode(), 0x1))
        return
    sock.sendall(ws_frame(b'{"ok":true}', 0x1))
    try:
        while True:
            op, data = ws_read(sock)
            if op is None or op == 0x8:
                break
            if op == 0x9:
                sock.sendall(ws_frame(data, 0xA))
                continue
            if op not in (0x1, 0x2):
                continue
            try:
                m = json.loads(data.decode('utf-8'))
            except ValueError:
                continue
            if isinstance(m, dict):
                try:
                    inp.handle(m)
                except (OSError, ValueError, TypeError):
                    pass
    finally:
        inp.close()


# a real Terminal: a shell in a pseudo-terminal, over a WebSocket

WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'


def ws_accept(key):
    return base64.b64encode(hashlib.sha1((key + WS_GUID).encode()).digest()).decode()


def ws_frame(payload, opcode=0x2):
    head = bytes([0x80 | opcode])
    n = len(payload)
    if n < 126:
        head += bytes([n])
    elif n < 65536:
        head += bytes([126]) + struct.pack('>H', n)
    else:
        head += bytes([127]) + struct.pack('>Q', n)
    return head + payload


def ws_read(sock):
    """One frame from the browser: (opcode, payload), or (None, None) when it's gone."""
    def need(n):
        buf = b''
        while len(buf) < n:
            chunk = sock.recv(n - len(buf))
            if not chunk:
                return None
            buf += chunk
        return buf
    h = need(2)
    if not h:
        return None, None
    op, n, masked = h[0] & 0x0F, h[1] & 0x7F, h[1] & 0x80
    if n == 126:
        n = struct.unpack('>H', need(2))[0]
    elif n == 127:
        n = struct.unpack('>Q', need(8))[0]
    if n > 4 * 1024 * 1024:
        return None, None
    mask = need(4) if masked else b'\0\0\0\0'
    data = need(n) if n else b''
    if data is None or mask is None:
        return None, None
    return op, bytes(b ^ mask[i % 4] for i, b in enumerate(data))


def shell_ended(pid, wait=1.0):
    """How a shell that has just ended ended, in words."""
    end = time.monotonic() + wait
    while True:
        try:
            done, status = os.waitpid(pid, os.WNOHANG)
        except ChildProcessError:
            return 'stopped as soon as it started'
        if done:
            if os.WIFSIGNALED(status):
                return 'was stopped as soon as it started (signal %d)' % os.WTERMSIG(status)
            return 'stopped as soon as it started (code %d)' % os.WEXITSTATUS(status)
        if time.monotonic() > end:
            return 'stopped answering as soon as it started'
        time.sleep(0.05)


def pty_session(sock, user, cols, rows):
    import fcntl
    import pty
    import termios
    # work everything out before forking: the child only makes plain system calls
    switch = os.getuid() == 0 and user != 'root'
    env = user_env(user) if switch else dict(os.environ, TERM='xterm-256color', COLORTERM='truecolor')
    shell = env.get('SHELL') or '/bin/bash'
    if not os.path.exists(shell):
        shell = '/bin/sh'
    ids = None
    if switch:
        import grp
        pw = pwd.getpwnam(user)
        groups = sorted({g.gr_gid for g in grp.getgrall() if user in g.gr_mem} | {pw.pw_gid})
        ids = (pw.pw_uid, pw.pw_gid, groups)
    home = env.get('HOME', '/')
    pid, fd = pty.fork()
    if pid == 0:  # the shell
        try:
            if ids:
                os.setgroups(ids[2])
                os.setgid(ids[1])
                os.setuid(ids[0])
            os.chdir(home if os.path.isdir(home) else '/')
            os.execve(shell, [shell, '-l'], env)
        except BaseException as e:  # noqa: BLE001 - say why on the Terminal's screen (it's this process's stderr)
            try:
                os.write(2, ('\r\nThe shell (%s) couldn\'t start: %s\r\n' % (shell, e)).encode())
            except OSError:
                pass
        finally:
            os._exit(1)

    def size(c, r):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
    size(cols, rows)
    alive = [True]
    began = time.monotonic()

    def pump():
        while alive[0]:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            try:
                sock.sendall(ws_frame(data))
            except OSError:
                break
        if alive[0] and time.monotonic() - began < 5:
            # the shell ended by itself as soon as it started: say so, with how it ended, instead of just
            # "The shell has closed" (and in Prism's log, journalctl -u dice)
            why = shell_ended(pid)
            sys.stderr.write('prism: the Terminal\'s shell (%s, as %s) %s\n' % (shell, user, why))
            try:
                sock.sendall(ws_frame(('\r\n[The shell (%s) %s.]\r\n' % (shell, why)).encode()))
            except OSError:
                pass
        alive[0] = False
        try:
            sock.sendall(ws_frame(b'\x03\xe8', 0x8))
        except OSError:
            pass
    t = threading.Thread(target=pump, daemon=True)
    t.start()
    try:
        while alive[0]:
            op, data = ws_read(sock)
            if op is None or op == 0x8:
                break
            if op == 0x9:
                sock.sendall(ws_frame(data, 0xA))
            elif op == 0x1:  # text: a control message, like a new size
                try:
                    msg = json.loads(data.decode())
                    if msg.get('resize'):
                        size(int(msg['resize'][0]), int(msg['resize'][1]))
                except (ValueError, KeyError, TypeError):
                    pass
            elif op == 0x2:  # binary: what you typed
                os.write(fd, data)
    finally:
        alive[0] = False
        try:
            os.kill(pid, signal.SIGHUP)
        except OSError:
            pass
        try:
            os.waitpid(pid, 0)
        except ChildProcessError:
            pass
        os.close(fd)


# ---------------------------------------------------------------------------
# the web server

class Handler(BaseHTTPRequestHandler):
    server_version = 'prism/' + VERSION
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        if self.server.verbose:
            sys.stderr.write('prism: ' + (fmt % args) + '\n')

    # -- answers --
    def send(self, code, body, ctype='application/json', extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body)
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(body)

    def fail(self, code, message):
        self.send(code, {'ok': False, 'error': message})

    def stream_chat(self, b):
        """Passes the model's answer on as it comes, one JSON line at a time (chunked)."""
        try:
            r = self.server.system.brain.chat(b)
        except (OSError, ValueError, urllib.error.URLError) as e:
            return self.fail(503, str(e) or 'Deuce\'s brain isn\'t answering.')
        self.send_response(200)
        self.send_header('Content-Type', 'application/x-ndjson')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()
        try:
            with r:
                for line in r:
                    line = line.strip()
                    if line:
                        self.wfile.write(b'%x\r\n%s\n\r\n' % (len(line) + 1, line))
                        self.wfile.flush()
        except (OSError, ValueError):
            pass
        try:
            self.wfile.write(b'0\r\n\r\n')
        except OSError:
            pass

    # -- who's asking --
    def local_host(self):
        host = (self.headers.get('Host') or '').lower()
        port = self.server.server_address[1]
        return host in ('127.0.0.1:%d' % port, 'localhost:%d' % port)

    def trusted(self, token=None):
        if not self.local_host():
            return False
        origin = self.headers.get('Origin')
        if origin and origin.lower() not in ('http://127.0.0.1:%d' % self.server.server_address[1], 'http://localhost:%d' % self.server.server_address[1]):
            return False
        return secrets.compare_digest(token or self.headers.get('X-Dice') or '', TOKEN)

    def body(self, limit=1024 * 1024):
        n = int(self.headers.get('Content-Length') or 0)
        if n > limit:
            raise ValueError('That\'s too big.')
        return self.rfile.read(n) if n else b''

    def json_body(self):
        try:
            data = json.loads(self.body() or b'{}')
            return data if isinstance(data, dict) else {}
        except ValueError:
            return {}

    # -- requests --
    def do_HEAD(self):
        self.do_GET()

    def do_OPTIONS(self):
        # no cross-site access, ever
        self.send(403, {'ok': False, 'error': 'Not from here.'})

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        path, q = url.path, dict(urllib.parse.parse_qsl(url.query))
        if path == '/healthz':
            if q.get('who') and WORKSTATION:
                # (dice, the Workstation's launcher: is this mine, or another person's on this computer?)
                return self.send(200, desktop_user(), 'text/plain')
            if q.get('desk'):
                # for dice-keepup: how long since the desktop last said it's up, and last said it had drawn
                return self.send(200, self.server.desk_ages())
            return self.send(200, 'ok', 'text/plain')
        if path.startswith('/api/'):
            if path == '/api/term':
                return self.terminal(q)
            if path == '/api/link/input':
                return self.link_input(q)
            if not self.trusted():
                return self.fail(403, 'Not allowed.')
            try:
                return self.api_get(path, q)
            except Exception as e:  # noqa: BLE001 - say what went wrong, and keep going
                return self.fail(500, 'That didn\'t work here: %s' % (str(e).split('] ')[-1] or type(e).__name__))
        if not self.local_host():
            return self.fail(403, 'Not allowed.')
        if WS_KEY and path in ('', '/', '/index.html') and not (q.get('lens') == '1' or q.get('serene') == '1'):
            got, now = q.get('ticket') or '', time.time()
            for t in [t for t, until in list(WS_TICKETS.items()) if until < now]:
                WS_TICKETS.pop(t, None)
            if got and WS_TICKETS.pop(got, 0) > now:
                # the launcher's link (good once, for two minutes): remember the key in a cookie that only
                # this page's own server gets, and drop the ticket from the address
                return self.send(302, b'', 'text/plain', {'Location': '/', 'Set-Cookie': 'dicews=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000' % WS_KEY})
            jar = dict(c.strip().split('=', 1) for c in (self.headers.get('Cookie') or '').split(';') if '=' in c)
            if not secrets.compare_digest(jar.get('dicews', ''), WS_KEY):
                page = ('<!doctype html><meta charset="utf-8"><title>Dice Workstation</title><body style="margin:0;display:grid;place-items:center;min-height:100vh;'
                        'background:#f1f0ec;color:#111113;font:500 17px/1.5 system-ui,sans-serif;text-align:center"><div><b style="font-size:24px">Open Dice from your own account</b>'
                        '<br>Type <code>dice</code> in %s (or open Dice from %s). This one belongs to someone else, or its link is old.</div>' % (('a terminal', 'the Start menu') if WINDOWS else ('Terminal', 'Applications')))
                return self.send(403, page, 'text/html; charset=utf-8')
        return self.static(path, q.get('lens') == '1' or q.get('serene') == '1')

    def do_POST(self):
        url = urllib.parse.urlsplit(self.path)
        path, q = url.path, dict(urllib.parse.parse_qsl(url.query))
        # dice-open (a link from another app) has its own small secret, good for this one thing
        if path == '/api/browse' and self.local_host() and not self.headers.get('Origin') and secrets.compare_digest(self.headers.get('X-Dice-Open') or '', OPEN_TOKEN):
            return self.send(200, self.server.system.browse(self.json_body().get('url')))
        if path == '/ws/ticket' and WS_KEY and self.local_host() and not self.headers.get('Origin'):
            # dice (the launcher) shows it has the key, and gets a ticket to open the desktop with, once
            if not secrets.compare_digest(self.body(4096).decode('utf-8', 'replace').strip(), WS_KEY):
                return self.fail(403, 'Not allowed.')
            t = secrets.token_urlsafe(18)
            WS_TICKETS[t] = time.time() + 120
            return self.send(200, t, 'text/plain')
        if not path.startswith('/api/') or not self.trusted():
            return self.fail(403, 'Not allowed.')
        if path == '/api/desk/beat':
            # the desktop, every 20 seconds: "I'm up" (and whether it has drawn lately)
            self.server.desk_beat(bool(self.json_body().get('drawn')))
            return self.send(200, {'ok': True})
        try:
            return self.api_post(path, q)
        except (PermissionError, FileExistsError, FileNotFoundError, IsADirectoryError, NotADirectoryError, ValueError) as e:
            return self.fail(400, str(e).split('] ')[-1])
        except Exception as e:  # noqa: BLE001 - say what went wrong, and keep going
            return self.fail(500, 'That didn\'t work here: %s' % (str(e).split('] ')[-1] or type(e).__name__))

    # -- the desktop's files --
    def static(self, path, lens=False):
        web = self.server.web
        if path in ('', '/'):
            path = '/index.html'
        real = os.path.realpath(os.path.join(web, path.lstrip('/')))
        if not (real == web or real.startswith(web + os.sep)) or not os.path.isfile(real):
            return self.fail(404, 'Not found.')
        with open(real, 'rb') as f:
            data = f.read()
        ctype = mimetypes.guess_type(real)[0] or 'application/octet-stream'
        top = real == os.path.join(web, 'index.html')  # DiceWeb itself (not an app's page inside it, like suite/hum/)
        if top and lens:
            # Lens's start page, in every new tab: on its own, with no way into the rest of DiceOS. (Its
            # settings are still kept as "serene", from when Lens was SereneTab.)
            s = load_settings(self.server.settings_path)
            st = s.get('serene') if isinstance(s.get('serene'), dict) else {}
            tag = '<script>window.DICE_LENS=%s;</script>' % json.dumps({'lens': st, 'name': s.get('name') or '', 'looks': s.get('looks') or '',
                                                                           'version': VERSION}).replace('</', '<\\/')
            data = data.replace(b'<head>', b'<head>' + tag.encode(), 1)
        elif top:
            settings = public_settings(self.server.settings_path)
            tag = '<script>window.DICE_SYS=%s;</script>' % json.dumps({'token': TOKEN, 'version': VERSION, 'settings': settings,
                                                                        'user': desktop_user(), 'host': socket.gethostname(),
                                                                        'workstation': WORKSTATION, 'platform': sys.platform}).replace('</', '<\\/')
            data = data.replace(b'<head>', b'<head>' + tag.encode(), 1)
        if ctype.startswith('text/') or ctype in ('application/javascript', 'application/json'):
            ctype += '; charset=utf-8'
        # No other site may show DiceOS in a frame. The terminal apps' own pages (suite/: hum's panel, magpie,
        # den) are shown in frames by DiceWeb itself, so they may be framed by this same origin only.
        inside = real.startswith(os.path.join(web, 'suite') + os.sep)
        self.send(200, data, ctype, {'Content-Security-Policy': "frame-ancestors 'self'" if inside else "frame-ancestors 'none'"})

    def api_get(self, path, q):
        sysm, files = self.server.system, Files(desktop_user())
        if path == '/api/status':
            return self.send(200, sysm.status())
        if path == '/api/gpu':  # is the graphics chip drawing (and its drivers coming, if not)
            return self.send(200, sysm.graphics.status())
        if path == '/api/windows':  # are apps opening in windows (and why not, if not)
            return self.send(200, sysm.windows.status())
        if path == '/api/gateway':  # the Gateway: your Dice PCs that DiceLink knows, here
            return self.send(200, gateway_status())
        if path == '/api/report':  # a problem report, as text to paste anywhere
            return self.send(200, {'ok': True, 'text': problem_report(self.server.settings_path)})
        if path == '/api/wifi':
            return self.send(200, sysm.wifi_list())
        if path == '/api/settings':
            return self.send(200, public_settings(self.server.settings_path))
        if path == '/api/find':
            return self.send(200, {'ok': True, 'items': files.find(q.get('q', '')[:80])})
        if path == '/api/trash':
            return self.send(200, {'ok': True, 'items': files.trash_list()})
        if path == '/api/apps':
            return self.send(200, sysm.apps.status())
        if path == '/api/apps/search':
            if q.get('ids'):  # just these (the Store's picks: the ones Flathub has for this computer)
                want = set(q['ids'].split(',')[:100])
                return self.send(200, {'ok': True, 'items': [a for a in sysm.apps.catalog() if a['id'] in want]})
            return self.send(200, {'ok': True, 'items': sysm.apps.search(q.get('q', '')[:80], q.get('cat', '')[:30], min(200, int(q.get('n', '60') or 60)))})
        if path == '/api/apps/icon':
            p = sysm.apps.icon(q.get('id', ''))
            if not p:
                return self.fail(404, 'No icon.')
            with open(p, 'rb') as f:
                return self.send(200, f.read(), 'image/png', {'Cache-Control': 'max-age=86400'})
        if path == '/api/games':
            return self.send(200, sysm.apps.games(q.get('host', '')))
        if path == '/api/cec/devices':
            return self.send(200, sysm.remote.scan())
        if path == '/api/device':
            return self.send(200, device_info(self.server.settings_path))
        if path == '/api/link':  # DiceLink: this PC's network card, Wake-on-LAN, the virtual keyboard
            return self.send(200, sysm.link.state())
        if path == '/api/kvm':  # everything Dice can switch to: the TV's HDMI things, and a PC's screens' inputs
            cec = sysm.remote.scan() if sysm.remote.available else {'ok': False, 'error': sysm.remote.why or 'No HDMI-CEC here.', 'devices': []}
            return self.send(200, {'ok': True, 'cec': cec, 'monitors': sysm.monitors.list(q.get('fresh') == '1')})
        if path == '/api/voice':
            return self.send(200, sysm.voice.status())
        if path == '/api/shield':
            return self.send(200, sysm.shield.state())
        if path == '/api/ask/ai':
            return self.send(200, sysm.answers.ai_public())
        if path == '/api/brain':
            return self.send(200, sysm.brain.state())
        if path == '/api/lookup':
            return self.send(200, lookup(q.get('url', '')))
        if path == '/api/calendar':
            return self.send(200, fetch_calendar(q.get('url', '')))
        if path == '/api/tuner':
            return self.send(200, tuner_lineup(q.get('host', '')))
        if path == '/api/files/tree':
            try:
                return self.send(200, Files(desktop_user()).tree(q.get('path', '~/Dice Cloud')))
            except OSError as e:
                return self.send(200, {'ok': False, 'error': str(e).split('] ')[-1]})
        if path == '/api/files/usage':
            return self.send(200, dict(files.usage(), ok=True))
        if path == '/api/files':
            try:
                return self.send(200, files.list(q.get('path', '~')))
            except (PermissionError, FileNotFoundError, NotADirectoryError) as e:
                return self.fail(400, str(e).split('] ')[-1])
        if path == '/api/file':
            try:
                real = files.resolve(q.get('path', ''))
                with open(real, 'rb') as f:
                    data = f.read(MAX_UPLOAD)
            except (PermissionError, OSError) as e:
                return self.fail(400, str(e).split('] ')[-1])
            ctype = mimetypes.guess_type(real)[0] or 'application/octet-stream'
            return self.send(200, data, ctype, {'Content-Disposition': '%s; filename="%s"' % ('attachment' if q.get('download') else 'inline', urllib.parse.quote(os.path.basename(real)))})
        if path == '/api/update':
            return self.send(200, {'log': read(update_log())[-4000:]})
        if path == '/api/bluetooth':
            return self.send(200, sysm.bluetooth())
        if path == '/api/remote':
            sysm.remote.start()
            return self.send(200, sysm.remote.state())
        if path == '/api/events':
            sysm.power_keys.start()
            return self.events(sysm.remote)
        return self.fail(404, 'No such thing.')

    def api_post(self, path, q):
        sysm = self.server.system
        if WORKSTATION and path in WS_HANDS_OFF:
            # Dice Workstation is an app on someone else's computer: it never changes the computer itself
            try:
                self.body()
            except ValueError:
                pass
            return self.send(200, {'ok': False, 'error': 'Dice Workstation leaves this computer\'s own settings alone: change that in its own settings.'})
        if path == '/api/file':  # the body is the file itself
            try:
                mtime = float(q['mtime']) if q.get('mtime') else None
            except ValueError:
                mtime = None
            return self.send(200, Files(desktop_user()).write(q.get('path', ''), self.body(MAX_UPLOAD), mtime, q.get('dirs') == '1'))
        b = self.json_body()
        if path == '/api/shield':
            if b.get('action') == 'update':
                threading.Thread(target=sysm.shield.update, daemon=True).start()
                return self.send(200, dict(sysm.shield.state(), busy=True))
            return self.send(200, sysm.shield.change(b))
        if path == '/api/ask':
            return self.send(200, sysm.answers.ask(b.get('q'), b.get('history') if isinstance(b.get('history'), list) else []))
        if path == '/api/ask/ai':
            return self.send(200, sysm.answers.set_ai(b))
        if path == '/api/brain':
            act = b.get('action')
            if act == 'install':
                return self.send(200, sysm.brain.start_install(b.get('model') if b.get('model') in BRAIN_TAGS else None))
            if act == 'pull':
                return self.send(200, sysm.brain.start_pull(b.get('model')))
            if act == 'choose':
                return self.send(200, sysm.brain.choose(b.get('model')))
            if act == 'remove':
                return self.send(200, sysm.brain.remove(b.get('model')))
            if act == 'warm':
                threading.Thread(target=sysm.brain.warm, daemon=True).start()
                return self.send(200, {'ok': True})
            return self.fail(400, 'Install, pull, choose, remove or warm.')
        if path == '/api/brain/chat':
            return self.stream_chat(b)
        if path == '/api/search':
            q = re.sub(r'\s+', ' ', str(b.get('q') or '')).strip()[:300]
            return self.send(200, {'ok': bool(q), 'results': sysm.answers.search(q) if q else []})
        if path == '/api/read':
            r = [{'url': str(b.get('url') or ''), 'title': ''}]
            if not re.match(r'^https?://', r[0]['url']) or is_private_url(r[0]['url']):
                return self.fail(400, 'That isn\'t a web page I can read.')
            sysm.answers.read_pages(r, 1)
            return self.send(200, {'ok': bool(r[0].get('text')), 'url': r[0]['url'], 'text': (r[0].get('text') or '')[:12000]})
        if path == '/api/browse':
            return self.send(200, sysm.browse(b.get('url')))
        if path == '/api/gossip':
            return self.send(200, gossip_relay(b))
        if path == '/api/wifi':
            if 'on' in b:
                return self.send(200, sysm.wifi_power(bool(b['on'])))
            return self.send(200, sysm.wifi_connect(b.get('ssid'), b.get('password')))
        if path == '/api/volume':
            return self.send(200, sysm.set_volume(b.get('level'), b.get('muted')))
        if path == '/api/brightness':
            return self.send(200, sysm.set_brightness(b.get('level', 1)))
        if path == '/api/power':
            return self.send(200, sysm.power(b.get('action')))
        if path == '/api/gateway':
            return self.send(200, gateway_act(str(b.get('act') or ''), str(b.get('name') or '')))
        if path == '/api/open':
            return self.send(200, sysm.open_url(b.get('url'), bool(b.get('app')), str(b.get('name') or '') or None, bool(b.get('full'))))
        if path == '/api/gpu':  # get the graphics chip's drivers now
            return self.send(200, sysm.graphics.fix())
        if path == '/api/windows':  # get labwc (apps in windows), or try it again after it stopped
            return self.send(200, sysm.windows.act(str(b.get('action') or '')))
        if path == '/api/report':  # the same, with what the desktop adds (its own errors)
            client = b.get('client') if isinstance(b.get('client'), dict) else None
            return self.send(200, {'ok': True, 'text': problem_report(self.server.settings_path, client=client)})
        if path == '/api/lens':  # Lens, the web browser (at an address, if one's given)
            return self.send(200, sysm.lens(str(b['url']) if b.get('url') else None))
        if path == '/api/apps':
            act, app_id, apps = b.get('action'), str(b.get('id') or ''), sysm.apps
            if act == 'setup':
                return self.send(200, {'ok': True, 'job': apps.setup()})
            if act == 'install':
                return self.send(200, {'ok': True, 'job': apps.install(app_id)})
            if act == 'remove':
                return self.send(200, {'ok': True, 'job': apps.remove(app_id)})
            if act == 'update':
                return self.send(200, {'ok': True, 'job': apps.update_all()})
            if act == 'open':
                return self.send(200, apps.open(app_id))
            if act == 'close':
                return self.send(200, {'ok': True, 'closed': apps.close_front()})
            return self.fail(400, 'Unknown action.')
        if path == '/api/cec':
            act, rm = b.get('action'), sysm.remote
            if act == 'switch':
                return self.send(200, rm.switch(str(b.get('pa') or '')))
            if act == 'back':
                return self.send(200, rm.send('active'))
            if act == 'key':
                return self.send(200, rm.key(int(b.get('la', -1)), str(b.get('key') or '')))
            if act == 'learn':
                sysm.power_keys.learn = time.monotonic() + 12
                return self.send(200, {'ok': True})
            return self.fail(400, 'Unknown action.')
        if path == '/api/device':
            return self.send(200, device_change(self.server.settings_path, b if isinstance(b, dict) else {}))
        if path == '/api/kvm':
            act = b.get('action')
            if act == 'monitor':
                try:
                    n, code = int(b.get('n')), int(b.get('code'))
                except (TypeError, ValueError):
                    return self.fail(400, 'Which screen, and which input?')
                return self.send(200, sysm.monitors.switch(n, code))
            if act == 'back':
                r = sysm.monitors.back() if sysm.monitors.home else {'ok': True}
                if sysm.remote.available:
                    sysm.remote.send('active')
                return self.send(200, r)
            return self.fail(400, 'Unknown action.')
        if path == '/api/tuner':
            return self.send(200, sysm.apps.watch(str(b.get('url') or ''), str(b.get('name') or '')[:60]))
        if path == '/api/voice':
            act = b.get('action')
            if act == 'setup':
                return self.send(200, {'ok': True, 'job': sysm.voice.setup()})
            if act == 'start':
                return self.send(200, sysm.voice.start())
            if act == 'stop':
                return self.send(200, sysm.voice.stop())
            if act == 'say':
                return self.send(200, sysm.voice.say(b.get('text')))
            return self.fail(400, 'Unknown action.')
        if path == '/api/games':
            act, host, apps = b.get('action'), str(b.get('host') or ''), sysm.apps
            if act == 'pair':
                return self.send(200, {'ok': True, 'job': apps.pair(host, str(b.get('pin') or ''))})
            if act == 'play':
                return self.send(200, apps.play(host, str(b.get('game') or ''), str(b.get('quality') or '1080p'), int(b.get('fps') or 60)))
            if act == 'quit':
                return self.send(200, apps.quit_game(host))
            return self.fail(400, 'Unknown action.')
        if path == '/api/bluetooth':
            return self.send(200, sysm.bluetooth_do(b.get('action'), b.get('mac')))
        if path == '/api/screenshot':
            return self.send(200, sysm.screenshot())
        if path == '/api/remote':
            return self.send(200, sysm.remote.send(str(b.get('cmd') or '')))
        if path == '/api/link':
            act = str(b.get('action') or '')
            if act == 'wol-on':
                return self.send(200, sysm.link.wol_on())
            if act == 'wake':
                return self.send(200, sysm.link.wake(str(b.get('mac') or ''), b.get('ip')))
            if act == 'doorbell':
                return self.send(200, sysm.doorbell.set(b))
            return self.fail(400, 'Unknown action.')
        if path == '/api/update':
            return self.send(200, sysm.update())
        if path == '/api/password':
            pw = str(b.get('password') or '')
            if len(pw) < 4 or '\n' in pw:
                return self.fail(400, 'Use at least 4 characters.')
            code, out = run(['chpasswd'], input_text='%s:%s\n' % (desktop_user(), pw))
            if code == 0:  # (so SSH may be turned on: it isn't the starting password any more)
                cur = load_settings(self.server.settings_path)
                cur['password_set'] = True
                save_settings(self.server.settings_path, cur)
            return self.send(200, {'ok': code == 0, 'error': None if code == 0 else out})
        if path == '/api/settings':
            cur = load_settings(self.server.settings_path)
            if isinstance(b.get('ha_token'), str) and b['ha_token'].strip():
                save_ha_token(self.server.settings_path, b['ha_token'])
            for k, v in b.items():
                if k not in ('password', 'wifi', 'ha_token', 'ha_token_set'):  # secrets never go in here
                    cur[k] = v
            save_settings(self.server.settings_path, cur)
            if 'looks' in b and hasattr(os, 'geteuid') and os.geteuid() == 0:  # the start-up splash follows Traced mode
                threading.Thread(target=ensure_splash, args=(self.server.settings_path,), daemon=True).start()
            return self.send(200, {'ok': True, 'settings': public_settings(self.server.settings_path)})
        if path == '/api/ha':
            return self.send(200, ha_call(self.server.settings_path, b))
        if path == '/api/files':
            files, op, out = Files(desktop_user()), b.get('op'), None
            if op == 'mkdir':
                files.mkdir(b.get('path'))
            elif op == 'rename':
                files.rename(b.get('path'), b.get('to', ''))
            elif op == 'trash':
                out = files.trash(b.get('path'))
            elif op == 'copy':
                out = files.copy(b.get('path'), b.get('to'))
            elif op == 'move':
                out = files.move(b.get('path'), b.get('to'))
            elif op == 'restore':
                out = files.restore(b.get('name'))
            elif op == 'forget':
                out = files.forget(b.get('name') or None)
            elif op == 'text':
                files.write(b.get('path'), str(b.get('text', '')).encode())
            else:
                return self.fail(400, 'Unknown action.')
            return self.send(200, {'ok': True, 'path': out} if isinstance(out, str) else {'ok': True, 'count': out} if isinstance(out, int) else {'ok': True})
        return self.fail(404, 'No such thing.')

    def events(self, remote):
        """The TV remote's presses as they happen (server-sent events), for as long as the desktop listens."""
        remote.start()
        q = queue.Queue(maxsize=100)
        with remote.lock:
            remote.subs.add(q)
        try:
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Connection', 'close')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.end_headers()
            self.wfile.write(('data: ' + json.dumps({'cec': remote.state()}) + '\n\n').encode())
            self.wfile.flush()
            while True:
                try:
                    chunk = 'data: ' + json.dumps(q.get(timeout=15)) + '\n\n'
                except queue.Empty:
                    chunk = ': still here\n\n'
                self.wfile.write(chunk.encode())
                self.wfile.flush()
        except OSError:
            pass
        finally:
            with remote.lock:
                remote.subs.discard(q)
            self.close_connection = True

    def link_input(self, q):
        # DiceLink: the laptop's keys and mouse, from DiceWeb (which got them over WebRTC)
        if self.headers.get('Upgrade', '').lower() != 'websocket' or not self.trusted(q.get('token')):
            return self.fail(403, 'Not allowed.')
        key = self.headers.get('Sec-WebSocket-Key', '')
        self.send_response(101)
        self.send_header('Upgrade', 'websocket')
        self.send_header('Connection', 'Upgrade')
        self.send_header('Sec-WebSocket-Accept', ws_accept(key))
        self.end_headers()
        self.wfile.flush()
        self.close_connection = True
        try:
            link_input_session(self.connection, LinkInput())
        except OSError:
            pass

    def terminal(self, q):
        if self.headers.get('Upgrade', '').lower() != 'websocket' or not self.trusted(q.get('token')):
            return self.fail(403, 'Not allowed.')
        key = self.headers.get('Sec-WebSocket-Key', '')
        self.send_response(101)
        self.send_header('Upgrade', 'websocket')
        self.send_header('Connection', 'Upgrade')
        self.send_header('Sec-WebSocket-Accept', ws_accept(key))
        self.end_headers()
        self.wfile.flush()
        self.close_connection = True
        try:
            if WINDOWS:
                dicewin.terminal(self.connection, int(q.get('cols', 80)), int(q.get('rows', 24)), ws_frame, ws_read)
            else:
                pty_session(self.connection, desktop_user(), int(q.get('cols', 80)), int(q.get('rows', 24)))
        except Exception as e:  # noqa: BLE001 - tell the Terminal what went wrong
            try:
                self.connection.sendall(ws_frame(('\r\nThe Terminal couldn\'t start: %s\r\n' % e).encode()))
            except OSError:
                pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    desk_last = None    # (time.monotonic()) when the desktop last said it's up
    desk_drew = None    # ... and last said it had drawn

    def desk_beat(self, drawn):
        self.desk_last = time.monotonic()
        if drawn:
            self.desk_drew = self.desk_last

    def desk_ages(self):
        now = time.monotonic()
        age = lambda t: None if t is None else round(now - t, 1)  # noqa: E731
        return {'ok': True, 'desk': age(self.desk_last), 'drawn': age(self.desk_drew)}


def make_server(port, web, settings_path, verbose=False, host='127.0.0.1'):
    srv = Server((host, port), Handler)
    srv.web = os.path.realpath(web)
    srv.settings_path = settings_path
    srv.system = System(settings_path)
    srv.verbose = verbose
    return srv


LENS_DESKTOP = """[Desktop Entry]
Type=Application
Name=Lens
GenericName=Web Browser
Comment=DiceOS's web browser
Exec=%s %%U
Icon=web-browser
Terminal=false
Categories=Network;WebBrowser;
MimeType=text/html;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
NoDisplay=true
"""
WEB_TYPES = ('x-scheme-handler/http', 'x-scheme-handler/https', 'text/html', 'application/xhtml+xml')
# Chromium's windows on DiceOS are Lens's: Dice's start page in every new tab, its Back to Dice button
# always on the bar, no asking to be the default browser (and DiceLink: the desktop can show itself to
# your laptop without someone at the PC pressing a button)
CHROMIUM_POLICY = {'NewTabPageLocation': 'http://127.0.0.1:7070/?lens=1', 'HomepageLocation': 'http://127.0.0.1:7070/?lens=1', 'ShowHomeButton': True,
                   'ExtensionSettings': {LENS_ID: {'toolbar_pin': 'force_pinned'}},
                   'ScreenCaptureWithoutGestureAllowedForOrigins': ['http://127.0.0.1:7070'], 'TabCaptureAllowedByOrigins': ['http://127.0.0.1:7070'],
                   # DiceLink: the desktop gives a laptop on the same Wi-Fi its real address on the home network,
                   # not a hidden ".local" name the laptop has to find (some Wi-Fi never lets it: "Opening a
                   # direct line for the picture" then never got further)
                   'WebRtcLocalIpsAllowedUrls': ['http://127.0.0.1:7070'],
                   'DefaultBrowserSettingEnabled': False, 'PromotionalTabsEnabled': False, 'MetricsReportingEnabled': False,
                   'PopupsAllowedForUrls': ['http://127.0.0.1:7070']}
# SereneTab's (Lens was called SereneTab before 2.10)
OLD_BROWSER_FILES = (('usr-share', 'applications/serenetab.desktop'), ('etc', 'chromium/policies/managed/dice-serenetab.json'))


def with_defaults(text):
    """mimeapps.list with Lens as the default for web addresses, keeping everything else."""
    lines, out, section, done = text.splitlines(), [], None, set()

    def flush():
        if section == '[Default Applications]':
            for t in WEB_TYPES:
                if t not in done:
                    out.append('%s=lens.desktop' % t)
    for line in lines:
        s = line.strip()
        if s.startswith('['):
            flush()
            section = s
        elif section == '[Default Applications]' and '=' in s and s.split('=', 1)[0].strip() in WEB_TYPES:
            key = s.split('=', 1)[0].strip()
            done.add(key)
            out.append('%s=lens.desktop' % key)
            continue
        out.append(line)
    flush()
    if not any(l.strip() == '[Default Applications]' for l in lines):
        if out and out[-1].strip():
            out.append('')
        out.append('[Default Applications]')
        out += ['%s=lens.desktop' % t for t in WEB_TYPES]
    return '\n'.join(out).strip('\n') + '\n'


SPLASH_LOCK = threading.Lock()


def ensure_splash(settings_path, root=ROOT, themes='/usr/share/plymouth/themes', real=True):
    """Both start-up splashes in place (an update brings new pictures), and the one that goes
    with your looks picked: dice-traced for Traced mode, else dice. Says which it picked,
    or None if nothing needed doing. (Plymouth shows it from the next start.)"""
    changed = False
    old = os.path.join(themes, 'dice-heaven')  # Traced mode used to be Heavenly looks
    if os.path.isdir(old):
        shutil.rmtree(old, ignore_errors=True)
        changed = True
    for name in ('dice', 'dice-traced'):
        src, dst = os.path.join(root, 'plymouth', name), os.path.join(themes, name)
        if not os.path.isdir(src):
            continue
        want = {f: os.path.getsize(os.path.join(src, f)) for f in os.listdir(src)}
        have = {f: os.path.getsize(os.path.join(dst, f)) for f in os.listdir(dst)} if os.path.isdir(dst) else {}
        if want != have:
            try:
                shutil.rmtree(dst, ignore_errors=True)
                shutil.copytree(src, dst)
                changed = True
            except OSError:
                pass
    theme = 'dice-traced' if load_settings(settings_path).get('looks') in ('traced', 'heaven') else 'dice'
    if not real:
        return theme
    if not has('plymouth-set-default-theme'):
        return None
    _, cur = run(['plymouth-set-default-theme'], timeout=10)
    if cur.strip() == theme and not changed:
        return None

    def go():
        with SPLASH_LOCK:
            run(['plymouth-set-default-theme', theme], timeout=30)
            if has('update-initramfs'):  # the splash lives in the start-up image too
                run(['nice', '-n', '19', 'update-initramfs', '-u'], timeout=900)
    threading.Thread(target=go, daemon=True).start()
    return theme


def ensure_system_files(root=ROOT, etc='/etc', share=None):
    """Things outside /opt/dice that this version needs, for computers that got it as an
    update (which only swaps /opt/dice): the rule that makes a remote's power button
    sleep DiceOS instead of switching everything off, and Lens as the computer's
    web browser. Says whether anything changed."""
    share = share or ('/usr/share' if etc == '/etc' else os.path.join(etc, 'usr-share'))
    real = etc == '/etc'
    changed = False

    def put(dst, want):
        try:
            with open(dst, 'rb') as f:
                if f.read() == want:
                    return False
        except OSError:
            pass
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        with open(dst, 'wb') as f:
            f.write(want)
        os.chmod(dst, 0o644)
        return True
    try:
        with open(os.path.join(root, 'system', 'logind-dice.conf'), 'rb') as f:
            if put(os.path.join(etc, 'systemd', 'logind.conf.d', 'dice.conf'), f.read()):
                changed = True
                if real:
                    run(['systemctl', 'kill', '-s', 'HUP', 'systemd-logind'], timeout=10)
    except OSError:
        pass
    # if start-up ever goes wrong: a plain message, DICE-PROBLEM.txt on bootfs, a repair and a
    # restart (bin/dice-rescue), instead of a locked "Press Enter to continue"
    try:
        with open(os.path.join(root, 'system', 'emergency-dice.conf'), 'rb') as f:
            if put(os.path.join(etc, 'systemd', 'system', 'emergency.service.d', 'dice.conf'), f.read()):
                changed = True
                if real:
                    run(['systemctl', 'daemon-reload'], timeout=30)
    except OSError:
        pass
    # its services, when this version changes them (only ones that are there already; each picks the change
    # up the next time it starts). Updates before 2.9.3 didn't, so dice.service still started "diced".
    units = os.path.join(etc, 'systemd', 'system')
    reload_units = False
    for f in sorted(glob.glob(os.path.join(root, 'system', '*.service')) + glob.glob(os.path.join(root, 'system', '*.timer'))):
        dst = os.path.join(units, os.path.basename(f))
        if not os.path.isfile(dst):
            continue
        try:
            with open(f, 'rb') as fh:
                if put(dst, fh.read()):
                    reload_units = changed = True
        except OSError:
            pass
    if reload_units and real:
        run(['systemctl', 'daemon-reload'], timeout=30)
    opener = os.path.join(root, 'bin', 'dice-open')
    try:
        changed |= put(os.path.join(share, 'applications', 'lens.desktop'), (LENS_DESKTOP % opener).encode())
        changed |= put(os.path.join(etc, 'chromium', 'policies', 'managed', 'dice-lens.json'), (json.dumps(CHROMIUM_POLICY, indent=2) + '\n').encode())
        for where, rel in OLD_BROWSER_FILES:
            old = os.path.join(share if where == 'usr-share' else etc, rel)
            if os.path.exists(old):
                os.remove(old)
                changed = True
        # DiceLink's virtual keyboard and mouse, from the start
        changed |= put(os.path.join(etc, 'modules-load.d', 'dicelink.conf'), b'uinput\n')
        mime = os.path.join(etc, 'xdg', 'mimeapps.list')
        changed |= put(mime, with_defaults(read(mime)).encode())
    except OSError:
        pass
    if real and has('update-alternatives') and os.path.exists(opener):
        _, cur = run(['update-alternatives', '--query', 'x-www-browser'], timeout=10)
        if ('Value: ' + opener) not in cur:
            run(['update-alternatives', '--install', '/usr/bin/x-www-browser', 'x-www-browser', opener, '300'], timeout=20)
            run(['update-alternatives', '--set', 'x-www-browser', opener], timeout=20)
            changed = True
    return changed


def sd_notify(msg, path=None):
    """A word to systemd (READY=1, WATCHDOG=1), if it's listening."""
    path = path or os.environ.get('NOTIFY_SOCKET')
    if not path:
        return False
    if path.startswith('@'):
        path = '\0' + path[1:]
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sk:
            sk.sendto(msg.encode() if isinstance(msg, str) else msg, path)
        return True
    except OSError:
        return False


def unit_watchdog_usec(path):
    """dice.service's WatchdogSec as systemd has it on disk, in microseconds ('' if it has none)."""
    m = re.search(r'^\s*WatchdogSec\s*=\s*(\d+)\s*s?\s*$', read(path), re.M)
    return str(int(m.group(1)) * 1000000) if m else ''


def keep_watchdog(port, usec=None, ask=None, notify=sd_notify, forever=True, env=None,
                  unit='/etc/systemd/system/dice.service'):
    """systemd restarts this helper if it stops answering (dice.service's WatchdogSec): every so often it
    asks itself, the way the desktop would, and tells systemd it's fine only when it got an answer.
    (A helper that's stuck would otherwise leave the desktop waiting, and the screen black, for good.)"""
    env = os.environ if env is None else env
    usec = usec if usec is not None else env.get('WATCHDOG_USEC')
    to = None
    if not usec and env.get('INVOCATION_ID') and not env.get('NOTIFY_SOCKET'):
        # The first start after an update from before 2.9.3: systemd started this with the old
        # dice.service (no watchdog), then ensure_system_files put the new one in and told systemd, which
        # now expects these pings, from this very helper, at systemd's usual address. Without them it
        # would stop Prism once, 3 minutes in.
        usec = unit_watchdog_usec(unit)
        to = '/run/systemd/notify'
    if not usec:
        return None
    say = notify if to is None else (lambda msg: notify(msg, to))
    every = max(2.0, int(usec) / 1e6 / 3)

    def fine():
        try:
            with urllib.request.urlopen('http://127.0.0.1:%d/healthz' % port, timeout=10) as r:
                return r.status == 200
        except Exception:  # noqa: BLE001
            return False
    ask = ask or fine

    def loop():
        while True:
            if ask():
                say('WATCHDOG=1')
            if not forever:
                return
            time.sleep(every)
    t = threading.Thread(target=loop, daemon=True)
    t.start()
    return t


def main(argv=None):
    ap = argparse.ArgumentParser(description='DiceOS\'s system helper: serves the DiceOS desktop and does the real things for it.')
    ap.add_argument('--port', type=int, default=int(os.environ.get('DICE_PORT', DEFAULTS['port'])))
    ap.add_argument('--web', default=os.environ.get('DICE_WEB', DEFAULTS['web']), help='the DiceWeb folder to serve')
    ap.add_argument('--settings', default=os.environ.get('DICE_SETTINGS', DEFAULTS['settings']))
    ap.add_argument('--verbose', action='store_true')
    ap.add_argument('--workstation', action='store_true', help='Dice Workstation: as an app, on a computer that isn\'t running DiceOS')
    ap.add_argument('--key-file', help='Dice Workstation: the file with its key (the desktop only opens with it)')
    a = ap.parse_args(argv)
    if a.workstation:
        global WORKSTATION, WS_KEY
        WORKSTATION = True
        if a.key_file:
            with open(a.key_file) as f:
                WS_KEY = f.read().strip()
    if hasattr(os, 'geteuid') and os.geteuid() == 0 and os.path.isdir('/etc/systemd'):
        ensure_system_files()
    srv = make_server(a.port, a.web, a.settings, a.verbose)
    if hasattr(os, 'geteuid') and os.geteuid() == 0:
        # (in the background: the desktop waits for this helper to answer, so it answers straight away)
        def setting_up():
            write_open_token(desktop_user())
            srv.system.shield.start()
            threading.Thread(target=ensure_splash, args=(a.settings,), daemon=True).start()
            threading.Thread(target=srv.system.brain.warm, daemon=True).start()
            srv.system.apps.keep_installing()  # the apps picked on the website, once it's online
            srv.system.graphics.keep_fixing()  # the graphics chip's drivers, if they're missing
        threading.Thread(target=setting_up, daemon=True).start()
    keep_watchdog(a.port)
    print('prism %s: the %s is at http://127.0.0.1:%d/' % (VERSION, 'Dice Workstation' if WORKSTATION else 'DiceOS desktop', a.port), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
