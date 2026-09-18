// Flat view of normals/lib, plus wrappers for the scenarios. The pipeline is
// heightfield.wasm, loaded from the file like the worker does.
import * as eq from '../../normals/lib/eq.js';
import * as png from '../../normals/lib/png.js';
import { createHeightfield, controlParams } from '../../normals/lib/heightfield.js';
import { wasmSimdSupported, wasmFileFor } from '../../shared/wasm.js';
import { inflateStored, concatBytes } from '../lib/harness.js';

const noYield = () => Promise.resolve();
const hf = {};
async function module(simd) {
  const key = simd ? 'simd' : 'base';
  return hf[key] || (hf[key] = await createHeightfield(readFile(simd ? 'normals/heightfield-simd.wasm' : 'normals/heightfield.wasm', 'binary')));
}

export const api = {
  ...eq, wasmSimdSupported, wasmFileFor,
  crc32: png.crc32, zlibStore: png.zlibStore, heightToUint16: png.heightToUint16,
  bandModel: (w, h) => eq.frequencyBandModel(w, h),
  wasmBytes: (simd = false) => readFile(simd ? 'normals/heightfield-simd.wasm' : 'normals/heightfield.wasm', 'binary'),
  // A session on the given source; the same one is reused across generate() calls (cache).
  async session({ luma, depthFloat, w, h, simd = false }) {
    const s = (await module(simd)).createSession(w, h);
    if (depthFloat) s.setSourceF32(depthFloat); else s.setSourceU8(luma);
    return s;
  },
  async tensorSession({ tensor, ow, oh, w, h }) {
    const s = (await module(false)).createSession(w, h);
    return { session: s, ...s.setSourceTensor(tensor, ow, oh) };
  },
  // One generate() on a session: every output, the stage sequence and the band energy.
  async generate(session, { controls, preview = [64, 48], cancelAfterStage = 0 }) {
    const params = controlParams(controls, eq.adaptiveEQRadii(session.w, session.h), preview);
    const stages = [];
    let cancelled = false;
    const r = await session.generate(params, {
      yieldFn: noYield,
      isCancelled: () => cancelled,
      onStage: (st) => { stages.push(st); if (st === cancelAfterStage) cancelled = true; },
    });
    if (!r) return { cancelled: true, stages: stages.join(',') };
    return { ...r, weighted: session.weighted(), normalFloat: session.exportNormals(), stages: stages.join(',') };
  },
  encodeRGB16PNG: async (w, h, n) => concatBytes(await png.encodeRGB16PNG(w, h, n)),
  encodeGray16PNG: async (w, h, v, inv) => concatBytes(await png.encodeGray16PNG(w, h, v, inv)),
  decodePNG16: (bytes) => png.decodePNG16(bytes, async (z) => inflateStored(z)),
};
