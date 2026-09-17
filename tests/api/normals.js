// Flat view of normals/lib for tests/scenarios/normals.js, plus wrappers that
// give the pipeline the same call shape the original page code had.
import * as filters from '../../normals/lib/filters.js';
import * as eq from '../../normals/lib/eq.js';
import * as height from '../../normals/lib/height.js';
import * as normals from '../../normals/lib/normals.js';
import * as pipeline from '../../normals/lib/pipeline.js';
import * as png from '../../normals/lib/png.js';
import * as half from '../../normals/lib/half.js';
import { inflateStored, concatBytes } from '../lib/harness.js';

let cache = eq.createFrequencyCache();
const never = () => false;

export const api = {
  ...filters, ...eq, ...height, ...normals, ...half,
  crc32: png.crc32, zlibStore: png.zlibStore,
  bandModel: (w, h) => eq.frequencyBandModel(w, h),
  dither: (x, y, on) => normals.ditherThreshold(x, y, on),
  grayscale: (values, w, h, on) => normals.grayscaleRGBA(values, w, h, on),
  heightPipeline: ({ luma, depthFloat, w, h, controls }) => height.buildHeightPipeline(depthFloat || luma, w, h, pipeline.controlParams(controls), never),
  resetCache() { cache = eq.createFrequencyCache(); },
  async generate({ luma, depthFloat, w, h, controls }) {
    let bandEnergy = null;
    const r = await pipeline.generateMaps(depthFloat || luma, luma, w, h, pipeline.controlParams(controls), cache, never, { onBandEnergy: (e) => { bandEnergy = e; } });
    return { ...r, bandEnergy };
  },
  encodeRGB16PNG: async (w, h, n) => concatBytes(await png.encodeRGB16PNG(w, h, n)),
  encodeGray16PNG: async (w, h, v, inv) => concatBytes(await png.encodeGray16PNG(w, h, v, inv)),
  decodePNG16: (bytes) => png.decodePNG16(bytes, async (z) => inflateStored(z)),
  packHalf: (normalFloat, w, h, pw, ph) => half.packHalfFloatNormals(normalFloat, w, h, pw, ph),
};
