// ---------- pipeline ----------
// RGBA + settings in, mapped [0,1] output channels out. DOM-free, so the same
// function runs in the worker (sdf-worker.js) and under jsc (tests/).
import { downscaleMask, computeSDF, downsampleCh1 } from './edt.js';
import { buildTwoField } from './two-field.js';
import { buildThreeField } from './msdf.js';

// Mask from alpha, or from luminance when the image is fully opaque.
export function maskFromRGBA(rgba, ww, wh, thr) {
  let hasAlpha = false;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 250) { hasAlpha = true; break; }
  const mask = new Uint8Array(ww * wh);
  for (let p = 0; p < ww * wh; p++) {
    const v = hasAlpha ? rgba[p*4+3] : (0.2126*rgba[p*4] + 0.7152*rgba[p*4+1] + 0.0722*rgba[p*4+2]);
    mask[p] = v >= thr ? 1 : 0;
  }
  return mask;
}

// msg: { chan, sign, spread, thr, pad, outSize, ww, wh, rgba: ArrayBuffer }.
// Reports progress at the four phase boundaries and returns null once
// isCancelled() turns true (NOTES.md §5.7).
export async function runSdfJob(msg, { isCancelled, onProgress }) {
  const { chan, sign, spread, thr, pad, outSize, ww, wh } = msg;
  const rgba = new Uint8Array(msg.rgba);

  const mask = maskFromRGBA(rgba, ww, wh, thr);
  if (isCancelled()) return null;
  onProgress(1, 4);

  // pad (padding is in output px; convert to working px). Negative padding
  // crops in; it is limited so that at least one working pixel survives.
  const outW = outSize, outH = Math.max(1, Math.round(outW * wh / ww));
  const maxCrop = Math.floor((Math.min(ww, wh) - 1) / 2);
  const padWorking = Math.max(-maxCrop, Math.round(pad * (ww / outW)));
  const pw = ww + padWorking * 2, ph = wh + padWorking * 2;
  const pmask = new Uint8Array(pw * ph);
  for (let y = 0; y < ph; y++) {
    const sy = y - padWorking;
    if (sy < 0 || sy >= wh) continue;
    for (let x = 0; x < pw; x++) {
      const sx = x - padWorking;
      if (sx >= 0 && sx < ww) pmask[y * pw + x] = mask[sy * ww + sx];
    }
  }
  if (isCancelled()) return null;
  onProgress(2, 4);

  // SDF at capped working resolution (§5.6)
  const spreadWorking = spread * (ww / outW);
  const cw = Math.min(pw, 4 * outW), ch = Math.min(ph, 4 * outH);
  const wScale = pw / cw;
  const smallMask = (cw === pw && ch === ph) ? pmask : downscaleMask(pmask, pw, ph, cw, ch);
  const ch1 = computeSDF(smallMask, cw, ch, sign);
  if (isCancelled()) return null;
  onProgress(3, 4);

  // output channels
  const ow = outSize, oh = Math.max(1, Math.round(outSize * ph / pw));
  const o1 = new Float32Array(ow * oh);
  let o2 = null, o3 = null, numEdges = 0, numCorners = 0, stats = null;
  if (chan >= 2) o2 = new Float32Array(ow * oh);
  if (chan >= 2) o3 = new Float32Array(ow * oh);

  if (chan === 1) {
    o1.set(downsampleCh1(ch1, cw, ch, ow, oh, spreadWorking / wScale));
  } else if (chan === 3) {
    const f = ww / outW;
    const res = await buildThreeField(pmask, pw, ph, f, spreadWorking, ow, oh,
      { seed: 0, ch1, cw, ch, wScale, sign, pxRange: 2 * spread, isCancelled });
    if (!res || isCancelled()) return null;
    o1.set(res.o1); o2.set(res.o2); o3.set(res.o3);
    numEdges = res.numEdges; stats = res.stats;
  } else if (chan === 2) {
    const f = ww / outW;
    const r = buildTwoField(pmask, pw, ph, f, spreadWorking, ow, oh, { sign });
    if (isCancelled()) return null;
    o1.set(r.o1); o2.set(r.o2);
    o3.set(downsampleCh1(ch1, cw, ch, ow, oh, spreadWorking / wScale));
    numCorners = r.numCorners;
  }

  if (isCancelled()) return null;
  onProgress(4, 4);
  return { o1, o2, o3, ow, oh, numEdges, numCorners, stats };
}
