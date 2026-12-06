"""Writes the two app icons into src/appmeta as pixel art: a green disc with three dark arcs (a Spotify-style mark).

Front: 8x8 colour PNG with transparent background.
Back: 11x11 PNG in a single grey (#888888) on transparent, as the bar asks for.
Run: python -I tools/make_icons.py
"""
import struct
import zlib
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "src" / "appmeta"

FRONT = [
    "..GGGG..",
    ".GGGGGG.",
    "GKKKKKKG",
    "GGGGGGGG",
    "GGKKKKGG",
    "GGGGGGGG",
    ".GGKKGG.",
    "..GGGG..",
]
FRONT_COLORS = {".": (0, 0, 0, 0), "G": (0x1D, 0xB9, 0x54, 255), "K": (0, 0, 0, 255)}

BACK = [
    "...#####...",
    ".#########.",
    "###########",
    "##.......##",
    "###########",
    "###.....###",
    "###########",
    "####...####",
    "###########",
    ".#########.",
    "...#####...",
]
BACK_COLORS = {".": (0, 0, 0, 0), "#": (0x88, 0x88, 0x88, 255)}


def png(rows, colors):
    h, w = len(rows), len(rows[0])
    assert all(len(r) == w for r in rows)
    raw = b"".join(b"\x00" + b"".join(bytes(colors[c]) for c in r) for r in rows)

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b""))


(OUT / "icon_front_8x8.png").write_bytes(png(FRONT, FRONT_COLORS))
(OUT / "icon_back_11x11.png").write_bytes(png(BACK, BACK_COLORS))
print("wrote", OUT / "icon_front_8x8.png", OUT / "icon_back_11x11.png")
