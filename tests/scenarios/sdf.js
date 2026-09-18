// Golden scenarios for sdf/lib and sdf.wasm. The per-function checks of the
// former JS modules (edt, contours, two-field, msdf evaluators) are unit tests
// in venus_engine core/sdf now; here the whole job is pinned.
import { shapeRGBA } from '../lib/harness.js';

async function job(api, overrides) {
  const ww = 160, wh = 120;
  const msg = Object.assign({
    jobId: 'test', chan: 1, sign: 1, spread: 6, thr: 128, pad: 6, outSize: 40,
    ww, wh, rgba: shapeRGBA(ww, wh, true).buffer,
  }, overrides);
  const progress = [];
  const res = await api.runSdfJob(msg, {
    isCancelled: () => false,
    onProgress: (done, total) => progress.push(`${done}/${total}`),
  });
  return { res, progress: progress.join(' ') };
}

export async function run(api) {
  const out = {};

  // the module bytes (one build: +simd128 measured no gain on this code)
  out['sdf.wasm'] = api.wasmBytes();

  for (const chan of [1, 2, 3]) for (const sign of [1, -1]) {
    const { res, progress } = await job(api, { chan, sign });
    const k = `job.${chan}ch.${sign > 0 ? 'pos' : 'neg'}`;
    out[`${k}.o1`] = res.o1; out[`${k}.o2`] = res.o2; out[`${k}.o3`] = res.o3;
    out[`${k}.meta`] = { ow: res.ow, oh: res.oh, numEdges: res.numEdges, numCorners: res.numCorners, progress };
  }

  // Opaque input takes the luminance mask path; 96 rows of output crosses the
  // 64-row yield in the three-field loop.
  const lum = await job(api, { chan: 3, outSize: 128, spread: 4, pad: 4, rgba: shapeRGBA(160, 120, false).buffer });
  out['job.3ch.luma128.o1'] = lum.res.o1; out['job.3ch.luma128.o2'] = lum.res.o2; out['job.3ch.luma128.o3'] = lum.res.o3;
  out['job.3ch.luma128.meta'] = { ow: lum.res.ow, oh: lum.res.oh, numEdges: lum.res.numEdges };

  // Negative padding crops in; zero padding and the 16 px minimum size; and a
  // crop larger than the image is limited so one working pixel survives.
  for (const [name, overrides] of [
    ['crop.1ch', { chan: 1, pad: -5 }],
    ['crop.2ch', { chan: 2, pad: -5 }],
    ['crop.3ch', { chan: 3, pad: -5 }],
    ['pad0.3ch', { chan: 3, pad: 0 }],
    ['size16.1ch', { chan: 1, pad: 0, outSize: 16, spread: 4 }],
    ['size16.3ch', { chan: 3, pad: -2, outSize: 16, spread: 4 }],
    ['overcrop.1ch', { chan: 1, pad: -1000 }],
  ]) {
    const { res } = await job(api, overrides);
    out[`job.${name}.o1`] = res.o1; out[`job.${name}.o2`] = res.o2; out[`job.${name}.o3`] = res.o3;
    out[`job.${name}.meta`] = { ow: res.ow, oh: res.oh, numEdges: res.numEdges, numCorners: res.numCorners };
  }
  // A strip so thin that its proportional output height rounds to zero.
  const strip = await api.runSdfJob({ jobId: 'strip', chan: 1, sign: 1, spread: 4, thr: 128, pad: 0, outSize: 16, ww: 400, wh: 6, rgba: shapeRGBA(400, 6, true).buffer },
    { isCancelled: () => false, onProgress: () => {} });
  out['job.strip.o1'] = strip.o1; out['job.strip.meta'] = { ow: strip.ow, oh: strip.oh };

  // Cancelled after the first progress report: no result.
  let cancelled = false;
  const none = await api.runSdfJob({
    jobId: 'cancel', chan: 3, sign: 1, spread: 6, thr: 128, pad: 6, outSize: 40,
    ww: 160, wh: 120, rgba: shapeRGBA(160, 120, true).buffer,
  }, { isCancelled: () => cancelled, onProgress: () => { cancelled = true; } });
  out['job.cancelled'] = none === null || none === undefined ? 'no result' : 'RESULT LEAKED';

  // Test-render shading (the pure half of drawPreview).
  const three = (await job(api, { chan: 3 })).res;
  for (const [chan, sign] of [[1, 1], [2, 1], [2, -1], [3, 1]]) {
    const rgba = api.fieldsToRGBA(three.o1, chan >= 2 ? three.o2 : null, chan >= 3 ? three.o3 : null, three.ow * three.oh, 'replicate');
    out[`preview.fieldsToRGBA.${chan}ch`] = rgba;
    const shaded = new Uint8ClampedArray(rgba);
    api.shadeCoverage(shaded, three.ow, three.oh, { chan, sign });
    out[`preview.shadeCoverage.${chan}ch.${sign > 0 ? 'pos' : 'neg'}`] = shaded;
  }
  out['preview.fieldsToRGBA.download'] = api.fieldsToRGBA(three.o1, null, null, three.ow * three.oh, 255);
  return out;
}
