"""Dice Workstation's own tests: `npm test` here (node test.js runs this with the computer's Python).

The real thing, from start to stop: Prism starts in Workstation mode (on Windows through `dice`, the way
the Start menu's Dice does), only its owner gets in (key, ticket, cookie), and then the desktop's status,
Files (your home folder, nothing outside it) and the Terminal (a real shell) all answer. On Windows that's
dicewin.py at work: paths with /, and the shell in Windows' own pseudo console.
"""

import base64
import json
import os
import re
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(REPO, 'daemon'))
sys.path.insert(0, HERE)
WINDOWS = os.name == 'nt'

import dicewin  # noqa: E402


class Helpers(unittest.TestCase):
    def test_windows_paths(self):
        self.assertEqual(dicewin.fwd('C:\\Users\\me\\Documents'), 'C:/Users/me/Documents')
        self.assertTrue(dicewin.under('C:/Users/Me/Documents/a.txt', 'c:\\users\\me'))
        self.assertTrue(dicewin.under('C:/Users/me', 'C:/Users/me/'))
        self.assertFalse(dicewin.under('C:/Users/meg/a.txt', 'C:/Users/me'))
        self.assertTrue(dicewin.under('E:/photos', 'E:/'))
        self.assertTrue(dicewin.same('C:/A/b', 'c:\\a\\B'))

    def test_command_lines(self):
        q = dicewin._quote
        self.assertEqual(q('powershell.exe'), 'powershell.exe')
        self.assertEqual(q('C:\\Program Files\\PowerShell\\7\\pwsh.exe'), '"C:\\Program Files\\PowerShell\\7\\pwsh.exe"')
        self.assertEqual(q('say "hi"'), '"say \\"hi\\""')
        self.assertEqual(q('ends in a slash\\'), '"ends in a slash\\\\"')
        self.assertEqual(q(''), '""')

    def test_the_one_person(self):
        me = dicewin.pwd.getpwnam(dicewin.me())
        self.assertEqual(me.pw_uid, dicewin.UID)
        self.assertNotEqual(dicewin.UID, 0)
        self.assertEqual(me.pw_dir, os.path.expanduser('~'))
        self.assertEqual(dicewin.pwd.getpwuid(dicewin.UID).pw_name, dicewin.me())
        with self.assertRaises(KeyError):
            dicewin.pwd.getpwnam('someone-else-entirely')

    def test_the_icon(self):
        import make_icon
        ico = make_icon.ico()
        self.assertEqual(ico[:4], b'\x00\x00\x01\x00')
        self.assertEqual(struct.unpack('<H', ico[4:6])[0], 4)
        first = struct.unpack('<I', ico[6 + 12:6 + 16])[0]
        self.assertEqual(ico[first:first + 8], b'\x89PNG\r\n\x1a\n')

    def test_the_launcher_knows_its_words(self):
        r = subprocess.run([sys.executable, os.path.join(HERE, 'dice.py'), 'help'], capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn('dice uninstall', r.stdout)
        r = subprocess.run([sys.executable, os.path.join(HERE, 'dice.py'), 'nonsense'], capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 1)
        self.assertIn('doesn\'t know', r.stderr)


def ws_connect(port, path):
    s = socket.create_connection(('127.0.0.1', port), timeout=20)
    key = base64.b64encode(secrets.token_bytes(16)).decode()
    s.sendall(('GET %s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
               'Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\nOrigin: http://127.0.0.1:%d\r\n\r\n' % (path, port, key, port)).encode())
    head = b''
    while b'\r\n\r\n' not in head:
        chunk = s.recv(1)
        if not chunk:
            raise OSError('closed during the handshake')
        head += chunk
    if b' 101 ' not in head.split(b'\r\n')[0]:
        raise OSError('no WebSocket: %r' % head[:80])
    return s


def ws_send(s, data, opcode=0x2):
    mask = secrets.token_bytes(4)
    n = len(data)
    head = bytes([0x80 | opcode]) + (bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack('>H', n))
    s.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))


def ws_recv(s):
    def need(n):
        buf = b''
        while len(buf) < n:
            chunk = s.recv(n - len(buf))
            if not chunk:
                return None
            buf += chunk
        return buf
    h = need(2)
    if not h:
        return None, None
    n = h[1] & 0x7F
    if n == 126:
        n = struct.unpack('>H', need(2))[0]
    elif n == 127:
        n = struct.unpack('>Q', need(8))[0]
    return h[0] & 0x0F, need(n) if n else b''


class TheRealThing(unittest.TestCase):
    """Prism in Workstation mode, started for real, and used the way the desktop uses it."""

    @classmethod
    def setUpClass(cls):
        cls.root = tempfile.mkdtemp(prefix='dice-ws-')
        cls.env = dict(os.environ, DICE_WS_ROOT=cls.root, DICE_NO_WINDOW='1', DICE_SITE='https://example.invalid')
        if WINDOWS:
            # installed the way install.ps1 does it: the app in ROOT\app, started by dice (dice.py)
            app = os.path.join(cls.root, 'app')
            os.makedirs(app)
            for d in ('daemon', 'diceweb', 'workstation'):
                shutil.copytree(os.path.join(REPO, d), os.path.join(app, d), ignore=shutil.ignore_patterns('__pycache__', 'node_modules'))
            shutil.copy(os.path.join(REPO, 'VERSION'), app)
            with open(os.path.join(cls.root, 'python-path'), 'w') as f:
                f.write(sys.executable + '\n')
            cls.dice = [sys.executable, os.path.join(app, 'workstation', 'dice.py')]
            r = subprocess.run(cls.dice + ['open'], env=cls.env, capture_output=True, text=True, timeout=60)
            if r.returncode:
                raise AssertionError('dice open: %s %s' % (r.stdout, r.stderr))
            with open(os.path.join(cls.root, 'port')) as f:
                cls.port = int(f.read())
            with open(os.path.join(cls.root, 'key')) as f:
                cls.key = f.read().strip()
        else:
            cls.key = secrets.token_hex(24)
            with open(os.path.join(cls.root, 'key'), 'w') as f:
                f.write(cls.key)
            with socket.socket() as s:
                s.bind(('127.0.0.1', 0))
                cls.port = s.getsockname()[1]
            cls.proc = subprocess.Popen([sys.executable, os.path.join(REPO, 'daemon', 'prism.py'), '--workstation', '--port', str(cls.port),
                                         '--web', os.path.join(REPO, 'diceweb'), '--settings', os.path.join(cls.root, 'settings.json'),
                                         '--key-file', os.path.join(cls.root, 'key')], env=dict(cls.env, DICE_WORKSTATION='1', DICE_USER=__import__('getpass').getuser()),
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            for _ in range(80):
                try:
                    urllib.request.urlopen('http://127.0.0.1:%d/healthz' % cls.port, timeout=1).read()
                    break
                except OSError:
                    time.sleep(0.25)

    @classmethod
    def tearDownClass(cls):
        if WINDOWS:
            r = subprocess.run(cls.dice + ['stop'], env=cls.env, capture_output=True, text=True, timeout=60)
            try:
                urllib.request.urlopen('http://127.0.0.1:%d/healthz' % cls.port, timeout=2)
                gone = False
            except OSError:
                gone = True
            assert gone, 'dice stop: Prism is still answering (%s)' % r.stdout
        else:
            cls.proc.terminate()
            cls.proc.wait(10)
        shutil.rmtree(cls.root, ignore_errors=True)

    def url(self, path):
        return 'http://127.0.0.1:%d%s' % (self.port, path)

    def get(self, path, headers=None):
        return urllib.request.urlopen(urllib.request.Request(self.url(path), headers=headers or {}), timeout=20)

    def api(self, path, body=None):
        req = urllib.request.Request(self.url(path), data=json.dumps(body).encode() if body is not None else None,
                                     headers={'X-Dice': self.token(), 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return r.status, json.loads(r.read() or b'{}')
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b'{}')

    _token = None

    def token(self):
        """In by the front door: the key buys a one-time ticket, the ticket a cookie, the cookie the page (and its token)."""
        if TheRealThing._token:
            return TheRealThing._token
        t = urllib.request.urlopen(urllib.request.Request(self.url('/ws/ticket'), data=self.key.encode(), method='POST'), timeout=10).read().decode()

        class NoFollow(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *a, **k):
                return None
        try:
            urllib.request.build_opener(NoFollow).open(self.url('/?ticket=' + t), timeout=10)
            raise AssertionError('the ticket should send you on, with a cookie')
        except urllib.error.HTTPError as e:
            self.assertEqual(e.code, 302)
            cookie = e.headers['Set-Cookie'].split(';')[0]
        page = self.get('/', {'Cookie': cookie}).read().decode()
        m = re.search(r'window\.DICE_SYS=(\{.*?\});</script>', page)
        self.assertTrue(m, 'the page has Dice\'s secret in it')
        info = json.loads(m.group(1))
        self.assertTrue(info['workstation'])
        TheRealThing._token = info['token']
        return info['token']

    def test_1_only_its_owner(self):
        who = self.get('/healthz?who=1').read().decode()
        self.assertEqual(who.lower(), dicewin.me().lower() if WINDOWS else __import__('getpass').getuser().lower())
        with self.assertRaises(urllib.error.HTTPError) as e:
            self.get('/')
        self.assertEqual(e.exception.code, 403)
        with self.assertRaises(urllib.error.HTTPError):
            urllib.request.urlopen(urllib.request.Request(self.url('/ws/ticket'), data=b'not the key', method='POST'), timeout=10)

    def test_2_status(self):
        code, st = self.api('/api/status')
        self.assertEqual(code, 200, st)
        self.assertTrue(st['mem'] and st['mem']['total'] > 0, st.get('mem'))
        self.assertGreater(st['uptime'], 0)
        if WINDOWS:
            self.assertEqual(st['model'], 'Windows PC')
        code, out = self.api('/api/wifi', {'op': 'off'})  # (the computer's own business)
        self.assertFalse(out.get('ok'), out)

    def test_3_files(self):
        name = 'dice-test-%d' % os.getpid()
        home = os.path.expanduser('~')
        try:
            code, out = self.api('/api/files', {'op': 'mkdir', 'path': '~/' + name})
            self.assertEqual(code, 200, out)
            code, out = self.api('/api/files', {'op': 'text', 'path': '~/%s/note.txt' % name, 'text': 'from Dice'})
            self.assertEqual(code, 200, out)
            with open(os.path.join(home, name, 'note.txt')) as f:
                self.assertEqual(f.read(), 'from Dice')
            code, ls = self.api('/api/files?path=' + urllib.request.quote('~/' + name))
            self.assertEqual(code, 200, ls)
            self.assertEqual(ls['path'], '~/' + name)
            self.assertEqual([i['name'] for i in ls['items']], ['note.txt'])
            self.assertNotIn('\\', ls['real'])
            code, out = self.api('/api/files', {'op': 'rename', 'path': '~/%s/note.txt' % name, 'to': 'renamed.txt'})
            self.assertEqual(code, 200, out)
            code, out = self.api('/api/files', {'op': 'trash', 'path': '~/%s/renamed.txt' % name})
            self.assertEqual(code, 200, out)
            code, out = self.api('/api/files', {'op': 'restore', 'name': out['path']})
            self.assertEqual(code, 200, out)
            self.assertEqual(out['path'], '~/%s/renamed.txt' % name)
            # nothing outside your home folder
            outside = os.environ.get('SystemRoot', 'C:\\Windows') if WINDOWS else '/etc'
            code, out = self.api('/api/files?path=' + urllib.request.quote(outside))
            self.assertNotEqual(code, 200)
            code, out = self.api('/api/files?path=' + urllib.request.quote('~/../'))
            self.assertNotEqual(code, 200)
        finally:
            shutil.rmtree(os.path.join(home, name), ignore_errors=True)

    def test_4_terminal(self):
        s = ws_connect(self.port, '/api/term?token=%s&cols=100&rows=30' % self.token())
        try:
            ws_send(s, json.dumps({'resize': [120, 32]}).encode(), 0x1)
            seen, end = b'', time.time() + 45
            sent = False
            while time.time() < end:
                op, data = ws_recv(s)
                if op is None or op == 0x8:
                    break
                seen += data or b''
                if not sent and len(seen) > 0:
                    time.sleep(1.5)  # (the shell has started; give it a moment for its prompt)
                    ws_send(s, b'echo dice-$((6*7))\r' if not WINDOWS else b'echo dice-$(6*7)\r')
                    sent = True
                if b'dice-42' in seen:
                    break
            self.assertIn(b'dice-42', seen, 'the shell worked it out: %r' % seen[-400:])
        finally:
            try:
                ws_send(s, b'\x03\xe8', 0x8)
            except OSError:
                pass
            s.close()

    @unittest.skipUnless(WINDOWS, 'dice status is the Windows launcher\'s')
    def test_5_status_command(self):
        r = subprocess.run(self.dice + ['status'], env=self.env, capture_output=True, text=True, timeout=30)
        self.assertIn('is running, at http://127.0.0.1:%d/' % self.port, r.stdout)
        r = subprocess.run(self.dice + ['--version'], env=self.env, capture_output=True, text=True, timeout=30)
        self.assertRegex(r.stdout, r'Dice Workstation \d+\.\d+')


if __name__ == '__main__':
    unittest.main(verbosity=2)
