#!/usr/bin/env python3
"""Validate the header of a DDS file written by the BCn exporter.

    python3 tests/check_dds.py texture-bc7.dds [...]

Checks the magic, header sizes, flags, the DX10 extension and that the file
length equals the header plus every mip level's block data.
"""
import struct, sys

DXGI = {71: ('BC1', 8), 72: ('BC1 sRGB', 8), 77: ('BC3', 16), 78: ('BC3 sRGB', 16),
        80: ('BC4', 8), 83: ('BC5', 16), 98: ('BC7', 16), 99: ('BC7 sRGB', 16)}

def check(path):
    b = open(path, 'rb').read()
    u32 = lambda o: struct.unpack_from('<I', b, o)[0]
    errors = []
    def expect(name, got, want):
        if got != want: errors.append(f'{name}: got {got:#x}, want {want:#x}')
    expect('magic', u32(0), 0x20534444)
    expect('header size', u32(4), 124)
    h, w, linear, mips = u32(12), u32(16), u32(20), u32(28)
    expect('flags', u32(8), 0x81007 | (0x20000 if mips > 1 else 0))
    expect('pixel format size', u32(76), 32)
    expect('pixel format flags', u32(80), 0x4)
    expect('fourcc', u32(84), 0x30315844)
    expect('caps', u32(108), 0x401008 if mips > 1 else 0x1000)
    expect('resource dimension', u32(132), 3)
    expect('array size', u32(140), 1)
    dxgi = u32(128)
    if dxgi not in DXGI:
        errors.append(f'unknown dxgi format {dxgi}')
        name, bb = '?', 0
    else:
        name, bb = DXGI[dxgi]
        size = lambda lw, lh: max(1, -(-lw // 4)) * max(1, -(-lh // 4)) * bb
        expect('linear size', linear, size(w, h))
        total, lw, lh = 148, w, h
        for _ in range(mips):
            total += size(lw, lh)
            lw, lh = max(1, lw // 2), max(1, lh // 2)
        expect('file length', len(b), total)
    print(f'{path}: {w}x{h} {name} mips={mips} {len(b)} bytes ->', 'OK' if not errors else 'FAIL')
    for e in errors: print('   ', e)
    return not errors

if __name__ == '__main__':
    sys.exit(0 if all([check(p) for p in sys.argv[1:]]) else 1)
