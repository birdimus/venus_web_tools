// generate(): source height -> EQ'd height, normals, display height and AO.
// DOM-free so the same function runs on the page and under jsc (tests/).
import { powerGain, adaptiveEQRadii, frequencyCacheKey, cachedFrequencyBase, buildFrequencyHeight } from './eq.js';
import { buildHeightPipeline, displayHeight, buildCavityAO } from './height.js';
import { sobelNormals, grayscaleRGBA } from './normals.js';

// Raw control values (numbers/booleans as read from the inputs) -> pipeline params.
export function controlParams(c) {
  return {
    black: c.blackPoint / 100, white: c.whitePoint / 100, gamma: c.gamma,
    sharpen: c.sharpen, smooth: c.smooth, invert: c.invert,
    gains: c.eqGains.slice(), power: powerGain(c.power),
    ySign: c.convention === 'gl' ? 1 : -1, dither: c.dithering, aoIntensity: c.aoIntensity,
  };
}

// source: Float32Array or Uint8Array height in 0-255. sourceId: identity of the
// loaded image for the blur cache. Every stage that yields re-checks
// isCancelled(); a cancelled run returns null.
// onBandEnergy(rms[5]) fires as soon as the band energies are known.
export async function generateMaps(source, sourceId, w, h, p, cache, isCancelled, { onBandEnergy } = {}) {
  const radii = adaptiveEQRadii(w, h);
  const key = frequencyCacheKey(sourceId, w, h, radii, p);
  const baseHeight = cachedFrequencyBase(cache, key) || await buildHeightPipeline(source, w, h, p, isCancelled);
  if (!baseHeight || isCancelled()) return null;
  const eq = await buildFrequencyHeight(baseHeight, w, h, { gains: p.gains, power: p.power, radii, key }, cache, isCancelled);
  if (!eq || isCancelled()) return null;
  if (onBandEnergy) onBandEnergy(eq.bandEnergy);
  const src = eq.weighted;
  const visibleHeight = displayHeight(src);

  const bands = eq.bandImgs ? { imgs: eq.bandImgs, gains: p.gains, power: p.power } : null;
  const normals = await sobelNormals(src, w, h, { ySign: p.ySign, dither: p.dither, bands }, isCancelled);
  if (!normals) return null;

  const ao = buildCavityAO(src, w, h, p.aoIntensity);
  if (isCancelled()) return null;
  return {
    weighted: src,
    normalFloat: normals.normalFloat,
    normalRGBA: normals.rgba,
    heightRGBA: grayscaleRGBA(visibleHeight, w, h, p.dither),
    aoRGBA: grayscaleRGBA(ao, w, h, p.dither),
  };
}
