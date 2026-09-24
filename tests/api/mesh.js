// Flat view of mesh/lib plus the wasm, loaded from the file like the worker
// does. The importer and the writer are mesh.wasm (venus-mesh-export over
// venus-mesh-import, with venus-mesh's reader for the result).
import { createMesh, defaultParams, runMeshJob, fileSummary, isMeshFile, PARAMS_SIZE, FORMATS, MODEL_KINDS } from '../../mesh/lib/mesh-job.js';
import { animationOf, defaultAnimParams, ANIM_PARAMS_SIZE } from '../../mesh/lib/anim-job.js';
import { PRESETS, IDENTITY, parseAxes, formatAxes, presetFor, axesToWords } from '../../mesh/lib/axes.js';
import { formatBytes, geometryLabel, sourceRows, weldLine, sig, summaryRows, healthItems, statusLine, outputName } from '../../mesh/lib/report.js';
import { pick, pickTriangle, nearestVertex, coincident, differs, vertexRecord } from '../../mesh/lib/pick.js';
import { utf8Encode, utf8Decode } from '../../shared/cabi.js';

const mods = {};

export const api = {
  defaultParams, runMeshJob, fileSummary, isMeshFile, PARAMS_SIZE, FORMATS, MODEL_KINDS,
  animationOf, defaultAnimParams, ANIM_PARAMS_SIZE,
  PRESETS, IDENTITY, parseAxes, formatAxes, presetFor, axesToWords,
  formatBytes, geometryLabel, sourceRows, weldLine, sig, summaryRows, healthItems, statusLine, outputName,
  pick, pickTriangle, nearestVertex, coincident, differs, vertexRecord,
  utf8Encode, utf8Decode,
  wasmBytes: () => readFile('mesh/mesh.wasm', 'binary'),
  async mesh() {
    return mods.mesh || (mods.mesh = await createMesh(readFile('mesh/mesh.wasm', 'binary')));
  },
};
