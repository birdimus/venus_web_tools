// Flat view of font/lib plus wrappers for the scenarios. The generator is
// font.wasm, loaded from the file like the worker does.
import * as charset from '../../font/lib/charset.js';
import * as layout from '../../font/lib/layout.js';
import { createFont, runFontJob, defaultParams, metricsObject, utf8Decode, MODE, GLYPH_STRIDE, KERN_STRIDE } from '../../font/lib/font-job.js';
import { encodePNG8 } from '../../shared/png.js';
import { concatBytes, inflateStored } from '../lib/harness.js';

const noYield = () => Promise.resolve();
let mod = null;
async function module() {
  return mod || (mod = await createFont(readFile('font/font.wasm', 'binary')));
}

export const api = {
  ...charset, ...layout, defaultParams, metricsObject, utf8Decode, MODE, GLYPH_STRIDE, KERN_STRIDE,
  wasmBytes: () => readFile('font/font.wasm', 'binary'),
  async faceCount(bytes) { return (await module()).faceCount(bytes); },
  async open(bytes, index = 0) { return (await module()).open(bytes, index); },
  // A whole job. cancelAt: cancel after the first progress report at or past this fraction.
  async run(face, params, cps, { cancelAt = null, stepUnits = undefined } = {}) {
    let cancelled = false;
    const progress = [];
    const res = await runFontJob(face, params, cps, {
      yieldFn: noYield, stepUnits,
      isCancelled: () => cancelled,
      onProgress: (done, total, g, n) => {
        progress.push(`${done}/${total}:${g}/${n}`);
        if (cancelAt !== null && done / total >= cancelAt) cancelled = true;
      },
    });
    return { res, progress: progress.join(' ') };
  },
  encodePNG8: async (w, h, ch, bytes) => concatBytes(await encodePNG8(w, h, ch, bytes)),
  inflateStored,
};
