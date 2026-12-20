"""dice: opens Dice Workstation on Windows (the same as workstation/dice does on a Mac or Linux).

  dice             open it (and start its helper, if it isn't running)
  dice stop        stop its helper (your windows are saved for next time)
  dice restart     stop it, then open it again
  dice update      get the newest Dice Workstation
  dice status      is it running, and where
  dice uninstall   remove Dice Workstation (keeps its settings; your own files are never touched)
  dice --version

It runs as you, with your permissions, and nothing else: no administrator, no changes to the computer's
settings, and nothing that gets around rules whoever looks after this computer has set.
"""

import getpass
import os
import secrets
import shutil
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # (the app folder, when installed)
# where Dice Workstation lives: what dice.cmd says, else the folder this app is in (the Start menu's Dice
# starts it directly), else the usual place
ROOT = os.path.abspath(os.environ.get('DICE_WS_ROOT') or (os.path.dirname(HERE) if os.path.basename(HERE).lower() == 'app' else
                                                          os.path.join(os.path.expanduser('~'), '.dice-workstation')))
APP = os.path.join(ROOT, 'app')
GITHUB_INSTALL = 'https://raw.githubusercontent.com/dpatel7-dev/DiceOS/main/workstation/install.ps1'
CREATE_NO_WINDOW = 0x08000000
CREATE_NEW_PROCESS_GROUP = 0x00000200
TTY = sys.stdout is not None and hasattr(sys.stdout, 'isatty') and sys.stdout.isatty()
B, D, G, R, N = ('\033[1m', '\033[2m', '\033[32m', '\033[31m', '\033[0m') if TTY else ('', '', '', '', '')


def read(name, default=''):
    try:
        with open(os.path.join(ROOT, name), encoding='utf-8') as f:
            return f.read().strip()
    except OSError:
        return default


def write(name, text):
    with open(os.path.join(ROOT, name), 'w', encoding='utf-8') as f:
        f.write(str(text) + '\n')


def say(s=''):
    if sys.stdout:
        print('  ' + s, flush=True)


class Fail(Exception):
    pass


SITE = os.environ.get('DICE_SITE') or read('site') or 'https://djp7.pythonanywhere.com'


def version():
    return read(os.path.join('app', 'VERSION'), '?')


def me():
    try:
        return getpass.getuser()
    except Exception:  # noqa: BLE001
        return os.environ.get('USERNAME', '')


def python():
    """The Python for Dice's helper: python.exe (its windowless twin would give each program it starts a window)."""
    for p in (read('python-path'), os.path.join(ROOT, 'python', 'python.exe'), sys.executable):
        if p and os.path.basename(p).lower() == 'pythonw.exe' and os.path.isfile(os.path.join(os.path.dirname(p), 'python.exe')):
            p = os.path.join(os.path.dirname(p), 'python.exe')
        if p and os.path.isfile(p):
            return p
    return None


def who_at(port):
    """Whose Dice answers on a port: 'mine', someone else's on this computer ('other'), or nobody's ('free')."""
    try:
        with urllib.request.urlopen('http://127.0.0.1:%d/healthz?who=1' % port, timeout=2) as r:
            w = r.read().decode('utf-8', 'replace').strip()
    except Exception:  # noqa: BLE001 - nothing there (or not Dice)
        return 'free'
    return 'mine' if w.lower() == me().lower() else 'other'


def find_port():
    """The port: the one used last time, or the next free one (several people can use one PC at once)."""
    try:
        port = int(read('port', '7171'))
    except ValueError:
        port = 7171
    for _ in range(30):
        w = who_at(port)
        if w == 'mine':
            return port, True
        if w == 'free':
            return port, False
        port += 1
    raise Fail('couldn\'t find a free port for Dice (7171 to 7200 are all taken).')


def make_key():
    if read('key'):
        return
    write('key', secrets.token_hex(24))  # (your user folder is yours alone on Windows: nobody else can read it)


def start():
    port, running = find_port()
    if running:
        return port
    py = python()
    if not py:
        raise Fail('Dice can\'t find its Python any more. Install it again:\n    irm %s/workstation/install.ps1 | iex' % SITE)
    os.makedirs(os.path.join(ROOT, 'logs'), exist_ok=True)
    make_key()
    log = os.path.join(ROOT, 'logs', 'prism.log')
    try:
        if os.path.getsize(log) > 1000000:  # (a log that never grows past about a megabyte)
            os.replace(log, log + '.old')
    except OSError:
        pass
    env = dict(os.environ, DICE_WORKSTATION='1', DICE_WS_ROOT=ROOT, DICE_SITE=SITE, PYTHONUTF8='1', PYTHONUNBUFFERED='1')
    for tries in range(4):
        with open(log, 'ab') as out:
            # in a console of its own that nobody sees: the programs it starts share it, so none of them
            # opens a window either; and it outlives this terminal
            p = subprocess.Popen([py, os.path.join(APP, 'daemon', 'prism.py'), '--workstation', '--port', str(port),
                                  '--web', os.path.join(APP, 'diceweb'), '--settings', os.path.join(ROOT, 'settings.json'),
                                  '--key-file', os.path.join(ROOT, 'key')],
                                 stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT, env=env, cwd=ROOT,
                                 creationflags=CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP, close_fds=True)
        for _ in range(80):
            if who_at(port) == 'mine':
                write('pid', p.pid)
                write('port', port)
                return port
            if p.poll() is not None:
                break
            time.sleep(0.25)
        if p.poll() is None:
            p.kill()
        port += 1  # (something else was using that port)
    try:
        with open(log, encoding='utf-8', errors='replace') as f:
            last = ''.join('    ' + line for line in f.readlines()[-8:])
    except OSError:
        last = ''
    raise Fail('Dice\'s helper didn\'t start. What it said is in %s\n  (the last lines:)\n%s' % (log, last))


def stop():
    try:
        pid = int(read('pid') or 0)
    except ValueError:
        pid = 0
    port = int(read('port', '0') or 0)
    # (only if that's still Dice's helper: a number Windows has given to another program since isn't ours to stop)
    if pid and port and who_at(port) == 'mine':
        subprocess.run(['taskkill', '/PID', str(pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=CREATE_NO_WINDOW)
        for _ in range(20):
            if who_at(port) != 'mine':
                break
            time.sleep(0.2)
    try:
        os.remove(os.path.join(ROOT, 'pid'))
    except OSError:
        pass


def link(port):
    """A one-time link into Dice: the key never goes in an address (other people on this computer can see
    the programs running, and what they were given)."""
    t = ''
    try:
        req = urllib.request.Request('http://127.0.0.1:%d/ws/ticket' % port, data=read('key').encode(), method='POST')
        with urllib.request.urlopen(req, timeout=4) as r:
            t = r.read().decode().strip()
    except Exception:  # noqa: BLE001
        pass
    return 'http://127.0.0.1:%d/%s' % (port, '?ticket=' + t if t else '')


def browsers():
    """Chrome, Edge or Brave, where Windows puts them (Edge is on every Windows 10 and 11)."""
    out = []
    bases = [os.environ.get(k) for k in ('LOCALAPPDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'ProgramW6432')]
    for rel in (r'Google\Chrome\Application\chrome.exe', r'Microsoft\Edge\Application\msedge.exe', r'BraveSoftware\Brave-Browser\Application\brave.exe'):
        for b in bases:
            if b and os.path.isfile(os.path.join(b, rel)):
                out.append(os.path.join(b, rel))
                break
    return out


def show(port):
    """Dice's own window: Chrome (or Edge, or Brave) as an app window, with this computer's own browser
    settings and rules, or else the usual browser."""
    url = link(port)
    if os.environ.get('DICE_NO_WINDOW'):
        return url
    for b in browsers():
        try:
            subprocess.Popen([b, '--app=' + url], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
            return url
        except OSError:
            continue
    try:
        os.startfile(url)  # noqa: S606
        return url
    except OSError:
        say('Open this in your browser:  %s%s%s' % (B, url, N))
        return None


def update():
    script = (
        "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; "
        "try { $s = (Invoke-WebRequest -UseBasicParsing '%s/workstation/install.ps1').Content } "
        "catch { Write-Host \"  The website didn't answer, so this comes from GitHub instead.\"; $s = (Invoke-WebRequest -UseBasicParsing '%s').Content }; "
        "Invoke-Expression $s" % (SITE, GITHUB_INSTALL))
    import base64
    env = dict(os.environ, DICE_WS_UPDATE='1', DICE_SITE=SITE)
    r = subprocess.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand',
                        base64.b64encode(script.encode('utf-16-le')).decode()], env=env)
    if r.returncode != 0:
        raise Fail('the update didn\'t finish. The Dice Workstation you have still works.')


def uninstall():
    stop()
    launcher = read('launcher')
    programs = os.path.join(os.environ.get('APPDATA', ''), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Dice.lnk')
    for f in (programs,):
        try:
            os.remove(f)
        except OSError:
            pass
    for name in ('launcher', 'python-path', 'port', 'update.log'):
        try:
            os.remove(os.path.join(ROOT, name))
        except OSError:
            pass
    # this command is running from these folders (its Python, and dice.cmd), and Windows won't delete what's
    # in use: a hidden helper deletes them a moment after it has finished
    gone = ' & '.join('rmdir /s /q "%s"' % os.path.join(ROOT, d) for d in ('app', 'python', 'logs', 'bin'))
    if launcher.lower().endswith('dice.cmd') and os.path.dirname(launcher).lower() != os.path.join(ROOT, 'bin').lower():
        gone += ' & del /f /q "%s"' % launcher
    subprocess.Popen('cmd /d /c "ping -n 3 127.0.0.1 >nul & %s"' % gone, creationflags=CREATE_NO_WINDOW, close_fds=True)
    say('%sDice Workstation is uninstalled.%s %s(Your Dice settings are still in %s, and your own files were never touched.)%s' % (G, N, D, ROOT, N))


def main(argv):
    cmd = argv[0] if argv else 'open'
    if cmd in ('open', 'window', 'full', ''):
        if not os.path.isfile(os.path.join(APP, 'daemon', 'prism.py')):
            raise Fail('Dice Workstation isn\'t installed properly. Install it again:\n    irm %s/workstation/install.ps1 | iex' % SITE)
        port = start()
        if show(port) and TTY:
            say('%sDice is open.%s %s(dice stop closes its helper; the computer\'s own menu still does everything else)%s' % (G, N, D, N))
    elif cmd in ('stop', 'quit'):
        stop()
        say('Dice\'s helper is stopped. Your windows come back next time you type %sdice%s.' % (B, N))
    elif cmd == 'restart':
        stop()
        port = start()
        if '--quiet' not in argv:
            show(port)
    elif cmd == 'status':
        port, running = find_port()
        if running:
            say('Dice Workstation %s is running, at http://127.0.0.1:%d/' % (version(), port))
        else:
            say('Dice Workstation %s is installed, and not running. Type %sdice%s to open it.' % (version(), B, N))
    elif cmd == 'update':
        update()
    elif cmd == 'uninstall':
        uninstall()
    elif cmd in ('-v', '--version', 'version'):
        print('Dice Workstation %s' % version())
    elif cmd in ('-h', '--help', 'help'):
        print('\n'.join('  ' + line for line in __doc__.strip().splitlines()))
    else:
        raise Fail('dice doesn\'t know "%s". Try:  dice   (or dice help)' % cmd)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except Fail as e:
        if sys.stderr:
            sys.stderr.write('\n  %sDice:%s %s\n\n' % (R, N, e))
        sys.exit(1)
    except KeyboardInterrupt:
        sys.exit(130)
