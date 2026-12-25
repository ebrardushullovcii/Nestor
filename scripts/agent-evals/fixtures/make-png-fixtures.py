"""Writes the PNG fixtures for the image-tool evals with the standard library
only, so the files come from an encoder that is independent of the tool under
test. Rows cycle through all five PNG filter types. Run from this directory:
    python3 -I make-png-fixtures.py
"""
import struct
import zlib

W, H = 64, 48
WHITE, BLACK, GREY = (255, 255, 255), (0, 0, 0), (0x77, 0x77, 0x77)
BLUE, RED = (0x1A, 0x73, 0xE8), (0xD9, 0x30, 0x25)


def pixel(x, y, band):
    if 8 <= x < 24 and 8 <= y < 24:
        return BLACK
    if 32 <= x < 56 and 8 <= y < 24:
        return GREY
    if 8 <= x < 56 and 32 <= y < 44:
        return band
    return WHITE


def paeth(a, b, c):
    p = a + b - c
    pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
    return a if pa <= pb and pa <= pc else (b if pb <= pc else c)


def encode(band, channels):
    rows = []
    for y in range(H):
        row = bytearray()
        for x in range(W):
            row += bytes(pixel(x, y, band))
            if channels == 4:
                row.append(255)
        rows.append(bytes(row))
    raw = bytearray()
    previous = bytes(W * channels)
    for y, row in enumerate(rows):
        kind = y % 5
        raw.append(kind)
        for i, value in enumerate(row):
            a = row[i - channels] if i >= channels else 0
            b = previous[i]
            c = previous[i - channels] if i >= channels else 0
            predicted = (0, a, b, (a + b) // 2, paeth(a, b, c))[kind]
            raw.append((value - predicted) & 0xFF)
        previous = row

    def chunk(tag, data):
        body = tag + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    header = struct.pack(">IIBBBBB", W, H, 8, 6 if channels == 4 else 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


open("screen-before.png", "wb").write(encode(BLUE, 4))
open("screen-after.png", "wb").write(encode(RED, 3))
