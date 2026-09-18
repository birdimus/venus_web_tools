// dxgiSrgb exists only where DXGI defines an sRGB variant (BC1, BC3, BC7).
// blockBytes matches the codec's bcn_block_bytes().
export const FORMATS = {
  1: { name: 'BC1', channels: 'RGB', blockBytes: 8, dxgi: 71, dxgiSrgb: 72, note: 'Opaque RGB, 8 bytes per 4×4 block. Alpha is discarded.' },
  3: { name: 'BC3', channels: 'RGBA', blockBytes: 16, dxgi: 77, dxgiSrgb: 78, note: 'RGB plus interpolated alpha, 16 bytes per 4×4 block.' },
  4: { name: 'BC4', channels: 'R', blockBytes: 8, dxgi: 80, note: 'Single linear channel. Ideal for masks and height data.' },
  5: { name: 'BC5', channels: 'RG', blockBytes: 16, dxgi: 83, note: 'Two linear channels. Ideal for tangent-space normal X/Y.' },
  7: { name: 'BC7', channels: 'RGBA', blockBytes: 16, dxgi: 98, dxgiSrgb: 99, note: 'Highest-quality RGBA, 16 bytes per 4×4 block. Flat areas are stored losslessly.' },
};

// Levels the size estimate counts; unlike buildMipLevels it stops short of the 1x1 level.
export function levelDims(w, h, withMips) {
  const a = [];
  do {
    a.push([w, h]);
    if (!withMips) break;
    w = Math.max(1, Math.floor(w / 2));
    h = Math.max(1, Math.floor(h / 2));
  } while (w > 1 || h > 1);
  return a;
}

export function encodedLevelSize(fmt, w, h) {
  return Math.max(1, Math.ceil(w / 4)) * Math.max(1, Math.ceil(h / 4)) * FORMATS[fmt].blockBytes;
}
