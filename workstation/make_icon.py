#!/usr/bin/env python3
"""Dice Workstation's icon (Dice.icns), for its Dice.app: Cubby, the die with feet, on a paper-white tile.
Made on the Mac when Dice is installed, with nothing but Python's own modules.

    python3 make_icon.py Dice.icns        (or a .png name, for a single 512 x 512 picture,
                                           or a .ico name, for Windows' Start menu)
"""
import struct
import sys
import zlib

# Cubby, as DiceWeb draws it (js/catalog.js)
GRID = [
    '..........................',
    '.........KKKKKKKKKKKKK....',
    '........KTTTTTTTTPTTTSK...',
    '.......KTTTTTTTTTTTTSSK...',
    '......KttttttttttttSSSK...',
    '......KWWWWWWWWWWWWSSSK...',
    '......KWWWWWWWWWWWWSBSK...',
    '......KWWWWWWWWWWWWSSSK...',
    '......KWWEeWWWWEeWWSSSK...',
    '......KWWEEWWWWEEWWSSSK...',
    '......KWWWWWWWWWWWWSGSK...',
    '......KWRWWMWWWMWWRSSSK...',
    '......KWWWWWMMMWWWWSSK....',
    '......KWWWWWWWWWWWWSK.....',
    '......KKKKKKKKKKKKKKK.....',
    '.......KFFFK...KFFFK......',
    '......KffffK...KffffK.....',
]
INK = {'K': '#2a2833', 'T': '#ffffff', 't': '#e6e1d6', 'W': '#f7f4ec', 'S': '#cdc5b4', 'E': '#1a1e2a', 'e': '#ffffff', 'P': '#ff707a',
       'B': '#7cc4ff', 'G': '#8fd16a', 'R': '#ffb3b8', 'M': '#1a1e2a', 'F': '#ffb048', 'f': '#e48a34'}
PAPER, EDGE, SHADOW = (0xf1, 0xf0, 0xec), (0xdd, 0xda, 0xd2), (0x2a, 0x28, 0x33)


def rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


def picture(size):
    """RGBA rows for a size x size icon."""
    px = [[(0, 0, 0, 0)] * size for _ in range(size)]
    # the tile: Apple's grid (a rounded square, 824 of 1024, corners 185), paper white with a soft edge
    m, r = size * 100 / 1024, size * 185 / 1024
    lo, hi = m, size - m
    for y in range(size):
        for x in range(size):
            cx = min(max(x + 0.5, lo + r), hi - r)
            cy = min(max(y + 0.5, lo + r), hi - r)
            d = ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2) ** 0.5
            inside = r - d if (x + 0.5 < lo + r or x + 0.5 > hi - r) and (y + 0.5 < lo + r or y + 0.5 > hi - r) else min(x + 0.5 - lo, hi - x - 0.5, y + 0.5 - lo, hi - y - 0.5)
            a = max(0.0, min(1.0, inside + 0.5))
            if a <= 0:
                continue
            edge = max(0.0, min(1.0, (size * 6 / 1024 - inside) / (size * 6 / 1024)))
            c = tuple(round(PAPER[i] * (1 - edge) + EDGE[i] * edge) for i in range(3))
            px[y][x] = c + (round(a * 255),)
    # Cubby, as big as fits, in whole pixels where it can
    cols = [i for i in range(26) if any(row[i] != '.' for row in GRID)]
    x0, x1, h = cols[0], cols[-1] + 1, len(GRID)
    cell = max(1, int(size * 0.56 / max(x1 - x0, h)))
    ox = (size - (x1 - x0) * cell) // 2
    oy = (size - h * cell) // 2 + cell // 2
    # a soft shadow under the feet
    sy, sx, sr = oy + h * cell + cell // 3, size / 2, (x1 - x0) * cell * 0.42
    for y in range(max(0, int(sy - cell)), min(size, int(sy + cell))):
        for x in range(max(0, int(sx - sr)), min(size, int(sx + sr))):
            k = 1 - ((x - sx) / sr) ** 2 - ((y - sy) / (cell * 0.9)) ** 2
            if k > 0 and px[y][x][3]:
                a = 0.16 * k
                c = px[y][x]
                px[y][x] = tuple(round(c[i] * (1 - a) + SHADOW[i] * a) for i in range(3)) + (c[3],)
    for gy, row in enumerate(GRID):
        for gx in range(x0, x1):
            ch = row[gx]
            if ch == '.':
                continue
            col = rgb(INK[ch]) + (255,)
            for y in range(oy + gy * cell, oy + (gy + 1) * cell):
                for x in range(ox + (gx - x0) * cell, ox + (gx - x0 + 1) * cell):
                    if 0 <= x < size and 0 <= y < size:
                        px[y][x] = col
    return px


def png(px):
    h, w = len(px), len(px[0])
    raw = b''.join(b'\x00' + bytes(v for p in row for v in p) for row in px)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')


def icns(sizes=((b'ic07', 128), (b'ic08', 256), (b'ic09', 512))):
    body = b''
    for kind, n in sizes:
        data = png(picture(n))
        body += kind + struct.pack('>I', len(data) + 8) + data
    return b'icns' + struct.pack('>I', len(body) + 8) + body


def ico(sizes=(16, 32, 48, 256)):
    """Windows' icon file: a picture for each size, each a PNG (Windows Vista and newer read those)."""
    pics = [png(picture(n)) for n in sizes]
    head = struct.pack('<HHH', 0, 1, len(pics))
    at = 6 + 16 * len(pics)
    for n, data in zip(sizes, pics):
        head += struct.pack('<BBBBHHII', n % 256, n % 256, 0, 0, 1, 32, len(data), at)
        at += len(data)
    return head + b''.join(pics)


def main(argv):
    out = argv[1] if len(argv) > 1 else 'Dice.icns'
    with open(out, 'wb') as f:
        f.write(png(picture(512)) if out.endswith('.png') else ico() if out.endswith('.ico') else icns())
    print(out)


if __name__ == '__main__':
    main(sys.argv)
