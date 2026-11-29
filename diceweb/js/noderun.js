// Running the suite's terminal apps (tidy, hey…) inside Dice, exactly as they are.
//
// They're Node.js programs. A browser can't run Node, so this is a small stand-in for the parts of Node they
// use: files (Dice's own disk), paths, the terminal (Dice's terminal screen, js/vt.js), keys, colours,
// timers, events, a few hashes, and running commands (DiceWeb's own shell). The apps' code itself is copied
// unchanged from their repositories by tools/sync-suite.js (suite/<app>/bundle.json), so they look and work
// exactly like they do in a terminal on a Mac, Windows or Linux.
//
//   const p = D.node.run(bundle, { term, argv, cwd, onExit })   p.input(bytes), p.resize(cols, rows), p.kill()
(function () {
  'use strict';
  const D = window.Dice, L = D.L;
  const enc = new TextEncoder(), dec = new TextDecoder();

  // ---- Buffer: the parts the apps use ----
  class Buf extends Uint8Array {
    static from(v, e) {
      if (typeof v === 'string') {
        if (e === 'base64') { const s = atob(v.replace(/[^A-Za-z0-9+/=]/g, '')); const b = new Buf(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; }
        if (e === 'hex') { const b = new Buf(v.length >> 1); for (let i = 0; i < b.length; i++) b[i] = parseInt(v.substr(i * 2, 2), 16); return b; }
        if (e === 'latin1' || e === 'binary' || e === 'ascii') { const b = new Buf(v.length); for (let i = 0; i < v.length; i++) b[i] = v.charCodeAt(i) & 255; return b; }
        const u = enc.encode(v); const b = new Buf(u.length); b.set(u); return b;
      }
      if (v instanceof ArrayBuffer) return new Buf(v);
      const b = new Buf(v.length); b.set(v); return b;
    }
    static alloc(n, fill) { const b = new Buf(n); if (fill) b.fill(typeof fill === 'string' ? fill.charCodeAt(0) : fill); return b; }
    static allocUnsafe(n) { return new Buf(n); }
    static isBuffer(x) { return x instanceof Buf; }
    static byteLength(s) { return typeof s === 'string' ? enc.encode(s).length : s.length; }
    static concat(list, total) { total = total == null ? list.reduce((n, x) => n + x.length, 0) : total; const b = new Buf(total); let o = 0; for (const x of list) { b.set(x.subarray(0, Math.max(0, total - o)), o); o += x.length; if (o >= total) break; } return b; }
    toString(e, a, z) {
      const s = this.subarray(a || 0, z == null ? this.length : z);
      if (e === 'hex') return Array.from(s, (x) => x.toString(16).padStart(2, '0')).join('');
      if (e === 'base64') { let t = ''; for (let i = 0; i < s.length; i++) t += String.fromCharCode(s[i]); return btoa(t); }
      if (e === 'latin1' || e === 'binary' || e === 'ascii') { let t = ''; for (let i = 0; i < s.length; i++) t += String.fromCharCode(s[i]); return t; }
      if (e === 'utf16le' || e === 'ucs2') return new TextDecoder('utf-16le').decode(s);
      return dec.decode(s);
    }
    toJSON() { return { type: 'Buffer', data: Array.from(this) }; }
    equals(o) { if (o.length !== this.length) return false; for (let i = 0; i < o.length; i++) if (o[i] !== this[i]) return false; return true; }
    write(s, o) { const u = enc.encode(s); this.set(u.subarray(0, this.length - (o || 0)), o || 0); return u.length; }
    readUInt32BE(i) { return new DataView(this.buffer, this.byteOffset).getUint32(i); }
    readUInt16BE(i) { return new DataView(this.buffer, this.byteOffset).getUint16(i); }
    readUInt32LE(i) { return new DataView(this.buffer, this.byteOffset).getUint32(i, true); }
    readUInt8(i) { return this[i]; }
    copy(t, ts, a, z) { t.set(this.subarray(a || 0, z == null ? this.length : z), ts || 0); }
  }

  // ---- events ----
  class Emitter {
    constructor() { this._ev = {}; }
    on(n, f) { (this._ev[n] = this._ev[n] || []).push(f); return this; }
    addListener(n, f) { return this.on(n, f); }
    prependListener(n, f) { (this._ev[n] = this._ev[n] || []).unshift(f); return this; }
    once(n, f) { const g = (...a) => { this.off(n, g); f.apply(this, a); }; g.listener = f; return this.on(n, g); }
    off(n, f) { const l = this._ev[n]; if (l) this._ev[n] = l.filter((x) => x !== f && x.listener !== f); return this; }
    removeListener(n, f) { return this.off(n, f); }
    removeAllListeners(n) { if (n) delete this._ev[n]; else this._ev = {}; return this; }
    emit(n, ...a) { const l = (this._ev[n] || []).slice(); l.forEach((f) => f.apply(this, a)); return l.length > 0; }
    listenerCount(n) { return (this._ev[n] || []).length; }
    listeners(n) { return (this._ev[n] || []).slice(); }
    setMaxListeners() { return this; }
    getMaxListeners() { return 10; }
  }
  Emitter.EventEmitter = Emitter;
  Emitter.once = (em, n) => new Promise((ok) => em.once(n, (...a) => ok(a)));

  // ---- streams (enough for a PassThrough of keys) ----
  class Stream extends Emitter {
    constructor() { super(); this.readable = true; this.writable = true; this._enc = null; }
    write(d, e, cb) { this.emit('data', this._enc && typeof d !== 'string' ? Buf.from(d).toString() : d); if (typeof e === 'function') e(); else if (cb) cb(); return true; }
    end(d) { if (d != null) this.write(d); this.emit('end'); this.emit('finish'); this.emit('close'); return this; }
    setEncoding(e) { this._enc = e || 'utf8'; return this; }
    pipe(to) { this.on('data', (d) => to.write(d)); return to; }
    resume() { return this; } pause() { return this; } destroy() { this.emit('close'); return this; }
    unref() { return this; } ref() { return this; }
  }
  const streamMod = { Stream, PassThrough: Stream, Readable: Stream, Writable: Stream, Transform: Stream, Duplex: Stream };

  // ---- paths (POSIX) ----
  function normalizeArray(parts, abs) { const out = []; for (const p of parts) { if (!p || p === '.') continue; if (p === '..') { if (out.length && out[out.length - 1] !== '..') out.pop(); else if (!abs) out.push('..'); } else out.push(p); } return out; }
  const pathMod = {
    sep: '/', delimiter: ':',
    normalize(p) { const abs = p.startsWith('/'), trail = p.endsWith('/'); let r = normalizeArray(p.split('/'), abs).join('/'); if (!r && !abs) r = '.'; if (r && trail) r += '/'; return (abs ? '/' : '') + r; },
    join(...a) { const j = a.filter((x) => x !== '').join('/'); return j ? pathMod.normalize(j) : '.'; },
    resolve(...a) { let r = ''; for (let i = a.length - 1; i >= 0 && !r.startsWith('/'); i--) if (a[i]) r = a[i] + (r ? '/' + r : ''); if (!r.startsWith('/')) r = (cur ? cur.cwd : '/') + '/' + r; const n = '/' + normalizeArray(r.split('/'), true).join('/'); return n; },
    isAbsolute: (p) => p.startsWith('/'),
    dirname(p) { if (!p) return '.'; const s = p.replace(/\/+$/, ''); const i = s.lastIndexOf('/'); return i < 0 ? '.' : i === 0 ? '/' : s.slice(0, i); },
    basename(p, ext) { let b = String(p).replace(/\/+$/, '').split('/').pop(); if (ext && b.endsWith(ext) && b !== ext) b = b.slice(0, -ext.length); return b; },
    extname(p) { const b = pathMod.basename(p); const i = b.lastIndexOf('.'); return i <= 0 ? '' : b.slice(i); },
    relative(a, b) { a = pathMod.resolve(a).split('/').filter(Boolean); b = pathMod.resolve(b).split('/').filter(Boolean); let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return a.slice(i).map(() => '..').concat(b.slice(i)).join('/'); },
    parse(p) { const root = p.startsWith('/') ? '/' : '', base = pathMod.basename(p), ext = pathMod.extname(p); return { root, dir: pathMod.dirname(p), base, ext, name: ext ? base.slice(0, -ext.length) : base }; },
    format(o) { return (o.dir ? o.dir + '/' : o.root || '') + (o.base || (o.name || '') + (o.ext || '')); },
    toNamespacedPath: (p) => p,
  };
  pathMod.posix = pathMod;
  pathMod.win32 = pathMod;

  // ---- files: Dice's own disk ----
  function err(code, msg, p, sys) { const e = new Error(code + ': ' + msg + ', ' + (sys || 'open') + " '" + p + "'"); e.code = code; e.errno = -2; e.path = p; e.syscall = sys || 'open'; return e; }
  const abs = (p) => pathMod.resolve(String(p instanceof URL ? p.pathname : p));
  const node = (p) => L.walk(D.state.disk, abs(p));
  let saveT = 0;
  const changed = () => { clearTimeout(saveT); saveT = setTimeout(() => { D.save(); D.emit('disk'); }, 200); };
  const bytes = (n) => (n.text != null ? enc.encode(n.text).length : n.size || 0);
  class Stats {
    constructor(n) { this._n = n; this.size = n.type === 'dir' ? 4096 : bytes(n); const t = n.t || D.started || Date.now(); this.mtimeMs = this.ctimeMs = this.atimeMs = t; this.birthtimeMs = n.made || t; this.mtime = this.ctime = this.atime = new Date(t); this.birthtime = new Date(this.birthtimeMs); this.mode = n.type === 'dir' ? 0o40755 : 0o100644; this.uid = 1000; this.gid = 1000; this.nlink = 1; this.ino = 0; this.dev = 0; this.blksize = 4096; this.blocks = Math.ceil(this.size / 512); }
    isFile() { return this._n.type !== 'dir'; } isDirectory() { return this._n.type === 'dir'; } isSymbolicLink() { return false; } isFIFO() { return false; } isSocket() { return false; } isBlockDevice() { return false; } isCharacterDevice() { return false; }
  }
  class Dirent { constructor(name, n, dir) { this.name = name; this._n = n; this.parentPath = this.path = dir; } isFile() { return this._n.type !== 'dir'; } isDirectory() { return this._n.type === 'dir'; } isSymbolicLink() { return false; } }
  const fds = new Map(); let nextFd = 10;
  function parent(p, sys) { const a = abs(p), d = L.walk(D.state.disk, pathMod.dirname(a)); if (!d || d.type !== 'dir') throw err('ENOENT', 'no such file or directory', a, sys); return { dir: d, name: pathMod.basename(a), path: a }; }
  const textOf = (data, o) => (typeof data === 'string' ? data : data instanceof Uint8Array ? dec.decode(data) : String(data));
  const fsMod = {
    constants: { F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, O_RDONLY: 0 },
    existsSync: (p) => { try { return !!node(p); } catch (e) { return false; } },
    statSync(p, o) { const n = node(p); if (!n) { if (o && o.throwIfNoEntry === false) return undefined; throw err('ENOENT', 'no such file or directory', abs(p), 'stat'); } return new Stats(n); },
    lstatSync(p, o) { return fsMod.statSync(p, o); },
    fstatSync(fd) { const f = fds.get(fd); if (!f) throw err('EBADF', 'bad file descriptor', String(fd), 'fstat'); return fsMod.statSync(f.path); },
    accessSync(p) { if (!node(p)) throw err('ENOENT', 'no such file or directory', abs(p), 'access'); },
    realpathSync(p) { if (!node(p)) throw err('ENOENT', 'no such file or directory', abs(p), 'realpath'); return abs(p); },
    readdirSync(p, o) {
      const n = node(p);
      if (!n) throw err('ENOENT', 'no such file or directory', abs(p), 'scandir');
      if (n.type !== 'dir') throw err('ENOTDIR', 'not a directory', abs(p), 'scandir');
      const names = Object.keys(n.kids).sort();
      return o && o.withFileTypes ? names.map((k) => new Dirent(k, n.kids[k], abs(p))) : names;
    },
    readFileSync(p, o) {
      if (typeof p === 'number') { const f = fds.get(p); if (!f) throw err('EBADF', 'bad file descriptor', String(p), 'read'); p = f.path; }
      const n = node(p), e = typeof o === 'string' ? o : o && o.encoding;
      if (!n) throw err('ENOENT', 'no such file or directory', abs(p));
      if (n.type === 'dir') throw err('EISDIR', 'illegal operation on a directory', abs(p), 'read');
      const t = n.text != null ? n.text : '';
      return e ? (e === 'utf8' || e === 'utf-8' ? t : Buf.from(t).toString(e)) : Buf.from(t);
    },
    writeFileSync(p, data, o) {
      if (typeof p === 'number') { if (p === 1 || p === 2) return cur && cur.write(textOf(data)); const f = fds.get(p); if (f) p = f.path; }
      const { dir, name, path } = parent(p);
      if (dir.kids[name] && dir.kids[name].type === 'dir') throw err('EISDIR', 'illegal operation on a directory', path);
      const flag = o && o.flag;
      const old = dir.kids[name];
      if (flag === 'wx' && old) throw err('EEXIST', 'file already exists', path);
      const text = (flag === 'a' && old ? old.text || '' : '') + textOf(data);
      dir.kids[name] = Object.assign(old && old.type !== 'dir' ? old : { type: 'file', made: Date.now() }, { type: 'file', text, t: Date.now() });
      delete dir.kids[name].blob;
      changed();
    },
    appendFileSync(p, data) { return fsMod.writeFileSync(p, data, { flag: 'a' }); },
    mkdirSync(p, o) {
      const a = abs(p);
      if (o && o.recursive) { let x = ''; for (const part of a.split('/').filter(Boolean)) { x += '/' + part; const n = L.walk(D.state.disk, x); if (!n) L.makeDir(D.state.disk, x); else if (n.type !== 'dir') throw err('ENOTDIR', 'not a directory', x, 'mkdir'); } changed(); return a; }
      const { dir, name } = parent(a, 'mkdir');
      if (dir.kids[name]) throw err('EEXIST', 'file already exists', a, 'mkdir');
      dir.kids[name] = { type: 'dir', kids: {}, t: Date.now() };
      changed();
    },
    renameSync(a, b) {
      const from = parent(a, 'rename'), to = parent(b, 'rename');
      const n = from.dir.kids[from.name];
      if (!n) throw err('ENOENT', 'no such file or directory', from.path, 'rename');
      to.dir.kids[to.name] = n; if (from.dir !== to.dir || from.name !== to.name) delete from.dir.kids[from.name];
      changed();
    },
    copyFileSync(a, b, mode) { const n = node(a); if (!n) throw err('ENOENT', 'no such file or directory', abs(a), 'copyfile'); const to = parent(b, 'copyfile'); if (mode && to.dir.kids[to.name]) throw err('EEXIST', 'file already exists', to.path, 'copyfile'); to.dir.kids[to.name] = JSON.parse(JSON.stringify(n)); to.dir.kids[to.name].t = Date.now(); changed(); },
    cpSync(a, b) { return fsMod.copyFileSync(a, b); },
    unlinkSync(p) { const { dir, name, path } = parent(p, 'unlink'); if (!dir.kids[name]) throw err('ENOENT', 'no such file or directory', path, 'unlink'); delete dir.kids[name]; changed(); },
    rmdirSync(p) { return fsMod.rmSync(p, { recursive: true }); },
    rmSync(p, o) { let pr; try { pr = parent(p, 'rm'); } catch (e) { if (o && o.force) return; throw e; } if (!pr.dir.kids[pr.name]) { if (o && o.force) return; throw err('ENOENT', 'no such file or directory', pr.path, 'rm'); } delete pr.dir.kids[pr.name]; changed(); },
    chmodSync() {}, chownSync() {}, utimesSync(p) { const n = node(p); if (n) n.t = Date.now(); }, symlinkSync() { throw err('EPERM', 'not allowed here', '', 'symlink'); },
    openSync(p, flags) { const a = abs(p); if (!/[wa]/.test(flags || 'r') && !node(a)) throw err('ENOENT', 'no such file or directory', a); if (/w/.test(flags || '')) fsMod.writeFileSync(a, ''); const fd = nextFd++; fds.set(fd, { path: a, flags: flags || 'r' }); return fd; },
    closeSync(fd) { fds.delete(fd); },
    readSync(fd, buf, off, len, pos) { const f = fds.get(fd); if (!f) throw err('EBADF', 'bad file descriptor', String(fd), 'read'); const all = Buf.from(node(f.path).text || ''); const part = all.subarray(pos || 0, (pos || 0) + len); buf.set(part, off || 0); return part.length; },
    writeSync(fd, data) { if (fd === 1 || fd === 2) { if (cur) cur.write(textOf(data)); return String(data).length; } const f = fds.get(fd); if (f) fsMod.appendFileSync(f.path, data); return String(data).length; },
    fsyncSync() {},
    watch() { const w = new Emitter(); w.close = () => {}; return w; },
    watchFile() {}, unwatchFile() {},
    createWriteStream(p) { const s = new Stream(); fsMod.writeFileSync(p, ''); s.write = (d) => { fsMod.appendFileSync(p, d); return true; }; s.end = (d) => { if (d) fsMod.appendFileSync(p, d); s.emit('finish'); s.emit('close'); }; return s; },
    createReadStream(p) { const s = new Stream(); setTimeout(() => { try { s.emit('data', fsMod.readFileSync(p)); s.emit('end'); s.emit('close'); } catch (e) { s.emit('error', e); } }, 0); return s; },
  };
  const P = (fn) => (...a) => new Promise((ok, no) => { try { ok(fn(...a)); } catch (e) { no(e); } });
  fsMod.promises = {};
  ['readFile', 'writeFile', 'appendFile', 'mkdir', 'readdir', 'stat', 'lstat', 'rename', 'rm', 'unlink', 'copyFile', 'access', 'realpath', 'rmdir', 'cp', 'chmod', 'utimes'].forEach((k) => { fsMod.promises[k] = P(fsMod[k + 'Sync']); fsMod[k] = (...a) => { const cb = typeof a[a.length - 1] === 'function' ? a.pop() : null; try { const r = fsMod[k + 'Sync'](...a); if (cb) setTimeout(() => cb(null, r), 0); } catch (e) { if (cb) setTimeout(() => cb(e), 0); } }; });
  fsMod.exists = (p, cb) => setTimeout(() => cb(fsMod.existsSync(p)), 0);

  // ---- hashes (sha1, sha256, md5), all at once like Node ----
  function sha256(b) {
    const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const m = pad(b, false), W = new Uint32Array(64), r = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < m.length; o += 64) {
      for (let i = 0; i < 16; i++) W[i] = (m[o + i * 4] << 24) | (m[o + i * 4 + 1] << 16) | (m[o + i * 4 + 2] << 8) | m[o + i * 4 + 3];
      for (let i = 16; i < 64; i++) W[i] = (W[i - 16] + (r(W[i - 15], 7) ^ r(W[i - 15], 18) ^ (W[i - 15] >>> 3)) + W[i - 7] + (r(W[i - 2], 17) ^ r(W[i - 2], 19) ^ (W[i - 2] >>> 10))) | 0;
      let [a, bb, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) { const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) | 0, t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & bb) ^ (a & c) ^ (bb & c))) | 0; h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0; }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + bb) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return words(H, false);
  }
  function sha1(b) {
    const H = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0], m = pad(b, false), W = new Uint32Array(80), r = (x, n) => (x << n) | (x >>> (32 - n));
    for (let o = 0; o < m.length; o += 64) {
      for (let i = 0; i < 16; i++) W[i] = (m[o + i * 4] << 24) | (m[o + i * 4 + 1] << 16) | (m[o + i * 4 + 2] << 8) | m[o + i * 4 + 3];
      for (let i = 16; i < 80; i++) W[i] = r(W[i - 3] ^ W[i - 8] ^ W[i - 14] ^ W[i - 16], 1);
      let [a, bb, c, d, e] = H;
      for (let i = 0; i < 80; i++) { const f = i < 20 ? (bb & c) | (~bb & d) : i < 40 ? bb ^ c ^ d : i < 60 ? (bb & c) | (bb & d) | (c & d) : bb ^ c ^ d; const k = i < 20 ? 0x5a827999 : i < 40 ? 0x6ed9eba1 : i < 60 ? 0x8f1bbcdc : 0xca62c1d6; const t = (r(a, 5) + f + e + k + W[i]) | 0; e = d; d = c; c = r(bb, 30); bb = a; a = t; }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + bb) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0; H[4] = (H[4] + e) | 0;
    }
    return words(H, false);
  }
  function pad(b, le) { const n = b.length, l = ((n + 9 + 63) >> 6) << 6, m = new Uint8Array(l); m.set(b); m[n] = 0x80; const bits = n * 8; for (let i = 0; i < 4; i++) { if (le) m[l - 8 + i] = (bits >>> (8 * i)) & 255; else m[l - 1 - i] = (bits >>> (8 * i)) & 255; } return m; }
  function words(H, le) { const o = new Buf(H.length * 4); H.forEach((w, i) => { for (let k = 0; k < 4; k++) o[i * 4 + k] = le ? (w >>> (8 * k)) & 255 : (w >>> (24 - 8 * k)) & 255; }); return o; }
  const cryptoMod = {
    randomBytes: (n) => { const b = new Buf(n); crypto.getRandomValues(b); return b; },
    randomUUID: () => crypto.randomUUID(),
    randomInt: (a, b) => (b == null ? Math.floor(Math.random() * a) : a + Math.floor(Math.random() * (b - a))),
    createHash(alg) {
      const parts = [];
      const h = { update(d, e) { parts.push(typeof d === 'string' ? Buf.from(d, e) : d); return h; }, digest(e) { const all = Buf.concat(parts); const out = /sha1/i.test(alg) ? sha1(all) : sha256(all); return e ? out.toString(e) : out; }, copy() { return cryptoMod.createHash(alg).update(Buf.concat(parts)); } };
      return h;
    },
    timingSafeEqual: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]),
    webcrypto: crypto, getRandomValues: (a) => crypto.getRandomValues(a),
  };

  // ---- the terminal's keys, as Node's readline reports them ----
  const KEYS = { '\x1b[A': 'up', '\x1b[B': 'down', '\x1b[C': 'right', '\x1b[D': 'left', '\x1bOA': 'up', '\x1bOB': 'down', '\x1bOC': 'right', '\x1bOD': 'left', '\x1b[H': 'home', '\x1b[F': 'end', '\x1bOH': 'home', '\x1bOF': 'end', '\x1b[1~': 'home', '\x1b[4~': 'end', '\x1b[2~': 'insert', '\x1b[3~': 'delete', '\x1b[5~': 'pageup', '\x1b[6~': 'pagedown', '\x1b[Z': 'tab', '\x1bOP': 'f1', '\x1bOQ': 'f2', '\x1bOR': 'f3', '\x1bOS': 'f4', '\x1b[15~': 'f5', '\x1b[17~': 'f6', '\x1b[18~': 'f7', '\x1b[19~': 'f8', '\x1b[20~': 'f9', '\x1b[21~': 'f10', '\x1b[23~': 'f11', '\x1b[24~': 'f12' };
  function emitKeys(stream, s) {
    let i = 0;
    while (i < s.length) {
      let seq = s[i], name, ctrl = false, meta = false, shift = false;
      if (s[i] === '\x1b' && i + 1 < s.length) {
        // an escape sequence: as long as it goes
        const m = /^\x1b(\[[0-9;?<]*[A-Za-z~]|O[A-Z]|\[M...)/.exec(s.slice(i));
        if (m) {
          seq = m[0];
          const mod = /^\x1b\[1;(\d)([A-Z])$/.exec(seq);
          if (mod) { const k = +mod[1] - 1; shift = !!(k & 1); meta = !!(k & 2); ctrl = !!(k & 4); name = KEYS['\x1b[' + mod[2]]; }
          else { name = KEYS[seq]; if (seq === '\x1b[Z') shift = true; }
        } else { seq = s.slice(i, i + 2); meta = true; const ch = s[i + 1]; name = /[a-z]/i.test(ch) ? ch.toLowerCase() : ch === '\r' ? 'return' : ch === '\x7f' ? 'backspace' : undefined; shift = /[A-Z]/.test(ch); }
      } else {
        const ch = s[i];
        if (ch === '\r') name = 'return';
        else if (ch === '\n') name = 'enter';
        else if (ch === '\t') name = 'tab';
        else if (ch === '\x7f' || ch === '\b') name = 'backspace';
        else if (ch === '\x1b') name = 'escape';
        else if (ch === ' ') name = 'space';
        else if (ch < ' ') { ctrl = true; name = String.fromCharCode(ch.charCodeAt(0) + 96); }
        else if (/[a-z0-9]/.test(ch)) name = ch;
        else if (/[A-Z]/.test(ch)) { name = ch.toLowerCase(); shift = true; }
      }
      i += seq.length;
      const printable = seq.length === 1 && seq >= ' ' && seq !== '\x7f';
      stream.emit('keypress', printable || seq === '\r' || seq === '\t' ? seq : undefined, { sequence: seq, name, ctrl, meta, shift });
    }
  }
  const readlineMod = {
    emitKeypressEvents(stream) { if (stream._keys) return; stream._keys = true; stream.on('data', (d) => { if (stream.listenerCount('keypress')) emitKeys(stream, typeof d === 'string' ? d : dec.decode(d)); }); },
    createInterface(o) {
      const input = (o && o.input) || cur.stdin, output = (o && o.output) || cur.stdout;
      const rl = new Emitter();
      let prompt = (o && o.prompt) != null ? o.prompt : '> ', asking = null, closed = false;
      const online = (line) => { if (asking) { const f = asking; asking = null; f(line); } else rl.emit('line', line); };
      cur.lineListeners.push(online);
      rl.setPrompt = (p) => { prompt = p; };
      rl.getPrompt = () => prompt;
      rl.prompt = () => { output.write(prompt); };
      rl.question = (q, a, b) => { const cb = typeof a === 'function' ? a : b; output.write(q); if (cb) asking = cb; else return new Promise((ok) => { asking = ok; }); };
      rl.write = (d) => { if (d) cur.feed(String(d)); };
      rl.close = () => { if (closed) return; closed = true; cur.lineListeners = cur.lineListeners.filter((x) => x !== online); rl.emit('close'); };
      rl.pause = () => rl; rl.resume = () => rl;
      rl[Symbol.asyncIterator] = async function* () { while (!closed) yield await new Promise((ok) => { asking = ok; }); };
      rl.line = ''; rl.cursor = 0; rl.terminal = true;
      return rl;
    },
    clearLine(s, dir, cb) { s.write(dir < 0 ? '\x1b[1K' : dir > 0 ? '\x1b[0K' : '\x1b[2K'); if (cb) cb(); return true; },
    clearScreenDown(s, cb) { s.write('\x1b[0J'); if (cb) cb(); return true; },
    cursorTo(s, x, y, cb) { if (typeof y === 'function') { cb = y; y = undefined; } s.write(y == null ? '\x1b[' + (x + 1) + 'G' : '\x1b[' + (y + 1) + ';' + (x + 1) + 'H'); if (cb) cb(); return true; },
    moveCursor(s, dx, dy, cb) { let t = ''; if (dx > 0) t += '\x1b[' + dx + 'C'; if (dx < 0) t += '\x1b[' + -dx + 'D'; if (dy > 0) t += '\x1b[' + dy + 'B'; if (dy < 0) t += '\x1b[' + -dy + 'A'; s.write(t); if (cb) cb(); return true; },
  };
  readlineMod.promises = { createInterface: (o) => { const rl = readlineMod.createInterface(o); const q = rl.question; rl.question = (p) => new Promise((ok) => q(p, ok)); return rl; } };

  // ---- running a command: DiceWeb's own shell (or opening things in Dice) ----
  function shellRun(cmd, args, o) {
    o = o || {};
    const line = (cmd === 'sh' || cmd === 'bash' || cmd === 'zsh' || cmd === '/bin/sh') && args[0] === '-c' ? args[1] : [cmd].concat(args || []).join(' ');
    const base = pathMod.basename(String(cmd));
    // opening a link, a file or a folder
    if (/^(open|xdg-open|explorer|start)$/.test(base)) {
      const what = String(args[args.length - 1] || '');
      if (/^https?:/.test(what)) window.open(what, '_blank', 'noopener');
      else if (what) D.launch('files', { arg: abs(what) });
      return { status: 0, stdout: '', stderr: '' };
    }
    // the clipboard
    if (/^(pbcopy|clip|clip\.exe|xclip|xsel|wl-copy)$/.test(base)) { try { navigator.clipboard.writeText(String(o.input || '')); } catch (e) { /* fine */ } if (D.magpie) D.magpie.remember(String(o.input || '')); return { status: 0, stdout: '', stderr: '' }; }
    if (/^(pbpaste|wl-paste)$/.test(base)) return { status: 0, stdout: '', stderr: '' };
    if (/^(defaults|osascript|powershell|pwsh|cmd|curl|wget|git|npm|node|python3?)$/.test(base) && !(base === 'curl' && false)) return { status: 127, stdout: '', stderr: base + ': not available inside Dice\n' };
    const env = { disk: D.state.disk, cwd: o.cwd ? abs(o.cwd) : cur ? cur.cwd : D.home(), user: D.user(), apps: D.all().map((a) => ({ id: a.id, name: a.name, kind: a.kind })), friends: {}, rand: Math.random, now: Date.now(), started: D.started, history: D.state.hist || [], look: D.state.look, screen: innerWidth + 'x' + innerHeight, version: D.version };
    const res = L.run(line, env);
    if (res.changed) changed();
    const text = res.out.map((l) => (typeof l === 'string' ? l : l.s.map((x) => x[0]).join(''))).join('\n');
    const bad = /: not a command here|: nothing called|: which file|isn't a folder/.test(text);
    return { status: bad ? 1 : 0, stdout: text ? text + '\n' : '', stderr: '', open: res.open };
  }
  const cpMod = {
    spawnSync(cmd, args, o) { const r = shellRun(cmd, args || [], o); const inherit = o && (o.stdio === 'inherit' || (Array.isArray(o.stdio) && o.stdio[1] === 'inherit')); if (inherit && cur) cur.write(r.stdout.replace(/\n/g, '\r\n')); const e = o && o.encoding; return { status: r.status, signal: null, pid: 1, stdout: inherit ? null : e ? r.stdout : Buf.from(r.stdout), stderr: inherit ? null : e ? r.stderr : Buf.from(r.stderr), output: [] }; },
    execFileSync(cmd, args, o) { const r = shellRun(cmd, args || [], o); if (r.status) { const e = new Error('Command failed: ' + cmd); e.status = r.status; e.stderr = r.stderr; throw e; } return o && o.encoding ? r.stdout : Buf.from(r.stdout); },
    execSync(line, o) { return cpMod.execFileSync('sh', ['-c', line], o); },
    spawn(cmd, args, o) {
      const ch = new Emitter();
      ch.stdout = new Stream(); ch.stderr = new Stream(); ch.stdin = new Stream(); ch.pid = 1; ch.killed = false;
      ch.kill = () => { ch.killed = true; return true; }; ch.unref = () => ch; ch.ref = () => ch;
      let input = '';
      ch.stdin.write = (d) => { input += String(d); return true; }; ch.stdin.end = (d) => { if (d) input += String(d); };
      setTimeout(() => {
        const r = shellRun(cmd, args || [], Object.assign({}, o, { input }));
        const inherit = o && (o.stdio === 'inherit' || (Array.isArray(o.stdio) && o.stdio[1] === 'inherit'));
        if (inherit && cur) cur.write(r.stdout.replace(/\n/g, '\r\n'));
        else if (r.stdout) ch.stdout.emit('data', Buf.from(r.stdout));
        if (r.stderr) ch.stderr.emit('data', Buf.from(r.stderr));
        ch.stdout.emit('end'); ch.stderr.emit('end');
        ch.emit('exit', r.status, null); ch.emit('close', r.status, null);
      }, 10);
      return ch;
    },
    exec(line, o, cb) { if (typeof o === 'function') { cb = o; o = {}; } const r = shellRun('sh', ['-c', line], o); setTimeout(() => cb && cb(r.status ? Object.assign(new Error('Command failed'), { code: r.status }) : null, r.stdout, r.stderr), 0); return new Emitter(); },
    execFile(cmd, args, o, cb) { if (typeof o === 'function') { cb = o; o = {}; } const r = shellRun(cmd, args || [], o); setTimeout(() => cb && cb(r.status ? Object.assign(new Error('Command failed'), { code: r.status }) : null, r.stdout, r.stderr), 0); return new Emitter(); },
  };

  // how Node shows a value: [ 1, 2, 3 ], { name: 'Ada', age: 36 }, [Function: add], Map(1) { 'a' => 1 }
  function inspect(v, depth, seen) {
    depth = depth == null ? 2 : depth; seen = seen || [];
    const t = typeof v;
    if (v === null) return 'null';
    if (t === 'undefined') return 'undefined';
    if (t === 'string') return seen.length ? "'" + v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n') + "'" : v;
    if (t === 'number') return Object.is(v, -0) ? '-0' : String(v);
    if (t === 'bigint') return v + 'n';
    if (t === 'boolean') return String(v);
    if (t === 'symbol') return v.toString();
    if (t === 'function') return (/^class\s/.test(Function.prototype.toString.call(v)) ? '[class ' : '[Function: ') + (v.name || '(anonymous)') + ']';
    if (seen.includes(v)) return '[Circular *1]';
    if (v instanceof Error) return (v.stack || v.name + ': ' + v.message).split('\n').filter((l) => !/dice-node:|noderun\.js/.test(l) || /dice-node:\/(?!app\/)/.test(l)).join('\n');
    if (v instanceof Date) return isNaN(v) ? 'Invalid Date' : v.toISOString();
    if (v instanceof RegExp) return String(v);
    if (v instanceof Promise) return 'Promise { <pending> }';
    const inner = seen.concat([v]);
    const wrap = (open, parts, close, pre) => {
      if (!parts.length) return (pre || '') + open + close;
      const one = (pre || '') + open + ' ' + parts.join(', ') + ' ' + close;
      return one.length <= 72 && !one.includes('\n') ? one : (pre || '') + open + '\n' + parts.map((x) => '  ' + x.replace(/\n/g, '\n  ')).join(',\n') + '\n' + close;
    };
    if (depth < 0) return Array.isArray(v) ? '[Array]' : '[Object]';
    if (Array.isArray(v)) {
      const parts = v.slice(0, 100).map((x) => inspect(x, depth - 1, inner));
      if (v.length > 100) parts.push('... ' + (v.length - 100) + ' more items');
      return wrap('[', parts, ']');
    }
    if (ArrayBuffer.isView(v)) return wrap('[', Array.from(v.slice(0, 50), String), ']', (v.constructor && v.constructor.name === 'Buf' ? 'Buffer' : v.constructor.name) + '(' + v.length + ') ');
    if (v instanceof Map) return wrap('{', [...v].slice(0, 100).map(([a, b]) => inspect(a, depth - 1, inner) + ' => ' + inspect(b, depth - 1, inner)), '}', 'Map(' + v.size + ') ');
    if (v instanceof Set) return wrap('{', [...v].slice(0, 100).map((x) => inspect(x, depth - 1, inner)), '}', 'Set(' + v.size + ') ');
    const name = v.constructor && v.constructor !== Object && v.constructor.name ? v.constructor.name + ' ' : Object.getPrototypeOf(v) === null ? '[Object: null prototype] ' : '';
    const key = (k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : "'" + k + "'");
    return wrap('{', Object.keys(v).slice(0, 100).map((k) => key(k) + ': ' + inspect(v[k], depth - 1, inner)), '}', name);
  }
  const utilMod = {
    format: (f, ...a) => String(f).replace(/%[sdifjoO%]/g, (m) => (m === '%%' ? '%' : a.length ? (m === '%j' ? JSON.stringify(a.shift()) : String(a.shift())) : m)) + (a.length ? ' ' + a.join(' ') : ''),
    inspect: (x, o) => inspect(x, o && o.depth != null ? o.depth : 2, typeof x === 'string' ? [0] : []),
    promisify: (fn) => (...a) => new Promise((ok, no) => fn(...a, (e, r) => (e ? no(e) : ok(r)))),
    inherits: (c, p) => { Object.setPrototypeOf(c.prototype, p.prototype); },
    deprecate: (fn) => fn, isDeepStrictEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    types: { isPromise: (x) => x instanceof Promise }, TextDecoder, TextEncoder,
    stripVTControlCharacters: (s) => String(s).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, ''),
  };
  const osMod = () => ({
    homedir: () => D.home(), tmpdir: () => '/tmp', platform: () => 'linux', type: () => 'Linux', arch: () => 'x64', release: () => D.version, EOL: '\n',
    hostname: () => (D.sys ? 'dice' : 'diceweb'), userInfo: () => ({ username: D.user(), homedir: D.home(), shell: '/bin/sh', uid: 1000, gid: 1000 }),
    cpus: () => Array.from({ length: navigator.hardwareConcurrency || 4 }, () => ({ model: 'Dice', speed: 2000 })), totalmem: () => (navigator.deviceMemory || 4) * 1073741824, freemem: () => (navigator.deviceMemory || 4) * 536870912,
    uptime: () => (Date.now() - (D.started || Date.now())) / 1000, loadavg: () => [0, 0, 0], networkInterfaces: () => ({}), constants: { signals: {} }, availableParallelism: () => navigator.hardwareConcurrency || 4,
  });
  const missing = (name) => new Proxy({}, { get: (t, k) => (k === '__esModule' ? false : () => { throw new Error(name + " isn't available when this app runs inside Dice."); }) });

  // ---- one running app ----
  let cur = null; // the app whose code is running right now (timers and callbacks put it back)
  D.node = {};
  D.node.sh = (line, cwd) => shellRun('sh', ['-c', line], { cwd });
  D.node.run = function (bundle, o) {
    o = o || {};
    const term = o.term; // { write(s), cols, rows }
    const p = new Emitter();
    p.cwd = o.cwd || D.home();
    p.lineListeners = [];
    // (a terminal turns each new line into "back to the start, then down", even in raw mode: libuv keeps ONLCR on)
    p.write = (s) => { if (!p.dead) term.write(String(s).replace(/\r?\n/g, '\r\n')); };
    const stdout = new Emitter();
    Object.assign(stdout, { isTTY: true, fd: 1, writable: true, columns: o.cols || 80, rows: o.rows || 24, write(s, e, cb) { p.write(typeof s === 'string' ? s : dec.decode(s)); const f = typeof e === 'function' ? e : cb; if (f) setTimeout(f, 0); return true; }, end() {}, getColorDepth: () => 24, hasColors: () => true, getWindowSize: () => [stdout.columns, stdout.rows], cursorTo: (x, y, cb) => readlineMod.cursorTo(stdout, x, y, cb), moveCursor: (x, y, cb) => readlineMod.moveCursor(stdout, x, y, cb), clearLine: (d, cb) => readlineMod.clearLine(stdout, d, cb), clearScreenDown: (cb) => readlineMod.clearScreenDown(stdout, cb), on: Emitter.prototype.on, _writableState: {} });
    const stderr = Object.assign(Object.create(stdout), { fd: 2 });
    const stdin = new Stream();
    Object.assign(stdin, { isTTY: true, fd: 0, isRaw: false, setRawMode(b) { stdin.isRaw = !!b; return stdin; }, resume() { stdin.flowing = true; return stdin; }, pause() { stdin.flowing = false; return stdin; }, read: () => null, setEncoding(e) { stdin._enc = e || 'utf8'; return stdin; } });
    p.stdin = stdin; p.stdout = stdout;
    // typing when the app isn't reading keys one at a time: the terminal edits the line (like a real one does)
    let line = '';
    p.feed = function (s) {
      if (p.dead) return;
      if (stdin.isRaw || !p.lineListeners.length) { stdin.emit('data', s); return; }
      for (const ch of s) {
        if (ch === '\r' || ch === '\n') { const l = line; line = ''; p.write('\r\n'); stdin.emit('data', l + '\n'); p.lineListeners.slice(-1).forEach((f) => within(() => f(l))); }
        else if (ch === '\x7f' || ch === '\b') { if (line) { line = line.slice(0, -1); p.write('\b \b'); } }
        else if (ch === '\x03') { line = ''; p.write('^C\r\n'); within(() => { if (!process.emit('SIGINT')) process.exit(130); }); }
        else if (ch === '\x15') { p.write('\b \b'.repeat(line.length)); line = ''; }
        else if (ch >= ' ') { line += ch; p.write(ch); }
      }
    };
    const timers = new Set();
    // (the app whose code runs next stays "current" for its promises too)
    const within = (fn) => { cur = p; try { return fn(); } catch (e) { crash(e); } };
    const wrapT = (setter, clearer) => [(fn, ms, ...a) => { const id = setter(() => { timers.delete(id); within(() => fn(...a)); }, ms); timers.add(id); return id; }, (id) => { timers.delete(id); clearer(id); }];
    const [sT, cT] = wrapT(setTimeout, clearTimeout);
    const sI = (fn, ms, ...a) => { const id = setInterval(() => within(() => fn(...a)), ms); timers.add(id); return { id, unref() { return this; }, ref() { return this; }, hasRef: () => true, [Symbol.toPrimitive]: () => id }; };
    const cI = (t) => { const id = t && t.id != null ? t.id : t; timers.delete(id); clearInterval(id); };
    const setT = (fn, ms, ...a) => { const id = sT(fn, ms, ...a); return { id, unref() { return this; }, ref() { return this; }, hasRef: () => true, refresh() { return this; }, [Symbol.toPrimitive]: () => id }; };
    const clearT = (t) => cT(t && t.id != null ? t.id : t);
    const process = new Emitter();
    Object.assign(process, {
      stdout, stderr, stdin, argv: ['/usr/bin/node', bundle.entry || '/app/' + bundle.main].concat(o.argv || []), argv0: 'node', execPath: '/usr/bin/node', execArgv: [],
      env: Object.assign({ HOME: D.home(), USER: D.user(), LOGNAME: D.user(), TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8', PATH: '/usr/local/bin:/usr/bin:/bin', SHELL: '/bin/sh', TERM_PROGRAM: 'DiceOS', DICE: '1' }, o.env || {}),
      platform: 'linux', arch: 'x64', version: 'v20.11.0', versions: { node: '20.11.0', v8: '11' }, release: { name: 'node' }, pid: 4242, ppid: 1, title: bundle.name || 'node', exitCode: undefined,
      cwd: () => p.cwd, chdir: (d) => { const a = abs(d); if (!L.walk(D.state.disk, a)) throw err('ENOENT', 'no such file or directory', a, 'chdir'); p.cwd = a; },
      exit: (code) => { finish(code == null ? process.exitCode || 0 : code); throw Object.assign(new Error('__exit__'), { __exit: true }); },
      nextTick: (fn, ...a) => queueMicrotask(() => within(() => fn(...a))),
      hrtime: Object.assign((prev) => { const t = performance.now() * 1e6, s = Math.floor(t / 1e9), n = Math.floor(t % 1e9); return prev ? [s - prev[0], n - prev[1]] : [s, n]; }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }),
      uptime: () => performance.now() / 1000, memoryUsage: () => ({ rss: 5e7, heapUsed: 2e7, heapTotal: 4e7, external: 0 }), cpuUsage: () => ({ user: 0, system: 0 }),
      kill: () => true, umask: () => 0o22, getuid: () => 1000, getgid: () => 1000, emitWarning: () => {}, binding: () => ({}), resourceUsage: () => ({}),
    });
    p.process = process;
    // console.log and friends: to the app's own output, the way Node prints things
    const fmt = (a) => (typeof a[0] === 'string' && /%[sdifjoO]/.test(a[0]) ? utilMod.format(...a) : a.map((x) => (typeof x === 'string' ? x : inspect(x))).join(' '));
    const timersC = {}, counts = {};
    let indent = '';
    const say = (s, err) => p.write(String(s).split('\n').map((l) => indent + l).join('\n') + '\n');
    p.console = {
      log: (...a) => say(fmt(a)), info: (...a) => say(fmt(a)), debug: (...a) => say(fmt(a)), warn: (...a) => say(fmt(a), true), error: (...a) => say(fmt(a), true), trace: (...a) => say('Trace: ' + fmt(a), true),
      dir: (x) => say(inspect(x)), table: (x) => say(inspect(x)), assert: (v, ...a) => { if (!v) say('Assertion failed' + (a.length ? ': ' + fmt(a) : ''), true); },
      group: (...a) => { if (a.length) say(fmt(a)); indent += '  '; }, groupEnd: () => { indent = indent.slice(2); }, clear: () => p.write('\x1b[2J\x1b[H'),
      time: (l = 'default') => { timersC[l] = performance.now(); }, timeEnd: (l = 'default') => { if (timersC[l] != null) { say(l + ': ' + (performance.now() - timersC[l]).toFixed(3) + 'ms'); delete timersC[l]; } }, timeLog: (l = 'default') => { if (timersC[l] != null) say(l + ': ' + (performance.now() - timersC[l]).toFixed(3) + 'ms'); },
      count: (l = 'default') => { counts[l] = (counts[l] || 0) + 1; say(l + ': ' + counts[l]); }, countReset: (l = 'default') => { counts[l] = 0; },
    };
    p.console.groupCollapsed = p.console.group;
    const builtins = {
      fs: fsMod, 'fs/promises': fsMod.promises, path: pathMod, os: osMod(), events: Emitter, stream: streamMod, readline: readlineMod, 'readline/promises': readlineMod.promises,
      child_process: cpMod, crypto: cryptoMod, util: utilMod, url: { URL, URLSearchParams, fileURLToPath: (u) => decodeURIComponent(new URL(u).pathname), pathToFileURL: (q) => new URL('file://' + abs(q)), parse: (u) => new URL(u) },
      tty: { isatty: () => true, WriteStream: Stream, ReadStream: Stream }, string_decoder: { StringDecoder: function () { const d = new TextDecoder(); this.write = (b) => d.decode(b, { stream: true }); this.end = (b) => (b ? d.decode(b) : ''); } },
      assert: Object.assign((v, m) => { if (!v) throw new Error(m || 'assertion failed'); }, { ok: (v, m) => { if (!v) throw new Error(m || 'assertion failed'); }, equal: (a, b) => { if (a != b) throw new Error('not equal'); }, strictEqual: (a, b) => { if (a !== b) throw new Error('not equal'); } }),
      timers: { setTimeout: setT, clearTimeout: clearT, setInterval: sI, clearInterval: cI, setImmediate: (fn, ...a) => setT(fn, 0, ...a), clearImmediate: clearT }, 'timers/promises': { setTimeout: (ms, v) => new Promise((ok) => setT(() => ok(v), ms)) },
      buffer: { Buffer: Buf }, process, module: { builtinModules: [] }, perf_hooks: { performance },
      http: missing('http'), https: missing('https'), net: missing('net'), dgram: missing('dgram'), dns: missing('dns'), zlib: missing('zlib'), tls: missing('tls'), worker_threads: missing('worker_threads'), cluster: missing('cluster'), v8: missing('v8'), vm: missing('vm'), inspector: missing('inspector'),
    };
    const cache = {};
    function load(file) {
      if (cache[file]) return cache[file].exports;
      const src = bundle.files[file];
      if (src == null) throw new Error("Cannot find module '" + file + "'");
      const module = { exports: {}, id: file, filename: file, loaded: false, children: [], paths: [] };
      cache[file] = module;
      if (file.endsWith('.json')) { module.exports = JSON.parse(src); return module.exports; }
      const dir = pathMod.dirname(file);
      const req = (name) => resolve(name, dir);
      req.resolve = (name) => name; req.cache = cache; req.main = cache[bundle.entry || '/app/' + bundle.main];
      const g = { process, Buffer: Buf, global: null, console: p.console, setTimeout: setT, clearTimeout: clearT, setInterval: sI, clearInterval: cI, setImmediate: (fn, ...a) => setT(fn, 0, ...a), clearImmediate: clearT, queueMicrotask: (fn) => queueMicrotask(() => within(fn)) };
      const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', 'process', 'Buffer', 'global', 'globalThis', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'console', String(src).replace(/^#!.*/, '') + '\n//# sourceURL=dice-node:' + file);
      const glob = new Proxy(window, { get: (t, k) => (k in g && g[k] ? g[k] : t[k]), set: (t, k, v) => { t[k] = v; return true; } });
      fn.call(module.exports, module.exports, req, module, file, dir, process, Buf, glob, glob, setT, clearT, sI, cI, g.setImmediate, clearT, g.queueMicrotask, p.console);
      module.loaded = true;
      return module.exports;
    }
    function resolve(name, dir) {
      const bare = name.replace(/^node:/, '');
      if (builtins[bare]) return builtins[bare];
      if (/^\.{0,2}\//.test(name)) {
        const base = pathMod.resolve(dir, name);
        for (const f of [base, base + '.js', base + '.json', base + '/index.js']) if (bundle.files[f] != null) return load(f);
      }
      throw new Error("Cannot find module '" + name + "'");
    }
    function crash(e) {
      if (e && e.__exit) return;
      if (p.dead) return;
      const handled = process.listenerCount('uncaughtException') && (process.emit('uncaughtException', e), true);
      if (handled) return;
      p.write('\r\n\x1b[31m' + String((e && e.stack) || e).split('\n').slice(0, 6).join('\r\n') + '\x1b[0m\r\n');
      console.warn('[' + bundle.name + ']', e);
      finish(1);
    }
    function finish(code) {
      if (p.dead) return;
      try { process.emit('exit', code); } catch (e) { /* fine */ }
      p.dead = true;
      timers.forEach((id) => { clearTimeout(id); clearInterval(id); });
      timers.clear();
      if (o.onExit) setTimeout(() => o.onExit(code), 0);
    }
    p.input = (s) => within(() => p.feed(s));
    // (den's console: a whole answer at once, which the console already shows, so no echo)
    p.send = (s) => within(() => { s = String(s); stdin.emit('data', s); s.split(/\r?\n/).slice(0, -1).forEach((l) => p.lineListeners.slice(-1).forEach((f) => f(l))); });
    // using the app's modules from outside (den's own file code, for den inside Dice)
    p.require = (file) => { const was = cur; cur = p; try { return load(file); } finally { cur = was; } };
    p.call = (fn) => { const was = cur; cur = p; try { return fn(); } finally { cur = was; } };
    p.resize = (cols, rows) => { stdout.columns = cols; stdout.rows = rows; within(() => { stdout.emit('resize'); process.emit('SIGWINCH'); }); };
    p.kill = () => { if (!p.dead) within(() => { process.emit('SIGTERM'); finish(143); }); };
    window.addEventListener('unhandledrejection', function rej(ev) { if (p.dead) { window.removeEventListener('unhandledrejection', rej); return; } if (String(ev.reason && ev.reason.stack || '').includes('dice-node:')) { ev.preventDefault(); if (!(ev.reason && ev.reason.__exit)) within(() => crash(ev.reason)); } });
    if (!o.noMain) setTimeout(() => { within(() => load(bundle.entry || '/app/' + bundle.main)); if (o.exitWhenIdle) idle(); }, 0);
    // like Node: when there's nothing left to wait for (no timers, nobody reading the keyboard), the program ends
    function idle() {
      if (p.dead) return;
      const reading = stdin.listenerCount('data') || stdin.listenerCount('readable') || stdin.listenerCount('keypress') || p.lineListeners.length;
      if (!timers.size && !reading && !p.busy) { setTimeout(() => { if (!p.dead && !timers.size && !p.busy) finish(process.exitCode || 0); else idle(); }, 30); return; }
      setTimeout(idle, 80);
    }
    return p;
  };
})();
