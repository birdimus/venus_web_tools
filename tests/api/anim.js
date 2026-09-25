// Flat view of anim/lib plus the animation half of mesh/lib (the driver
// lives there because it is mesh.wasm's), loaded from the file like the
// worker does.
import { createMesh, fileSummary, isMeshFile } from '../../mesh/lib/mesh-job.js';
import { animationOf, defaultAnimParams, ANIM_PARAMS_SIZE } from '../../mesh/lib/anim-job.js';
import { MAX_EVENTS, ROOT_LANES, ADDITIVE, LOOP_FRAMES, slug, defaultName, outputName, isAnimFile, validateEvents, parseEvent, parseRange, parseRootMotion, parseFps, clipsYaml, paramsToArgv } from '../../anim/lib/clips.js';
import { PAD, LANES, HANDLE_HIT, EVENT_HIT, TICK_STEPS, plotWidth, timeToX, xToTime, tickStep, ticks, snapFrame, clampRange, wrapTime, formatTime, hitTest } from '../../anim/lib/timeline-model.js';
import { formatBytes, rateLine, summaryRows, healthItems, statusLine } from '../../anim/lib/report.js';
import { rootMotionAt, rootDQ, applyRootMotion, transformPoint } from '../../anim/lib/root-pose.js';
import { utf8Encode, utf8Decode } from '../../shared/cabi.js';

const mods = {};

export const api = {
  fileSummary, isMeshFile,
  animationOf, defaultAnimParams, ANIM_PARAMS_SIZE,
  MAX_EVENTS, ROOT_LANES, ADDITIVE, LOOP_FRAMES, slug, defaultName, outputName, isAnimFile, validateEvents, parseEvent, parseRange, parseRootMotion, parseFps, clipsYaml, paramsToArgv,
  PAD, LANES, HANDLE_HIT, EVENT_HIT, TICK_STEPS, plotWidth, timeToX, xToTime, tickStep, ticks, snapFrame, clampRange, wrapTime, formatTime, hitTest,
  formatBytes, rateLine, summaryRows, healthItems, statusLine,
  rootMotionAt, rootDQ, applyRootMotion, transformPoint,
  utf8Encode, utf8Decode,
  wasmBytes: () => readFile('mesh/mesh.wasm', 'binary'),
  async mesh() {
    return mods.mesh || (mods.mesh = await createMesh(readFile('mesh/mesh.wasm', 'binary')));
  },
};
