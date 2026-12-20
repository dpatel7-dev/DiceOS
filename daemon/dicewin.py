"""Dice Workstation on Windows: what Prism needs that Windows does its own way.

Prism was made for Linux (DiceOS) and runs on Macs as Dice Workstation. On a Windows PC it runs the same
way, as you, with no administrator: this module stands in for the Unix parts it leans on.

  pwd            Windows has no users database: this answers for you (the one person Dice runs as)
  fwd()          C:\\Users\\me -> C:/Users/me (Prism's file paths use /, and so does DiceWeb)
  drives()       USB sticks and other removable drives, for Files
  memory(), battery()
  open_url()     the computer's own browser
  terminal()     the Terminal, through Windows' own pseudo console (ConPTY, Windows 10 1809 and newer)

Only the standard library (ctypes): nothing to install.
"""

import ctypes
import getpass
import os
import shutil
import sys
import threading
import time
import json
from collections import namedtuple

UID = 1000  # (anything but 0: Dice Workstation never runs as an administrator, and Prism checks for 0)

struct_passwd = namedtuple('struct_passwd', 'pw_name pw_passwd pw_uid pw_gid pw_gecos pw_dir pw_shell')


def me():
    try:
        return getpass.getuser()
    except Exception:  # noqa: BLE001 - (no USERNAME at all)
        return os.environ.get('USERNAME') or 'me'


def shell():
    """The Terminal's shell: PowerShell 7 if it's here, else Windows PowerShell, else cmd."""
    for p in (shutil.which('pwsh'), shutil.which('powershell'),
              os.path.join(os.environ.get('SystemRoot', r'C:\Windows'), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')):
        if p and os.path.isfile(p):
            return p
    return os.environ.get('COMSPEC') or 'cmd.exe'


class _Pwd:
    """The bits of the pwd module Prism uses, for the one person Dice runs as on Windows."""
    struct_passwd = struct_passwd

    @staticmethod
    def _mine():
        return struct_passwd(me(), 'x', UID, UID, me(), os.path.expanduser('~'), shell())

    def getpwnam(self, name):
        if name and name.lower() == me().lower():
            return self._mine()
        raise KeyError('getpwnam(): name not found: %r' % name)

    def getpwuid(self, uid):
        if uid == UID:
            return self._mine()
        raise KeyError('getpwuid(): uid not found: %r' % uid)

    def getpwall(self):
        return [self._mine()]


pwd = _Pwd()


def fwd(p):
    """A Windows path with / between its parts (Python on Windows takes either)."""
    return str(p).replace('\\', '/') if p is not None else p


def same(a, b):
    """Windows paths ignore case: C:/Users/Me is c:/users/me."""
    return fwd(a).lower() == fwd(b).lower()


def under(path, root):
    """Is path root itself, or inside it? (ignoring case, either slash)"""
    p, r = fwd(path).lower(), fwd(root).lower().rstrip('/')
    return p == r or p.startswith(r + '/')


if sys.platform == 'win32':
    from ctypes import wintypes
    k32 = ctypes.WinDLL('kernel32', use_last_error=True)
else:  # (so the tests can read this file anywhere)
    wintypes = None
    k32 = None


def drives():
    """USB sticks and other removable drives: [{'name': 'KINGSTON (E:)', 'path': 'E:/'}]"""
    out = []
    if not k32:
        return out
    mask = k32.GetLogicalDrives()
    for i in range(26):
        if not mask & (1 << i):
            continue
        root = '%s:\\' % chr(65 + i)
        if k32.GetDriveTypeW(root) != 2:  # DRIVE_REMOVABLE
            continue
        name = ctypes.create_unicode_buffer(261)
        ok = k32.GetVolumeInformationW(root, name, 261, None, None, None, None, 0)
        if not ok:
            continue  # (an empty card reader)
        label = name.value or 'USB drive'
        out.append({'name': '%s (%s:)' % (label, chr(65 + i)), 'path': '%s:/' % chr(65 + i)})
    return out


def drive_roots():
    return [d['path'] for d in drives()]


def memory():
    if not k32:
        return None

    class MEMORYSTATUSEX(ctypes.Structure):
        _fields_ = [('dwLength', ctypes.c_ulong), ('dwMemoryLoad', ctypes.c_ulong), ('ullTotalPhys', ctypes.c_ulonglong),
                    ('ullAvailPhys', ctypes.c_ulonglong), ('ullTotalPageFile', ctypes.c_ulonglong), ('ullAvailPageFile', ctypes.c_ulonglong),
                    ('ullTotalVirtual', ctypes.c_ulonglong), ('ullAvailVirtual', ctypes.c_ulonglong), ('ullAvailExtendedVirtual', ctypes.c_ulonglong)]
    m = MEMORYSTATUSEX()
    m.dwLength = ctypes.sizeof(m)
    if not k32.GlobalMemoryStatusEx(ctypes.byref(m)):
        return None
    return {'total': m.ullTotalPhys, 'used': m.ullTotalPhys - m.ullAvailPhys}


def battery():
    if not k32:
        return None

    class SYSTEM_POWER_STATUS(ctypes.Structure):
        _fields_ = [('ACLineStatus', ctypes.c_ubyte), ('BatteryFlag', ctypes.c_ubyte), ('BatteryLifePercent', ctypes.c_ubyte),
                    ('SystemStatusFlag', ctypes.c_ubyte), ('BatteryLifeTime', ctypes.c_ulong), ('BatteryFullLifeTime', ctypes.c_ulong)]
    s = SYSTEM_POWER_STATUS()
    if not k32.GetSystemPowerStatus(ctypes.byref(s)):
        return None
    if s.BatteryFlag & 128 or s.BatteryLifePercent > 100:  # no battery (a desktop PC), or it doesn't know
        return None
    return {'level': s.BatteryLifePercent / 100, 'charging': bool(s.BatteryFlag & 8) or s.ACLineStatus == 1}


def open_url(url):
    """The computer's own way of opening a web address: its default browser (and its rules)."""
    os.startfile(url)  # noqa: S606 - only http(s) addresses get here (Prism checks)


# -- the Terminal: Windows' pseudo console (ConPTY) ------------------------------------------------

PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE = 0x00020016
EXTENDED_STARTUPINFO_PRESENT = 0x00080000
CREATE_UNICODE_ENVIRONMENT = 0x00000400
STARTF_USESTDHANDLES = 0x00000100


class Pty:
    """One shell in a pseudo console: read() what it shows (with its colours, as VT sequences), write()
    what you type, resize(), close(). Raises OSError when Windows can't make one."""

    def __init__(self, argv, cols=100, rows=30, cwd=None, env=None):
        import msvcrt
        W = wintypes
        if not hasattr(k32, 'CreatePseudoConsole'):
            raise OSError('The Terminal needs Windows 10 (version 1809, from October 2018) or newer.')

        class COORD(ctypes.Structure):
            _fields_ = [('X', ctypes.c_short), ('Y', ctypes.c_short)]

        class STARTUPINFOW(ctypes.Structure):
            _fields_ = [('cb', W.DWORD), ('lpReserved', W.LPWSTR), ('lpDesktop', W.LPWSTR), ('lpTitle', W.LPWSTR),
                        ('dwX', W.DWORD), ('dwY', W.DWORD), ('dwXSize', W.DWORD), ('dwYSize', W.DWORD),
                        ('dwXCountChars', W.DWORD), ('dwYCountChars', W.DWORD), ('dwFillAttribute', W.DWORD), ('dwFlags', W.DWORD),
                        ('wShowWindow', W.WORD), ('cbReserved2', W.WORD), ('lpReserved2', ctypes.c_void_p),
                        ('hStdInput', W.HANDLE), ('hStdOutput', W.HANDLE), ('hStdError', W.HANDLE)]

        class STARTUPINFOEXW(ctypes.Structure):
            _fields_ = [('StartupInfo', STARTUPINFOW), ('lpAttributeList', ctypes.c_void_p)]

        class PROCESS_INFORMATION(ctypes.Structure):
            _fields_ = [('hProcess', W.HANDLE), ('hThread', W.HANDLE), ('dwProcessId', W.DWORD), ('dwThreadId', W.DWORD)]

        self.COORD = COORD
        k32.CreatePipe.argtypes = [ctypes.POINTER(W.HANDLE), ctypes.POINTER(W.HANDLE), ctypes.c_void_p, W.DWORD]
        k32.CreatePseudoConsole.argtypes = [COORD, W.HANDLE, W.HANDLE, W.DWORD, ctypes.POINTER(W.HANDLE)]
        k32.CreatePseudoConsole.restype = ctypes.c_long
        k32.ResizePseudoConsole.argtypes = [W.HANDLE, COORD]
        k32.ResizePseudoConsole.restype = ctypes.c_long
        k32.ClosePseudoConsole.argtypes = [W.HANDLE]
        k32.ClosePseudoConsole.restype = None
        k32.InitializeProcThreadAttributeList.argtypes = [ctypes.c_void_p, W.DWORD, W.DWORD, ctypes.POINTER(ctypes.c_size_t)]
        k32.UpdateProcThreadAttribute.argtypes = [ctypes.c_void_p, W.DWORD, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
        k32.DeleteProcThreadAttributeList.argtypes = [ctypes.c_void_p]
        k32.CreateProcessW.argtypes = [W.LPCWSTR, W.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, W.BOOL, W.DWORD, ctypes.c_void_p, W.LPCWSTR,
                                       ctypes.c_void_p, ctypes.POINTER(PROCESS_INFORMATION)]
        k32.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]
        k32.TerminateProcess.argtypes = [W.HANDLE, W.UINT]
        k32.GetExitCodeProcess.argtypes = [W.HANDLE, ctypes.POINTER(W.DWORD)]
        k32.CloseHandle.argtypes = [W.HANDLE]

        def check(ok, what):
            if not ok:
                raise ctypes.WinError(ctypes.get_last_error(), what)

        # two pipes: what you type goes in one, what the shell shows comes out of the other
        in_read, in_write, out_read, out_write = W.HANDLE(), W.HANDLE(), W.HANDLE(), W.HANDLE()
        check(k32.CreatePipe(ctypes.byref(in_read), ctypes.byref(in_write), None, 0), 'CreatePipe')
        check(k32.CreatePipe(ctypes.byref(out_read), ctypes.byref(out_write), None, 0), 'CreatePipe')
        self.hpc = W.HANDLE()
        hr = k32.CreatePseudoConsole(COORD(max(2, cols), max(2, rows)), in_read, out_write, 0, ctypes.byref(self.hpc))
        if hr < 0:
            for h in (in_read, in_write, out_read, out_write):
                k32.CloseHandle(h)
            raise OSError('Windows couldn\'t make a console for the Terminal (0x%08x).' % (hr & 0xFFFFFFFF))

        size = ctypes.c_size_t(0)
        k32.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
        self._attrs = ctypes.create_string_buffer(size.value)
        check(k32.InitializeProcThreadAttributeList(self._attrs, 1, 0, ctypes.byref(size)), 'InitializeProcThreadAttributeList')
        # (the attribute's value is the pseudo console's handle itself, not a pointer to it)
        check(k32.UpdateProcThreadAttribute(self._attrs, 0, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, self.hpc.value, ctypes.sizeof(W.HANDLE), None, None),
              'UpdateProcThreadAttribute')
        si = STARTUPINFOEXW()
        si.StartupInfo.cb = ctypes.sizeof(STARTUPINFOEXW)
        # (no handles of Prism's own: otherwise a shell started by a helper whose output goes to a log
        # could talk to that log instead of to the pseudo console)
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES
        si.lpAttributeList = ctypes.cast(self._attrs, ctypes.c_void_p)
        pi = PROCESS_INFORMATION()
        cmdline = ctypes.create_unicode_buffer(' '.join(_quote(a) for a in argv))
        block = None
        if env is not None:
            text = ''.join('%s=%s\0' % kv for kv in sorted(env.items(), key=lambda kv: kv[0].upper())) + '\0'
            block = ctypes.create_unicode_buffer(text, len(text))
        ok = k32.CreateProcessW(None, cmdline, None, None, False, EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                                block, cwd, ctypes.byref(si), ctypes.byref(pi))
        err = ctypes.get_last_error()
        # the pseudo console has its own copies of its ends now
        k32.CloseHandle(in_read)
        k32.CloseHandle(out_write)
        if not ok:
            k32.ClosePseudoConsole(self.hpc)
            k32.CloseHandle(in_write)
            k32.CloseHandle(out_read)
            raise ctypes.WinError(err, 'The shell (%s) couldn\'t start' % argv[0])
        k32.CloseHandle(pi.hThread)
        self.process, self.pid = pi.hProcess, pi.dwProcessId
        self._in = msvcrt.open_osfhandle(in_write.value, os.O_BINARY)
        self._out = msvcrt.open_osfhandle(out_read.value, os.O_BINARY | os.O_RDONLY)
        self._closed = False
        self._lock = threading.Lock()

    def read(self, n=65536):
        """What the shell shows next (b'' once it has gone: then its end of the pipe is closed too)."""
        try:
            data = os.read(self._out, n)
        except OSError:
            data = b''
        if not data:
            try:
                os.close(self._out)
            except OSError:
                pass
        return data

    def write(self, data):
        os.write(self._in, data)

    def resize(self, cols, rows):
        if not self._closed:
            k32.ResizePseudoConsole(self.hpc, self.COORD(max(2, int(cols)), max(2, int(rows))))

    def alive(self):
        return not self._closed and k32.WaitForSingleObject(self.process, 0) == 0x102  # WAIT_TIMEOUT

    def wait(self, seconds=None):
        k32.WaitForSingleObject(self.process, 0xFFFFFFFF if seconds is None else int(seconds * 1000))

    def exit_code(self):
        code = wintypes.DWORD()
        k32.GetExitCodeProcess(self.process, ctypes.byref(code))
        return code.value

    def close(self):
        with self._lock:
            if self._closed:
                return
            self._closed = True
        if k32.WaitForSingleObject(self.process, 0) == 0x102:
            k32.TerminateProcess(self.process, 1)
        k32.ClosePseudoConsole(self.hpc)  # (the output pipe ends here, so read() returns b'')
        try:
            os.close(self._in)
        except OSError:
            pass
        k32.DeleteProcThreadAttributeList(self._attrs)
        k32.CloseHandle(self.process)


def _quote(a):
    """One argument for a Windows command line (the rules CommandLineToArgvW reads them by)."""
    if a and not any(c in a for c in ' \t"'):
        return a
    out, bs = '"', 0
    for c in a:
        if c == '\\':
            bs += 1
        elif c == '"':
            out += '\\' * (bs * 2 + 1) + '"'
            bs = 0
        else:
            out += '\\' * bs + c
            bs = 0
    return out + '\\' * (bs * 2) + '"'


def terminal(sock, cols, rows, ws_frame, ws_read, log=sys.stderr):
    """Prism's Terminal (a WebSocket) on Windows: your shell in a pseudo console, as you, in your home folder."""
    sh = shell()
    argv = [sh, '-NoLogo'] if os.path.basename(sh).lower().startswith(('pwsh', 'powershell')) else [sh]
    env = dict(os.environ, TERM='xterm-256color', COLORTERM='truecolor')
    for k in ('DICE_WORKSTATION', 'DICE_WS_ROOT', 'DICE_SITE'):
        env.pop(k, None)
    home = os.path.expanduser('~')
    try:
        p = Pty(argv, cols, rows, cwd=home if os.path.isdir(home) else None, env=env)
    except OSError as e:
        try:
            sock.sendall(ws_frame(('\r\n[The Terminal couldn\'t start: %s]\r\n' % e).encode()))
            sock.sendall(ws_frame(b'\x03\xe8', 0x8))
        except OSError:
            pass
        return
    alive = [True]
    began = time.monotonic()

    def pump():
        while alive[0]:
            data = p.read()
            if not data:
                break
            try:
                sock.sendall(ws_frame(data))
            except OSError:
                break
        if alive[0] and time.monotonic() - began < 5:
            why = 'stopped as soon as it started (code %d)' % p.exit_code()
            log.write('prism: the Terminal\'s shell (%s) %s\n' % (sh, why))
            try:
                sock.sendall(ws_frame(('\r\n[The shell (%s) %s.]\r\n' % (sh, why)).encode()))
            except OSError:
                pass
        alive[0] = False
        try:
            sock.sendall(ws_frame(b'\x03\xe8', 0x8))
        except OSError:
            pass

    def watch():  # the shell ended (you typed exit): the pseudo console closes, and pump() sees the end
        p.wait()
        time.sleep(0.2)
        p.close()

    threading.Thread(target=pump, daemon=True).start()
    threading.Thread(target=watch, daemon=True).start()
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
                        p.resize(int(msg['resize'][0]), int(msg['resize'][1]))
                except (ValueError, KeyError, TypeError):
                    pass
            elif op == 0x2:  # binary: what you typed
                try:
                    p.write(data)
                except OSError:
                    break
    finally:
        alive[0] = False
        p.close()
