// Golden scenarios for dxt/lib. `api` is the flat set of lib exports plus the
// helpers defined in tests/api/dxt.js (wasmBytes, psnrLabel, presetTable).
import { randomBytes, heightField, lcg } from '../lib/harness.js';

// Two RGBA "textures": one smooth (compresses like real data), one noisy.
function sources(w, h) {
  const a = new Uint8ClampedArray(w * h * 4), b = new Uint8ClampedArray(randomBytes(w * h * 4, 777));
  const r = heightField(w, h, 1), g = heightField(w, h, 2), bl = heightField(w, h, 3);
  for (let i = 0; i < w * h; i++) { a[i * 4] = r[i]; a[i * 4 + 1] = g[i]; a[i * 4 + 2] = bl[i]; a[i * 4 + 3] = 255 - r[i]; }
  return [a, b, null, null];
}

const MAPPINGS = [
  { source: 'A', channel: 'LUMA', invert: false, black: 12, white: 240, gamma: 1.7 },
  { source: 'B', channel: 'G', invert: true, black: 0, white: 255, gamma: 1 },
  { source: 'C', channel: 'R', invert: false, black: 0, white: 255, gamma: 1 },   // empty slot -> 0
  { source: 'CONST', channel: 'ONE', invert: false, black: 0, white: 255, gamma: 1 },
];
const PASSTHROUGH = ['R', 'G', 'B', 'A'].map(ch => ({ source: 'A', channel: ch, invert: false, black: 0, white: 255, gamma: 1 }));
const ODD = [
  { source: 'A', channel: 'A', invert: true, black: 40, white: 41, gamma: 0.2 },
  { source: 'CONST', channel: 'ZERO', invert: true, black: 0, white: 255, gamma: 3 },
  { source: 'B', channel: 'LUMA', invert: false, black: 100, white: 180, gamma: 0.001 }, // gamma floor
  { source: 'A', channel: 'B', invert: false, black: 0, white: 255, gamma: 2.2 },
];

export async function run(api) {
  const out = {};
  const w = 20, h = 12, src = sources(w, h);

  // helpers
  out['util.formatBytes'] = [0, 1, 1023, 1024, 1536, 10240, 1048576, 5e9, 3e13, NaN].map(api.formatBytes);
  out['util.sanitizeName'] = ['My Texture (final).PNG', '', undefined, '___', 'a.b.c.png', 'ünï-cødé.webp'].map(api.sanitizeName);
  out['util.clamp'] = [api.clamp(-1, 0, 1), api.clamp(2, 0, 1), api.clamp(0.5, 0, 1)];
  out['pack.guessSpace'] = ['rock_albedo.png', 'BaseColor.jpg', 'base-color.png', 'normal.png', 'roughness.png', 'Diffuse_01.tga', 'colour.png', 'color.png'].map(api.guessSpace);
  out['pack.presets'] = api.presetTable();
  out['formats.table'] = api.formatTable();
  out['formats.levelDims'] = [[1024, 1024, true], [20, 12, true], [7, 5, true], [1, 1, true], [300, 2, true], [64, 64, false]].map(a => api.levelDims(...a));
  out['formats.encodedLevelSize'] = [1, 3, 4, 5, 7].map(f => [[1, 1], [4, 4], [5, 9], [20, 12], [1024, 512]].map(([a, b]) => api.encodedLevelSize(f, a, b)));

  // pack
  const packed = api.packChannels(src, MAPPINGS, w, h);
  out['pack.mixed'] = packed;
  out['pack.passthrough'] = api.packChannels(src, PASSTHROUGH, w, h);
  out['pack.odd'] = api.packChannels(src, ODD, w, h);

  // mips
  for (const srgb of [false, true]) {
    const levels = api.buildMipLevels(packed, w, h, { mips: true, srgb });
    out[`mips.20x12.${srgb ? 'srgb' : 'linear'}.dims`] = levels.map(l => [l.w, l.h]);
    levels.forEach((l, i) => { out[`mips.20x12.${srgb ? 'srgb' : 'linear'}.${i}`] = l.data; });
  }
  const odd = api.packChannels(sources(7, 5), PASSTHROUGH, 7, 5);
  api.buildMipLevels(odd, 7, 5, { mips: true, srgb: true }).forEach((l, i) => { out[`mips.7x5.srgb.${i}`] = l.data; });
  const single = api.buildMipLevels(packed, w, h, { mips: false, srgb: true });
  out['mips.off'] = [single.length, single[0].data !== packed, single[0].data.length];

  // pad / crop
  const p1 = api.padToBlock(new Uint8Array(odd), 7, 5);
  out['codec.padToBlock.7x5'] = [p1.pw, p1.ph]; out['codec.padToBlock.7x5.rgba'] = p1.rgba;
  const p2 = api.padToBlock(new Uint8Array(randomBytes(8 * 4 * 4, 5)), 8, 4);
  out['codec.padToBlock.8x4.untouched'] = [p2.pw, p2.ph, p2.rgba.length];
  const p3 = api.padToBlock(new Uint8Array(randomBytes(1 * 1 * 4, 6)), 1, 1);
  out['codec.padToBlock.1x1.rgba'] = p3.rgba;
  out['codec.cropRGBA'] = api.cropRGBA(p1.rgba, p1.pw, 7, 5);
  out['codec.cropRGBA.same'] = api.cropRGBA(p2.rgba, 8, 8, 4);

  // the real codec
  const wasm = api.wasmBytes();
  out['codec.wasm'] = wasm;
  const codec = await api.createBCn(wasm);
  out['codec.blockBytes'] = [1, 3, 4, 5, 7].map(f => codec.blockBytes(f));
  // the size estimate's block table must agree with the codec itself
  out['codec.blockBytesMatchEstimate'] = [1, 3, 4, 5, 7].every(f => codec.blockBytes(f) === api.encodedLevelSize(f, 4, 4));
  const noise = randomBytes(16 * 16 * 4, 12345);
  const smooth = new Uint8Array(api.packChannels(sources(16, 16), PASSTHROUGH, 16, 16));
  for (const [fmt, quality] of [[1, 1], [3, 1], [4, 1], [5, 1], [7, 0], [7, 1], [7, 2]]) {
    for (const [name, img] of [['noise', noise], ['smooth', smooth]]) {
      const enc = codec.encodeBCn(fmt, 16, 16, img, quality);
      out[`codec.bc${fmt}.q${quality}.${name}.enc`] = enc;
      out[`codec.bc${fmt}.q${quality}.${name}.dec`] = codec.decodeBCn(fmt, 16, 16, enc);
    }
  }

  // full export chain: pack -> mips -> encodeLevels -> DDS
  for (const fmt of [1, 3, 4, 5, 7]) for (const srgb of [false, true]) for (const mips of [false, true]) {
    const levels = api.buildMipLevels(packed, w, h, { mips, srgb });
    const progress = [];
    const res = await api.encodeLevels(codec, {
      fmt, quality: 1, decodeBase: !mips,
      levels: levels.map(l => ({ w: l.w, h: l.h, buffer: l.data.buffer })),
    }, (done, total) => progress.push(`${done}/${total}`));
    const dds = api.buildDDS(res.encoded, fmt, w, h, res.encoded.length, srgb);
    const k = `chain.bc${fmt}.${srgb ? 'srgb' : 'linear'}.${mips ? 'mips' : 'base'}`;
    out[`${k}.dds`] = dds;
    out[`${k}.progress`] = progress.join(' ');
    if (!mips) {
      const decoded = new Uint8Array(res.decoded);
      out[`${k}.decoded`] = decoded;
      out[`${k}.psnr`] = api.psnrLabel(packed, decoded, w, h, fmt);
      if (fmt === 7 && !srgb) {
        for (const view of ['packed', 'r', 'g', 'b', 'a', 'decoded', 'diff']) out[`views.${view}`] = api.renderView(view, packed, decoded, w, h);
      }
    }
  }
  out['psnr.identical'] = api.psnrLabel(packed, packed, w, h, 7);
  const next = lcg(9), nudged = new Uint8Array(packed); for (let i = 0; i < nudged.length; i += 7) nudged[i] ^= next() & 3;
  for (const fmt of [1, 4, 5, 7]) out[`psnr.nudged.bc${fmt}`] = api.psnrLabel(packed, nudged, w, h, fmt);
  return out;
}
