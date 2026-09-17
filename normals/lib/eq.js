// Five-band detail EQ: the height field is split into differences of
// successive Gaussian blurs (the fifth band is the residual) and recombined
// with per-band gains.
import { gaussianLowpass, asFloat } from './filters.js';

export const EQ_LOG_MAX = Math.log(101);
export const EQ_BAND_NAMES = ['finest', 'fine', 'medium', 'coarse', 'low'];
export const EQ_REFERENCE_GAIN = 2; // the dashed line; reset target

// Gains are log-mapped onto the 0..1 vertical axis of the EQ.
export function gainToEQPosition(gain) {
  return Math.log1p(Math.min(100, Math.max(0, gain))) / EQ_LOG_MAX;
}
export function eqPositionToGain(position) {
  const p = Math.max(0, Math.min(1, position));
  const gain = Math.expm1(EQ_LOG_MAX * p);
  if (Math.abs(gain - 2) < .025) return 2;
  return gain < .001 ? 0 : gain;
}
export function formatGain(gain) {
  const value = Math.abs(gain) < .05 ? 0 : gain;
  return `×${value.toFixed(1)}`;
}
// Overall-height slider (0-100, log-mapped) to a gain, snapping to 1 nearby.
export function powerGain(sliderValue) {
  const gain = Math.expm1(EQ_LOG_MAX * (sliderValue / 100));
  return Math.abs(gain - 1) < .01 ? 1 : gain;
}

export function adaptiveEQRadii(w, h) {
  if (!w || !h) return [4, 8, 16, 32];
  // Four integer radii spanning 4 px to one eighth of the short image edge (wider bands).
  // A four-cutoff layout needs at least 4,5,6,7; tiny images use that minimum.
  const last = Math.max(7, Math.round(Math.min(w, h) / 8));
  const radii = [4];
  for (let i = 1; i < 3; i++) {
    const ideal = Math.round(Math.exp(Math.log(4) + (Math.log(last) - Math.log(4)) * i / 3));
    const minimum = radii[i - 1] + 1;
    const maximum = last - (3 - i);
    radii.push(Math.max(minimum, Math.min(maximum, ideal)));
  }
  radii.push(last);
  return radii;
}

export function frequencyBandModel(w, h) {
  const radii = adaptiveEQRadii(w, h);
  const ratio0 = Math.max(1.0001, radii[1] / radii[0]);
  const ratio3 = Math.max(1.0001, radii[3] / radii[2]);
  const centers = [
    radii[0] / Math.sqrt(ratio0),
    Math.sqrt(radii[0] * radii[1]),
    Math.sqrt(radii[1] * radii[2]),
    Math.sqrt(radii[2] * radii[3]),
    radii[3] * Math.sqrt(ratio3)
  ];
  const labels = [`<${radii[0]}`, `${radii[0]}–${radii[1]}`, `${radii[1]}–${radii[2]}`, `${radii[2]}–${radii[3]}`, `>${radii[3]}`];
  return { radii, centers, labels };
}

// The blurs are the expensive part and depend only on the source and the
// pre-EQ controls, so they are memoized: EQ and power drags reuse them, any
// other slider recomputes them.
export function createFrequencyCache() { return { key: null, base: null, blurs: null }; }

// sourceId: identity of the loaded source (compared with ===). p: pre-EQ params.
export function frequencyCacheKey(sourceId, w, h, radii, p) {
  return {
    sourceId, w, h, radii: radii.join(','),
    black: p.black, white: p.white, gamma: p.gamma, sharpen: p.sharpen, smooth: p.smooth, invert: p.invert
  };
}
function cacheMatches(cache, key) {
  const cached = cache.key;
  return !!cached && cached.sourceId === key.sourceId && cached.w === key.w && cached.h === key.h &&
    cached.radii === key.radii && cached.black === key.black && cached.white === key.white &&
    cached.gamma === key.gamma && cached.sharpen === key.sharpen && cached.smooth === key.smooth &&
    cached.invert === key.invert;
}
// The cached pre-EQ height for `key`, or null.
export function cachedFrequencyBase(cache, key) { return cacheMatches(cache, key) ? cache.base : null; }

// src: pre-EQ height. Returns { weighted, bandEnergy, bandImgs } or null once
// cancelled. bandImgs (the five band images, for per-band Sobel) is null when
// all gains are equal, because the bands then sum back to the source.
export async function buildFrequencyHeight(src, w, h, { gains, power, radii, key }, cache, isCancelled) {
  const weighted = new Float32Array(src.length);
  let base, blurs;

  if (cacheMatches(cache, key)) {
    base = cache.base;
    blurs = cache.blurs;
  } else {
    base = asFloat(src);
    blurs = new Array(radii.length);
    for (let i = 0; i < radii.length; i++) {
      blurs[i] = gaussianLowpass(base, w, h, radii[i]);
      if (isCancelled()) return null;
      if (i < radii.length - 1) await new Promise(r => setTimeout(r, 0));
    }
    if (isCancelled()) return null;
    cache.key = key; cache.base = base; cache.blurs = blurs;
  }

  const energy = [0, 0, 0, 0, 0];
  const equalGain = gains.every(gain => gain === gains[0]);
  const overallPower = power;
  for (let i = 0; i < src.length; i++) {
    const bands = [
      base[i] - blurs[0][i],
      blurs[0][i] - blurs[1][i],
      blurs[1][i] - blurs[2][i],
      blurs[2][i] - blurs[3][i],
      blurs[3][i]
    ];
    for (let band = 0; band < 5; band++) energy[band] += bands[band] * bands[band];
    if (equalGain) {
      weighted[i] = base[i] * gains[0] * overallPower;
    } else {
      weighted[i] = (bands[0] * gains[0] + bands[1] * gains[1] + bands[2] * gains[2] + bands[3] * gains[3] + bands[4] * gains[4]) * overallPower;
    }
  }
  if (isCancelled()) return null;
  const bandEnergy = energy.map(sum => Math.sqrt(sum / Math.max(1, src.length)));
  // Per-band images for individual-Sobel normal computation.
  // bandImgs[b][i] is the height contribution of band b.
  let bandImgs = null;
  if (!equalGain) {
    bandImgs = [];
    for (let b = 0; b < 5; b++) {
      const img = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) {
        img[i] = b === 0 ? base[i] - blurs[0][i]
          : b < 4 ? blurs[b - 1][i] - blurs[b][i]
          : blurs[3][i];
      }
      bandImgs.push(img);
    }
  }
  return { weighted, bandEnergy, bandImgs };
}
