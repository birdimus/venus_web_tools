// Golden scenarios for normals/lib and heightfield.wasm.
import { heightField, randomBytes, lcg, png16 } from '../lib/harness.js';

const BASE = {
  blackPoint: 0, whitePoint: 100, gamma: 1, sharpen: 0, smooth: 0, invert: false,
  power: 15.02, eqGains: [2, 2, 2, 2, 2], convention: 'gl', dithering: true, aoIntensity: 1,
};
const TUNED = {
  blackPoint: 12, whitePoint: 88, gamma: 1.45, sharpen: 0.6, smooth: 1.25, invert: true,
  power: 40, eqGains: [6.5, 2, 0, 12, 1.25], convention: 'dx', dithering: false, aoIntensity: 1.75,
};
const OUTPUTS = ['weighted', 'normalFloat', 'normalRGBA', 'heightRGBA', 'aoRGBA', 'halfNormals', 'bandEnergy'];

function floatField(w, h, seed) {
  // 0-255 float source with sub-integer detail, as a 16-bit PNG or AI depth gives.
  const next = lcg(seed), base = heightField(w, h, seed), out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, base[i] + (next() - 128) / 256));
  return out;
}

export async function run(api) {
  const out = {};
  const w = 160, h = 144, luma = heightField(w, h, 11), depthFloat = floatField(w, h, 12);

  // the module bytes: both builds are pinned, and they must produce the same output
  const wasm = api.wasmBytes(false), wasmSimd = api.wasmBytes(true);
  out['hf.wasm'] = wasm; out['hf.wasm.simd'] = wasmSimd;
  out['hf.probe'] = [typeof api.wasmSimdSupported(), api.wasmFileFor('x')];

  // EQ helpers
  out['eq.gainToPosition'] = [-1, 0, 0.5, 1, 2, 10, 100, 1000].map(api.gainToEQPosition);
  out['eq.positionToGain'] = [-0.2, 0, 0.0001, 0.1, 0.2380, 0.2381, 0.5, 0.99, 1, 1.5].map(api.eqPositionToGain);
  out['eq.formatGain'] = [0, 0.04, 0.05, 1.96, 2, 41.44, 100].map(api.formatGain);
  out['eq.powerGain'] = [0, 1, 14.9, 15.02, 15.1, 50, 99.99, 100].map(api.powerGain);
  out['eq.radii'] = [[0, 0], [16, 16], [56, 40], [160, 144], [1024, 768], [4096, 4096]].map(([a, b]) => api.adaptiveEQRadii(a, b));
  out['eq.bandModel'] = [[160, 144], [2048, 1024]].map(([a, b]) => api.bandModel(a, b));

  // the whole generate() pipeline; 144 rows spans several row strips of the Sobel stage
  const runs = [
    ['base.luma', { luma, depthFloat: null, controls: BASE }],
    ['base.float', { luma, depthFloat, controls: BASE }],
    ['tuned.luma', { luma, depthFloat: null, controls: TUNED }],
    ['tuned.float', { luma, depthFloat, controls: TUNED }],
    ['bands.gl.dither', { luma, depthFloat, controls: { ...BASE, eqGains: [41.4, 0, 2, 2, 0.3] } }],
    ['bands.dx.plain', { luma, depthFloat, controls: { ...BASE, eqGains: [41.4, 0, 2, 2, 0.3], convention: 'dx', dithering: false } }],
    ['equal.nonref', { luma, depthFloat, controls: { ...BASE, eqGains: [5, 5, 5, 5, 5], power: 62 } }],
  ];
  for (const [name, opts] of runs) {
    const session = await api.session({ ...opts, w, h });
    const r = await api.generate(session, { controls: opts.controls });
    for (const k of OUTPUTS) out[`generate.${name}.${k}`] = r[k];
    out[`generate.${name}.stages`] = r.stages;
    session.free();
  }
  // warm cache: same source and pre-EQ controls, new gains/power/convention -> blurs are reused
  {
    const session = await api.session({ luma, depthFloat, w, h });
    await api.generate(session, { controls: TUNED });
    const warm = await api.generate(session, { controls: { ...TUNED, eqGains: [1, 3, 9, 0.5, 2], power: 22, convention: 'gl' } });
    for (const k of OUTPUTS) out[`generate.warm.${k}`] = warm[k];
    out['generate.warm.stages'] = warm.stages;
    // ...and a changed pre-EQ control must not reuse them
    const cold = await api.generate(session, { controls: { ...TUNED, smooth: 0.5 } });
    out['generate.afterInvalidate.normalFloat'] = cold.normalFloat;
    out['generate.afterInvalidate.stages'] = cold.stages;
    // a run abandoned after the EQ stage yields nothing, and the next run starts cold
    out['generate.cancelled'] = await api.generate(session, { controls: BASE, cancelAfterStage: 8 });
    out['generate.afterCancel.stages'] = (await api.generate(session, { controls: BASE })).stages;
    // no preview requested: no halves
    out['generate.noPreview.halfNormals'] = (await api.generate(session, { controls: BASE, preview: null })).halfNormals;
    session.free();
  }
  // the simd build produces the same bytes
  {
    const session = await api.session({ luma, depthFloat, w, h, simd: true });
    const r = await api.generate(session, { controls: TUNED });
    const ref = await api.generate(await api.session({ luma, depthFloat, w, h }), { controls: TUNED });
    out['hf.simdBuildMatches'] = OUTPUTS.every(k => {
      const a = r[k], b = ref[k];
      if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
      return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
    });
    session.free();
  }

  // PNG writer (stored-block zlib path: no CompressionStream under jsc)
  out['png.crc32'] = [api.crc32(new Uint8Array([73, 69, 78, 68])), api.crc32(new Uint8Array(0)), api.crc32(randomBytes(1000, 4))];
  out['png.zlibStore.small'] = api.zlibStore(randomBytes(300, 5));
  out['png.zlibStore.multiBlock'] = api.zlibStore(randomBytes(140000, 6));
  const normals = (await api.generate(await api.session({ luma, depthFloat, w, h }), { controls: BASE })).normalFloat;
  const rgb16 = await api.encodeRGB16PNG(w, h, normals);
  out['png.encodeRGB16'] = rgb16;
  const wide = new Float32Array(depthFloat.length); for (let i = 0; i < wide.length; i++) wide[i] = depthFloat[i] * 3 - 120;
  out['height.toUint16'] = api.heightToUint16(wide);
  const u16 = api.heightToUint16(depthFloat);
  const gray16 = await api.encodeGray16PNG(w, h, u16, false);
  out['png.encodeGray16'] = gray16;
  out['png.encodeGray16.inverted'] = await api.encodeGray16PNG(w, h, u16, true);
  // 300 rows crosses the encoders' 256-row yield
  out['png.encodeGray16.tall'] = await api.encodeGray16PNG(8, 300, api.heightToUint16(floatField(8, 300, 8)), false);

  // PNG reader: round trips, then every filter type and colour type
  for (const [name, bytes] of [['gray', gray16], ['rgb', rgb16]]) {
    const d = await api.decodePNG16(bytes);
    out[`png.decode.${name}`] = d && [d.w, d.h]; out[`png.decode.${name}.luma`] = d && d.luma; out[`png.decode.${name}.luma8`] = d && d.luma8;
  }
  for (const [colorType, channels] of [[0, 1], [2, 3], [4, 2], [6, 4]]) {
    const pw = 9, ph = 10, stride = pw * channels * 2, rows = new Uint8Array(ph * (stride + 1)), body = randomBytes(ph * stride, 20 + colorType);
    for (let y = 0; y < ph; y++) { rows[y * (stride + 1)] = y % 5; rows.set(body.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1); }
    const d = await api.decodePNG16(png16(pw, ph, colorType, rows));
    out[`png.decode.filters.type${colorType}.luma`] = d && d.luma; out[`png.decode.filters.type${colorType}.luma8`] = d && d.luma8;
  }
  out['png.decode.rejects'] = [
    await api.decodePNG16(new Uint8Array(40)),                                  // not a PNG
    await api.decodePNG16(png16(2, 2, 3, new Uint8Array(2 * 5))),               // palette colour type
    await api.decodePNG16(png16(4, 4, 0, new Uint8Array(3))),                   // truncated data
  ].map(v => v === null);

  // AI depth tensor -> height (min/max normalize + bilinear upsample), incl. non-finite values
  const t = new Float32Array(37 * 29), nx = lcg(31); for (let i = 0; i < t.length; i++) t[i] = Math.sin(i * 0.37) * 4 + nx() / 64;
  t[5] = NaN; t[100] = Infinity;
  const ai = await api.tensorSession({ tensor: t, ow: 37, oh: 29, w: 150, h: 140 });
  out['ai.depthFloat'] = ai.depthFloat; out['ai.luma'] = ai.luma;
  out['ai.generate.normalRGBA'] = (await api.generate(ai.session, { controls: BASE })).normalRGBA;
  ai.session.free();
  const one = await api.tensorSession({ tensor: new Float32Array([3, 3, 3, 3]), ow: 2, oh: 2, w: 1, h: 1 });
  out['ai.flat1x1'] = [Array.from(one.depthFloat), Array.from(one.luma)];
  one.session.free();
  return out;
}
