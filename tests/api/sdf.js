// Flat view of sdf/lib: the preview helpers, and the wasm job loaded from the
// file like the worker does.
import * as preview from '../../sdf/lib/preview.js';
import { createSdf, runSdfJob } from '../../sdf/lib/sdf-job.js';

let mod = null;
async function module() {
  return mod || (mod = await createSdf(readFile('sdf/sdf.wasm', 'binary')));
}

export const api = {
  ...preview,
  wasmBytes: () => readFile('sdf/sdf.wasm', 'binary'),
  async runSdfJob(msg, opts = {}) {
    return runSdfJob(await module(), msg, { yieldFn: () => Promise.resolve(), ...opts });
  },
};
