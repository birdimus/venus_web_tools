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

  // the real codec
  const wasm = api.wasmBytes();
  out['codec.wasm'] = wasm;
  const codec = await api.createBCn(wasm);
  out['codec.blockBytes'] = [1, 3, 4, 5, 7].map(f => codec.blockBytes(f));
  // the size estimate's block table must agree with the codec itself
  out['codec.blockBytesMatchEstimate'] = [1, 3, 4, 5, 7].every(f => codec.blockBytes(f) === api.encodedLevelSize(f, 4, 4));
  const noise = randomBytes(16 * 16 * 4, 12345);
  const smooth = new Uint8Array(api.packChannels(sources(16, 16), PASSTHROUGH, 16, 16));
  for (const fmt of [1, 3, 4, 5, 7]) for (const quality of [api.QUALITY_FAST, api.QUALITY_HIGH]) {
    for (const [name, img] of [['noise', noise], ['smooth', smooth]]) {
      const enc = codec.encodeBCn(fmt, 16, 16, img, quality);
      out[`codec.bc${fmt}.q${quality}.${name}.enc`] = enc;
      out[`codec.bc${fmt}.q${quality}.${name}.dec`] = codec.decodeBCn(fmt, 16, 16, enc);
    }
  }

  // The SIMD build is the same code with vectorised loops: same bytes out.
  const wasmSimd = api.wasmBytes(true);
  out['codec.wasm.simd'] = wasmSimd;
  out['codec.simdProbe'] = api.wasmSimdSupported();
  const simdCodec = await api.createBCn(wasmSimd);
  out['codec.simdBuildMatches'] = [1, 3, 4, 5, 7].every(fmt => [api.QUALITY_FAST, api.QUALITY_HIGH].every(q => [noise, smooth].every(img => {
    const a = codec.encodeBCn(fmt, 16, 16, img, q), b = simdCodec.encodeBCn(fmt, 16, 16, img, q);
    const da = codec.decodeBCn(fmt, 16, 16, a), db = simdCodec.decodeBCn(fmt, 16, 16, a);
    return a.every((v, i) => v === b[i]) && da.every((v, i) => v === db[i]);
  })));

  // Sizes that are not whole blocks: the codec clamps at the edges itself.
  const oddImg = new Uint8Array(odd);
  for (const fmt of [1, 3, 4, 5, 7]) {
    const enc = codec.encodeBCn(fmt, 7, 5, oddImg, api.QUALITY_HIGH);
    out[`codec.odd7x5.bc${fmt}`] = [enc.length === api.encodedLevelSize(fmt, 7, 5), codec.decodeBCn(fmt, 7, 5, enc)];
  }
  out['codec.1x1'] = [1, 3, 4, 5, 7].map(fmt => Array.from(codec.decodeBCn(fmt, 1, 1, codec.encodeBCn(fmt, 1, 1, new Uint8Array([200, 100, 50, 255]), api.QUALITY_HIGH))));

  // Strips are an implementation detail of progress reporting: same bytes as one call.
  const tall = new Uint8Array(api.packChannels(sources(20, 150), PASSTHROUGH, 20, 150));
  out['codec.stripsMatchSingleCall'] = [1, 3, 4, 5, 7].every(fmt => {
    const seen = [];
    const a = codec.encodeBCn(fmt, 20, 150, tall, api.QUALITY_FAST, done => seen.push(done));
    const b = codec.encodeBCn(fmt, 20, 150, tall, api.QUALITY_FAST, null, 152);
    return seen.join() === '80,160,190' && a.length === b.length && a.every((v, i) => v === b[i]);
  });

  // BC1 from this page is read by engines that sample its alpha: even on content
  // that invites the 3-colour transparent index, every texel must decode opaque.
  const dark = new Uint8Array(32 * 32 * 4), nextDark = lcg(4242);
  for (let i = 0; i < 32 * 32; i++) {
    const black = nextDark() < 96;
    for (let c = 0; c < 3; c++) dark[i * 4 + c] = black ? nextDark() >> 5 : nextDark();
    dark[i * 4 + 3] = 255;
  }
  out['codec.bc1.alwaysOpaque'] = [api.QUALITY_FAST, api.QUALITY_HIGH].every(q => {
    const dec = codec.decodeBCn(1, 32, 32, codec.encodeBCn(1, 32, 32, dark, q));
    for (let i = 3; i < dec.length; i += 4) if (dec[i] !== 255) return false;
    return true;
  });

  // Single-colour BC7 blocks are lossless in all four channels, at both tiers.
  const solid = new Uint8Array(32 * 32 * 4); // 64 blocks, one colour each
  for (let b = 0; b < 64; b++) for (let t = 0; t < 16; t++) {
    const x = (b % 8) * 4 + (t % 4), y = (b >> 3) * 4 + (t >> 2), o = (y * 32 + x) * 4;
    solid[o] = b * 4 + 1; solid[o + 1] = 255 - b * 3; solid[o + 2] = b * 37 & 255; solid[o + 3] = b & 1 ? 255 : b * 4;
  }
  out['codec.bc7.solidLossless'] = [api.QUALITY_FAST, api.QUALITY_HIGH].every(q => {
    const dec = codec.decodeBCn(7, 32, 32, codec.encodeBCn(7, 32, 32, solid, q));
    return dec.every((v, i) => v === solid[i]);
  });

  // full export chain: pack -> mips -> encodeLevels -> DDS
  for (const fmt of [1, 3, 4, 5, 7]) for (const srgb of [false, true]) for (const mips of [false, true]) {
    const levels = api.buildMipLevels(packed, w, h, { mips, srgb });
    const progress = [];
    const res = await api.encodeLevels(codec, {
      fmt, quality: api.QUALITY_HIGH, decodeBase: !mips,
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
