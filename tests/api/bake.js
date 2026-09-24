// Flat view of bake/lib plus wrappers for the scenarios. The baker is
// bake.wasm, the FBX importer import.wasm, the .mesh reader mesh/mesh.wasm,
// loaded from the files like the worker does.
import { createBake, createImporter, loadMesh, runBakeJob, runSplitJob, defaultParams, mapBits, utf8Encode, utf8Decode, MAP_NAMES, CHANNELS, FORMATS, COVERAGE, CAGE_STATUS, GSAMPLE } from '../../bake/lib/bake-job.js';
import { createMesh, runMeshJob } from '../../mesh/lib/mesh-job.js';
import { encodePNG8, encodePNG16 } from '../../shared/png.js';
import { concatBytes, inflateStored } from '../lib/harness.js';

const noYield = () => Promise.resolve();
const mods = {};

export const api = {
  defaultParams, mapBits, loadMesh, runMeshJob, utf8Encode, utf8Decode, MAP_NAMES, CHANNELS, FORMATS, COVERAGE, CAGE_STATUS, GSAMPLE,
  wasmBytes: (name) => readFile(`bake/${name}.wasm`, 'binary'),
  async bake() {
    return mods.bake || (mods.bake = await createBake(readFile('bake/bake.wasm', 'binary')));
  },
  async importer() {
    return mods.imp || (mods.imp = await createImporter(readFile('bake/import.wasm', 'binary')));
  },
  async reader() {
    return mods.reader || (mods.reader = await createMesh(readFile('mesh/mesh.wasm', 'binary')));
  },
  // A whole job. cancelAt: cancel after the first progress report at or past this fraction.
  async run(mod, high, low, params, { cancelAt = null, stepRows = undefined, dither = true } = {}) {
    let cancelled = false;
    const progress = [];
    const res = await runBakeJob(mod, high, low, params, {
      yieldFn: noYield, stepRows, dither,
      isCancelled: () => cancelled,
      onProgress: (done, total) => {
        progress.push(`${done}/${total}`);
        if (cancelAt !== null && done / total >= cancelAt) cancelled = true;
      },
    });
    return { res, progress: progress.join(' ') };
  },
  // A split job; fill(strip) returns the strip's hemisphere planes or null (the CPU's).
  async runSplit(mod, high, low, params, { fill, samplesPerStrip } = {}) {
    const strips = [];
    const res = await runSplitJob(mod, high, low, params, {
      yieldFn: noYield, samplesPerStrip,
      fill: async (strip) => { strips.push(strip); return fill ? fill(strip) : null; },
    });
    return { res, strips };
  },
  encodePNG8: async (w, h, ch, bytes) => concatBytes(await encodePNG8(w, h, ch, bytes)),
  encodePNG16: async (w, h, ch, values) => concatBytes(await encodePNG16(w, h, ch, values)),
  inflateStored,
};
