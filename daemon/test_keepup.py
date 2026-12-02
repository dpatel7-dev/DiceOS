"""dice-keepup: the desktop really comes up, or it starts it again (and then without the graphics chip)."""
import importlib.machinery
import importlib.util
import json
import os
import shutil
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
_loader = importlib.machinery.SourceFileLoader('dice_keepup', os.path.join(HERE, '..', 'bin', 'dice-keepup'))
_spec = importlib.util.spec_from_loader('dice_keepup', _loader)
keepup = importlib.util.module_from_spec(_spec)
_loader.exec_module(keepup)


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t

    def sleep(self, s):
        self.t += s


class FakeChrome:
    """Chromium, pretend: it can stop by itself after some seconds (on the pretend clock)."""
    def __init__(self, clock, dies_at=None, code=1):
        self.clock, self.dies_at, self.code = clock, dies_at, code
        self.returncode = None
        self.stopped = False

    def poll(self):
        if self.returncode is None and self.dies_at is not None and self.clock() >= self.dies_at:
            self.returncode = self.code
        return self.returncode

    def terminate(self):
        self.stopped = True
        self.returncode = -15

    def kill(self):
        self.returncode = -9

    def wait(self, timeout=None):
        return self.returncode


class Prism:
    """Prism's answers about the desktop, pretend: when it last spoke, and last drew (on the pretend clock)."""
    def __init__(self, clock):
        self.clock = clock
        self.down = False
        self.spoke = None
        self.drew = None

    def __call__(self):
        if self.down:
            return None
        age = lambda t: None if t is None else self.clock() - t  # noqa: E731
        return (age(self.spoke), age(self.drew))

    def beat(self, drawn=True):
        self.spoke = self.clock()
        if drawn:
            self.drew = self.spoke


class WatchTest(unittest.TestCase):
    def test_up_then_chromium_stops(self):
        c = Clock(); p = Prism(c); ch = FakeChrome(c, dies_at=c.t + 300, code=0)
        def ask():
            if c.t - 1000 > 20:
                p.beat()
            return p()
        self.assertEqual(keepup.watch(ch, ask, c, c.sleep), ('exited', True))

    def test_never_comes_up(self):
        # Chromium running, the page never says it's up: after 150 s, start it again
        c = Clock(); p = Prism(c); ch = FakeChrome(c)
        why, up = keepup.watch(ch, p, c, c.sleep)
        self.assertEqual((why, up), ('never-up', False))
        self.assertTrue(150 <= c.t - 1000 <= 160)

    def test_speaks_but_never_draws(self):
        # the page runs, but nothing reaches the screen (the black screen with the pointer): that's not up
        c = Clock(); p = Prism(c); ch = FakeChrome(c)
        def ask():
            p.beat(drawn=False)
            return p()
        self.assertEqual(keepup.watch(ch, ask, c, c.sleep)[0], 'never-up')

    def test_goes_quiet_later(self):
        c = Clock(); p = Prism(c); ch = FakeChrome(c)
        def ask():
            if c.t - 1000 < 60:
                p.beat()
            return p()
        why, up = keepup.watch(ch, ask, c, c.sleep)
        self.assertEqual((why, up), ('went-quiet', True))
        self.assertGreaterEqual(c.t - 1000, 57 + 150)   # (it last spoke at 57 s)

    def test_screen_off_is_fine(self):
        # standby: the page keeps saying it's up, but can't draw. Once it has been up, that's fine
        c = Clock(); p = Prism(c); ch = FakeChrome(c, dies_at=c.t + 900, code=0)
        def ask():
            p.beat(drawn=c.t - 1000 < 30)
            return p()
        self.assertEqual(keepup.watch(ch, ask, c, c.sleep), ('exited', True))

    def test_prism_restarting_isnt_the_desktops_fault(self):
        # Prism away for 4 minutes (systemd starting it again): the desktop can't speak then
        c = Clock(); p = Prism(c); ch = FakeChrome(c, dies_at=c.t + 1000, code=0)
        def ask():
            el = c.t - 1000
            p.down = 100 < el < 340
            if not p.down and (el < 100 or el > 350):
                p.beat()
            return p()
        self.assertEqual(keepup.watch(ch, ask, c, c.sleep), ('exited', True))

    def test_an_older_prism(self):
        # a helper that answers but doesn't know about the desktop: it just runs, as it used to
        c = Clock(); ch = FakeChrome(c, dies_at=c.t + 600, code=0)
        self.assertEqual(keepup.watch(ch, lambda: 'old', c, c.sleep), ('exited', True))


class MainTest(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.state = os.path.join(self.d, 'keepup.json')
        self.profile = os.path.join(self.d, 'shell')
        os.makedirs(self.profile)
        self.started = []

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def run_once(self, comes_up, boot='boot-1'):
        c = Clock(); p = Prism(c)
        made = []

        def popen(args):
            self.started.append(args)
            ch = FakeChrome(c, dies_at=(c.t + 200) if comes_up else None, code=0)
            made.append(ch)
            return ch

        def ask():
            if comes_up and made and c.t - made[0].dies_at + 200 > 15:
                p.beat()
            return p()
        argv = ['--profile', self.profile, '--', 'chromium', '--kiosk', '--app=http://127.0.0.1:7070/', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
        code = keepup.main(argv, state_path=self.state, ask=ask, clock=c, sleep=c.sleep, popen=popen, boot=boot, signals=False)
        return code, made[0]

    def test_tries_then_without_the_graphics_chip(self):
        # a stale "already open" lock goes first
        with open(os.path.join(self.profile, 'SingletonLock'), 'w') as f:
            f.write('x')
        code, ch = self.run_once(comes_up=False)
        self.assertEqual(code, 1)
        self.assertTrue(ch.stopped)
        self.assertFalse(os.path.exists(os.path.join(self.profile, 'SingletonLock')))
        self.assertIn('--ignore-gpu-blocklist', self.started[-1])
        self.run_once(comes_up=False)
        self.assertIn('--ignore-gpu-blocklist', self.started[-1])
        # the third start: without the graphics chip, and the desktop is told so
        code, _ = self.run_once(comes_up=True)
        args = self.started[-1]
        self.assertIn('--disable-gpu', args)
        self.assertNotIn('--ignore-gpu-blocklist', args)
        self.assertNotIn('--enable-gpu-rasterization', args)
        self.assertIn('--app=http://127.0.0.1:7070/?safe=1', args)
        self.assertEqual(code, 0)
        with open(self.state) as f:
            st = json.load(f)
        self.assertEqual((st['tries'], st['safe']), (0, True))
        # and it stays that way until the computer restarts
        self.run_once(comes_up=True)
        self.assertIn('--disable-gpu', self.started[-1])
        self.run_once(comes_up=True, boot='boot-2')
        self.assertNotIn('--disable-gpu', self.started[-1])
        self.assertIn('--ignore-gpu-blocklist', self.started[-1])

    def test_a_good_start_counts_afresh(self):
        self.run_once(comes_up=False)
        self.run_once(comes_up=True)
        self.run_once(comes_up=False)
        self.assertNotIn('--disable-gpu', self.started[-1])

    def test_probe_reads_prism(self):
        import http.server
        import threading

        class H(http.server.BaseHTTPRequestHandler):
            body = b'{"ok": true, "desk": 3.5, "drawn": null}'

            def do_GET(self):
                self.send_response(200); self.end_headers(); self.wfile.write(H.body)

            def log_message(self, *a):
                pass
        srv = http.server.HTTPServer(('127.0.0.1', 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            url = 'http://127.0.0.1:%d/healthz?desk=1' % srv.server_address[1]
            self.assertEqual(keepup.probe(url), (3.5, None))
            H.body = b'ok'
            self.assertEqual(keepup.probe(url), 'old')
        finally:
            srv.shutdown()
        self.assertIsNone(keepup.probe('http://127.0.0.1:9/healthz?desk=1'))


if __name__ == '__main__':
    unittest.main()
