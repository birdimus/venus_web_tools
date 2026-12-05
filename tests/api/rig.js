// Flat view of rig/lib, the control rig: the clip format, the controls, the
// solver, the verbs and the bake through mesh.wasm's exporter.
import { createMesh } from '../../mesh/lib/mesh-job.js';
import { animationOf } from '../../mesh/lib/anim-job.js';
import * as math from '../../rig/lib/math.js';
import { readMeshSkeleton, bindLocals, assignRoles, checkSkeleton, splitName, roleOfName, parseRoleMap, ROLES, REQUIRED_ROLES, MAX_BONES, NAME_BYTES } from '../../rig/lib/skeleton.js';
import { CONTROLS, LIMBS, PRESETS, channelOf, allTracks, suggest } from '../../rig/lib/controls.js';
import { readClip, writeClip, emptyClip, evaluator, checkRate, FORMAT, VERSION } from '../../rig/lib/clip.js';
import { HAND_PRESETS } from '../../rig/lib/solve.js';
import { createRig, createPoser, mergeFindings } from '../../rig/lib/rig-job.js';
import { handlesOf, moveOps, rotateOps, gizmoFrame, poleAt, limbGhosts, skinPose, boneLines } from '../../rig/lib/handles.js';
import { sampleCharacterFBX, HUMANOID, SAMPLE_NAME } from '../../rig/lib/sample.js';
import { applyOps, verbs, POSES } from '../../rig/lib/verbs.js';
import { writeTake, TIME_MODES } from '../../rig/lib/fbx-take.js';
import { utf8Encode, utf8Decode } from '../../shared/cabi.js';

const mods = {};

export const api = {
  math,
  readMeshSkeleton, bindLocals, assignRoles, checkSkeleton, splitName, roleOfName, parseRoleMap, ROLES, REQUIRED_ROLES, MAX_BONES, NAME_BYTES,
  CONTROLS, LIMBS, PRESETS, channelOf, allTracks, suggest,
  readClip, writeClip, emptyClip, evaluator, checkRate, FORMAT, VERSION,
  HAND_PRESETS, createRig, createPoser, mergeFindings,
  handlesOf, moveOps, rotateOps, gizmoFrame, poleAt, limbGhosts, skinPose, boneLines,
  sampleCharacterFBX, HUMANOID, SAMPLE_NAME, applyOps, verbs, POSES, writeTake, TIME_MODES,
  animationOf, utf8Encode, utf8Decode,
  async mesh() {
    return mods.mesh || (mods.mesh = await createMesh(readFile('mesh/mesh.wasm', 'binary')));
  },
};
