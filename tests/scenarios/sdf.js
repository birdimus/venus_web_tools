// Golden scenarios for sdf/lib. `api` is the flat set of lib exports (see tests/api/sdf.js).
import { shapeMask, shapeRGBA } from '../lib/harness.js';

const INF = 1e20;

function featureField(mask, inside) {
  const f = new Float64Array(mask.length);
  for (let i = 0; i < mask.length; i++) f[i] = (mask[i] === 1) === inside ? 0 : INF;
  return f;
}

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
  const w = 96, h = 80, mask = shapeMask(w, h);

  out['edt.distanceTransform'] = api.distanceTransform(featureField(mask, true), w, h);
  const arg = api.distanceTransformArgmin(featureField(mask, false), w, h);
  out['edt.argmin.d'] = arg.d; out['edt.argmin.ax'] = arg.ax; out['edt.argmin.ay'] = arg.ay;
  out['edt.computeSDF.+1'] = api.computeSDF(mask, w, h, 1);
  out['edt.computeSDF.-1'] = api.computeSDF(mask, w, h, -1);
  out['edt.downscaleMask.integer'] = api.downscaleMask(mask, w, h, w / 2, h / 2);
  out['edt.downscaleMask.fractional'] = api.downscaleMask(mask, w, h, 37, 31);
  const sdf = api.computeSDF(mask, w, h, 1);
  out['edt.downsampleCh1'] = api.downsampleCh1(sdf, w, h, 24, 20, 5.5);

  out['contours.buildFrontEnd.f1'] = api.buildFrontEnd(mask, w, h, 1);
  out['contours.buildFrontEnd.f8'] = api.buildFrontEnd(mask, w, h, 8);
  out['contours.buildFrontEnd.loose'] = api.buildFrontEnd(mask, w, h, 2, 2.5, 50);

  // 12x10 output makes the 4x working-resolution cap (48x40) bite on the 96x80 mask.
  for (const [name, ow, oh, opts] of [
    ['default', 24, 20, { sign: 1 }],
    ['negSign', 24, 20, { sign: -1 }],
    ['noClip', 24, 20, { sign: 1, clipWedges: false }],
    ['capped', 12, 10, { sign: 1 }],
    ['noCap', 12, 10, { sign: 1, capRes: false }],
  ]) {
    const r = api.buildTwoField(mask, w, h, w / ow, 3 * w / ow, ow, oh, opts);
    out[`twoField.${name}.o1`] = r.o1; out[`twoField.${name}.o2`] = r.o2;
    out[`twoField.${name}.numCorners`] = r.numCorners;
  }

  // The EdgeCache evaluator must stay bit-identical to the plain reference
  // evaluator (msdfEvalTexel), visiting texels in the same serpentine order.
  {
    const edges = api.msdfBuildShape(api.buildFrontEnd(mask, w, h, 4), 0);
    out['msdf.shape'] = edges.map(e => [e.color, e.ax, e.ay, e.bx, e.by]);
    const caches = edges.map(() => api.msdfNewEdgeCache());
    const A = [api.msdfNewChan(), api.msdfNewChan(), api.msdfNewChan()];
    const B = [api.msdfNewChan(), api.msdfNewChan(), api.msdfNewChan()];
    const last = { px: 0, py: 0, init: false };
    const ow = 24, oh = 20, plain = new Float64Array(ow * oh * 3), cached = new Float64Array(ow * oh * 3);
    for (let y = 0; y < oh; y++) {
      const xs = (y & 1) ? ow - 1 : 0, xe = (y & 1) ? -1 : ow, xd = (y & 1) ? -1 : 1;
      for (let x = xs; x !== xe; x += xd) {
        const px = (x + 0.5) * w / ow, py = (y + 0.5) * h / oh, i = (y * ow + x) * 3;
        const p = api.msdfEvalTexel(edges, px, py, A[0], A[1], A[2]);
        const c = api.msdfEvalTexelCached(edges, caches, px, py, B[0], B[1], B[2], last);
        plain[i] = p.r; plain[i + 1] = p.g; plain[i + 2] = p.b;
        cached[i] = c.r; cached[i + 1] = c.g; cached[i + 2] = c.b;
      }
    }
    out['msdf.evalTexel'] = plain;
    out['msdf.evalTexelCached'] = cached;
    let same = true;
    for (let i = 0; i < plain.length; i++) if (!Object.is(plain[i], cached[i])) { same = false; break; }
    out['msdf.cachedMatchesPlain'] = same;
  }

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
