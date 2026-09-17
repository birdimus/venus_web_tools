// DDS container with the DX10 header extension.
import { FORMATS, levelDims, encodedLevelSize } from './formats.js';

const DDS_MAGIC = 0x20534444;            // 'DDS '
const DDS_HEADER_SIZE = 124;
const DDS_PIXELFORMAT_SIZE = 32;
export const DDS_HEADER_BYTES = 148;     // magic 4 + header 124 + DX10 extension 20
const DDSD_REQUIRED = 0x81007;           // CAPS | HEIGHT | WIDTH | PIXELFORMAT | LINEARSIZE
const DDSD_MIPMAPCOUNT = 0x20000;
const DDPF_FOURCC = 0x4;
const FOURCC_DX10 = 0x30315844;          // 'DX10'
const DDSCAPS_TEXTURE = 0x1000;
const DDSCAPS_MIPPED = 0x401008;         // TEXTURE | MIPMAP | COMPLEX
const D3D10_RESOURCE_DIMENSION_TEXTURE2D = 3;

// encoded: [{buffer}] per mip level, largest first.
export function buildDDS(encoded, fmt, w, h, mipCount, srgb) {
  const info = FORMATS[fmt], dxgi = (srgb && info.dxgiSrgb) ? info.dxgiSrgb : info.dxgi;
  const total = DDS_HEADER_BYTES + encoded.reduce((n, l) => n + l.buffer.byteLength, 0);
  const out = new Uint8Array(total), dv = new DataView(out.buffer);
  const u32 = (o, v) => dv.setUint32(o, v >>> 0, true);
  u32(0, DDS_MAGIC); u32(4, DDS_HEADER_SIZE); u32(8, DDSD_REQUIRED | (mipCount > 1 ? DDSD_MIPMAPCOUNT : 0));
  u32(12, h); u32(16, w); u32(20, encoded[0].buffer.byteLength); u32(24, 0); u32(28, mipCount);
  u32(76, DDS_PIXELFORMAT_SIZE); u32(80, DDPF_FOURCC); u32(84, FOURCC_DX10);
  u32(108, mipCount > 1 ? DDSCAPS_MIPPED : DDSCAPS_TEXTURE);
  u32(128, dxgi); u32(132, D3D10_RESOURCE_DIMENSION_TEXTURE2D); u32(136, 0); u32(140, 1); u32(144, 0);
  let off = DDS_HEADER_BYTES;
  for (const l of encoded) { const b = new Uint8Array(l.buffer); out.set(b, off); off += b.length; }
  return out;
}

export function estimateDDSSize(fmt, w, h, mips) {
  let n = 0;
  for (const [lw, lh] of levelDims(w, h, mips)) n += encodedLevelSize(fmt, lw, lh);
  return n + DDS_HEADER_BYTES;
}
