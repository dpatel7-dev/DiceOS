#!/usr/bin/env python3
"""Tests for prism.  python3 -m unittest discover -s daemon"""
import base64
import http.client
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import prism  # noqa: E402


def stat_mode(path):
    return os.stat(path).st_mode & 0o777


class DicedTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ['DICE_USER'] = __import__('pwd').getpwuid(os.getuid()).pw_name
        cls.tmp = tempfile.mkdtemp()
        cls.web = os.path.join(cls.tmp, 'web')
        os.makedirs(cls.web)
        with open(os.path.join(cls.web, 'index.html'), 'w') as f:
            f.write('<!doctype html><html><head><title>t</title></head><body>hi</body></html>')
        with open(os.path.join(cls.web, 'a.js'), 'w') as f:
            f.write('var a = 1;')
        os.makedirs(os.path.join(cls.web, 'suite', 'hum'))
        with open(os.path.join(cls.web, 'suite', 'hum', 'index.html'), 'w') as f:
            f.write('<!doctype html><html><head><title>hum</title></head><body>hum</body></html>')
        cls.settings = os.path.join(cls.tmp, 'etc', 'settings.json')
        cls.srv = prism.make_server(0, cls.web, cls.settings)
        cls.port = cls.srv.server_address[1]
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        home = os.path.expanduser('~')
        cls.play = os.path.join(home, 'dice-test-%d' % os.getpid())
        os.makedirs(cls.play, exist_ok=True)

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        shutil.rmtree(cls.tmp, ignore_errors=True)
        shutil.rmtree(cls.play, ignore_errors=True)

    def req(self, method, path, body=None, token=True, host=None, origin=None, raw=False):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=20)
        h = {'Host': host or '127.0.0.1:%d' % self.port}
        if token:
            h['X-Dice'] = prism.TOKEN
        if origin:
            h['Origin'] = origin
        data = body if (raw or body is None) else json.dumps(body)
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        out = r.read()
        c.close()
        return r.status, out

    def j(self, *a, **k):
        code, out = self.req(*a, **k)
        return code, json.loads(out or b'{}')

    def test_desktop_page_gets_the_secret(self):
        code, out = self.req('GET', '/', token=False)
        self.assertEqual(code, 200)
        self.assertIn(b'window.DICE_SYS=', out)
        self.assertIn(prism.TOKEN.encode(), out)
        code, out = self.req('GET', '/a.js', token=False)
        self.assertEqual((code, out), (200, b'var a = 1;'))

    def test_desk_beat_and_health(self):
        # the desktop says "I'm up" every 20 s; dice-keepup asks how long ago (healthz?desk=1)
        self.srv.desk_last = self.srv.desk_drew = None
        code, out = self.req('GET', '/healthz', token=False)
        self.assertEqual((code, out), (200, b'ok'))
        code, h = self.j('GET', '/healthz?desk=1', token=False)
        self.assertEqual(code, 200)
        self.assertEqual((h['desk'], h['drawn']), (None, None))
        # only the desktop itself can say so
        self.assertEqual(self.req('POST', '/api/desk/beat', {'drawn': True}, token=False)[0], 403)
        code, r = self.j('POST', '/api/desk/beat', {'drawn': False})
        self.assertEqual((code, r['ok']), (200, True))
        h = self.j('GET', '/healthz?desk=1', token=False)[1]
        self.assertLess(h['desk'], 5)
        self.assertIsNone(h['drawn'])
        self.j('POST', '/api/desk/beat', {'drawn': True})
        h = self.j('GET', '/healthz?desk=1', token=False)[1]
        self.assertLess(h['drawn'], 5)

    def test_suite_pages_frame_in_dice_only(self):
        # hum's, magpie's and den's own pages are shown in frames by DiceWeb: same origin only, and no secret in them
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=20)
        c.request('GET', '/suite/hum/index.html', headers={'Host': '127.0.0.1:%d' % self.port})
        r = c.getresponse(); out = r.read(); c.close()
        self.assertEqual(r.status, 200)
        self.assertEqual(r.getheader('Content-Security-Policy'), "frame-ancestors 'self'")
        self.assertNotIn(b'DICE_SYS', out)
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=20)
        c.request('GET', '/', headers={'Host': '127.0.0.1:%d' % self.port})
        r = c.getresponse(); r.read(); c.close()
        self.assertEqual(r.getheader('Content-Security-Policy'), "frame-ancestors 'none'")

    def test_dicelink_state(self):
        code, out = self.j('GET', '/api/link')
        self.assertEqual(code, 200)
        self.assertIn('wol', out)
        self.assertEqual(self.j('POST', '/api/link', {'action': 'wake', 'mac': 'nope'})[0], 400)
        self.assertEqual(self.j('POST', '/api/link', {'action': 'dance'})[0], 400)
        self.assertEqual(self.req('GET', '/api/link/input?token=wrong')[0], 403)

    def test_outsiders_are_refused(self):
        self.assertEqual(self.req('GET', '/api/status', token=False)[0], 403)
        self.assertEqual(self.req('GET', '/api/status', host='evil.example:7070')[0], 403)
        self.assertEqual(self.req('GET', '/', token=False, host='rebind.example')[0], 403)
        self.assertEqual(self.req('POST', '/api/power', {'action': 'reboot'}, origin='https://evil.example')[0], 403)
        self.assertEqual(self.req('OPTIONS', '/api/status')[0], 403)
        self.assertEqual(self.req('GET', '/../../etc/passwd', token=False)[0], 404)

    def test_status(self):
        code, s = self.j('GET', '/api/status')
        self.assertEqual(code, 200)
        for k in ('version', 'host', 'user', 'uptime', 'mem', 'wifi', 'volume', 'brightness'):
            self.assertIn(k, s)

    def test_settings_never_keep_secrets(self):
        code, s = self.j('POST', '/api/settings', {'look': 'night', 'password': 'hunter2', 'wifi': {'password': 'x'}})
        self.assertEqual(code, 200)
        saved = json.load(open(self.settings))
        self.assertEqual(saved['look'], 'night')
        self.assertNotIn('password', saved)
        self.assertNotIn('wifi', saved)

    def test_home_assistant_token_stays_here(self):
        # a pretend Home Assistant on this computer
        import http.server
        seen = []

        class HA(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def reply(self, data):
                body = json.dumps(data).encode()
                self.send_response(200 if self.headers.get('Authorization') == 'Bearer abc123' else 401)
                self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

            def do_GET(self):
                seen.append(('GET', self.path)); self.reply([{'entity_id': 'light.desk', 'state': 'on', 'attributes': {'friendly_name': 'Desk'}}])

            def do_POST(self):
                n = int(self.headers.get('Content-Length') or 0)
                seen.append(('POST', self.path, json.loads(self.rfile.read(n) or b'{}'))); self.reply([])

        ha = http.server.ThreadingHTTPServer(('127.0.0.1', 0), HA)
        threading.Thread(target=ha.serve_forever, daemon=True).start()
        try:
            code, r = self.j('POST', '/api/settings', {'homeassistant': 'http://127.0.0.1:%d' % ha.server_address[1], 'ha_token': 'abc123'})
            self.assertEqual(code, 200)
            self.assertTrue(r['settings']['ha_token_set'])
            self.assertNotIn('ha_token', json.load(open(self.settings)), 'the token is not in the settings file')
            self.assertEqual(oct(os.stat(prism.ha_token_path(self.settings)).st_mode & 0o777), '0o600')
            code, page = self.req('GET', '/', token=False)
            self.assertNotIn(b'abc123', page, 'the token never reaches the page')
            code, r = self.j('POST', '/api/ha', {'path': '/api/states'})
            self.assertEqual(r['data'][0]['entity_id'], 'light.desk')
            code, r = self.j('POST', '/api/ha', {'path': '/api/services/light/toggle', 'body': {'entity_id': 'light.desk'}})
            self.assertTrue(r['ok'])
            self.assertEqual(seen[-1], ('POST', '/api/services/light/toggle', {'entity_id': 'light.desk'}))
            code, r = self.j('POST', '/api/ha', {'path': '/api/config/core/restart'})
            self.assertFalse(r['ok'], 'only states and services')
            code, r = self.j('POST', '/api/ha', {'path': '/api/states/../config'})
            self.assertFalse(r['ok'])
        finally:
            ha.shutdown()

    def test_files(self):
        rel = '~/' + os.path.basename(self.play)
        self.assertEqual(self.j('POST', '/api/files', {'op': 'mkdir', 'path': rel + '/box'})[0], 200)
        self.assertEqual(self.j('POST', '/api/files', {'op': 'text', 'path': rel + '/box/hi.txt', 'text': 'hello'})[0], 200)
        code, listing = self.j('GET', '/api/files?path=' + rel + '/box')
        self.assertEqual([i['name'] for i in listing['items']], ['hi.txt'])
        code, out = self.req('GET', '/api/file?path=' + rel + '/box/hi.txt')
        self.assertEqual(out, b'hello')
        code, out = self.req('POST', '/api/file?path=' + rel + '/box/raw.bin', body=b'\x00\x01', raw=True)
        self.assertEqual(code, 200)
        self.assertEqual(self.j('POST', '/api/files', {'op': 'rename', 'path': rel + '/box/hi.txt', 'to': 'hey.txt'})[0], 200)
        self.assertEqual(self.j('POST', '/api/files', {'op': 'rename', 'path': rel + '/box/hey.txt', 'to': '../x'})[0], 400)
        self.assertEqual(self.j('POST', '/api/files', {'op': 'trash', 'path': rel + '/box/hey.txt'})[0], 200)
        self.assertFalse(os.path.exists(os.path.join(self.play, 'box', 'hey.txt')))
        # nothing outside home or plugged-in drives
        self.assertEqual(self.j('GET', '/api/files?path=/etc')[0], 400)
        self.assertEqual(self.req('GET', '/api/file?path=/etc/passwd')[0], 400)
        self.assertEqual(self.j('POST', '/api/files', {'op': 'text', 'path': '/tmp/escape.txt', 'text': 'x'})[0], 400)
        self.assertEqual(self.j('POST', '/api/files', {'op': 'trash', 'path': '~'})[0], 400)

    def test_dice_cloud_folder(self):
        rel = '~/' + os.path.basename(self.play) + '/Dice Cloud'
        # writing makes the folders, and keeps the time it's given
        code, r = self.req('POST', '/api/file?path=' + urllib.parse.quote(rel + '/Trips/2024/beach.jpg') + '&dirs=1&mtime=1700000000', body=b'jpeg!', raw=True)
        self.assertEqual(code, 200)
        self.assertEqual(json.loads(r)['mtime'], 1700000000)
        self.req('POST', '/api/file?path=' + urllib.parse.quote(rel + '/notes.txt'), body=b'hi', raw=True)
        self.req('POST', '/api/file?path=' + urllib.parse.quote(rel + '/.hidden'), body=b'no', raw=True)
        code, t = self.j('GET', '/api/files/tree?path=' + urllib.parse.quote(rel))
        self.assertEqual(sorted((f['path'], f['size']) for f in t['files']), [('Trips/2024/beach.jpg', 5), ('notes.txt', 2)])
        self.assertEqual(self.j('GET', '/api/files/tree?path=/etc')[1]['ok'], False)

    def test_trash_moving_and_room(self):
        rel = '~/' + os.path.basename(self.play)
        self.j('POST', '/api/files', {'op': 'mkdir', 'path': rel + '/tb'})
        self.j('POST', '/api/files', {'op': 'mkdir', 'path': rel + '/tb/in'})
        self.j('POST', '/api/files', {'op': 'text', 'path': rel + '/tb/note.txt', 'text': 'keep me'})
        # moving, and copying next to itself
        code, r = self.j('POST', '/api/files', {'op': 'move', 'path': rel + '/tb/note.txt', 'to': rel + '/tb/in'})
        self.assertEqual((code, r['path']), (200, rel + '/tb/in/note.txt'))
        self.assertEqual(self.j('POST', '/api/files', {'op': 'move', 'path': rel + '/tb', 'to': rel + '/tb/in'})[0], 400)
        code, r = self.j('POST', '/api/files', {'op': 'copy', 'path': rel + '/tb/in/note.txt', 'to': rel + '/tb/in'})
        self.assertEqual(r['path'], rel + '/tb/in/note copy.txt')
        # into the Trash with a note of where it was, and back again
        code, r = self.j('POST', '/api/files', {'op': 'trash', 'path': rel + '/tb/in/note.txt'})
        name = r['path']
        code, t = self.j('GET', '/api/trash')
        mine = [i for i in t['items'] if i['name'] == name]
        self.assertEqual(mine[0]['from'], rel + '/tb/in/note.txt')
        self.assertEqual(mine[0]['size'], 7)
        code, r = self.j('POST', '/api/files', {'op': 'restore', 'name': name})
        self.assertEqual((code, r['path']), (200, rel + '/tb/in/note.txt'))
        with open(os.path.join(self.play, 'tb', 'in', 'note.txt')) as f:
            self.assertEqual(f.read(), 'keep me')
        # its folder gone: it comes back home
        code, r = self.j('POST', '/api/files', {'op': 'trash', 'path': rel + '/tb/in/note copy.txt'})
        name = r['path']
        shutil.rmtree(os.path.join(self.play, 'tb', 'in'))
        code, r = self.j('POST', '/api/files', {'op': 'restore', 'name': name})
        self.assertEqual(r['path'], '~/note copy.txt')
        os.remove(os.path.expanduser(r['path'].replace('~', prism.Files(prism.desktop_user()).home, 1)))
        # gone for good
        code, r = self.j('POST', '/api/files', {'op': 'trash', 'path': rel + '/tb'})
        self.assertEqual(self.j('POST', '/api/files', {'op': 'forget', 'name': r['path']})[1]['count'], 1)
        self.assertNotIn(r['path'], [i['name'] for i in self.j('GET', '/api/trash')[1]['items']])
        self.assertEqual(self.j('POST', '/api/files', {'op': 'forget', 'name': '../../etc'})[0], 400)
        code, u = self.j('GET', '/api/files/usage')
        self.assertTrue(u['quota'] > u['used'] > 0)

    def test_flathub_catalog(self):
        import gzip
        root = tempfile.mkdtemp()
        apps = prism.Apps(root=root)
        base = apps.appstream()
        os.makedirs(os.path.join(base, 'icons', '128x128'))
        xml = '''<?xml version="1.0"?><components version="0.8" origin="flathub">
          <component type="desktop-application"><id>org.videolan.VLC</id><name>VLC</name><name xml:lang="fr">VLC fr</name>
            <summary>VLC media player, the open-source multimedia framework</summary><icon type="cached" width="128" height="128">org.videolan.VLC.png</icon>
            <categories><category>AudioVideo</category><category>Player</category></categories></component>
          <component type="desktop"><id>com.moonlight_stream.Moonlight.desktop</id><name>Moonlight</name><summary>Stream games from your NVIDIA GameStream and Sunshine servers</summary>
            <categories><category>Game</category></categories></component>
          <component type="runtime"><id>org.freedesktop.Platform</id><name>Freedesktop Platform</name></component>
          <component type="desktop-application"><id>bad id</id><name>Nope</name></component>
        </components>'''
        with gzip.open(os.path.join(base, 'appstream.xml.gz'), 'wt') as f:
            f.write(xml)
        cat = apps.catalog()
        self.assertEqual([a['id'] for a in cat], ['org.videolan.VLC', 'com.moonlight_stream.Moonlight'])
        self.assertEqual((cat[0]['name'], cat[0]['icon'], cat[0]['cats']), ('VLC', True, ['AudioVideo', 'Player']))
        self.assertEqual([a['id'] for a in apps.search('moon')], ['com.moonlight_stream.Moonlight'])
        self.assertEqual([a['id'] for a in apps.search('', 'AudioVideo')], ['org.videolan.VLC'])
        self.assertEqual([a['id'] for a in apps.search('stream games')], ['com.moonlight_stream.Moonlight'])
        open(os.path.join(base, 'icons', '128x128', 'org.videolan.VLC.png'), 'wb').close()
        self.assertTrue(apps.icon('org.videolan.VLC').endswith('org.videolan.VLC.png'))
        self.assertIsNone(apps.icon('../../etc/passwd'))
        self.assertEqual(apps.install('rm -rf /')['state'], 'failed')
        shutil.rmtree(root)

    def test_jobs_and_closing_the_app_on_top(self):
        apps = prism.Apps()
        j = apps.job('t', 'Testing', [[sys.executable, '-c', 'import sys; [print("Installing", p, "%") for p in (10, 50, 100)]'], [sys.executable, '-c', 'print("ok")']])
        for _ in range(200):  # (a busy computer takes a while to start two Pythons)
            if apps.jobs['t']['state'] != 'working':
                break
            time.sleep(0.05)
        self.assertEqual((apps.jobs['t']['state'], apps.jobs['t']['pct']), ('done', 100))
        apps.job('f', 'Failing', [[sys.executable, '-c', 'import sys; print("error: No remote refs found for x"); sys.exit(1)']])
        for _ in range(200):
            if apps.jobs['f']['state'] != 'working':
                break
            time.sleep(0.05)
        self.assertEqual(apps.jobs['f']['error'], 'No remote refs found for x')
        # something on top of Dice: Home closes it (and only when something's there)
        self.assertFalse(apps.close_front())
        was = os.environ.get('DICE_USER')
        os.environ['DICE_USER'] = __import__('pwd').getpwuid(os.getuid()).pw_name
        try:
            r = apps.launch([sys.executable, '-c', 'import time; time.sleep(30)'], 'Sleepy', 'web', 'x')
            self.assertTrue(r['ok'])
            self.assertEqual(apps.front()['name'], 'Sleepy')
            p = apps.running[-1]['proc']
            self.assertTrue(apps.close_front())
            p.wait(timeout=5)
            self.assertIsNone(apps.front())
        finally:
            if was is None:
                del os.environ['DICE_USER']
            else:
                os.environ['DICE_USER'] = was
        # a remote's Home, and Super + Esc, reach it; other keys don't
        hits = []
        keys = prism.PowerKeys(lambda ev: hits.append(ev), home=lambda: hits.append('home') or True)
        ev = lambda code, value: struct.pack('llHHi', 0, 0, 1, code, value)
        keys.handle(ev(172, 1) + ev(172, 0))
        keys.handle(ev(125, 1) + ev(1, 1) + ev(1, 0) + ev(125, 0) + ev(1, 1))
        self.assertEqual(hits, ['home', 'home'])
        r = prism.Remote('/nonexistent/settings.json')
        q = prism.queue.Queue()
        r.subs.add(q)
        r.intercept = lambda e: e['a'] in ('home', 'menu')
        r.press('key pressed: root menu (9) current(ff)')
        r.press('key pressed: up (1) current(ff)')
        self.assertEqual(q.get_nowait()['a'], 'up')

    def test_changing_this_computer_after_install(self):
        boot = prism.boot_module()
        ran, real_sh, real_open = [], boot.sh, boot.open if hasattr(boot, 'open') else None
        boot.sh = lambda cmd, **kw: (ran.append(cmd), (0, ''))[1]
        writes = {}

        class Buf:
            def __init__(self, p): self.p = p; self.t = ''
            def write(self, s): self.t += s
            def __enter__(self): return self
            def __exit__(self, *a): writes[self.p] = self.t

        import builtins
        boot.open = lambda p, mode='r', *a, **k: Buf(p) if str(p).startswith('/etc/') and 'w' in mode else builtins.open(p, mode, *a, **k)
        try:
            # SSH stays off while the password is still the one it came with
            r = prism.device_change(self.settings, {'timezone': 'America/New_York', 'keyboard': 'gb', 'ssh': True, 'looks': 'heaven', 'text': 'large'})  # its old name
            self.assertIn('Set the keyboard to gb', r['done'])
            self.assertTrue(any('SSH stayed off' in p for p in r['problems']))
            self.assertNotIn(['systemctl', 'enable', '--now', 'ssh'], ran)
            self.assertIn('XKBLAYOUT="gb"', writes['/etc/default/keyboard'])
            s = json.load(open(self.settings))
            self.assertEqual((s['looks'], s['text']), ('traced', 'large'))
            self.assertNotIn('welcome', s)  # Settings shows what happened itself
            # once a password of your own is set, it can
            s['password_set'] = True
            json.dump(s, open(self.settings, 'w'))
            r = prism.device_change(self.settings, {'ssh': True})
            self.assertIn(['systemctl', 'enable', '--now', 'ssh'], ran)
            self.assertEqual(prism.device_change(self.settings, {'nonsense': 1})['ok'], False)
            # a name it can't use is turned down
            r = prism.device_change(self.settings, {'computer': 'My PC!'})
            self.assertTrue(r['problems'])
        finally:
            boot.sh = real_sh
            if real_open is None:
                del boot.open
            else:
                boot.open = real_open

    def test_screens_inputs_like_a_kvm(self):
        M = prism.Monitors
        detect = 'Display 1\n   I2C bus:  /dev/i2c-6\n   DRM connector:           card1-DP-1\n   Monitor:                 DEL:DELL U2720Q:ABC123\n\nInvalid display\n   I2C bus:  /dev/i2c-9\n\nDisplay 2\n   I2C bus:  /dev/i2c-7\n   Monitor:  GSM::\n'
        self.assertEqual([(s['n'], s['name'], s['bus']) for s in M.parse_detect(detect)], [(1, 'DELL U2720Q', '/dev/i2c-6'), (2, 'Screen 2', '/dev/i2c-7')])
        caps = 'Model: U2720Q\n   Feature: 10 (Brightness)\n   Feature: 60 (Input Source)\n      Values:\n         1b: Unrecognized value\n         0f: DisplayPort-1\n         11: HDMI-1\n   Feature: 62 (Audio speaker volume)\n      Values: 00: off\n'
        self.assertEqual(M.parse_caps(caps), [0x1B, 0x0F, 0x11])
        self.assertEqual(M.parse_current('VCP 60 SNC x0f'), 0x0F)
        self.assertEqual(M.parse_current('VCP code 0x60 (Input Source                  ): HDMI-1 (sl=0x11)'), 0x11)
        self.assertIsNone(M.parse_current('Display not found'))
        # switching: what DiceOS is on is remembered, and "come back" goes there
        ran, real_run, real_has, real_glob = [], prism.run, prism.has, prism.glob.glob
        state = {'cur': 0x0F}

        def fake_run(cmd, **kw):
            ran.append(cmd)
            if cmd[:2] == ['ddcutil', 'detect']:
                return 0, detect
            if 'capabilities' in cmd:
                return 0, caps
            if 'getvcp' in cmd:
                return 0, 'VCP 60 SNC x%02x' % state['cur']
            if 'setvcp' in cmd:
                state['cur'] = int(cmd[-1], 16)
                return 0, ''
            return 1, ''
        prism.run, prism.has = fake_run, lambda p: p == 'ddcutil' or real_has(p)
        prism.glob.glob = lambda pat: ['/dev/i2c-6'] if pat.startswith('/dev/i2c') else real_glob(pat)
        try:
            m = prism.Monitors()
            L = m.list()
            self.assertTrue(L['ok'])
            ins = L['screens'][0]['inputs']
            self.assertEqual([(i['name'], i['here']) for i in ins], [('USB-C', False), ('DisplayPort 1', True), ('HDMI 1', False)])
            self.assertTrue(m.switch(1, 0x11)['ok'])
            self.assertIn(['ddcutil', '--display', '1', '--noverify', 'setvcp', '60', '0x11'], ran)
            self.assertEqual(state['cur'], 0x11)
            self.assertEqual(m.home[1], 0x0F)  # still DiceOS's input, not the one it switched to
            self.assertTrue(m.back()['ok'])
            self.assertEqual(state['cur'], 0x0F)
            self.assertFalse(m.switch(1, 999)['ok'])
            self.assertFalse(m.switch(40, 0x11)['ok'])
        finally:
            prism.run, prism.has, prism.glob.glob = real_run, real_has, real_glob
        prism.has = lambda p: False
        try:
            self.assertFalse(prism.Monitors().list()['ok'])
        finally:
            prism.has = real_has

    def test_remote_buttons_and_hdmi_things(self):
        got, closed = [], []
        keys = prism.PowerKeys(got.append, home=lambda: bool(closed) and closed.pop(), front=lambda: None, voice_key=lambda: 66)
        ev = lambda code, value: struct.pack('llHHi', 0, 0, 1, code, value)
        keys.handle(ev(158, 1) + ev(158, 2) + ev(158, 0))  # Back: down, a repeat (ignored), up
        keys.handle(ev(172, 1) + ev(172, 0))  # Home with nothing on top: Dice's Home
        closed.append(True)
        keys.handle(ev(172, 1) + ev(172, 0))  # Home with an app on top: closes it, nothing else
        keys.handle(ev(582, 1) + ev(582, 0) + ev(66, 1))  # the microphone button, and one taught in Settings
        self.assertEqual([(e['a'], e['down']) for e in got], [('b', True), ('b', False), ('home', True), ('home', False), ('voice', True), ('voice', False), ('voice', True)])
        got.clear()
        keys.front = lambda: {'name': 'VLC'}
        keys.handle(ev(158, 1))  # Back belongs to the app on top
        keys.learn = time.monotonic() + 5
        keys.handle(ev(250, 1))
        self.assertEqual(got, [{'learned': 250}])
        # the TV's bus: what's plugged in, switching to it, passing buttons on
        scan = ['CEC bus information', '===================', 'device #0: TV', 'address:       0.0.0.0', 'active source: no', 'vendor:        Samsung', 'osd string:    TV', 'power status:  on', '',
                'device #4: Playback 1', 'address:       1.0.0.0', 'active source: yes', 'osd string:    DiceOS', '', 'device #8: Playback 2', 'address:       2.0.0.0', 'active source: no',
                'vendor:        Sony', 'osd string:    PlayStation 5', 'power status:  standby', '', 'currently active source: Playback 1 (4)']
        devs = prism.Remote.parse_scan(scan)
        self.assertEqual([(d['la'], d['name'], d['pa']) for d in devs], [(0, 'TV', '0.0.0.0'), (4, 'DiceOS', '1.0.0.0'), (8, 'PlayStation 5', '2.0.0.0')])
        r = prism.Remote('/nonexistent/settings.json')
        sent = []

        class Pipe:
            def write(self, s):
                sent.append(s.strip())

            def flush(self):
                pass

        class Proc:
            stdin = Pipe()

            def poll(self):
                return None
        r.proc, r.la = Proc(), 4
        r.heard('logical address(es) = Playback 1 (4)')
        r.switch('2.0.0.0')
        r.key(8, 'a')
        r.key(8, 'd7')
        self.assertEqual(sent, ['tx 4F:86:20:00', 'tx 48:44:00', 'tx 48:45', 'tx 48:44:27', 'tx 48:45'])
        self.assertFalse(r.key(8, 'nope')['ok'])
        self.assertFalse(r.switch('2.0.0')['ok'])
        q = prism.queue.Queue()
        r.subs.add(q)
        r.heard("TV (0): power status changed from 'standby' to 'on'")
        self.assertEqual(q.get_nowait(), {'tv': 'on'})
        # Deuce: lookups only from the allowed places; listening needs setting up first
        self.assertFalse(prism.lookup('https://evil.example/x')['ok'])
        self.assertFalse(prism.lookup('http://site.api.espn.com/x')['ok'])
        v = prism.Voice(lambda e: None, prism.Apps())
        v.ROOT = tempfile.mkdtemp()
        self.assertEqual(v.start()['need'], 'setup')
        self.assertFalse(v.status()['ready'])

    def test_antenna_tuner_stays_local(self):
        for h in ('hdhomerun.local', '192.168.1.40', '10.0.0.7', 'hdhomerun', '172.20.1.2'):
            self.assertTrue(prism.local_host(h), h)
        for h in ('example.com', '8.8.8.8', '172.40.1.1', 'a b', ''):
            self.assertFalse(prism.local_host(h), h)
        self.assertFalse(prism.tuner_lineup('evil.example')['ok'])
        self.assertFalse(prism.Apps().watch('http://example.com/auto/v4.1', 'x')['ok'])

    def test_standby_and_wake(self):
        code, r = self.j('POST', '/api/power', {'action': 'standby'})
        self.assertEqual((code, r['ok']), (200, True))
        self.assertTrue(self.j('GET', '/api/status')[1]['standby'])
        code, r = self.j('POST', '/api/power', {'action': 'wake'})
        self.assertTrue(r['was'])
        self.assertFalse(self.j('GET', '/api/status')[1]['standby'])

    def test_moonlight_game_lists(self):
        self.assertEqual(prism.Apps.parse_games('Desktop\nSteam Big Picture\n\n'), ['Desktop', 'Steam Big Picture'])
        self.assertEqual(prism.Apps.parse_games('Name, ID, HDR, App collection, Hidden, Direct launch, Boxart URL\n"Desktop", 1, false, false, false, false, \nSteam Big Picture, 2, false, false, false, false, x'), ['Desktop', 'Steam Big Picture'])
        apps = prism.Apps(root='/nonexistent')
        apps.moonlight = lambda: None
        self.assertEqual(apps.games('pc.local')['need'], 'moonlight')
        apps.moonlight = lambda: ['true']
        self.assertFalse(apps.games('pc; rm -rf /')['ok'])
        self.assertEqual(apps.pair('pc.local', '12345')['state'], 'failed')
        self.assertFalse(apps.play('pc.local', 'a\nb')['ok'])

    def test_only_web_addresses_open(self):
        code, r = self.j('POST', '/api/open', {'url': 'file:///etc/passwd'})
        self.assertFalse(r['ok'])

    def test_tv_remote_keys(self):
        self.assertEqual(prism.parse_cec_key('DEBUG:   [ 1234]\tkey pressed: select (0) current(ff) duration(0)'), ('a', 'select'))
        self.assertEqual(prism.parse_cec_key('key pressed: F2 (red) (72) current(ff)'), ('red', 'F2 (red)'))
        self.assertEqual(prism.parse_cec_key('key pressed: channel up (30)'), ('rb', 'channel up'))
        self.assertEqual(prism.parse_cec_key('key pressed: 7 (27)'), ('d7', '7'))
        self.assertIsNone(prism.parse_cec_key('key released: select (0) D:120ms'))
        self.assertIsNone(prism.parse_cec_key('key pressed: something odd (fe)'))
        r = prism.Remote('/nonexistent/settings.json')
        q = prism.queue.Queue()
        r.subs.add(q)
        self.assertEqual(r.press('key pressed: up (1) current(ff)'), {'a': 'up', 'key': 'up'})
        self.assertIsNone(r.press('key pressed: up (1) current(ff)'))  # the same press, said twice at once
        self.assertEqual(q.get_nowait(), {'a': 'up', 'key': 'up'})
        self.assertFalse(r.send('format the disk')['ok'])

    def test_version_comes_from_the_version_file(self):
        with open(os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(prism.__file__))), 'VERSION')) as f:
            self.assertEqual(prism.VERSION, f.read().strip())

    def test_shield_keeps_its_own_part_of_the_hosts_file(self):
        d = tempfile.mkdtemp()
        try:
            hosts, lst, settings = os.path.join(d, 'hosts'), os.path.join(d, 'domains.txt'), os.path.join(d, 'settings.json')
            mine = '127.0.0.1 localhost\n::1 ip6-localhost\n192.168.1.5 nas # my own line\n'
            with open(hosts, 'w') as f:
                f.write(mine)
            with open(lst, 'w') as f:
                f.write('# notes\nads.example.com\ntracker.test\ngithub.com\nnot an address\n')
            sh = prism.Shield(settings, hosts=hosts, store=os.path.join(d, 'store'), builtin=lst)
            st = sh.apply()
            with open(hosts) as f:
                text = f.read()
            self.assertTrue(text.startswith(mine))                       # nothing of yours is touched
            self.assertIn('0.0.0.0 ads.example.com\n', text)
            self.assertNotIn('github.com', text)                         # what DiceOS needs is never blocked
            self.assertEqual(st['blocking'], 2)
            self.assertTrue(st['system'])
            sh.change({'action': 'allow', 'site': 'tracker.test'})        # let one through
            self.assertNotIn('tracker.test', open(hosts).read())
            self.assertEqual(sh.cfg()['allow'], ['tracker.test'])
            self.assertFalse(sh.change({'action': 'allow', 'site': 'no such thing'})['ok'])
            sh.change({'system': False})                                  # off: the hosts file is as it was
            self.assertEqual(open(hosts).read(), mine)
            sh.change({'system': True})
            self.assertEqual(sh.ours(), 1)
            # the big list, as the web gives it
            names = prism.Shield.names_in('# Title: StevenBlack\n127.0.0.1 localhost\n0.0.0.0 0.0.0.0\n0.0.0.0 a.ads.test # x\n0.0.0.0 b.ads.test\n0.0.0.0 raw.githubusercontent.com\n')
            self.assertEqual(names, {'a.ads.test', 'b.ads.test'})
            big = '\n'.join('0.0.0.0 ad%d.example.net' % i for i in range(1500))

            class Answer:
                def __init__(self, body): self.body = body
                def __enter__(self): return self
                def __exit__(self, *a): return False
                def read(self, n=-1): return self.body.encode()
            real = prism.urllib.request.urlopen
            prism.urllib.request.urlopen = lambda req, timeout=0: Answer(big)
            try:
                st = sh.update()
            finally:
                prism.urllib.request.urlopen = real
            self.assertTrue(st['ok'])
            self.assertEqual(st['big'], 1500)
            self.assertEqual(sh.ours(), 1501)
            prism.urllib.request.urlopen = lambda req, timeout=0: Answer('0.0.0.0 just.one.test\n')
            try:
                st = sh.update()                                           # a list that's too short isn't used
            finally:
                prism.urllib.request.urlopen = real
            self.assertFalse(st['ok'])
            self.assertEqual(sh.ours(), 1501)
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_links_from_other_apps_open_in_lens(self):
        sysm = self.srv.system
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        c.request('POST', '/api/browse', body=json.dumps({'url': 'https://example.com/'}), headers={'Host': '127.0.0.1:%d' % self.port, 'X-Dice-Open': 'wrong'})
        r = c.getresponse(); r.read(); c.close()
        self.assertEqual(r.status, 403)
        opened, real = [], sysm.lens
        sysm.lens = lambda url=None: (opened.append(url), {'ok': True})[1]
        try:
            c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
            c.request('POST', '/api/browse', body=json.dumps({'url': 'https://example.com/a?b=1'}), headers={'Host': '127.0.0.1:%d' % self.port, 'X-Dice-Open': prism.OPEN_TOKEN})
            r = c.getresponse(); out = json.loads(r.read()); c.close()
            self.assertEqual(out, {'ok': True})
            self.assertEqual(opened, ['https://example.com/a?b=1'])
            self.assertFalse(sysm.browse('file:///etc/passwd')['ok'])
            self.assertFalse(sysm.browse('javascript:alert(1)')['ok'])
            self.assertEqual(len(opened), 1)
        finally:
            sysm.lens = real
        # Lens's start page, in every new tab: and no secret in it (the old address still works)
        for addr in ('/?lens=1', '/?serene=1'):
            code, page = self.req('GET', addr, token=False)
            self.assertEqual(code, 200)
            self.assertIn(b'DICE_LENS', page)
            self.assertNotIn(prism.TOKEN.encode(), page)
            self.assertNotIn(b'DICE_SYS', page)

    def test_deuce_answers_from_the_web(self):
        d = tempfile.mkdtemp()
        try:
            duck = ('<div><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.nasa.gov%2Fsky&amp;rut=x">Why is the sky blue? - NASA</a>'
                    '<a class="result__snippet" href="x">Sunlight is <b>scattered</b> by the air.</a></div>'
                    '<div><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">An ad</a></div>'
                    '<div><a class="result__a" href="https://example.org/blue">Blue light</a><a class="result__snippet" href="y">Short waves scatter more.</a></div>')
            asked = []

            def fetch(url, data=None, headers=None, limit=0, timeout=0):
                asked.append(url)
                if 'duckduckgo' in url:
                    return duck, 'text/html'
                if 'w/api.php' in url:
                    return json.dumps({'query': {'search': [{'title': 'Diffuse sky radiation'}]}}), 'application/json'
                if 'rest_v1' in url:
                    return json.dumps({'title': 'Diffuse sky radiation', 'extract': 'The sky looks blue because air scatters blue light most. It is called Rayleigh scattering. More text.'}), 'application/json'
                if 'chat/completions' in url:
                    body = json.loads(data)
                    self.assertIn('[1]', body['messages'][-1]['content'])
                    self.assertEqual(headers['Authorization'], 'Bearer gsk_testkey12345')
                    return json.dumps({'choices': [{'message': {'content': 'Air scatters blue light the most [1][2].'}}]}), 'application/json'
                return '<html><body><p>' + 'Blue light has a short wavelength and is scattered by gas molecules. ' * 3 + '</p></body></html>', 'text/html'
            a = prism.Answers(os.path.join(d, 'settings.json'), fetch=fetch)
            out = a.ask('why is the sky blue')
            self.assertTrue(out['ok'])
            self.assertIsNone(out['ai'])
            self.assertEqual([s['site'] for s in out['sources']], ['nasa.gov', 'en.wikipedia.org', 'example.org'])
            self.assertNotIn('An ad', json.dumps(out))
            self.assertIn('[1]', out['answer'])
            # an AI of your own
            self.assertFalse(a.set_ai({'provider': 'groq', 'key': 'x'})['ok'])
            self.assertFalse(a.set_ai({'provider': 'nope', 'key': 'gsk_testkey12345'})['ok'])
            pub = a.set_ai({'provider': 'groq', 'key': 'gsk_testkey12345'})
            self.assertTrue(pub['set'])
            self.assertNotIn('gsk_testkey12345', json.dumps(pub))
            self.assertEqual(stat_mode(a.key_path()), 0o600)
            out = a.ask('why is the sky blue', [{'q': 'hi', 'a': 'hello'}])
            self.assertEqual(out['answer'], 'Air scatters blue light the most [1][2].')
            self.assertEqual(out['ai'], 'Groq')
            self.assertTrue(a.set_ai({'provider': 'groq'})['set'])        # same AI, key kept
            self.assertFalse(a.set_ai({'provider': ''})['set'])           # and forgotten
            self.assertFalse(a.ask('   ')['ok'])
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_the_start_up_splash_follows_traced_mode(self):
        d = tempfile.mkdtemp()
        try:
            settings, themes = os.path.join(d, 'settings.json'), os.path.join(d, 'themes')
            os.makedirs(os.path.join(themes, 'dice-heaven'))  # the old one goes
            self.assertEqual(prism.ensure_splash(settings, themes=themes, real=False), 'dice')
            self.assertFalse(os.path.exists(os.path.join(themes, 'dice-heaven')))
            for name in ('dice', 'dice-traced'):
                self.assertTrue(os.path.isfile(os.path.join(themes, name, name + '.script')))
                self.assertTrue(os.path.isfile(os.path.join(themes, name, 'restarting.png')))
            self.assertTrue(os.path.isfile(os.path.join(themes, 'dice-traced', 'scene.png')))
            prism.save_settings(settings, {'looks': 'traced'})
            self.assertEqual(prism.ensure_splash(settings, themes=themes, real=False), 'dice-traced')
            prism.save_settings(settings, {'looks': 'heaven'})  # its old name still works
            self.assertEqual(prism.ensure_splash(settings, themes=themes, real=False), 'dice-traced')
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_updates_bring_the_power_button_rule(self):
        etc = tempfile.mkdtemp()
        try:
            os.makedirs(os.path.join(etc, 'xdg'))
            with open(os.path.join(etc, 'xdg', 'mimeapps.list'), 'w') as f:
                f.write('[Default Applications]\nimage/png=photos.desktop\nx-scheme-handler/https=firefox.desktop\nx-scheme-handler/http=serenetab.desktop\n\n[Added Associations]\ntext/plain=edit.desktop\n')
            for rel in (('usr-share', 'applications', 'serenetab.desktop'), ('chromium', 'policies', 'managed', 'dice-serenetab.json')):
                os.makedirs(os.path.join(etc, *rel[:-1]), exist_ok=True)
                open(os.path.join(etc, *rel), 'w').close()
            self.assertTrue(prism.ensure_system_files(etc=etc))
            with open(os.path.join(etc, 'systemd', 'logind.conf.d', 'dice.conf')) as f:
                self.assertIn('HandlePowerKey=ignore', f.read())
            # Lens is the computer's web browser (and SereneTab's files, from before, are gone)
            with open(os.path.join(etc, 'usr-share', 'applications', 'lens.desktop')) as f:
                entry = f.read()
            self.assertIn('bin/dice-open %U', entry)
            self.assertIn('Name=Lens', entry)
            with open(os.path.join(etc, 'chromium', 'policies', 'managed', 'dice-lens.json')) as f:
                policy = json.load(f)
            self.assertIn('?lens=1', policy['NewTabPageLocation'])
            self.assertEqual(policy['ExtensionSettings'][prism.LENS_ID]['toolbar_pin'], 'force_pinned')  # Back to Dice, always there
            self.assertEqual(policy['WebRtcLocalIpsAllowedUrls'], ['http://127.0.0.1:7070'])  # DiceLink at home: its real address
            self.assertFalse(os.path.exists(os.path.join(etc, 'usr-share', 'applications', 'serenetab.desktop')))
            self.assertFalse(os.path.exists(os.path.join(etc, 'chromium', 'policies', 'managed', 'dice-serenetab.json')))
            with open(os.path.join(etc, 'xdg', 'mimeapps.list')) as f:
                mime = f.read()
            self.assertIn('image/png=photos.desktop', mime)              # yours stay
            self.assertIn('text/plain=edit.desktop', mime)
            self.assertIn('x-scheme-handler/https=lens.desktop', mime)
            self.assertIn('x-scheme-handler/http=lens.desktop', mime)
            self.assertNotIn('serenetab', mime)
            self.assertNotIn('firefox', mime)
            self.assertEqual(mime.count('[Default Applications]'), 1)
            self.assertFalse(prism.ensure_system_files(etc=etc))  # already there
        finally:
            shutil.rmtree(etc, ignore_errors=True)

    def test_updates_bring_new_service_files(self):
        # an update only swaps /opt/dice: Prism puts its new service files in place itself (the old one
        # still started it as "diced"), but only ones that are there already
        etc = tempfile.mkdtemp()
        try:
            units = os.path.join(etc, 'systemd', 'system')
            os.makedirs(units)
            with open(os.path.join(units, 'dice.service'), 'w') as f:
                f.write('[Service]\nExecStart=/usr/bin/python3 /opt/dice/daemon/diced.py --web /opt/dice/diceweb\n')
            self.assertTrue(prism.ensure_system_files(etc=etc))
            with open(os.path.join(units, 'dice.service')) as f:
                unit = f.read()
            self.assertIn('daemon/prism.py', unit)
            self.assertIn('WatchdogSec=', unit)
            self.assertFalse(os.path.exists(os.path.join(units, 'dice-update.timer')))   # (not one it didn't have)
            self.assertFalse(prism.ensure_system_files(etc=etc))
        finally:
            shutil.rmtree(etc, ignore_errors=True)

    def test_old_name_still_starts_it(self):
        # computers that updated from before 2.9.3 start daemon/diced.py: it runs Prism
        here = os.path.dirname(os.path.abspath(__file__))
        out = subprocess.run([sys.executable, os.path.join(here, 'diced.py'), '--help'], capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0)
        self.assertIn('system helper', out.stdout)

    def test_finding_files(self):
        home = tempfile.mkdtemp()
        try:
            for p in ('Documents/essay draft.txt', 'Documents/old/Essay notes.md', 'Music/song.mp3', '.secret/essay.txt', 'node_modules/essay.js'):
                full = os.path.join(home, p)
                os.makedirs(os.path.dirname(full), exist_ok=True)
                open(full, 'w').close()
            f = prism.Files.__new__(prism.Files)
            f.user, f.home, f.roots = 'me', os.path.realpath(home), [os.path.realpath(home)]
            got = [x['path'] for x in f.find('essay')]
            self.assertEqual(got, ['~/Documents/essay draft.txt', '~/Documents/old/Essay notes.md'])  # not hidden ones, not node_modules
            self.assertEqual([x['name'] for x in f.find('ess notes')], ['Essay notes.md'])
            self.assertTrue(f.find('documents')[0]['dir'])
            self.assertEqual(f.find('   '), [])
        finally:
            shutil.rmtree(home, ignore_errors=True)

    def test_power_key(self):
        # capabilities/key: words of a long each, most significant first; KEY_POWER is bit 116
        self.assertIn(116, prism.key_bits('10000000000000 0', 64))
        self.assertIn(116, prism.key_bits('100000 0 0 0', 32))  # a 32-bit kernel
        self.assertIn(30, prism.key_bits('1000000000007 ff800000000007ff febeffdfffefffff fffffffffffffffe', 64))  # a keyboard: KEY_A
        self.assertNotIn(116, prism.key_bits('0'))
        self.assertEqual(prism.key_bits(''), set())
        ev = prism.INPUT_EVENT
        raw = ev.pack(0, 0, 4, 4, 0x70) + ev.pack(0, 0, 1, 116, 1) + ev.pack(0, 0, 0, 0, 0) + ev.pack(0, 0, 1, 116, 0)
        self.assertEqual(prism.parse_input_events(raw), [(116, 1), (116, 0)])
        got = []
        pk = prism.PowerKeys(got.append, root='/nonexistent')
        pk.handle(raw)
        pk.handle(raw)  # the same press from a second device, at once
        self.assertEqual(got, [{'a': 'power', 'key': 'Power'}])
        pk.start()
        self.assertFalse(pk.started)  # nothing to watch here

    def test_remote_events_stream(self):
        import http.client
        code, r = self.j('GET', '/api/remote')
        self.assertEqual(code, 200)
        self.assertIn('available', r)
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        c.request('GET', '/api/events', headers={'X-Dice': prism.TOKEN})
        res = c.getresponse()
        self.assertEqual(res.status, 200)
        self.assertEqual(res.getheader('Content-Type'), 'text/event-stream')
        first = res.fp.readline().decode()
        self.assertTrue(first.startswith('data: ') and '"cec"' in first)
        c.close()
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=5)
        c.request('GET', '/api/events')
        self.assertEqual(c.getresponse().status, 403)  # not without the secret
        c.close()

    def test_bluetooth_lists(self):
        devs = prism.parse_bt_devices('Device 5C:BA:37:1F:20:8A Wireless Controller\nDevice 00:1b:66:a2:4c:17 Speaker\nnot a device\nDevice 5C:BA:37:1F:20:8A Wireless Controller')
        self.assertEqual([d['mac'] for d in devs], ['5C:BA:37:1F:20:8A', '00:1B:66:A2:4C:17'])
        info = prism.parse_bt_info('Device 5C:BA:37:1F:20:8A (public)\n\tName: Wireless Controller\n\tIcon: input-gaming\n\tPaired: yes\n\tTrusted: yes\n\tConnected: no\n\tBattery Percentage: 0x50 (80)')
        self.assertEqual((info['paired'], info['connected'], info['icon'], info['battery']), (True, False, 'input-gaming', 80))
        self.assertTrue(prism.bt_worked(0, 'Attempting to pair with X\nPairing successful'))
        self.assertFalse(prism.bt_worked(1, 'Failed to pair: org.bluez.Error.AuthenticationFailed'))
        self.assertIn('pairing mode', prism.friendly_bt('Failed to pair: org.bluez.Error.AuthenticationFailed'))

    def test_bluetooth_only_takes_real_addresses(self):
        real_has = prism.has
        prism.has = lambda p: True if p == 'bluetoothctl' else real_has(p)
        try:
            for mac in ('', 'AA:BB', '5C:BA:37:1F:20:8A; reboot', '../../etc'):
                code, r = self.j('POST', '/api/bluetooth', {'action': 'pair', 'mac': mac})
                self.assertFalse(r['ok'])
                self.assertIn("isn't a Bluetooth device", r['error'])
        finally:
            prism.has = real_has

    def test_screenshot_needs_grim_and_a_screen(self):
        code, r = self.j('POST', '/api/screenshot', {})
        self.assertEqual(code, 200)
        if not prism.has('grim'):
            self.assertIn('grim', r['error'])

    def test_nm_fields(self):
        self.assertEqual(prism.split_nm(r'yes:My\:Net:80'), ['yes', 'My:Net', '80'])

    def ws_open(self, token):
        s = socket.create_connection(('127.0.0.1', self.port), timeout=10)
        key = base64.b64encode(os.urandom(16)).decode()
        s.sendall(('GET /api/term?token=%s&cols=80&rows=24 HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                   'Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\nOrigin: http://127.0.0.1:%d\r\n\r\n' % (token, self.port, key, self.port)).encode())
        head = b''
        while b'\r\n\r\n' not in head:
            chunk = s.recv(1)
            if not chunk:
                break
            head += chunk
        return s, head, key

    def term_says(self, shell_body, mode=0o755):
        # the Terminal with a shell that ends straight away: it says why, not just "The shell has closed"
        d = tempfile.mkdtemp()
        sh = os.path.join(d, 'shell')
        with open(sh, 'w') as f:
            f.write(shell_body)
        os.chmod(sh, mode)
        a, b = socket.socketpair()
        old = os.environ.get('SHELL')
        os.environ['SHELL'] = sh
        try:
            t = threading.Thread(target=prism.pty_session, args=(a, 'root', 80, 24), daemon=True)
            t.start()
            got, end = b'', time.time() + 8
            b.settimeout(0.5)
            while time.time() < end:
                try:
                    data = b.recv(4096)
                except socket.timeout:
                    continue
                if not data:
                    break
                got += data
                if b'\x88' in got:   # its close frame: it's finished
                    break
            b.close()
            t.join(5)
        finally:
            if old is None:
                os.environ.pop('SHELL', None)
            else:
                os.environ['SHELL'] = old
        return got

    @unittest.skipUnless(hasattr(os, 'fork'), 'needs a pseudo-terminal')
    def test_terminal_says_why_the_shell_ended(self):
        self.assertIn(b'stopped as soon as it started (code 3)', self.term_says('#!/bin/sh\nexit 3\n'))
        self.assertIn(b"couldn't start", self.term_says('not a program\n', 0o644))

    def test_terminal(self):
        s, head, key = self.ws_open('nope')
        self.assertIn(b' 403 ', head.split(b'\r\n')[0])
        s.close()
        s, head, key = self.ws_open(prism.TOKEN)
        self.assertIn(b' 101 ', head.split(b'\r\n')[0])
        self.assertIn(prism.ws_accept(key).encode(), head)
        mask = os.urandom(4)
        msg = b'echo dice-$((6*7))\n'
        s.sendall(bytes([0x82, 0x80 | len(msg)]) + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(msg)))
        got, end = b'', time.time() + 8
        s.settimeout(1)
        while b'dice-42' not in got and time.time() < end:
            try:
                data = s.recv(4096)
                if not data:
                    break
                got += data
            except socket.timeout:
                pass
        self.assertIn(b'dice-42', got)
        s.close()



class WatchdogTest(unittest.TestCase):
    """Prism tells systemd it's fine only when it answered itself (dice.service's WatchdogSec)."""
    def test_sd_notify(self):
        import socket as so
        d = tempfile.mkdtemp()
        path = os.path.join(d, 'notify')
        rx = so.socket(so.AF_UNIX, so.SOCK_DGRAM)
        rx.bind(path)
        rx.settimeout(2)
        try:
            self.assertTrue(prism.sd_notify('WATCHDOG=1', path))
            self.assertEqual(rx.recv(64), b'WATCHDOG=1')
        finally:
            rx.close()
        self.assertFalse(prism.sd_notify('WATCHDOG=1', ''))

    def test_pings_only_when_it_answers(self):
        said = []
        self.assertIsNone(prism.keep_watchdog(1, usec='', ask=lambda: True, notify=said.append))
        prism.keep_watchdog(1, usec='180000000', ask=lambda: False, notify=said.append, forever=False).join(5)
        self.assertEqual(said, [])
        prism.keep_watchdog(1, usec='180000000', ask=lambda: True, notify=said.append, forever=False).join(5)
        self.assertEqual(said, ['WATCHDOG=1'])

    def test_first_start_after_an_old_update(self):
        # started by the dice.service from before 2.9.3 (no watchdog, so no NOTIFY_SOCKET), which Prism has
        # just replaced: systemd now expects pings, at its usual address
        d = tempfile.mkdtemp()
        unit = os.path.join(d, 'dice.service')
        with open(unit, 'w') as f:
            f.write('[Service]\nExecStart=x\nWatchdogSec=180\nNotifyAccess=main\n')
        said = []
        notify = lambda msg, to=None: said.append((msg, to))  # noqa: E731
        prism.keep_watchdog(1, ask=lambda: True, notify=notify, forever=False, env={'INVOCATION_ID': 'abc'}, unit=unit).join(5)
        self.assertEqual(said, [('WATCHDOG=1', '/run/systemd/notify')])
        # not under systemd, or a service file without one: nothing
        self.assertIsNone(prism.keep_watchdog(1, ask=lambda: True, notify=notify, env={}, unit=unit))
        self.assertIsNone(prism.keep_watchdog(1, ask=lambda: True, notify=notify, env={'INVOCATION_ID': 'abc'}, unit=os.path.join(d, 'none')))
        # started by the new one: systemd said where, and how often
        said.clear()
        prism.keep_watchdog(1, ask=lambda: True, notify=notify, forever=False, env={'INVOCATION_ID': 'abc', 'NOTIFY_SOCKET': '/x', 'WATCHDOG_USEC': '180000000'}, unit=unit).join(5)
        self.assertEqual(said, [('WATCHDOG=1', None)])

    def test_service_has_the_watchdog(self):
        unit = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'system', 'dice.service')).read()
        self.assertIn('WatchdogSec=', unit)
        self.assertIn('Restart=always', unit)
        self.assertIn('StartLimitIntervalSec=0', unit)


class GraphicsTest(unittest.TestCase):
    """The graphics chip: is it drawing, and if not, Prism gets what's missing."""
    def machine(self, nodes=('card1', 'renderD128'), driver='v3d', drivers=True):
        d = tempfile.mkdtemp()
        dev, drm, lib = (os.path.join(d, x) for x in ('dev', 'drm', 'lib'))
        os.makedirs(dev)
        for n in nodes:
            open(os.path.join(dev, n), 'w').close()
            os.makedirs(os.path.join(drm, n, 'device'))
            os.symlink('/sys/bus/platform/drivers/' + driver, os.path.join(drm, n, 'device', 'driver'))
        os.makedirs(os.path.join(lib, 'aarch64-linux-gnu', 'dri'))
        if drivers:
            open(os.path.join(lib, 'aarch64-linux-gnu', 'dri', 'v3d_dri.so'), 'w').close()
        return dict(dev=dev, drm=drm, libs=(lib,))

    def test_is_it_drawing(self):
        st = prism.gpu_check(**self.machine())
        self.assertTrue(st['ok'])
        self.assertEqual(st['driver'], 'v3d')
        st = prism.gpu_check(**self.machine(drivers=False))      # a Pi before 2.11: no Mesa
        self.assertEqual((st['ok'], st['why']), (False, 'no-drivers'))
        self.assertIn('processor draws everything', st['text'])
        self.assertEqual(prism.gpu_check(**self.machine(nodes=()))['why'], 'no-chip')
        self.assertEqual(prism.gpu_check(**self.machine(nodes=('card0',)))['why'], 'no-render')
        # newer Mesa keeps its drivers in libgallium
        m = self.machine(drivers=False)
        open(os.path.join(m['libs'][0], 'aarch64-linux-gnu', 'libgallium-25.0.so'), 'w').close()
        self.assertTrue(prism.gpu_check(**m)['ok'])

    def test_which_are_missing(self):
        have = {'libgbm1'}
        known = {'libgl1-mesa-dri', 'libgbm1', 'labwc'}
        fake = lambda cmd, **kw: (0 if (cmd[0] == 'dpkg' and cmd[-1] in have) or (cmd[0] == 'apt-cache' and cmd[-1] in known) else 1, '')  # noqa: E731
        self.assertEqual(prism.missing_packages(('libgl1-mesa-dri', 'libgbm1', 'nonesuch', 'labwc'), fake), ['libgl1-mesa-dri', 'labwc'])

    def test_gets_the_drivers_then_asks_for_a_restart(self):
        pushed, calls = [], []
        g = prism.Graphics(pushed.append, log=os.path.join(tempfile.mkdtemp(), 'packages.log'))
        real = (prism.gpu_check, prism.missing_packages, prism.subprocess.call)
        prism.gpu_check = lambda **kw: {'ok': False, 'why': 'no-drivers', 'access': True, 'text': ''}
        prism.missing_packages = lambda names, run_=None: [n for n in names if n in ('libgl1-mesa-dri', 'labwc')]
        prism.subprocess.call = lambda cmd, **kw: (calls.append(cmd), 0)[1]
        try:
            g.fix(wait=True)
        finally:
            prism.gpu_check, prism.missing_packages, prism.subprocess.call = real
        self.assertEqual(calls[0], ['dpkg', '--configure', '-a'])      # a half-finished install is finished first
        apt = [c for c in calls if 'apt-get' in c]
        self.assertEqual(len(apt), 1)
        self.assertEqual(apt[0][-2:], ['libgl1-mesa-dri', 'labwc'])
        self.assertIn('DPkg::Lock::Timeout=600', apt[0])              # waits for an update that's going
        self.assertEqual(pushed, [{'restart': 'graphics', 'got': ['libgl1-mesa-dri', 'labwc']}])
        self.assertTrue(g.state['restart'])
        self.assertFalse(g.state['busy'])
        # offline: it says so, and tries again later (no restart asked for)
        pushed.clear()
        prism.gpu_check = lambda **kw: {'ok': False, 'why': 'no-drivers', 'access': True, 'text': ''}
        prism.missing_packages = lambda names, run_=None: ['libgl1-mesa-dri']
        prism.subprocess.call = lambda cmd, **kw: 100
        g2 = prism.Graphics(pushed.append, log=os.path.join(tempfile.mkdtemp(), 'packages.log'))
        try:
            g2.fix(wait=True)
        finally:
            prism.gpu_check, prism.missing_packages, prism.subprocess.call = real
        self.assertIn('online', g2.state['error'])
        self.assertEqual(pushed, [])

    def test_who_is_really_drawing(self):
        # the screen (labwc) with Mesa's driver loaded: the chip; the desktop's Chromium with SwiftShader: the processor
        home, proc = tempfile.mkdtemp(), tempfile.mkdtemp()
        def p(pid, comm, maps, args=()):
            os.makedirs(os.path.join(proc, str(pid)))
            with open(os.path.join(proc, str(pid), 'comm'), 'w') as f:
                f.write(comm + '\n')
            with open(os.path.join(proc, str(pid), 'maps'), 'w') as f:
                f.write(maps)
            with open(os.path.join(proc, str(pid), 'cmdline'), 'wb') as f:
                f.write(b'\0'.join(a.encode() for a in args) + b'\0')
        p(10, 'labwc', '7f00 r-xp /usr/lib/aarch64-linux-gnu/dri/v3d_dri.so\n')
        p(11, 'chromium', '7f00 r-xp /usr/lib/chromium/libvk_swiftshader.so\n', ['chromium', '--type=gpu-process', '--user-data-dir=%s/.config/dice/shell' % home])
        p(12, 'chromium', '7f00 r-xp /usr/lib/aarch64-linux-gnu/libgallium-25.0.so\n', ['chromium', '--type=gpu-process', '--user-data-dir=%s/.config/dice/browser' % home])  # (Lens: not the desktop)
        self.assertEqual(prism.drawing_now(home, proc), {'screen': 'chip', 'desktop': 'processor'})

    def windows(self, screen=None, labwc='labwc 0.8.1 (+xwayland +nls +rsvg)', candidate='0.8.1-1+rpt1', tries=None, windows=None, journal=''):
        home, proc, d = tempfile.mkdtemp(), tempfile.mkdtemp(), tempfile.mkdtemp()
        if screen:
            os.makedirs(os.path.join(proc, '50'))
            with open(os.path.join(proc, '50', 'comm'), 'w') as f:
                f.write(screen + '\n')
        if tries is not None:
            os.makedirs(os.path.join(home, '.config', 'dice'))
            with open(os.path.join(home, '.config', 'dice', 'labwc-tries'), 'w') as f:
                f.write('boot1 %d\n' % tries)
        settings = os.path.join(d, 'settings.json')
        with open(settings, 'w') as f:
            json.dump({'screen': {'windows': windows}} if windows is not None else {}, f)
        def fake(cmd, **kw):
            if cmd[0] == 'labwc':
                return (0, labwc) if labwc else (127, 'labwc is not installed')
            if cmd[0] == 'apt-cache':
                return 0, 'labwc:\n  Installed: (none)\n  Candidate: %s\n' % (candidate or '(none)')
            if cmd[0] == 'journalctl':
                return 0, journal
            return 1, ''
        return prism.windows_status(settings, user='pi', run_=fake, proc=proc, home=home, boot='boot1')

    def test_says_why_apps_are_not_in_windows(self):
        self.assertEqual(self.windows(screen='labwc')['why'], 'on')
        self.assertEqual(self.windows(screen='cage', windows=False)['why'], 'off')
        st = self.windows(screen='cage', labwc='', candidate='0.8.1-1+rpt1')       # not installed: it can be got
        self.assertEqual((st['why'], st['can_get']), ('missing', True))
        st = self.windows(screen='cage', labwc='', candidate='')                    # nowhere to get it from
        self.assertEqual((st['why'], st['can_get']), ('missing', False))
        self.assertIn('Debian 13', st['text'])
        st = self.windows(screen='cage', labwc='labwc 0.6.1', candidate='0.6.1-1')  # Debian 12's: too old
        self.assertEqual((st['why'], st['can_get'], st['labwc']), ('old', False, '0.6.1'))
        st = self.windows(screen='cage', labwc='labwc 0.6.1', candidate='0.8.1-1+rpt1')
        self.assertEqual((st['why'], st['can_get']), ('old', True))
        self.assertEqual(self.windows(screen='cage')['why'], 'restart')             # ready: the desktop hasn't restarted since
        st = self.windows(screen='cage', tries=2, journal='Chromium noise\n00:00:01 [ERROR] [backend/drm] no outputs\ndice-compositor: labwc stopped straight away (1); try 2\n')
        self.assertEqual(st['why'], 'failed')
        self.assertEqual(st['said'], ['00:00:01 [ERROR] [backend/drm] no outputs', 'dice-compositor: labwc stopped straight away (1); try 2'])
        self.assertEqual(self.windows(screen='cage', tries=1)['why'], 'restart')    # (one stop: it tries again by itself)

    def test_gets_labwc_then_asks_to_restart_the_desktop(self):
        pushed, calls = [], []
        w = prism.Windows(pushed.append, log=os.path.join(tempfile.mkdtemp(), 'packages.log'))
        real = (prism.subprocess.call, prism.windows_status, prism.desktop_user)
        prism.subprocess.call = lambda cmd, **kw: (calls.append(cmd), 0)[1]
        prism.windows_status = lambda *a, **kw: {'why': 'missing'}
        prism.desktop_user = lambda: 'nobody-here'
        try:
            w.act('get', wait=True)
        finally:
            prism.subprocess.call, prism.windows_status, prism.desktop_user = real
        self.assertEqual([c for c in calls if 'apt-get' in c][0][-2:], ['labwc', 'xwayland'])
        self.assertEqual(pushed, [{'restart': 'windows'}])
        self.assertEqual(w.state['error'], '')
        self.assertFalse(w.act('nonsense')['ok'])

    def test_joins_wifi_when_networkmanager_cant_tell_the_password_kind(self):
        calls = []
        def fake(cmd, **kw):
            calls.append(cmd)
            if cmd[:3] == ['nmcli', 'radio', 'wifi']:
                return 0, 'enabled'
            if cmd[:4] == ['nmcli', 'dev', 'wifi', 'connect']:
                return 4, 'Error: 802-11-wireless-security.key-mgmt: property is missing.'
            if cmd[:6] == ['nmcli', '-t', '-f', 'SSID,SECURITY', 'dev', 'wifi']:
                return 0, 'Neighbour:WPA2\nHome Wi-Fi\\: 5G:WPA3\nSchool:WPA2 802.1X\n'
            if cmd[:5] == ['nmcli', '-t', '-f', 'DEVICE,TYPE', 'dev']:
                return 0, 'eth0:ethernet\nwlan0:wifi\nlo:loopback\n'
            return 0, ''
        real = prism.run
        prism.run = fake
        try:
            me = prism.System.__new__(prism.System)
            r = me.wifi_connect('Home Wi-Fi: 5G', 'hunter22')
            self.assertTrue(r['ok'])
            add = next(c for c in calls if c[:3] == ['nmcli', 'connection', 'add'])
            self.assertIn('sae', add)                                         # WPA3 only: SAE
            self.assertEqual(add[add.index('ifname') + 1], 'wlan0')
            self.assertEqual(add[add.index('wifi-sec.psk') + 1], 'hunter22')
            self.assertEqual(calls[-1], ['nmcli', 'connection', 'up', 'id', 'Home Wi-Fi: 5G'])
            calls.clear()
            self.assertTrue(me.wifi_connect('Neighbour', 'pw123456')['ok'])
            self.assertIn('wpa-psk', next(c for c in calls if c[:3] == ['nmcli', 'connection', 'add']))
            r = me.wifi_connect('School', 'pw123456')                         # a sign-in network: says so plainly
            self.assertFalse(r['ok'])
            self.assertIn('name and password', r['error'])
        finally:
            prism.run = real
        self.assertTrue(prism.friendly_nm('Error: 802-11-wireless-security.key-mgmt: property is missing.').startswith('DiceOS couldn\'t tell what kind'))

    def test_lens_windows_open_as_windows(self):
        import xml.etree.ElementTree as ET
        root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
        rc = ET.parse(os.path.join(root, 'labwc', 'rc.xml')).getroot()
        rules = {r.get('identifier'): [a.get('name') for a in r.findall('action')] for r in rc.iter('windowRule')}
        self.assertEqual(rules['dice-lens'], ['UnMaximize', 'ResizeTo', 'AutoPlace'])
        self.assertEqual(rules['*127.0.0.1__*'], ['ToggleAlwaysOnBottom'])   # (and the desktop stays underneath)
        self.assertIn('--class=dice-lens', prism.LENS_ARGS)

    def test_problem_report_keeps_secrets_out(self):
        def fake(cmd, **kw):
            if cmd[0] == 'journalctl':
                return 0, ('[ 1.0] dice-compositor: labwc stopped straight away (1); try 1\n[ 2.0] nmcli password hunter22 failed\n'
                           '[ 3.0] Error: connecting to 192.168.1.20 from 5c:ba:37:1f:20:8a\n[ 4.0] ordinary line\n')
            if cmd[0] == 'nmcli':
                return 0, 'wifi:connected\nloopback:connected (externally)\n'
            return 127, ''
        text = prism.problem_report(None, run_=fake, client={'version': '2.12.3', 'screen': '1920x1080', 'glass': 'Smooth',
                                                             'errors': ['TypeError: x is undefined (desk.js:10)', 'psk: abc']})
        self.assertIn('DiceOS ' + prism.VERSION, text)
        self.assertIn('labwc stopped straight away', text)
        self.assertNotIn('hunter22', text)
        self.assertNotIn('192.168.1.20', text)
        self.assertNotIn('5c:ba:37', text)
        self.assertNotIn('abc', text.split('Its errors')[1].split('----')[0])
        self.assertIn('TypeError: x is undefined', text)
        self.assertIn('Network: wifi:connected', text)

    def test_minecraft_starts_on_a_pi(self):
        self.assertEqual(prism.app_env_args('org.prismlauncher.PrismLauncher', 'Raspberry Pi 5 Model B Rev 1.0'),
                         ['--env=MESA_GLSL_VERSION_OVERRIDE=330', '--env=MESA_GL_VERSION_OVERRIDE=3.3'])
        self.assertEqual(prism.app_env_args('org.prismlauncher.PrismLauncher', 'Framework Laptop 13'), [])   # a PC's chip has it
        self.assertEqual(prism.app_env_args('net.supertuxkart.SuperTuxKart', 'Raspberry Pi 5 Model B Rev 1.0'), [])

    def test_setup_and_updates_bring_them_to_a_pi_too(self):
        root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
        install, update = prism.read(os.path.join(root, 'install.sh')), prism.read(os.path.join(root, 'bin', 'dice-update'))
        line = next(l for l in install.splitlines() if 'libgl1-mesa-dri' in l)
        self.assertFalse(line.startswith(' '))                           # not only inside "if it's a PC"
        self.assertIn('libgl1-mesa-dri', update)
        self.assertIn('labwc', update)


class LensTest(unittest.TestCase):
    """Lens, DiceOS's web browser: Chromium on top of Dice, with sure ways back."""
    REPO = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')

    def fake(self, running=False):
        home = tempfile.mkdtemp()
        launched = []

        class Apps:
            def running_kind(self, kind):
                return running and kind == 'lens'

            def launch(self, args, name, kind, key, watch=0.0, track=True):
                launched.append({'args': args, 'kind': kind, 'track': track})
                return {'ok': True}
        me = __import__('types').SimpleNamespace(apps=Apps(), settings_path=os.path.join(home, 'settings.json'))
        me.chromium = lambda: ('/usr/bin/chromium', 'root', {'HOME': home}, home)
        me.windowed = lambda: False
        me.lens = lambda url=None: prism.System.lens(me, url)
        return me, launched, home

    def test_opens_with_your_tabs_and_hands_over_new_ones(self):
        me, launched, home = self.fake()
        self.assertEqual(prism.System.lens(me, 'https://example.com/'), {'ok': True})
        a = launched[-1]
        self.assertEqual((a['kind'], a['track']), ('lens', True))
        self.assertIn('--user-data-dir=%s/.config/dice/browser' % home, a['args'])   # SereneTab's profile: still signed in
        self.assertIn('--restore-last-session', a['args'])
        self.assertEqual(a['args'][-1], 'https://example.com/')
        exts = next(x for x in a['args'] if x.startswith('--load-extension='))
        for e in ('shield', 'lens', 'lens-theme'):
            self.assertIn(os.sep + e, exts)
        self.assertNotIn('--kiosk', a['args'])                                       # a real browser, with a way out
        self.assertNotIn('--app', ' '.join(a['args']))
        # open already: the address goes to it as a new tab (and that little process isn't "on top")
        me, launched, home = self.fake(running=True)
        prism.System.lens(me, 'https://example.org/')
        self.assertEqual((launched[-1]['track'], launched[-1]['args'][-1]), (False, 'https://example.org/'))
        self.assertNotIn('--restore-last-session', launched[-1]['args'])
        self.assertFalse(prism.System.lens(me, 'file:///etc/passwd')['ok'])

    def test_websites_open_in_lens_and_tv_apps_full_screen(self):
        me, launched, home = self.fake()
        prism.System.open_url(me, 'https://www.youtube.com/watch?v=x')
        self.assertEqual(launched[-1]['kind'], 'lens')                                # not a window with no way out
        prism.System.open_url(me, 'https://www.netflix.com/', full=True, name='Netflix')
        tv = launched[-1]
        self.assertEqual(tv['kind'], 'tvapp')
        self.assertIn('--kiosk', tv['args'])
        self.assertIn('--user-data-dir=%s/.config/dice/apps/www.netflix.com' % home, tv['args'])
        # with apps in windows (labwc): a TV app is a big window with a close button, not a screen with no way out
        me.windowed = lambda: True
        prism.System.open_url(me, 'https://www.netflix.com/', full=True, name='Netflix')
        self.assertNotIn('--kiosk', launched[-1]['args'])
        self.assertIn('--start-maximized', launched[-1]['args'])
        self.assertEqual(launched[-1]['kind'], 'tvapp')
        me.windowed = lambda: False
        prism.System.open_url(me, 'https://play.geforcenow.com/', app=True)
        self.assertIn('--app=https://play.geforcenow.com/', launched[-1]['args'])
        self.assertEqual(launched[-1]['kind'], 'web')

    def test_its_own_settings(self):
        d = tempfile.mkdtemp()
        profile = os.path.join(d, '.config', 'dice', 'browser')
        self.assertTrue(prism.lens_prefs(profile, os.path.join(d, 'Downloads')))
        with open(os.path.join(profile, 'Default', 'Preferences')) as f:
            prefs = json.load(f)
        self.assertTrue(prefs['browser']['custom_chrome_frame'])                      # its own close button
        self.assertEqual(prefs['session']['restore_on_startup'], 1)
        self.assertEqual(prefs['download']['default_directory'], os.path.join(d, 'Downloads'))
        # what you've changed stays
        prefs['browser']['custom_chrome_frame'] = False
        with open(os.path.join(profile, 'Default', 'Preferences'), 'w') as f:
            json.dump(prefs, f)
        self.assertFalse(prism.lens_prefs(profile, os.path.join(d, 'Downloads')))
        with open(os.path.join(profile, 'Default', 'Preferences')) as f:
            self.assertFalse(json.load(f)['browser']['custom_chrome_frame'])
        # full screen before (cage): the first time with windows, it forgets that size; then keeps yours
        prefs['browser']['window_placement'] = {'maximized': True, 'left': 0, 'top': 0, 'right': 1920, 'bottom': 1080}
        with open(os.path.join(profile, 'Default', 'Preferences'), 'w') as f:
            json.dump(prefs, f)
        self.assertFalse(prism.lens_prefs(profile, os.path.join(d, 'Downloads')))           # (not in windows: left alone)
        self.assertTrue(prism.lens_prefs(profile, os.path.join(d, 'Downloads'), windowed=True))
        with open(os.path.join(profile, 'Default', 'Preferences')) as f:
            prefs = json.load(f)
        self.assertNotIn('window_placement', prefs['browser'])
        prefs['browser']['window_placement'] = {'maximized': False, 'left': 100, 'top': 80, 'right': 1300, 'bottom': 900}
        with open(os.path.join(profile, 'Default', 'Preferences'), 'w') as f:
            json.dump(prefs, f)
        self.assertFalse(prism.lens_prefs(profile, os.path.join(d, 'Downloads'), windowed=True))

    def test_holding_esc_goes_back_to_dice(self):
        ev = lambda code, value: struct.pack('llHHi', 0, 0, 1, code, value)  # noqa: E731
        for kind, want in (('lens', 1), ('tvapp', 1), ('app', 0)):
            hits = []
            keys = prism.PowerKeys(lambda e: None, home=lambda: hits.append('home') or True, front=lambda: {'kind': kind})
            keys.handle(ev(1, 1))
            keys.esc_at -= 1.0                      # (a second later)
            keys.handle(ev(1, 2) + ev(1, 2) + ev(1, 0))
            self.assertEqual(len(hits), want, kind)  # once, and not from other apps (a game may want Esc held)
        # a quick press is just Esc
        hits = []
        keys = prism.PowerKeys(lambda e: None, home=lambda: hits.append('home') or True, front=lambda: {'kind': 'lens'})
        keys.handle(ev(1, 1) + ev(1, 0))
        self.assertEqual(hits, [])
        # held and let go late, with no repeats from the keyboard
        keys.handle(ev(1, 1))
        keys.esc_at -= 1.0
        keys.handle(ev(1, 0))
        self.assertEqual(hits, ['home'])

    def test_finds_lens_open_from_before(self):
        # Prism started again while Lens was open: Home, Super + Esc and holding Esc still close it
        home, proc = tempfile.mkdtemp(), tempfile.mkdtemp()
        for pid, args in ((40, ['chromium', '--user-data-dir=%s/.config/dice/shell' % home, '--kiosk']),            # the desktop
                          (41, ['chromium', '--user-data-dir=%s/.config/dice/browser' % home, 'https://a']),        # Lens
                          (42, ['chromium', '--type=renderer', '--user-data-dir=%s/.config/dice/browser' % home]),  # a part of it
                          (43, ['chromium', '--user-data-dir=%s/.config/dice/apps/www.netflix.com' % home])):       # a TV app
            os.makedirs(os.path.join(proc, str(pid)))
            with open(os.path.join(proc, str(pid), 'cmdline'), 'wb') as f:
                f.write(b'\0'.join(a.encode() for a in args) + b'\0')
        self.assertEqual(prism.chromium_windows(home, proc), [41, 43])

    def test_the_extension_and_colours(self):
        import base64
        import hashlib
        with open(os.path.join(self.REPO, 'lens', 'manifest.json')) as f:
            m = json.load(f)
        der = base64.b64decode(m['key'])
        self.assertEqual(''.join(chr(ord('a') + int(c, 16)) for c in hashlib.sha256(der).hexdigest()[:32]), prism.LENS_ID)
        self.assertEqual(m['action']['default_title'], 'Back to Dice')
        for f in ('bg.js', 'home.js', 'icons/16.png', 'icons/128.png'):
            self.assertTrue(os.path.isfile(os.path.join(self.REPO, 'lens', f)), f)
        with open(os.path.join(self.REPO, 'lens-theme', 'manifest.json')) as f:
            self.assertIn('theme', json.load(f))
        self.assertFalse(os.path.exists(os.path.join(self.REPO, 'serenetab-theme')))

    def test_own_copies_of_the_extensions(self):
        # Chromium writes into an extension's folder (Shield's rules, indexed): the person gets their own copy
        root, home = tempfile.mkdtemp(), tempfile.mkdtemp()
        os.makedirs(os.path.join(root, 'shield', '_metadata'))
        for f, t in (('manifest.json', '{"name": "Shield"}'), ('bg.js', '1'), ('_metadata/x', 'stale')):
            with open(os.path.join(root, 'shield', f), 'w') as fh:
                fh.write(t)
        dest = os.path.join(home, 'ext', 'shield')
        self.assertEqual(prism.extension_copy('shield', dest, root=root), dest)
        self.assertTrue(os.path.isfile(os.path.join(dest, 'bg.js')))
        self.assertFalse(os.path.exists(os.path.join(dest, '_metadata')))        # (an old index never comes along)
        with open(os.path.join(dest, 'note'), 'w') as fh:                          # (what Chromium writes there stays...)
            fh.write('x')
        prism.extension_copy('shield', dest, root=root)
        self.assertTrue(os.path.exists(os.path.join(dest, 'note')))
        os.utime(os.path.join(root, 'shield', 'manifest.json'), (1, 1))            # (...until DiceOS changes it)
        prism.extension_copy('shield', dest, root=root)
        self.assertFalse(os.path.exists(os.path.join(dest, 'note')))
        self.assertIsNone(prism.extension_copy('nope', dest, root=root))
        # Lens loads the person's copies; the repo keeps no index of its own
        self.assertFalse(os.path.exists(os.path.join(self.REPO, 'shield', '_metadata')))
        args = prism.extension_args(home=home)
        self.assertIn(os.path.join(home, '.config', 'dice', 'ext', 'lens', 'shield'), args[0])
        session = prism.read(os.path.join(self.REPO, 'bin', 'dice-session'))
        self.assertIn('.config/dice/ext/desktop/shield', session)
        with open(os.path.join(self.REPO, 'shield', 'manifest.json')) as f:
            self.assertIn('key', json.load(f))                                     # (its own fixed ID, wherever it is)

    def test_shield_never_blocks_signing_in(self):
        # Google and Microsoft accounts (and Apple's) sign in through these: nothing in Shield's list may cover them
        listed = [l.strip().lower() for l in prism.read(os.path.join(self.REPO, 'shield', 'domains.txt')).splitlines() if l.strip() and not l.startswith('#')]
        for host in ('accounts.google.com', 'apis.google.com', 'ssl.gstatic.com', 'www.gstatic.com', 'accounts.youtube.com', 'myaccount.google.com',
                     'login.microsoftonline.com', 'login.live.com', 'account.live.com', 'account.microsoft.com', 'login.windows.net',
                     'aadcdn.msauth.net', 'aadcdn.msftauth.net', 'logincdn.msftauth.net', 'acctcdn.msauth.net', 'appleid.apple.com'):
            self.assertFalse([d for d in listed if host == d or host.endswith('.' + d)], host)

    def test_apps_in_windows(self):
        # labwc: apps in windows over the Dice desktop; cage if it isn't there, or didn't start twice
        comp = prism.read(os.path.join(self.REPO, 'bin', 'dice-compositor'))
        self.assertIn('labwc -C "$DICE/labwc" -s "$DICE/bin/dice-session"', comp)
        self.assertIn('exec cage -s -- "$DICE/bin/dice-session"', comp)
        self.assertIn('"$N" -lt 2', comp)
        self.assertIn("['screen']['windows']", comp)
        unit = prism.read(os.path.join(self.REPO, 'system', 'dice-session@.service'))
        self.assertIn('ExecStart=/opt/dice/bin/dice-compositor', unit)
        # the desktop is always underneath, with no frame, and not in Alt + Tab
        import xml.etree.ElementTree as ET
        rc = ET.parse(os.path.join(self.REPO, 'labwc', 'rc.xml')).getroot()
        rule = rc.find('windowRules/windowRule')
        self.assertTrue(__import__('fnmatch').fnmatch('chrome-127.0.0.1__-Default', rule.get('identifier')))
        self.assertFalse(__import__('fnmatch').fnmatch('chromium', rule.get('identifier')))      # (Lens isn't)
        self.assertEqual(rule.find('action').get('name'), 'ToggleAlwaysOnBottom')
        self.assertEqual((rule.get('serverDecoration'), rule.get('skipWindowSwitcher')), ('no', 'yes'))
        keys = {k.get('key'): k.find('action').get('name') for k in rc.find('keyboard')}
        self.assertEqual(keys['A-Tab'], 'NextWindow')
        self.assertNotIn('W-Return', keys)                                                       # (labwc's terminal key)
        self.assertIsNone(rc.find('keyboard/default'))
        menu = prism.read(os.path.join(self.REPO, 'labwc', 'menu.xml'))
        self.assertNotIn('<item', menu)                                                            # (no Exit in it)
        # in windows, the desktop starts again by itself when it stops, and the windows stay
        session = prism.read(os.path.join(self.REPO, 'bin', 'dice-session'))
        self.assertIn('while :; do desktop; sleep 1; done', session)
        self.assertIn('COMPOSITOR=$COMPOSITOR', session)

    def test_windows_draw_their_own_close_button(self):
        # cage (when it's used) runs without -d, so windows on top draw their own close button
        comp = prism.read(os.path.join(self.REPO, 'bin', 'dice-compositor'))
        line = next(l for l in comp.splitlines() if l.startswith('exec cage'))
        self.assertIn('cage -s --', line)
        self.assertNotIn(' -d ', line)


class UpdateTest(unittest.TestCase):
    """Check now says what it's doing straight away, and the Store's apps never hold it up."""
    TOOL = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'bin', 'dice-update')

    def updater(self, *args, held=False):
        d = tempfile.mkdtemp()
        bin_ = os.path.join(d, 'bin')
        os.makedirs(bin_)
        rec = os.path.join(d, 'flatpak.txt')
        # the newest is "0", so it never swaps anything in here
        fakes = {'curl': 'for a; do u=$a; done\ncase "$u" in *versions.json) echo \'{"dice":"0"}\';; *VERSION) echo 0;; esac\n',
                 'flatpak': 'echo "flatpak $*" >> "%s"\necho "(apps)" >&2\n' % rec}
        for name, body in fakes.items():
            with open(os.path.join(bin_, name), 'w') as f:
                f.write('#!/bin/sh\n' + body)
            os.chmod(os.path.join(bin_, name), 0o755)
        settings = os.path.join(d, 'settings.json')
        with open(settings, 'w') as f:
            json.dump({'updates': True}, f)
        lock = os.path.join(d, 'update.lock')
        env = dict(os.environ, PATH=bin_ + os.pathsep + os.environ['PATH'], DICE_SITE='https://site.test',
                   DICE_GITHUB='https://github.com/x/DiceOS', DICE_SETTINGS=settings, DICE_UPDATE_LOCK=lock)
        holder = None
        if held:
            import fcntl
            holder = open(lock, 'a')
            fcntl.flock(holder, fcntl.LOCK_EX)
        try:
            p = subprocess.run(['sh', self.TOOL] + list(args), capture_output=True, text=True, env=env, timeout=60)
        finally:
            if holder:
                holder.close()
        return p, prism.read(rec)

    def test_check_now_says_something_first_and_leaves_the_apps(self):
        p, apps = self.updater()
        self.assertEqual(p.returncode, 0, p.stderr)
        lines = p.stdout.splitlines()
        self.assertEqual(lines[0], 'Looking for a newer DiceOS...')
        self.assertIn('is the newest', lines[-1])
        self.assertEqual(apps, '')                                    # the Store's apps wait for the weekly check

    def test_the_weekly_check_does_the_apps_last(self):
        p, apps = self.updater('--auto')
        self.assertEqual(p.returncode, 0, p.stderr)
        lines = p.stdout.splitlines()
        self.assertEqual(lines[0], 'Looking for a newer DiceOS...')
        self.assertIn('is the newest', lines[1])
        self.assertEqual(lines[2], 'Updating the apps from the Dice Store...')
        self.assertIn('flatpak update --system -y --noninteractive', apps)

    def test_one_at_a_time(self):
        p, apps = self.updater(held=True)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stdout.strip(), 'DiceOS is already updating. It finishes by itself.')

    def test_settings_check_now(self):
        calls = []
        state = {'dice-update-now.service': 'inactive', 'dice-update.service': 'inactive'}

        def run(cmd, **kw):
            calls.append(cmd)
            if cmd[:2] == ['systemctl', 'show']:
                return 0, state[cmd[-1]]
            return 0, ''
        log = os.path.join(tempfile.mkdtemp(), 'dice-update.log')
        with open(log, 'w') as f:
            f.write('the last one\n')
        old_run, old_log = prism.run, prism.update_log
        prism.run, prism.update_log = run, lambda: log
        try:
            # in a unit of its own, so restarting Prism at the end doesn't stop it partway
            self.assertEqual(prism.System.update(None, systemd=True), {'ok': True})
            started = [c for c in calls if c[0] == 'systemd-run']
            self.assertEqual(len(started), 1)
            self.assertIn('--unit=dice-update-now.service', started[0])
            self.assertIn(log, started[0])
            self.assertEqual(prism.read(log), '')                      # a fresh log for this one
            # the weekly check is going already: that's the one to watch, not a second
            calls.clear()
            state['dice-update.service'] = 'activating'
            with open(log, 'w') as f:
                f.write('Looking for a newer DiceOS...\n')
            self.assertEqual(prism.System.update(None, systemd=True), {'ok': True, 'running': True})
            self.assertFalse([c for c in calls if c[0] == 'systemd-run'])
            self.assertIn('Looking', prism.read(log))
        finally:
            prism.run, prism.update_log = old_run, old_log

    def test_weekly_check_writes_the_same_log(self):
        unit = prism.read(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'system', 'dice-update.service'))
        self.assertIn('StandardOutput=truncate:/var/log/dice-update.log', unit)


class DiceLinkTest(unittest.TestCase):
    def test_magic_packet(self):
        p = prism.wol_packet('A4:BB:6D:12:34:56')
        self.assertEqual(len(p), 102)
        self.assertEqual(p[:6], b'\xff' * 6)
        self.assertEqual(p[6:12], bytes.fromhex('a4bb6d123456'))
        self.assertEqual(p[-6:], bytes.fromhex('a4bb6d123456'))
        self.assertEqual(prism.wol_packet('a4-bb-6d-12-34-56'), p)
        with self.assertRaises(ValueError):
            prism.wol_packet('not a mac')

    def test_typing_a_paragraph(self):
        keys = prism.link_text_keys('Hi! 42\n')
        self.assertEqual(keys, [('KeyH', True), ('KeyI', False), ('Digit1', True), ('Space', False), ('Digit4', False), ('Digit2', False), ('Enter', False)])
        self.assertEqual(prism.link_text_keys('\u00e9\u263a'), [])  # what a US keyboard can't type is skipped
        for name, _ in prism.link_text_keys('The quick brown fox: {"jumps"} over <the> lazy dog? ~_+|'):
            self.assertIn(name, prism.LINK_KEYS)

    def test_the_wired_card_comes_first(self):
        net = tempfile.mkdtemp()
        def card(name, mac, wireless=False, up=True):
            os.makedirs(os.path.join(net, name, 'device'))
            if wireless:
                os.makedirs(os.path.join(net, name, 'wireless'))
            with open(os.path.join(net, name, 'address'), 'w') as f:
                f.write(mac + '\n')
            with open(os.path.join(net, name, 'operstate'), 'w') as f:
                f.write('up\n' if up else 'down\n')
        card('wlan0', 'aa:aa:aa:aa:aa:aa', wireless=True)
        card('eth0', 'bb:bb:bb:bb:bb:bb', up=False)
        os.makedirs(os.path.join(net, 'lo'))
        self.assertEqual(prism.LinkHost(net).card(), {'iface': 'eth0', 'mac': 'bb:bb:bb:bb:bb:bb', 'wired': True})
        shutil.rmtree(os.path.join(net, 'eth0'))
        self.assertEqual(prism.LinkHost(net).card()['iface'], 'wlan0')
        self.assertIsNone(prism.LinkHost(os.path.join(net, 'none')).card())
        shutil.rmtree(net, ignore_errors=True)

    def test_waking_sends_packets(self):
        got = []
        rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        rx.bind(('127.0.0.1', 0))
        port = rx.getsockname()[1]
        host = prism.LinkHost()
        real = socket.socket.sendto
        def sendto(sock, data, addr):
            got.append((data, addr))
            return len(data)
        socket.socket.sendto = sendto
        try:
            r = host.wake('a4:bb:6d:12:34:56', '127.0.0.1')
        finally:
            socket.socket.sendto = real
            rx.close()
        self.assertTrue(r['ok'])
        self.assertIn(('127.0.0.1', 9), [a for _, a in got])
        self.assertTrue(all(d == prism.wol_packet('a4:bb:6d:12:34:56') for d, _ in got))
        self.assertTrue(port)

    def test_the_virtual_keyboard_speaks_linux(self):
        # the events written for a key press: (time, EV_KEY, KEY_A, 1) then a SYN
        inp = prism.LinkInput()
        r, w = os.pipe()
        inp.keys = w
        inp.mouse = w
        inp.handle({'t': 'k', 'c': 'KeyA', 'd': 1})
        size = struct.calcsize('llHHi')
        data = os.read(r, size * 2)
        _, _, t, c, v = struct.unpack('llHHi', data[:size])
        self.assertEqual((t, c, v), (prism.EV_KEY, 30, 1))
        self.assertEqual(struct.unpack('llHHi', data[size:])[2:], (prism.EV_SYN, 0, 0))
        self.assertEqual(inp.held, {30})
        inp.handle({'t': 'm', 'x': 0.5, 'y': 1})
        _, _, t, c, v = struct.unpack('llHHi', os.read(r, size * 3)[:size])
        self.assertEqual((t, c, v), (prism.EV_ABS, 0, prism.ABS_MAX // 2))
        inp.handle({'t': 'k', 'c': 'NoSuchKey', 'd': 1})  # ignored
        inp.mouse = inp.keys = None
        os.close(r)
        os.close(w)


class WantedAppsTest(unittest.TestCase):
    def test_the_apps_picked_on_the_website_install_in_diced(self):
        tmp = tempfile.mkdtemp()
        apps = prism.Apps(root=tmp, wanted=os.path.join(tmp, 'wanted.json'))
        apps.want(['org.videolan.VLC', 'bad id', 'com.valvesoftware.Steam'])
        self.assertEqual(json.load(open(apps.wanted)), ['org.videolan.VLC', 'com.valvesoftware.Steam'])
        got, done = [], {'org.videolan.VLC': 'done', 'com.valvesoftware.Steam': 'failed'}
        apps.online = lambda: True
        apps.has_flatpak = apps.has_flathub = lambda: True
        apps.catalog = lambda: [{'id': 'org.videolan.VLC'}]
        apps.installed = lambda fresh=False: []
        apps.install = lambda a: got.append(a) or {'key': a}
        apps.wait_job = lambda key, poll=2.0: {'state': done[key]}
        self.assertFalse(apps.install_wanted())  # VLC in; Steam isn't on Flathub for this computer: tries again
        self.assertEqual(json.load(open(apps.wanted)), ['com.valvesoftware.Steam'])
        apps.install_wanted()
        self.assertTrue(apps.install_wanted())  # (three goes, then it gives up on it)
        self.assertEqual(json.load(open(apps.wanted)), [])
        self.assertEqual(got, ['org.videolan.VLC', 'com.valvesoftware.Steam', 'com.valvesoftware.Steam', 'com.valvesoftware.Steam'])

    def test_waits_for_the_internet(self):
        tmp = tempfile.mkdtemp()
        apps = prism.Apps(root=tmp, wanted=os.path.join(tmp, 'wanted.json'))
        apps.want(['org.videolan.VLC'])
        apps.online = lambda: False
        self.assertFalse(apps.install_wanted())
        self.assertTrue(prism.Apps(root=tmp, wanted=os.path.join(tmp, 'none.json')).install_wanted())

    def test_an_app_that_stops_straight_away_says_why(self):
        apps = prism.Apps(root='/nonexistent')
        r = apps.launch([sys.executable, '-c', 'import sys; print("error: cannot open display"); sys.exit(1)'], 'GIMP', 'app', 'org.gimp.GIMP', watch=5)
        self.assertFalse(r['ok'])
        self.assertIn('GIMP stopped straight away: cannot open display', r['error'])
        self.assertTrue(apps.launch([sys.executable, '-c', 'import time; time.sleep(3)'], 'Fine', 'app', 'x.y.z', watch=0.3)['ok'])
        apps.close_front()


class DoorbellTest(unittest.TestCase):
    def bell(self, standby=True):
        ev, woke, wol = [], [], []
        b = prism.Doorbell(lambda: standby, lambda: woke.append(1), wol.append, ev.append)
        b.thread = threading.current_thread()  # (no background loop in the tests)
        return b, ev, woke, wol

    def test_rings_wake_a_pc_that_is_off_like_a_tv(self):
        b, ev, woke, wol = self.bell()
        host = 'a' * 32
        self.assertTrue(b.set({'host': host, 'hub': 'https://djp7.pythonanywhere.com'})['ok'])
        asked = []
        b.get = lambda path: asked.append(path) or {'wake': True, 'at': 123, 'on': True, 'asleep': True}
        self.assertEqual(b.check(1000), ['rang'])
        self.assertEqual(asked, ['/dice/link/%s/state' % host])
        self.assertEqual((woke, ev), ([1], [{'link': {'t': 'rang', 'at': 123}}]))
        self.assertEqual(b.check(1002), [])  # (not again straight away)

    def test_only_listens_for_its_own_bell_while_off(self):
        b, ev, woke, wol = self.bell(standby=False)
        b.set({'host': 'b' * 32})
        b.get = lambda path: self.fail('it asked while the screen was on (the page does it then)')
        self.assertEqual(b.check(1000), [])

    def test_helping_wake_a_pc_that_is_really_off(self):
        b, ev, woke, wol = self.bell(standby=False)
        pc = 'c' * 32
        self.assertTrue(b.set({'helpers': [{'id': pc, 'mac': 'a4:bb:6d:12:34:56', 'name': 'Desk PC'}], 'hid': 'pi4home'})['ok'])
        answers = iter([{'wake': False, 'at': 0}, {'wake': True, 'at': 50, 'on': False}, {'wake': True, 'at': 50, 'on': False}])
        asked = []
        b.get = lambda path: asked.append(path) or next(answers)
        self.assertEqual(b.check(1000), [])
        self.assertEqual(b.check(1011), ['woke:a4:bb:6d:12:34:56'])
        self.assertEqual(b.check(1022), [])  # the same ring: one wake-up
        self.assertEqual(wol, ['a4:bb:6d:12:34:56'])
        self.assertEqual(asked[0], '/dice/link/%s/wake?helper=pi4home' % pc)
        self.assertEqual(ev[-1]['link']['name'], 'Desk PC')

    def test_refuses_what_isnt_dicelink(self):
        b, *_ = self.bell()
        self.assertFalse(b.set({'host': 'nope'})['ok'])
        self.assertFalse(b.set({'host': 'a' * 32, 'hub': 'http://example.com'})['ok'])
        self.assertFalse(b.set({'host': 'a' * 32, 'hub': 'https://example.com/x'})['ok'])
        self.assertFalse(b.set({'helpers': [{'id': 'c' * 32, 'mac': 'a4:bb:6d:12:34:56'}], 'hid': 'bad id!'})['ok'])
        self.assertTrue(b.set({'helpers': [{'id': 'c' * 32, 'mac': 'not a mac'}]})['ok'])
        self.assertEqual(b.helps, [])


class FirstStartTest(unittest.TestCase):
    """The first start on a new card, and what happens if start-up goes wrong (bin/dice-repair and friends)."""
    REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

    def test_repair_puts_the_cards_id_back(self):
        # the card's ID changed, but /etc/fstab and cmdline.txt still look for the old one:
        # that's "Press Enter to continue" at start-up. dice-repair puts the real ID in both.
        import subprocess
        root = tempfile.mkdtemp()
        try:
            os.makedirs(os.path.join(root, 'etc'))
            os.makedirs(os.path.join(root, 'boot', 'firmware'))
            fstab = os.path.join(root, 'etc', 'fstab')
            cmdline = os.path.join(root, 'boot', 'firmware', 'cmdline.txt')
            with open(fstab, 'w') as f:
                f.write('proc /proc proc defaults 0 0\nPARTUUID=27b94958-01  /boot/firmware  vfat    defaults  0  2\n'
                        'PARTUUID=27b94958-02  /  ext4  defaults,noatime  0  1\n')
            with open(cmdline, 'w') as f:
                f.write('console=tty1 root=PARTUUID=27b94958-02 rootfstype=ext4 rootwait quiet splash\n')
            env = dict(os.environ, DICE_ROOT=root, DICE_TEST_ID='8a1c33f0')
            out = subprocess.run(['bash', os.path.join(self.REPO, 'bin', 'dice-repair')], env=env, capture_output=True, text=True).stdout
            self.assertIn('8a1c33f0', open(fstab).read())
            self.assertNotIn('27b94958', open(fstab).read())
            self.assertIn('root=PARTUUID=8a1c33f0-02 ', open(cmdline).read())
            self.assertIn('Fixed', out)
            # and when it's right, it changes nothing
            out = subprocess.run(['bash', os.path.join(self.REPO, 'bin', 'dice-repair')], env=env, capture_output=True, text=True).stdout
            self.assertIn('everything looks right', out)
        finally:
            shutil.rmtree(root)

    def test_terminal_has_a_shell_without_a_login_shell(self):
        # Raspberry Pi OS's first user has /usr/sbin/nologin until its own wizard runs
        import pwd
        real = pwd.getpwnam
        fake = pwd.struct_passwd(('dice', 'x', 1000, 1000, '', '/home/dice', '/usr/sbin/nologin'))
        pwd.getpwnam = lambda name: fake
        try:
            self.assertEqual(prism.user_env('dice')['SHELL'], '/bin/bash')
        finally:
            pwd.getpwnam = real

    def test_first_start_pieces_fit_together(self):
        with open(os.path.join(self.REPO, 'install.sh')) as f:
            install = f.read()
        # the image never waits for a key behind the start-up screen
        self.assertIn('systemctl mask systemd-firstboot.service', install)
        self.assertIn('/etc/cloud/cloud-init.disabled', install)
        self.assertIn('systemctl mask userconfig.service', install)  # masked: disabling wasn't enough
        # the first start switches on every service without a rule: the image keeps them as made
        self.assertIn('/etc/systemd/system-preset/00-dice.preset', install)
        self.assertIn('echo "disable *"', install)
        self.assertIn('systemctl disable getty@tty1.service', install)
        self.assertIn('dice-report.timer', install)
        with open(os.path.join(self.REPO, 'image', 'build-pc.sh')) as f:
            self.assertIn('\nuser-setup\n', f.read())  # the live system's user: without it, no desktop
        with open(os.path.join(self.REPO, 'system', 'dice-boot.service')) as f:
            self.assertIn('Before=plymouth-quit.service', f.read())  # the splash stays until the desktop is coming
        self.assertIn('dice-firstboot.service', install)
        self.assertIn('emergency.service.d', install)
        with open(os.path.join(self.REPO, 'system', 'emergency-dice.conf')) as f:
            self.assertIn('ExecStartPre=-/opt/dice/bin/dice-rescue', f.read())
        with open(os.path.join(self.REPO, 'system', 'dice-firstboot.service')) as f:
            self.assertIn('ConditionPathExists=!/var/lib/dice/ready', f.read())
        for theme in ('dice', 'dice-traced'):
            folder = os.path.join(self.REPO, 'plymouth', theme)
            self.assertTrue(os.path.exists(os.path.join(folder, 'settingup.png')))
            with open(os.path.join(folder, theme + '.script')) as f:
                script = f.read()
            for hook in ('SetUpdateStatusFunction', 'SetDisplayQuestionFunction', 'SetDisplayPasswordFunction', 'SetDisplayNormalFunction'):
                self.assertIn(hook, script)
        for name in ('dice-firstboot', 'dice-repair', 'dice-rescue', 'dice-report'):
            self.assertTrue(os.access(os.path.join(self.REPO, 'bin', name), os.X_OK), name)

    def test_wifi_comes_on_to_find_networks(self):
        # Raspberry Pi OS starts with Wi-Fi off: looking for networks switches it on first
        ran = []
        answers = {('nmcli', 'radio', 'wifi'): (0, 'disabled\n')}
        real_run, real_has, real_sleep = prism.run, prism.has, prism.time.sleep
        prism.run = lambda cmd, **kw: (ran.append(cmd), answers.get(tuple(cmd), (0, '*:Home Net:80:WPA2\n:Cafe:40:--\n')))[1]
        prism.has = lambda name: True
        prism.time.sleep = lambda s: None
        try:
            nets = prism.System.wifi_list(prism.System.__new__(prism.System))
        finally:
            prism.run, prism.has, prism.time.sleep = real_run, real_has, real_sleep
        self.assertIn(['rfkill', 'unblock', 'wifi'], ran)
        self.assertIn(['nmcli', 'radio', 'wifi', 'on'], ran)
        self.assertLess(ran.index(['nmcli', 'radio', 'wifi', 'on']), ran.index(['nmcli', 'dev', 'wifi', 'rescan']))
        self.assertEqual([n['ssid'] for n in nets['networks']], ['Home Net', 'Cafe'])

    def test_image_starts_american_with_wifi_on(self):
        with open(os.path.join(self.REPO, 'install.sh')) as f:
            install = f.read()
        self.assertIn('XKBLAYOUT="us"', install)
        self.assertIn('America/New_York', install)
        self.assertIn('cfg80211.ieee80211_regdom=US', install)
        self.assertIn('WirelessEnabled=true', install)

    def test_first_start_keeps_services_as_made(self):
        # the preset list install.sh writes: what's on stays on, the wizard and tty1's login
        # prompt stay off, and everything else ("disable *") isn't switched on by the first start
        import fnmatch
        import re
        import subprocess
        with open(os.path.join(self.REPO, 'install.sh')) as f:
            install = f.read()
        block = re.search(r'\n  \{\n(.*?)\n  \} > /etc/systemd/system-preset/00-dice.preset', install, re.S).group(1)
        tmp = tempfile.mkdtemp()
        try:
            etc = os.path.join(tmp, 'system')
            for d, unit in (('multi-user.target.wants', 'dice.service'), ('multi-user.target.wants', 'NetworkManager.service'),
                            ('timers.target.wants', 'dice-update.timer'), ('getty.target.wants', 'getty@tty1.service')):
                os.makedirs(os.path.join(etc, d), exist_ok=True)
                os.symlink('/usr/lib/systemd/system/' + unit, os.path.join(etc, d, unit))
            out = subprocess.run(['bash', '-c', '{\n' + block.replace('/etc/systemd/system', etc) + '\n}'], capture_output=True, text=True, check=True).stdout
            rules = [l.split()[:2] for l in out.splitlines() if l and not l.startswith('#')]

            def preset(unit):
                return next((verb for verb, pat in rules if fnmatch.fnmatch(unit, pat)), 'enable')
            for unit in ('dice.service', 'NetworkManager.service', 'dice-update.timer'):
                self.assertEqual(preset(unit), 'enable', unit)
            for unit in ('userconfig.service', 'getty@.service', 'ssh.service', 'systemd-networkd.service', 'anything-else.service'):
                self.assertEqual(preset(unit), 'disable', unit)
            self.assertEqual(rules[-1], ['disable', '*'])
        finally:
            shutil.rmtree(tmp)

    def test_desktop_start_is_tried_again(self):
        sys.path.insert(0, os.path.join(self.REPO, 'bin'))
        import importlib.machinery
        import importlib.util
        loader = importlib.machinery.SourceFileLoader('dice_boot_t', os.path.join(self.REPO, 'bin', 'dice-boot'))
        spec = importlib.util.spec_from_loader('dice_boot_t', loader)
        boot = importlib.util.module_from_spec(spec)
        loader.exec_module(boot)
        calls = []
        answers = iter([(1, "Transaction for dice-session@dice.service/start is destructive"), (0, '')])

        def fake(cmd, **kw):
            calls.append(cmd)
            return next(answers) if 'start' in cmd else (0, '')
        boot.sh, boot.time.sleep = fake, lambda s: None
        try:
            self.assertTrue(boot.start_desktop('dice'))
        finally:
            import time as real_time
            boot.time.sleep = real_time.sleep
        starts = [c for c in calls if 'start' in c]
        self.assertEqual(len(starts), 2)
        self.assertIn('getty@tty1.service', calls[0])  # the login prompt goes first
        self.assertIn(['chvt', '1'], calls)  # and the desktop's screen is the one shown

    def test_desktop_reloads_only_when_diceos_changes(self):
        # DiceWeb picks up a new DiceOS by reloading. It must compare DiceOS's version with the one
        # it started with, not with its own number: when the two differed (DiceOS 2.8.1, DiceWeb
        # 2.8.0) the screen reloaded every few seconds, forever.
        sysjs = os.path.join(self.REPO, 'diceweb', 'js', 'sys.js')
        if not os.path.exists(sysjs):
            self.skipTest('no diceweb copy')
        with open(sysjs) as f:
            code = f.read()
        self.assertNotIn('CATALOG.version', code)
        self.assertIn('info.version', code)

    def test_fstab_keeps_starting_without_bootfs(self):
        # the image's /boot/firmware line gets nofail, so a missing bootfs can't stop start-up
        import re
        import subprocess
        with open(os.path.join(self.REPO, 'install.sh')) as f:
            line = [l for l in f.read().splitlines() if 'nofail' in l and l.strip().startswith('sed')][0]
        tmp = tempfile.mkdtemp()
        try:
            fstab = os.path.join(tmp, 'fstab')
            with open(fstab, 'w') as f:
                f.write('PARTUUID=27b94958-01  /boot/firmware  vfat    defaults          0       2\n'
                        'PARTUUID=27b94958-02  /               ext4    defaults,noatime  0       1\n')
            subprocess.run(['bash', '-c', line.strip().replace('/etc/fstab', fstab)], check=True)
            out = open(fstab).read().splitlines()
            self.assertTrue(re.search(r'vfat\s+defaults,nofail,x-systemd\.before=local-fs\.target,x-systemd\.device-timeout=20s\s+0\s+2$', out[0]), out[0])
            self.assertTrue(out[1].endswith('defaults,noatime  0       1'))
        finally:
            shutil.rmtree(tmp)


class FakeOllama(threading.Thread):
    """A pretend Ollama: two models, and a chat that answers a few words at a time, then asks for a tool."""
    def __init__(self):
        import http.server
        seen = self.seen = []

        class H(http.server.BaseHTTPRequestHandler):
            protocol_version = 'HTTP/1.0'

            def log_message(self, *a):
                pass

            def out(self, obj):
                body = json.dumps(obj).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                if self.path == '/api/tags':
                    return self.out({'models': [{'name': 'qwen3.5:4b'}, {'name': 'qwen3.5:9b'}]})
                if self.path == '/api/version':
                    return self.out({'version': '0.40.17'})
                self.send_response(404)
                self.end_headers()

            def do_POST(self):
                b = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
                seen.append((self.path, b))
                if self.path == '/api/chat':
                    self.send_response(200)
                    self.send_header('Content-Type', 'application/x-ndjson')
                    self.end_headers()
                    for line in ({'message': {'role': 'assistant', 'content': 'Setting '}}, {'message': {'role': 'assistant', 'content': 'a timer.'}},
                                 {'message': {'role': 'assistant', 'content': '', 'tool_calls': [{'function': {'name': 'do', 'arguments': {'command': 'set a timer for 10 minutes'}}}]}},
                                 {'done': True}):
                        self.wfile.write(json.dumps(line).encode() + b'\n')
                        self.wfile.flush()
                    return
                if self.path == '/api/pull':
                    self.send_response(200)
                    self.end_headers()
                    for line in ({'status': 'pulling manifest'}, {'status': 'pulling abc', 'total': 100, 'completed': 50}, {'status': 'success'}):
                        self.wfile.write(json.dumps(line).encode() + b'\n')
                    return
                return self.out({})

        self.httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H)
        super().__init__(target=self.httpd.serve_forever, daemon=True)


class BrainTest(unittest.TestCase):
    # its own Prism, set up like DicedTest's (without running DicedTest's tests again)
    setUpClass = classmethod(DicedTest.setUpClass.__func__)
    tearDownClass = classmethod(DicedTest.tearDownClass.__func__)
    req = DicedTest.req
    j = DicedTest.j
    def test_the_brain_is_picked_for_the_computer(self):
        pick = prism.brain_pick
        self.assertEqual(pick({'pi': True, 'ram': 7.8}), 'qwen3.5:4b')
        self.assertEqual(pick({'pi': True, 'ram': 3.8}), 'qwen3.5:2b')
        self.assertEqual(pick({'pi': True, 'ram': 15.8}), 'qwen3.5:4b')  # a Pi is too slow for more
        self.assertEqual(pick({'ram': 7.6}), 'qwen3.5:4b')
        self.assertEqual(pick({'ram': 15.5}), 'qwen3.5:9b')
        self.assertEqual(pick({'ram': 16, 'vram': 8}), 'qwen3.5:9b')
        self.assertEqual(pick({'ram': 32, 'vram': 24}), 'qwen3.5:35b')
        self.assertEqual(pick({'ram': 16, 'vram': 24}), 'qwen3.5:27b')
        self.assertEqual(pick({'ram': 64}), 'qwen3.5:35b')
        self.assertEqual(pick({'ram': 3}), 'qwen3.5:2b')

    def test_deuce_talks_to_the_brain_a_few_words_at_a_time(self):
        fake = FakeOllama()
        fake.start()
        old = prism.OLLAMA
        prism.OLLAMA = 'http://127.0.0.1:%d' % fake.httpd.server_address[1]
        try:
            code, st = self.j('GET', '/api/brain')
            self.assertEqual(code, 200)
            self.assertTrue(st['running'] and st['ready'])
            self.assertEqual(st['version'], '0.40.17')
            self.assertEqual(st['model'], 'qwen3.5:9b')  # the best one that's here
            self.assertEqual([c['tag'] for c in st['choices']][:2], ['qwen3.5:2b', 'qwen3.5:4b'])
            code, st = self.j('POST', '/api/brain', {'action': 'choose', 'model': 'qwen3.5:4b'})
            self.assertEqual(st['model'], 'qwen3.5:4b')
            code, st = self.j('POST', '/api/brain', {'action': 'choose', 'model': 'llama-evil:70b'})
            self.assertFalse(st['ok'])
            # the conversation goes through, trimmed; the answer streams back line by line
            msgs = [{'role': 'system', 'content': 'You are Deuce.'}, {'role': 'user', 'content': 'timer 10'}, {'role': 'evil', 'content': 'x'},
                    {'role': 'tool', 'content': 'ok', 'tool_name': 'do'}]
            code, out = self.req('POST', '/api/brain/chat', {'messages': msgs, 'tools': [{'type': 'function', 'function': {'name': 'do'}}]})
            self.assertEqual(code, 200)
            lines = [json.loads(x) for x in out.decode().splitlines() if x.strip()]
            self.assertEqual(''.join(x.get('message', {}).get('content', '') for x in lines), 'Setting a timer.')
            self.assertEqual(lines[2]['message']['tool_calls'][0]['function']['arguments']['command'], 'set a timer for 10 minutes')
            sent = [b for p, b in fake.seen if p == '/api/chat'][-1]
            self.assertEqual(sent['model'], 'qwen3.5:4b')
            self.assertEqual([m['role'] for m in sent['messages']], ['system', 'user', 'tool'])
            self.assertFalse(sent['think'])
            self.assertEqual(sent['keep_alive'], '30m')
            # only from the desktop
            code, _ = self.req('POST', '/api/brain/chat', {'messages': msgs}, token=False)
            self.assertEqual(code, 403)
            # fetching a model shows how far along it is, then picks it
            b = prism.Brain(self.settings)
            b.pull('qwen3.5:9b')
            self.assertIsNone(b.busy)
            self.assertIsNone(b.error)
            self.assertEqual(b.cfg()['model'], 'qwen3.5:9b')
        finally:
            prism.OLLAMA = old
            fake.httpd.shutdown()

    def test_without_the_brain_deuce_says_how_to_set_it_up(self):
        old = prism.OLLAMA
        prism.OLLAMA = 'http://127.0.0.1:9'  # nothing there
        try:
            code, st = self.j('GET', '/api/brain')
            self.assertFalse(st['running'])
            self.assertFalse(st['ready'])
            self.assertIn(st['recommended'], prism.BRAIN_TAGS)
            code, r = self.j('POST', '/api/brain/chat', {'messages': [{'role': 'user', 'content': 'hi'}]})
            self.assertEqual(code, 503)
            self.assertIn('Settings, Deuce', r['error'])
        finally:
            prism.OLLAMA = old

    def test_gossip_passes_through_to_its_relay(self):
        import http.server
        seen = []

        class Relay(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_POST(self):
                m = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                seen.append(m)
                out = json.dumps({'t': 'ok', 'v': 1, 'nonce': 'n0nce'} if m['t'] == 'hello' else {'t': 'err', 'code': 'bad_session', 'msg': 'Sign in first'}).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(out)))
                self.end_headers()
                self.wfile.write(out)
        relay = http.server.HTTPServer(('127.0.0.1', 0), Relay)
        threading.Thread(target=relay.serve_forever, daemon=True).start()
        old = prism.GOSSIP_RELAY
        prism.GOSSIP_RELAY = 'http://127.0.0.1:%d/api' % relay.server_address[1]
        try:
            code, r = self.j('POST', '/api/gossip', {'t': 'hello'})
            self.assertEqual((code, r['t'], r['nonce']), (200, 'ok', 'n0nce'))
            code, r = self.j('POST', '/api/gossip', {'t': 'poll', 'token': 'x'})
            self.assertEqual(r['code'], 'bad_session')
            code, r = self.j('POST', '/api/gossip', {'t': '../../etc'})
            self.assertEqual(r['code'], 'bad_request')
            self.assertEqual([m['t'] for m in seen], ['hello', 'poll'])
        finally:
            prism.GOSSIP_RELAY = old
            relay.shutdown()

    def test_axiom_subscribes_to_calendars_only(self):
        import http.server

        class Cal(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                out = (b'\xef\xbb\xbfBEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n' if self.path.endswith('.ics') else b'<html>not a calendar</html>')
                self.send_response(200)
                self.send_header('Content-Length', str(len(out)))
                self.end_headers()
                self.wfile.write(out)
        srv = http.server.HTTPServer(('127.0.0.1', 0), Cal)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        port = srv.server_address[1]
        try:
            code, r = self.j('GET', '/api/calendar?url=' + urllib.parse.quote('http://127.0.0.1:%d/school.ics' % port))
            self.assertTrue(r['ok'], r)
            self.assertTrue(r['text'].startswith('BEGIN:VCALENDAR'))
            code, r = self.j('GET', '/api/calendar?url=' + urllib.parse.quote('http://127.0.0.1:%d/page' % port))
            self.assertFalse(r['ok'])
            self.assertIn('isn\'t a calendar', r['error'])
            self.assertFalse(prism.fetch_calendar('file:///etc/passwd')['ok'])
            self.assertFalse(prism.fetch_calendar('http://127.0.0.1:%d/school.ics' % port, limit=10)['ok'])
        finally:
            srv.shutdown()

    def test_deuce_reads_the_web_not_your_network(self):
        for url in ('http://127.0.0.1:11434/api/tags', 'http://192.168.1.1/', 'http://localhost/', 'http://router/', 'file:///etc/passwd', 'http://[::1]/'):
            code, r = self.j('POST', '/api/read', {'url': url})
            self.assertEqual(code, 400, url)
        self.assertTrue(prism.is_private_url('http://10.0.0.5/admin'))


class WorkstationTest(unittest.TestCase):
    """Dice Workstation: the same desktop, as an app on a computer that isn't running DiceOS (a school Mac).
    It never touches the computer itself, and only its owner can open it."""

    def setUp(self):
        os.environ['DICE_USER'] = __import__('pwd').getpwuid(os.getuid()).pw_name
        self.tmp = tempfile.mkdtemp()
        self.web = os.path.join(self.tmp, 'web')
        os.makedirs(self.web)
        with open(os.path.join(self.web, 'index.html'), 'w') as f:
            f.write('<!doctype html><html><head><title>t</title></head><body>hi</body></html>')
        self.was = (prism.WORKSTATION, prism.WS_KEY)
        prism.WORKSTATION, prism.WS_KEY = True, 'k3y-only-mine'
        self.srv = prism.make_server(0, self.web, os.path.join(self.tmp, 'settings.json'))
        self.port = self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        prism.WORKSTATION, prism.WS_KEY = self.was
        shutil.rmtree(self.tmp, ignore_errors=True)

    def get(self, path, cookie=None):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        h = {'Host': '127.0.0.1:%d' % self.port}
        if cookie:
            h['Cookie'] = cookie
        c.request('GET', path, headers=h)
        r = c.getresponse()
        out = r.read()
        c.close()
        return r.status, dict(r.getheaders()), out

    def post(self, path, body, origin=None):
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        h = {'Host': '127.0.0.1:%d' % self.port}
        if origin:
            h['Origin'] = origin
        c.request('POST', path, body=body.encode(), headers=h)
        r = c.getresponse()
        out = r.read().decode()
        c.close()
        return r.status, out

    def test_only_its_owner_gets_in(self):
        code, _, out = self.get('/')
        self.assertEqual(code, 403)
        self.assertNotIn(prism.TOKEN.encode(), out)
        self.assertIn(b'Open Dice from your own account', out)
        code, _, out = self.get('/?ticket=made-up')
        self.assertEqual(code, 403)
        self.assertEqual(self.post('/ws/ticket', 'wrong')[0], 403)
        self.assertEqual(self.post('/ws/ticket', 'k3y-only-mine', origin='https://evil.example')[0], 403)
        code, ticket = self.post('/ws/ticket', 'k3y-only-mine\n')
        self.assertEqual(code, 200)
        code, hd, _ = self.get('/?ticket=' + ticket)
        self.assertEqual((code, hd.get('Location')), (302, '/'))
        self.assertEqual(self.get('/?ticket=' + ticket)[0], 403, 'a ticket is good once')
        self.assertIn('HttpOnly', hd.get('Set-Cookie', ''))
        self.assertIn('SameSite=Strict', hd.get('Set-Cookie', ''))
        code, _, out = self.get('/', cookie='other=1; dicews=k3y-only-mine')
        self.assertEqual(code, 200)
        self.assertIn(prism.TOKEN.encode(), out)
        self.assertIn(b'"workstation": true', out)
        code, _, out = self.get('/healthz?who=1')
        self.assertEqual((code, out.decode()), (200, prism.desktop_user()))

    def test_gateway_and_leaving_nothing(self):
        # the Gateway: your Dice PCs' names from DiceLink (never their codes), and dicelink started for one
        home = os.path.join(self.tmp, 'dl')
        os.makedirs(home)
        with open(os.path.join(home, 'config.json'), 'w') as f:
            json.dump({'pcs': [{'name': 'Living room PC', 'code': 'DL-SECRET-CODE'}, {'name': 3}]}, f)
        binp = os.path.join(self.tmp, 'dicelink')
        with open(binp, 'w') as f:
            f.write('#!/bin/sh\necho "$@" > "%s"\n' % os.path.join(self.tmp, 'ran'))
        os.chmod(binp, 0o755)
        was_home, was_bin, was_root = os.environ.get('DICELINK_HOME'), prism.dicelink_bin, os.environ.get('DICE_WS_ROOT')
        os.environ['DICELINK_HOME'] = home
        os.environ['DICE_WS_ROOT'] = os.path.join(self.tmp, 'ws')
        prism.dicelink_bin = lambda: binp
        try:
            st = prism.gateway_status()
            self.assertEqual(st, {'ok': True, 'dicelink': True, 'pcs': ['Living room PC']})
            self.assertNotIn('SECRET', json.dumps(st))
            self.assertFalse(prism.gateway_act('connect', 'Someone else')['ok'])
            self.assertFalse(prism.gateway_act('rm -rf', 'Living room PC')['ok'])
            self.assertTrue(prism.gateway_act('wake', 'Living room PC')['ok'])
            until = time.monotonic() + 5
            while not os.path.exists(os.path.join(self.tmp, 'ran')) and time.monotonic() < until:
                threading.Event().wait(0.05)
            with open(os.path.join(self.tmp, 'ran')) as f:
                self.assertEqual(f.read().strip(), 'wake Living room PC')
            # leave nothing here: Dice's own settings and logs go; its key and the app stay
            ws = os.environ['DICE_WS_ROOT']
            os.makedirs(os.path.join(ws, 'logs'), exist_ok=True)
            for name in ('settings.json', 'key', 'update.log'):
                with open(os.path.join(ws, name), 'w') as f:
                    f.write('x')
            prism.ws_forget()
            self.assertEqual(sorted(os.listdir(ws)), ['key'])
        finally:
            prism.dicelink_bin = was_bin
            for k, v in (('DICELINK_HOME', was_home), ('DICE_WS_ROOT', was_root)):
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_its_version_is_diceos_version(self):
        # (pca reads workstation/package.json on GitHub to know the newest)
        with open(os.path.join(prism.ROOT, 'workstation', 'package.json')) as f:
            self.assertEqual(json.load(f)['version'], prism.VERSION)

    def test_leaves_the_computer_alone(self):
        sysm = self.srv.system
        for a in ('reboot', 'shutdown'):
            r = sysm.power(a)
            self.assertFalse(r['ok'])
            self.assertIn('its own menu', r['error'])
        self.assertEqual(sysm.power('restart-desktop'), {'ok': True, 'reload': True})
        for path in ('/api/wifi', '/api/device', '/api/password', '/api/apps', '/api/shield'):
            c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
            c.request('POST', path, body=b'{"ssid": "x", "computer": "y", "password": "z"}', headers={'Host': '127.0.0.1:%d' % self.port, 'X-Dice': prism.TOKEN})
            r = json.loads(c.getresponse().read())
            self.assertFalse(r['ok'], path)
            self.assertIn('leaves this computer', r['error'])
            c.close()
        opened = []
        real = prism.subprocess.Popen
        prism.subprocess.Popen = lambda cmd, **k: opened.append(cmd)
        try:
            self.assertTrue(sysm.open_url('https://example.com/').get('outside'))
            self.assertTrue(sysm.lens('https://example.org/').get('outside'))
        finally:
            prism.subprocess.Popen = real
        self.assertEqual([c[-1] for c in opened], ['https://example.com/', 'https://example.org/'])
        self.assertIn(opened[0][0], ('open', 'xdg-open'))
        self.assertFalse(sysm.open_url('file:///Applications/Calculator.app').get('ok'))


if __name__ == '__main__':
    unittest.main()
