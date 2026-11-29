// hum's background part, for hum inside Dice.
//
// On a Mac, hum's page talks to a little server on the computer (hum/src/server.js). Inside Dice there's no
// server, so this service worker answers the same addresses the same way: your library, playlists and
// settings, the songs themselves (kept in the browser, or read from DiceOS's own files), their cover
// pictures, and dropped files. hum's page (index.html, hum.js, hum.css, garden.js) is hum's own, unchanged.
'use strict';

const DEFAULTS = { volume: 0.8, shuffle: false, repeat: 'off', eq: { bass: 0, mid: 0, treble: 0 }, port: 8721, key: '^~m', mini: false };
const AUDIO = /\.(mp3|m4a|aac|wav|aiff?|flac|ogg|oga|opus|alac|mp4)$/i;
const TYPES = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', aiff: 'audio/aiff', aif: 'audio/aiff', mp4: 'audio/mp4', alac: 'audio/mp4' };
const MAX_UPLOAD = 300 * 1024 * 1024;

self.HUM_VERSION = new URL(location.href).searchParams.get('v') || '';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// ── storage: one small database ──
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((ok, no) => {
    const r = indexedDB.open('dice-hum', 1);
    r.onupgradeneeded = () => { const d = r.result; ['kv', 'files', 'art'].forEach((s) => { if (!d.objectStoreNames.contains(s)) d.createObjectStore(s); }); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => no(r.error);
  });
  return dbp;
}
async function get(store, key) { const d = await db(); return new Promise((ok, no) => { const r = d.transaction(store).objectStore(store).get(key); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); }
async function put(store, key, val) { const d = await db(); return new Promise((ok, no) => { const t = d.transaction(store, 'readwrite'); t.objectStore(store).put(val, key); t.oncomplete = () => ok(); t.onerror = () => no(t.error); }); }
async function del(store, key) { const d = await db(); return new Promise((ok) => { const t = d.transaction(store, 'readwrite'); t.objectStore(store).delete(key); t.oncomplete = () => ok(); t.onerror = () => ok(); }); }

const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
let cache = null;
async function load() {
  if (cache) return cache;
  const d = (await get('kv', 'library')) || {};
  cache = { tracks: Array.isArray(d.tracks) ? d.tracks : [], playlists: Array.isArray(d.playlists) ? d.playlists : [], settings: Object.assign({}, DEFAULTS, d.settings || {}, { eq: Object.assign({}, DEFAULTS.eq, (d.settings || {}).eq || {}) }) };
  return cache;
}
async function save(lib) { cache = lib; await put('kv', 'library', lib); return lib; }

// ── what's written inside a music file (hum/src/tags.js, reading a Blob instead of a file) ──
class B {
  constructor(u8) { this.u = u8; this.length = u8.length; this.v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength); }
  at(i) { return this.u[i]; }
  subarray(a, z) { return new B(this.u.subarray(a, z)); }
  toString(enc, a = 0, z = this.length) { const s = this.u.subarray(a, z); if (enc === 'latin1') { let o = ''; for (let i = 0; i < s.length; i++) o += String.fromCharCode(s[i]); return o; } return new TextDecoder(enc === 'utf16le' ? 'utf-16le' : 'utf-8').decode(s); }
  readUInt32BE(i) { return this.v.getUint32(i); }
  readUInt32LE(i) { return this.v.getUint32(i, true); }
  readUInt16BE(i) { return this.v.getUint16(i); }
  readUIntBE(i, n) { let x = 0; for (let k = 0; k < n; k++) x = x * 256 + this.u[i + k]; return x; }
  readBigUInt64BE(i) { return this.v.getBigUint64(i); }
  indexOf(byte, from) { return this.u.indexOf(byte, from); }
}
const reader = (blob) => async (pos, len) => new B(new Uint8Array(await blob.slice(pos, pos + len).arrayBuffer()));
const syncsafe = (b, i) => ((b.at(i) & 0x7f) << 21) | ((b.at(i + 1) & 0x7f) << 14) | ((b.at(i + 2) & 0x7f) << 7) | (b.at(i + 3) & 0x7f);
function id3Text(buf) {
  if (!buf.length) return '';
  const enc = buf.at(0);
  let body = buf.subarray(1), s;
  if (enc === 1 || enc === 2) {
    let le = true;
    if (body.at(0) === 0xff && body.at(1) === 0xfe) body = body.subarray(2);
    else if (body.at(0) === 0xfe && body.at(1) === 0xff) { body = body.subarray(2); le = false; } else if (enc === 2) le = false;
    if (!le) { const sw = new Uint8Array(body.u); for (let i = 0; i + 1 < sw.length; i += 2) { const t = sw[i]; sw[i] = sw[i + 1]; sw[i + 1] = t; } body = new B(sw); }
    s = body.toString('utf16le', 0, body.length - (body.length % 2));
  } else if (enc === 3) s = body.toString('utf8');
  else s = body.toString('latin1');
  return s.replace(/\u0000[\s\S]*$/, '').trim();
}
function id3Picture(buf, v) {
  const enc = buf.at(0);
  let i = 1, mime;
  if (v === 2) { mime = buf.toString('latin1', 1, 4).toLowerCase() === 'png' ? 'image/png' : 'image/jpeg'; i = 4; } else {
    const z = buf.indexOf(0, 1);
    mime = buf.toString('latin1', 1, z) || 'image/jpeg';
    i = z + 1;
  }
  i += 1;
  if (enc === 1 || enc === 2) { while (i + 1 < buf.length && !(buf.at(i) === 0 && buf.at(i + 1) === 0)) i += 2; i += 2; } else { while (i < buf.length && buf.at(i) !== 0) i++; i += 1; }
  if (!/image\//.test(mime)) mime = /png/i.test(mime) ? 'image/png' : 'image/jpeg';
  return { mime, data: buf.subarray(i).u };
}
async function id3(readAt, size) {
  const head = await readAt(0, 10);
  if (head.length < 10 || head.toString('latin1', 0, 3) !== 'ID3') return null;
  const v = head.at(3);
  const len = Math.min(syncsafe(head, 6), 16 * 1024 * 1024, size - 10);
  const tag = await readAt(10, len);
  const out = {};
  let i = 0;
  if (head.at(5) & 0x40 && v >= 3) i = v === 4 ? syncsafe(tag, 0) : tag.readUInt32BE(0) + 4;
  const W = v === 2 ? { TT2: 'title', TP1: 'artist', TAL: 'album', TRK: 'track', TYE: 'year', PIC: 'pic' } : { TIT2: 'title', TPE1: 'artist', TALB: 'album', TRCK: 'track', TYER: 'year', TDRC: 'year', APIC: 'pic', TPE2: 'albumArtist' };
  while (i + (v === 2 ? 6 : 10) <= tag.length) {
    const id = tag.toString('latin1', i, i + (v === 2 ? 3 : 4));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    const fsize = v === 2 ? tag.readUIntBE(i + 3, 3) : v === 4 ? syncsafe(tag, i + 4) : tag.readUInt32BE(i + 4);
    const start = i + (v === 2 ? 6 : 10);
    if (fsize <= 0 || start + fsize > tag.length) break;
    const key = W[id], body = tag.subarray(start, start + fsize);
    if (key === 'pic') { if (!out.pic) out.pic = id3Picture(body, v); } else if (key && !out[key]) out[key] = id3Text(body);
    i = start + fsize;
  }
  return out;
}
async function id3v1(readAt, size) {
  if (size < 128) return null;
  const b = await readAt(size - 128, 128);
  if (b.toString('latin1', 0, 3) !== 'TAG') return null;
  const t = (a, z) => b.toString('latin1', a, z).replace(/\u0000[\s\S]*$/, '').trim();
  return { title: t(3, 33), artist: t(33, 63), album: t(63, 93), year: t(93, 97) };
}
async function atoms(readAt, start, end, want) {
  const found = {};
  let pos = start, n = 0;
  while (pos + 8 <= end && n++ < 4000) {
    const h = await readAt(pos, 16);
    if (h.length < 8) break;
    let size = h.readUInt32BE(0), hdr = 8;
    const type = h.toString('latin1', 4, 8);
    if (size === 1) { size = Number(h.readBigUInt64BE(8)); hdr = 16; } else if (size === 0) size = end - pos;
    if (size < hdr) break;
    if (want(type)) found[type] = found[type] || { start: pos + hdr, end: pos + size };
    pos += size;
  }
  return found;
}
async function mp4(readAt, size) {
  if ((await readAt(4, 4)).toString('latin1') !== 'ftyp') return null;
  const top = await atoms(readAt, 0, size, (t) => t === 'moov');
  if (!top.moov) return null;
  const moov = await atoms(readAt, top.moov.start, top.moov.end, (t) => t === 'udta');
  if (!moov.udta) return {};
  const udta = await atoms(readAt, moov.udta.start, moov.udta.end, (t) => t === 'meta');
  if (!udta.meta) return {};
  const meta = await atoms(readAt, udta.meta.start + 4, udta.meta.end, (t) => t === 'ilst');
  if (!meta.ilst) return {};
  const ilst = await readAt(meta.ilst.start, Math.min(meta.ilst.end - meta.ilst.start, 16 * 1024 * 1024));
  const out = {}, KEYS = { '©nam': 'title', '©ART': 'artist', '©alb': 'album', aART: 'albumArtist', '©day': 'year', trkn: 'track', covr: 'pic' };
  let i = 0;
  while (i + 8 <= ilst.length) {
    const sz = ilst.readUInt32BE(i);
    if (sz < 8 || i + sz > ilst.length) break;
    const key = KEYS[ilst.toString('latin1', i + 4, i + 8)], d = i + 8;
    if (key && d + 16 <= i + sz && ilst.toString('latin1', d + 4, d + 8) === 'data') {
      const dsz = ilst.readUInt32BE(d), kind = ilst.readUInt32BE(d + 8) & 0xffffff, val = ilst.subarray(d + 16, d + dsz);
      if (key === 'pic') out.pic = { mime: kind === 14 ? 'image/png' : 'image/jpeg', data: val.u };
      else if (key === 'track') { if (val.length >= 4) out.track = String(val.readUInt16BE(2)); } else out[key] = val.toString('utf8').trim();
    }
    i += sz;
  }
  return out;
}
async function flac(readAt) {
  if ((await readAt(0, 4)).toString('latin1') !== 'fLaC') return null;
  const out = {};
  let pos = 4;
  for (let n = 0; n < 64; n++) {
    const h = await readAt(pos, 4);
    if (h.length < 4) break;
    const last = h.at(0) & 0x80, type = h.at(0) & 0x7f, len = h.readUIntBE(1, 3);
    if (type === 4) {
      const b = await readAt(pos + 4, Math.min(len, 1024 * 1024));
      let i = 0;
      i += 4 + b.readUInt32LE(i);
      const count = b.readUInt32LE(i); i += 4;
      for (let k = 0; k < count && i + 4 <= b.length; k++) {
        const l = b.readUInt32LE(i); i += 4;
        const kv = b.toString('utf8', i, i + l); i += l;
        const eq = kv.indexOf('=');
        if (eq < 0) continue;
        const key = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', TRACKNUMBER: 'track', DATE: 'year', ALBUMARTIST: 'albumArtist' }[kv.slice(0, eq).toUpperCase()];
        if (key && !out[key]) out[key] = kv.slice(eq + 1).trim();
      }
    } else if (type === 6 && !out.pic) {
      const b = await readAt(pos + 4, Math.min(len, 16 * 1024 * 1024));
      let i = 4;
      const ml = b.readUInt32BE(i); i += 4;
      const mime = b.toString('latin1', i, i + ml); i += ml;
      const dl = b.readUInt32BE(i); i += 4 + dl + 16;
      const pl = b.readUInt32BE(i); i += 4;
      out.pic = { mime: mime || 'image/jpeg', data: b.subarray(i, i + pl).u };
    }
    pos += 4 + len;
    if (last) break;
  }
  return out;
}
function fromName(file) {
  let base = String(file).split(/[\\/]/).pop().replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  base = base.replace(/^\d{1,3}[\s.\-)]+/, '').trim();
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(base);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { title: base };
}
async function tags(name, blob) {
  const out = {}, readAt = reader(blob), size = blob.size, ext = (/\.([^.]+)$/.exec(name) || [])[1] || '';
  let t = null;
  try {
    if (/^flac$/i.test(ext)) t = await flac(readAt);
    else if (/^(m4a|mp4|aac|alac)$/i.test(ext)) t = await mp4(readAt, size);
    if (!t) t = (await id3(readAt, size)) || (await mp4(readAt, size)) || (await flac(readAt));
    if (!t || (!t.title && !t.artist)) t = Object.assign({}, (await id3v1(readAt, size)) || {}, t || {});
  } catch (e) { t = t || {}; }
  Object.assign(out, t || {});
  const n = fromName(name);
  if (!out.title) { out.title = n.title; if (!out.artist && n.artist) out.artist = n.artist; }
  for (const k of ['title', 'artist', 'album', 'albumArtist', 'year', 'track']) if (out[k] != null) out[k] = String(out[k]).slice(0, 300);
  if (out.track) out.track = Number(String(out.track).split('/')[0]) || undefined;
  if (out.pic && (!out.pic.data || out.pic.data.length < 64 || out.pic.data.length > 12 * 1024 * 1024)) delete out.pic;
  return out;
}
async function keepArt(pic) {
  if (!pic || !pic.data) return '';
  const h = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', pic.data)), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  const name = h + '.' + (/png/.test(pic.mime) ? 'png' : 'jpg');
  if (!(await get('art', name))) await put('art', name, new Blob([pic.data], { type: pic.mime }));
  return name;
}
// a song: { blob } is kept here; { url, headers } is read from DiceOS's own files each time it plays
async function addSong(lib, name, from, src) {
  if (from && lib.tracks.some((t) => t.kind === 'file' && t.from === from)) return null;
  const t0 = src.blob || (src.url ? await fetch(src.url, { headers: Object.assign({ Range: 'bytes=0-2097151' }, src.headers || {}) }).then((r) => r.blob()).catch(() => new Blob([])) : new Blob([]));
  const info = await tags(name, t0);
  const t = { id: rid(), kind: 'file', path: from || name, from: from || '', title: info.title, artist: info.artist || '', album: info.album || '', track: info.track || null, year: info.year || '', art: await keepArt(info.pic), size: src.size || (src.blob ? src.blob.size : 0), added: Date.now(), plays: 0, last: 0, liked: false, dur: 0, type: TYPES[((/\.([^.]+)$/.exec(name) || [])[1] || '').toLowerCase()] || (src.blob && src.blob.type) || 'application/octet-stream' };
  if (src.url) { t.url = src.url; t.headers = src.headers || {}; } else await put('files', t.id, src.blob);
  lib.tracks.push(t);
  return t;
}

// ── hum/src/library.js ──
function youtubeId(url) {
  const s = String(url || '').trim();
  const m = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(s);
  return m ? m[1] : /^[A-Za-z0-9_-]{11}$/.test(s) ? s : null;
}
function cleanTitle(title, author = '') {
  title = String(title || '').trim();
  let artist = String(author || '').replace(/\s*-\s*Topic$/, '').replace(/VEVO$/i, '').trim();
  const m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(title);
  let song = title;
  if (m) { artist = artist && !m[1].toLowerCase().includes(artist.toLowerCase().slice(0, 4)) ? artist : m[1]; song = m[2]; }
  song = song.replace(/\s*[([](official|lyrics?|audio|video|music video|hd|4k|visuali[sz]er)[^)\]]*[)\]]/gi, '').trim() || title;
  return { title: song || 'YouTube video', artist };
}
async function addYoutube(lib, url) {
  const yt = youtubeId(url);
  if (!yt) throw new Error("That doesn't look like a YouTube link. Copy it from the address bar, or from Share › Copy link.");
  const had = lib.tracks.find((t) => t.kind === 'youtube' && t.yt === yt);
  if (had) return { track: had, already: true };
  let info = null, r = null;
  try { r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + yt), { signal: AbortSignal.timeout(8000) }); } catch (e) { /* can't reach YouTube from here */ }
  if (r && r.status === 401) throw new Error("That video can't be played outside YouTube (its owner turned that off).");
  if (r && r.ok) { try { const j = await r.json(); if (j && j.title) info = cleanTitle(j.title, j.author_name); } catch (e) { /* not JSON */ } }
  const t = { id: rid(), kind: 'youtube', yt, title: info ? info.title : 'YouTube song', artist: info ? info.artist : '', album: '', added: Date.now(), plays: 0, last: 0, liked: false, dur: 0, named: !!info };
  lib.tracks.push(t);
  return { track: t, already: false };
}
const needsName = (t) => t.kind === 'youtube' && (t.named === false || t.title === 'YouTube video');
const track = (lib, tid) => lib.tracks.find((t) => t.id === tid) || null;
const playlist = (lib, pid) => lib.playlists.find((p) => p.id === pid || p.name.toLowerCase() === String(pid).toLowerCase()) || null;
function newPlaylist(lib, name, ids = []) {
  name = String(name || '').trim().slice(0, 60) || 'New playlist';
  let n = name, k = 2;
  while (lib.playlists.some((p) => p.name.toLowerCase() === n.toLowerCase())) n = name + ' ' + k++;
  const p = { id: rid(), name: n, tracks: ids.filter((x) => track(lib, x)), made: Date.now() };
  lib.playlists.push(p);
  return p;
}
function view(lib) {
  return {
    tracks: lib.tracks.map((t) => ({ id: t.id, kind: t.kind, title: t.title, artist: t.artist, album: t.album, track: t.track, art: t.art || '', yt: t.yt || '', added: t.added, plays: t.plays || 0, last: t.last || 0, liked: !!t.liked, dur: t.dur || 0, unnamed: needsName(t), missing: !!t.missing })),
    playlists: lib.playlists,
    settings: lib.settings,
  };
}
const fail = (msg, status) => Object.assign(new Error(msg), { status: status || 400 });

async function api(what, b) {
  const lib = await load();
  const saved = async () => view(await save(lib));
  const need = (tid) => { const t = track(lib, tid); if (!t) throw fail("That song isn't in hum any more.", 404); return t; };
  const needList = (pid) => { const p = playlist(lib, pid); if (!p) throw fail("That playlist isn't there any more.", 404); return p; };
  switch (what) {
    case 'library': return Object.assign(view(lib), { now: null, version: self.HUM_VERSION || '' });
    case 'add': case 'choose': throw fail('Drop music files here instead.');
    case 'add-songs': { // from Dice: songs it found in your folders ({ name, from, blob } or { name, from, url, headers, size })
      let added = 0, skipped = 0;
      for (const s of b.songs || []) { if (!AUDIO.test(s.name || '') || /\.m4p$/i.test(s.name)) { skipped++; continue; } try { (await addSong(lib, s.name, s.from, s)) ? added++ : skipped++; } catch (e) { skipped++; } }
      return { added, skipped, library: await saved() };
    }
    case 'yt-name': {
      const t = lib.tracks.find((x) => x.id === b.id && x.kind === 'youtube');
      if (!t || !String(b.title || '').trim() || !needsName(t)) return { ok: true };
      Object.assign(t, cleanTitle(String(b.title).slice(0, 300), String(b.author || '').slice(0, 200)), { named: true });
      return { library: await saved() };
    }
    case 'youtube': { const r = await addYoutube(lib, b.url); return { track: r.track.id, already: r.already, library: await saved() }; }
    case 'played': { const t = track(lib, b.id); if (t) { t.plays = (t.plays || 0) + 1; t.last = Date.now(); } await saved(); return { ok: true }; }
    case 'dur': { const t = track(lib, b.id); if (t && b.sec > 0 && Math.abs((t.dur || 0) - b.sec) > 1) { t.dur = Math.round(b.sec); await save(lib); } return { ok: true }; }
    case 'like': need(b.id).liked = b.on !== false; return { library: await saved() };
    case 'edit': {
      const t = need(b.id);
      for (const k of ['title', 'artist', 'album']) if (typeof b[k] === 'string') t[k] = b[k].trim().slice(0, 300) || (k === 'title' ? t.title : '');
      return { library: await saved() };
    }
    case 'remove': {
      const gone = new Set(b.ids || [b.id]);
      for (const t of lib.tracks) if (gone.has(t.id) && t.kind === 'file' && !t.url) await del('files', t.id);
      lib.tracks = lib.tracks.filter((t) => !gone.has(t.id));
      for (const p of lib.playlists) p.tracks = p.tracks.filter((x) => !gone.has(x));
      return { library: await saved() };
    }
    case 'pl-new': { const p = newPlaylist(lib, b.name, b.ids || []); return { playlist: p.id, library: await saved() }; }
    case 'pl-add': { const p = needList(b.id); const ids = (b.ids || []).filter((x) => track(lib, x) && !p.tracks.includes(x)); p.tracks.push(...ids); return { added: ids.length, library: await saved() }; }
    case 'pl-take': { const p = needList(b.id); p.tracks.splice(Number(b.index), 1); return { library: await saved() }; }
    case 'pl-move': { const p = needList(b.id); const [x] = p.tracks.splice(Number(b.from), 1); if (x) p.tracks.splice(Math.max(0, Math.min(p.tracks.length, Number(b.to))), 0, x); return { library: await saved() }; }
    case 'pl-rename': { const p = needList(b.id); p.name = String(b.name || '').trim().slice(0, 60) || p.name; return { library: await saved() }; }
    case 'pl-delete': lib.playlists = lib.playlists.filter((p) => p.id !== b.id); return { library: await saved() };
    case 'settings': {
      const s = lib.settings;
      if (Number.isFinite(b.volume)) s.volume = Math.max(0, Math.min(1, b.volume));
      if (typeof b.shuffle === 'boolean') s.shuffle = b.shuffle;
      if (['off', 'all', 'one'].includes(b.repeat)) s.repeat = b.repeat;
      if (b.eq && typeof b.eq === 'object') for (const k of ['bass', 'mid', 'treble']) if (Number.isFinite(b.eq[k])) s.eq[k] = Math.max(-12, Math.min(12, b.eq[k]));
      if (typeof b.mini === 'boolean') s.mini = b.mini;
      await save(lib);
      return { settings: s };
    }
    case 'size': if (lib.settings.mini !== !!b.mini) { lib.settings.mini = !!b.mini; await save(lib); } return { ok: true };
    case 'report': case 'panel': case 'window': case 'remote': return { ok: true };
    case 'now': return { now: null, track: null, players: 0 };
    default: throw fail('hum doesn\'t know "' + what + '".', 404);
  }
}

// ── the addresses ──
const json = (status, o) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
async function sendBlob(req, blob, type) {
  const size = blob.size, head = { 'content-type': type || blob.type || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'content-range': 'bytes */' + size } });
    return new Response(blob.slice(start, end + 1), { status: 206, headers: Object.assign(head, { 'content-range': 'bytes ' + start + '-' + end + '/' + size, 'content-length': String(end - start + 1) }) });
  }
  return new Response(blob, { status: 200, headers: Object.assign(head, { 'content-length': String(size) }) });
}
async function handle(req, rest, url) {
  if (rest.startsWith('/api/')) {
    if (req.method !== 'POST') return json(403, { error: 'not allowed' });
    let body = {};
    try { const t = await req.text(); body = t ? JSON.parse(t) : {}; } catch (e) { return json(400, { error: 'not JSON' }); }
    try { return json(200, await api(rest.slice(5), body)); } catch (e) { return json(e.status || 500, { error: e.message || 'Something went wrong.' }); }
  }
  let m = /^\/file\/([a-f0-9]{12})$/.exec(rest);
  if (m) {
    const lib = await load(), t = track(lib, m[1]);
    if (!t || t.kind !== 'file') return json(404, { error: 'gone' });
    if (t.url) {
      const h = Object.assign({}, t.headers || {});
      const range = req.headers.get('range');
      if (range) h.Range = range;
      try { return await fetch(t.url, { headers: h }); } catch (e) { return json(404, { error: 'gone' }); }
    }
    const blob = await get('files', t.id);
    if (!blob) return json(404, { error: 'gone' });
    return sendBlob(req, blob, t.type);
  }
  m = /^\/art\/([a-f0-9]{16}\.(?:png|jpg))$/.exec(rest);
  if (m) { const blob = await get('art', m[1]); return blob ? sendBlob(req, blob, m[1].endsWith('.png') ? 'image/png' : 'image/jpeg') : json(404, { error: 'gone' }); }
  if (rest === '/upload' && req.method === 'POST') {
    const name = url.searchParams.get('name') || 'song.mp3';
    const blob = await req.blob();
    if (!blob.size) return json(400, { error: name + ' came through empty.' });
    if (blob.size > MAX_UPLOAD) return json(413, { error: name + ' is too big.' });
    const lib = await load();
    const t = await addSong(lib, name, url.searchParams.get('from') || '', { blob });
    return json(200, { added: t ? 1 : 0, library: view(await save(lib)) });
  }
  return json(404, { error: 'not here' });
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  const base = new URL('svc', self.registration.scope).pathname;
  if (url.origin !== location.origin || !url.pathname.startsWith(base + '/')) return;
  e.respondWith(handle(e.request, url.pathname.slice(base.length), url));
});
