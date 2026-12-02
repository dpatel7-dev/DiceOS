#!/usr/bin/env node
// Lens's look, for DiceOS's browser windows: node tools/make-lens.js
//
//   lens-theme/   Chromium's colours for Lens: light through glass along the top of the window
//                 (peach, lilac, sky, mint and honey, with soft bright patches like light through
//                 a lens), and the tabs and bar in clear glass
//   lens/icons/   Lens's mark: a round glass lens with the spectrum around its rim
//
// No packages: it writes the PNGs itself.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (buf) => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
// px(x, y) → [r, g, b] or [r, g, b, a]
function png(file, W, H, px, alpha) {
  const n = alpha ? 4 : 3, raw = Buffer.alloc((W * n + 1) * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const v = px(x, y), d = y * (W * n + 1) + 1 + x * n;
    for (let k = 0; k < n; k++) raw[d + k] = Math.max(0, Math.min(255, Math.round(v[k])));
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
}
const mix = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);

// ---- the window's top: light through glass ------------------------------------------------------
const STOPS = [[0, [245, 214, 200]], [0.24, [236, 213, 241]], [0.5, [207, 221, 249]], [0.76, [203, 236, 225]], [1, [247, 231, 196]]];
const along = (t) => { for (let i = 1; i < STOPS.length; i++) if (t <= STOPS[i][0]) { const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i]; return mix(ca, cb, (t - a) / (b - a)); } return STOPS[STOPS.length - 1][1]; };
// soft bright patches, the way light through a lens gathers (x, y as parts of the image; r in pixels)
const GLOWS = [[0.12, 0.2, 150, 0.5], [0.41, 0.85, 220, 0.38], [0.63, 0.1, 170, 0.42], [0.88, 0.7, 200, 0.4]];
const FW = 1800, FH = 140;
function frame(x, y) {
  let c = along(x / (FW - 1));
  c = mix(c, [255, 255, 255], (y / (FH - 1)) * 0.3); // lighter towards the tabs
  for (const [gx, gy, r, k] of GLOWS) {
    const d = Math.hypot(x - gx * FW, (y - gy * FH) * 2.2) / r;
    if (d < 1) c = mix(c, [255, 252, 246], k * (1 - d) * (1 - d));
  }
  return c;
}
const THEME = path.join(ROOT, 'lens-theme');
png(path.join(THEME, 'frame.png'), FW, FH, frame);
const manifest = {
  manifest_version: 3, name: 'Lens colours', version: '1.0.0', description: 'Lens\'s colours, for DiceOS\'s browser windows.',
  theme: {
    images: { theme_frame: 'frame.png', theme_frame_inactive: 'frame.png' },
    colors: {
      frame: [234, 222, 242], frame_inactive: [240, 236, 246], toolbar: [251, 250, 253], tab_text: [26, 30, 44], tab_background_text: [68, 74, 98],
      tab_background_text_inactive: [106, 110, 128], bookmark_text: [40, 44, 58], toolbar_button_icon: [62, 70, 104], toolbar_text: [26, 30, 44],
      omnibox_background: [255, 255, 255], omnibox_text: [22, 26, 40], ntp_background: [236, 238, 248], ntp_text: [26, 30, 44], ntp_link: [84, 92, 196],
    },
    tints: { buttons: [0.64, 0.4, 0.42] },
  },
};
fs.writeFileSync(path.join(THEME, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// ---- Lens's mark ---------------------------------------------------------------------------------
// the spectrum around the rim, starting at the top and going round
const HUES = [[255, 112, 96], [255, 184, 64], [120, 214, 120], [72, 180, 240], [140, 120, 250], [236, 104, 200], [255, 112, 96]];
const hueAt = (t) => { const f = ((t % 1) + 1) % 1 * (HUES.length - 1), i = Math.floor(f); return mix(HUES[i], HUES[i + 1], f - i); };
function mark(S) {
  const SS = 4, out = [];
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let acc = [0, 0, 0, 0];
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const u = (x + (sx + 0.5) / SS) / S * 2 - 1, v = (y + (sy + 0.5) / SS) / S * 2 - 1, r = Math.hypot(u, v);
      let p = [0, 0, 0, 0];
      if (r <= 0.96) {
        const rim = 0.96 - Math.max(0.16, 0.26 - 0.1 * Math.min(1, S / 64)); // a thicker rim on the small ones
        if (r > rim) {
          const a = Math.atan2(u, -v) / (2 * Math.PI);
          p = [...mix(hueAt(a), [255, 255, 255], 0.08), 255];
        } else {
          // the glass: clear, a little blue, brighter towards the top left, with a highlight
          const k = (r / rim);
          let c = mix([246, 249, 255], [206, 220, 246], k * k);
          const hl = Math.hypot(u + 0.3, v + 0.34);
          if (hl < 0.3) c = mix(c, [255, 255, 255], (1 - hl / 0.3) * 0.9);
          p = [...c, 255];
        }
      }
      acc = acc.map((s, i) => s + (i < 3 ? p[i] * p[3] / 255 : p[3]));
    }
    const a = acc[3] / (SS * SS);
    out.push(a ? [acc[0] / acc[3] * 255, acc[1] / acc[3] * 255, acc[2] / acc[3] * 255, a] : [0, 0, 0, 0]);
  }
  return (x, y) => out[y * S + x];
}
for (const S of [16, 32, 48, 128]) png(path.join(ROOT, 'lens', 'icons', S + '.png'), S, S, mark(S), true);
console.log('Lens\'s colours are in lens-theme/, and its mark in lens/icons/');
