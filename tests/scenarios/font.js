// Golden scenarios for font/lib and font.wasm: the tiny generated font
// (harness tinyTTF) through every mode, the charset and layout helpers, the
// 8-bit PNG writer. The per-glyph field is venus core/sdf's, pinned by the
// sdf goldens; here the whole atlas job is pinned.
import { tinyTTF, tinyTTC, randomBytes } from '../lib/harness.js';

const TINY_CPS = Uint32Array.from([0x20, 0x41, 0x42, 0x43, 0x44, 0x45]); // U+0045 has no glyph

// IDAT chunks (stored blocks under jsc), inflated, filter bytes stripped.
function pngRows(api, png, w, channels) {
  const parts = [];
  for (let p = 8; p + 8 <= png.length;) {
    const len = (png[p] << 24 | png[p + 1] << 16 | png[p + 2] << 8 | png[p + 3]) >>> 0;
    const type = String.fromCharCode(png[p + 4], png[p + 5], png[p + 6], png[p + 7]);
    if (type === 'IDAT') parts.push(png.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  let total = 0;
  for (const c of parts) total += c.length;
  const z = new Uint8Array(total);
  let o = 0;
  for (const c of parts) { z.set(c, o); o += c.length; }
  const raw = api.inflateStored(z), stride = 1 + w * channels, h = raw.length / stride;
  const out = new Uint8Array(w * channels * h);
  for (let y = 0; y < h; y++) out.set(raw.subarray(y * stride + 1, (y + 1) * stride), y * w * channels);
  return out;
}

export async function run(api) {
  const out = {};
  out['font.wasm'] = api.wasmBytes();
  const ttf = tinyTTF(), ttc = tinyTTC(2);
  out['fixture.ttf'] = ttf;
  out['fixture.ttc'] = ttc;

  // faces
  out['open.faceCount'] = await api.faceCount(ttf);
  const face = await api.open(ttf);
  if (!face) throw new Error('tiny.ttf did not open');
  out['open.metrics'] = face.metrics;
  out['open.metricsObject'] = api.metricsObject(face.metrics);
  out['open.names'] = face.names;
  out['open.ttc.faceCount'] = await api.faceCount(ttc);
  const face1 = await api.open(ttc, 1);
  out['open.ttc.face1.names'] = face1.names;
  face1.close();
  out['open.garbage'] = String(await api.open(randomBytes(500, 9)));
  out['open.truncated'] = String(await api.open(ttf.subarray(0, 100)));
  out['open.badIndex'] = String(await api.open(ttf, 3));
  out['open.empty'] = String(await api.open(new Uint8Array(0)));
  out['open.garbage.faceCount'] = await api.faceCount(randomBytes(64, 3));

  // coverage and charset
  out['coverage.basic'] = face.coverage(Uint32Array.from([0x20, 0x41, 0x42, 0x43, 0x44, 0x45, 0x4e00]));
  out['coverage.empty'] = face.coverage(new Uint32Array(0));
  out['charset.ascii.count'] = api.resolve(['ascii'], '', []).length;
  out['charset.latin.count'] = api.resolve(['latin'], '', []).length;
  out['charset.dedupe'] = api.resolve(['ascii', 'latin'], '', []).length;
  const control = String.fromCharCode(7);
  out['charset.extras'] = api.resolve([], `©®\u{1f600}${control} `, []);
  out['charset.ranges'] = api.resolve([], '', [[0x2190, 0x21ff]]).length;
  out['charset.parseRanges'] = api.parseRanges('U+2190-21FF, 0x4E00-4FFF, 20AC junk 10FFFF-110000 5-3');
  out['charset.presets'] = api.PRESETS.map(p => [p.id, api.presetCount(p.id)]);
  out['charset.unknownPreset'] = api.resolve(['klingon'], '', []).length;
  out['charset.presetCount.unknown'] = api.presetCount('nope');
  out['utf8.decode'] = api.utf8Decode(new Uint8Array([0x54, 0xc3, 0xa9, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]));

  // jobs: every mode on the tiny font
  const base = { ...api.defaultParams(), pxPerEm: 32, pxRange: 4, glyphPadding: 1, atlasMax: 256 };
  const results = {};
  for (const mode of [1, 3, 4]) {
    const { res, progress } = await api.run(face, { ...base, mode }, TINY_CPS);
    results[mode] = res;
    if (res.atlas.length !== res.w * res.h * res.channels) throw new Error(`mode ${mode}: atlas size`);
    if (res.glyphCount !== 5 || res.kerningCount !== 2) throw new Error(`mode ${mode}: ${res.glyphCount} glyphs, ${res.kerningCount} kerning pairs`);
    out[`job.${mode}.atlas`] = res.atlas;
    out[`job.${mode}.glyphs`] = res.glyphs;
    out[`job.${mode}.kerning`] = res.kerning;
    out[`job.${mode}.meta`] = { w: res.w, h: res.h, channels: res.channels, glyphCount: res.glyphCount, kerningCount: res.kerningCount, fallbacks: res.fallbacks, progress };
    out[`job.${mode}.venus`] = res.venus || String(res.venus);
  }
  const pot = (await api.run(face, { ...base, mode: 3, pot: true }, TINY_CPS)).res;
  out['job.pot.meta'] = [pot.w, pot.h];
  out['job.yTop.glyphs'] = (await api.run(face, { ...base, mode: 3, yOrigin: 1 }, TINY_CPS)).res.glyphs;
  out['job.trace4.atlas'] = (await api.run(face, { ...base, mode: 3, upscale: 4 }, TINY_CPS)).res.atlas;
  for (const mode of [1, 3, 4]) {
    const { res, progress } = await api.run(face, { ...base, mode, curves: true }, TINY_CPS);
    if (res.glyphCount !== 5 || res.w !== results[mode].w) throw new Error(`curves mode ${mode}: ${res.glyphCount} glyphs, ${res.w}x${res.h}`);
    out[`job.curves.${mode}.atlas`] = res.atlas;
    out[`job.curves.${mode}.glyphs`] = res.glyphs;
    out[`job.curves.${mode}.meta`] = { w: res.w, h: res.h, channels: res.channels, fallbacks: res.fallbacks, progress };
    if (mode === 1) out['job.curves.1.venus'] = res.venus;
  }
  const pad0 = (await api.run(face, { ...base, mode: 1, glyphPadding: 0 }, TINY_CPS)).res;
  out['job.padding0.meta'] = [pad0.w, pad0.h, pad0.glyphs];
  const big = (await api.run(face, { ...base, mode: 3, pxPerEm: 64, pxRange: 8 }, TINY_CPS)).res;
  out['job.64px.meta'] = [big.w, big.h];
  out['job.64px.glyphs'] = big.glyphs;
  const ascii = (await api.run(face, { ...base, mode: 3 }, api.resolve(['ascii'], '', []))).res;
  out['job.ascii.meta'] = [ascii.w, ascii.h, ascii.glyphCount, ascii.kerningCount];
  const spaces = (await api.run(face, { ...base, mode: 3 }, Uint32Array.from([0x20, 0x45]))).res;
  out['job.noBoxes.meta'] = [spaces.w, spaces.h, spaces.glyphCount, spaces.channels];
  out['job.badMode'] = await api.run(face, { ...base, mode: 2 }, TINY_CPS).then(() => 'accepted', e => e.message);
  out['job.doesNotFit'] = await api.run(face, { ...base, mode: 3, atlasMax: 64, pxPerEm: 120 }, TINY_CPS).then(() => 'accepted', e => e.message);
  const { res: none, progress: partial } = await api.run(face, { ...base, mode: 3 }, TINY_CPS, { cancelAt: 0.3, stepUnits: 8 });
  out['job.cancelled.progress'] = partial;
  out['job.cancelled'] = none === null ? 'no result' : 'RESULT LEAKED';

  // the weight of a variable face (harness TINY_WGHT: 100..900 from 400)
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]) ? 'identical' : 'DIFFER';
  const vttf = tinyTTF({ variable: true });
  out['fixture.variable.ttf'] = vttf;
  const vface = await api.open(vttf);
  out['open.variable.weight'] = vface.weight;
  out['open.variable.metrics'] = same(vface.metrics, face.metrics);
  out['open.static.weight'] = String(face.weight);
  const vp = { ...base, mode: 3 };
  const at = async (weight, f = vface) => (await api.run(f, { ...vp, weight }, TINY_CPS)).res;
  const v0 = await at(0);
  out['job.variable.default'] = [same(v0.atlas, results[3].atlas), same(v0.glyphs, results[3].glyphs)]; // the static font's outlines
  const v400 = await at(400), vNaN = await at(NaN);
  out['job.variable.atDefault'] = [same(v400.atlas, v0.atlas), same(v400.glyphs, v0.glyphs), same(vNaN.atlas, v0.atlas)];
  const byWeight = {};
  for (const w of [100, 700, 900]) {
    const r = byWeight[w] = await at(w);
    out[`job.variable.${w}.atlas`] = r.atlas;
    out[`job.variable.${w}.glyphs`] = r.glyphs;
    out[`job.variable.${w}.meta`] = [r.w, r.h, r.glyphCount, r.kerningCount, same(r.atlas, v0.atlas)];
  }
  // U+0041's advance: 700 units, +100 at 900 (its width / 5) and -50 at 100, linear between.
  out['job.variable.advanceA'] = [100, 0, 700, 900].map(w => +(w ? byWeight[w] : v0).glyphs[api.GLYPH_STRIDE + 2].toFixed(6));
  out['job.variable.metrics'] = same(byWeight[900].metrics, vface.metrics);
  const v2000 = await at(2000), v50 = await at(50);
  out['job.variable.clamp'] = [same(v2000.atlas, byWeight[900].atlas), same(v50.atlas, byWeight[100].atlas)];
  const s700 = await at(700, face);
  out['job.static.weightIgnored'] = [same(s700.atlas, results[3].atlas), same(s700.glyphs, results[3].glyphs)];
  out['job.weight.infinite'] = await api.run(vface, { ...vp, weight: Infinity }, TINY_CPS).then(() => 'accepted', e => e.message);
  out['job.weight.ttc'] = String((await api.open(ttc, 0)).weight);

  // layout
  const p3 = { ...base, mode: 3 };
  out['layout.json.msdf'] = api.layoutJSON(results[3], p3, face.metrics, face.names);
  out['layout.json.sdf'] = api.layoutJSON(results[1], { ...base, mode: 1 }, face.metrics, face.names);
  out['layout.json.yTop'] = api.layoutJSON({ ...results[3], glyphs: out['job.yTop.glyphs'] }, { ...p3, yOrigin: 1 }, face.metrics, { family: '', style: '' });
  out['layout.modeName'] = [api.modeName(1), api.modeName(3), api.modeName(4)];
  out['layout.baseName'] = [
    api.exportBaseName('Source Sans 3', 'Regular', 'x.ttf', 3, 48),
    api.exportBaseName('', '', 'My Font.OTF', 1, 32.4),
    api.exportBaseName('Tiny', 'Bold', '', 4, 64),
    api.exportBaseName('', '', '', 3, 48),
  ];
  out['layout.weightName'] = [100, 400, 650, 700, 899.6, 950, 1000].map(api.weightName);
  out['layout.instanceNames'] = [
    [vface.names, 0], [vface.names, 700], [vface.names, 400], [vface.names, 650],
    [{ family: 'X', style: 'Italic' }, 700], [{ family: 'X', style: 'Italic' }, 400], [{ family: 'X', style: 'BoldItalic' }, 300],
    [{ family: 'X', style: 'Oblique' }, 900], [{ family: '', style: '', full: '' }, 500], [null, 700],
  ].map(([n, w]) => api.instanceNames(n, w));
  const boldNames = api.instanceNames(vface.names, 700);
  out['layout.json.weight'] = api.layoutJSON(byWeight[700], { ...vp, weight: 700 }, byWeight[700].metrics, boldNames);
  out['layout.baseName.weight'] = api.exportBaseName(boldNames.family, boldNames.style, 'tiny-var.ttf', 3, 32);
  vface.close();

  // 8-bit PNG writer
  const gray = await api.encodePNG8(results[1].w, results[1].h, 1, results[1].atlas);
  const rgb = await api.encodePNG8(results[3].w, results[3].h, 3, results[3].atlas);
  const rgba = await api.encodePNG8(results[4].w, results[4].h, 4, results[4].atlas);
  out['png.encode8.gray'] = gray;
  out['png.encode8.rgb'] = rgb;
  out['png.encode8.rgba'] = rgba;
  out['png.encode8.roundtrip'] = [1, 3, 4].map(ch => {
    const r = results[ch], png = ch === 1 ? gray : ch === 3 ? rgb : rgba;
    const rows = pngRows(api, png, r.w, ch);
    if (rows.length !== r.atlas.length) return 'length';
    for (let i = 0; i < rows.length; i++) if (rows[i] !== r.atlas[i]) return `byte ${i}`;
    return 'equal';
  });
  out['png.encode8.rejects'] = await api.encodePNG8(2, 2, 2, new Uint8Array(8)).then(() => 'accepted', e => e.message);

  face.close();
  return out;
}
