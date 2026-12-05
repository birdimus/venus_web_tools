// A skeleton-only FBX take: what the rig's bake hands venus's exporter
// (engine/anim_export, through mesh/lib/anim-job.js) in place of an FBX an
// artist exported, so `ico anim`'s reader, ops and writer turn it into the
// .anim unchanged. DOM-free and network-free.
//
//   const bytes = writeTake({ name, fps, frames, bones });
//
// `bones` are the .mesh skeleton's, in its order: { name, parent, bind: { t,
// r } } (bind locals: translation, rotation as XYZ Euler degrees) and the
// baked curves { t: Float64Array(frames × 3) | null, r: Float64Array(frames ×
// 3) | null }, one value per frame. Each bone is a LimbNode named exactly as
// in the .mesh, parented as there, with its bind locals as its static Lcl
// properties, so a bone with no curve holds its bind pose. One
// AnimationStack named after the clip with one AnimationLayer; a T or R
// curve node with d|X, d|Y and d|Z curves keyed linearly on every frame.
// Times are KTime, values KeyValueFloat. GlobalSettings carries the rate as
// TimeMode (a preset where venus has one, else 14 with CustomFrameRate) and
// nothing else: venus's reader ignores the axis and unit keys, so the take
// is written in the skeleton's own space and the exporter is run with the
// identity axes and scale 1.
//
// Ids are fixed by position (model 1000 + i, and so on), names and order are
// the caller's, nothing reads a clock: the same take gives the same bytes.
import { fbxWriter, KTIME_SECOND } from './fbx-writer.js';

// Whole rates venus's reader knows as a TimeMode preset (FBX SDK
// FbxTime::EMode), checked against the site's mesh.wasm.
export const TIME_MODES = { 120: 1, 100: 2, 60: 3, 50: 4, 48: 5, 30: 6, 25: 10, 24: 11, 96: 15, 72: 16 };
export const TIME_MODE_CUSTOM = 14;
const LINEAR = 4;   // FbxAnimCurveDef::eInterpolationLinear

// Frame f's time in KTime ticks. SECOND is divisible by every preset rate, so
// those land on exact ticks; any other rate rounds to the nearest tick.
export function frameTicks(f, fps) {
  const per = KTIME_SECOND / fps;
  return Number.isInteger(per) ? f * per : Math.round((f * KTIME_SECOND) / fps);
}

export function checkRate(fps) {
  if (!(Number.isInteger(fps) && fps > 0 && fps <= 1000)) throw new Error(`fps ${fps} is not a whole number from 1 to 1000`);
}

// The bone names FBX can carry here: no NUL, and the \0\x01 separator would
// cut one short. venus matches on the first 30 bytes; the caller checks that.
function checkName(name) {
  if (typeof name !== 'string' || !name.length) throw new Error('fbx take: a bone needs a name');
  for (let i = 0; i < name.length; i++) if (name.charCodeAt(i) < 32 || name.charCodeAt(i) > 126) throw new Error(`fbx take: bone name ${JSON.stringify(name)} is not printable ASCII`);
}

export function writeTake({ name, fps, frames, bones }) {
  checkRate(fps);
  if (!(Number.isInteger(frames) && frames >= 1)) throw new Error(`fbx take: frames must be a whole number >= 1, got ${frames}`);
  checkName(name);
  const { node, P, props, model, finish } = fbxWriter();
  const times = Array.from({ length: frames }, (_, f) => frameTicks(f, fps));
  const stop = times[frames - 1];
  const objects = [], conns = [];
  const C = (child, parent) => conns.push(() => node('C', [['S', 'OO'], ['L', child], ['L', parent]]));
  const CP = (child, parent, prop) => conns.push(() => node('C', [['S', 'OP'], ['L', child], ['L', parent], ['S', prop]]));
  const STACK = 900, LAYER = 901;
  const xyz = (v) => [v[0], v[1], v[2]];

  bones.forEach((b, i) => {
    checkName(b.name);
    const id = 1000 + i;
    objects.push(model(id, b.name, 'LimbNode', [
      P('Lcl Translation', 'Lcl Translation', '', 'A', ...xyz(b.bind.t)),
      P('Lcl Rotation', 'Lcl Rotation', '', 'A', ...xyz(b.bind.r)),
      P('Lcl Scaling', 'Lcl Scaling', '', 'A', 1, 1, 1),
    ]));
    C(id, b.parent < 0 ? 0 : 1000 + b.parent);
  });
  objects.push(() => node('AnimationStack', [['L', STACK], ['S', `${name}\0\x01AnimStack`], ['S', '']], [
    props([P('LocalStart', 'KTime', 'Time', '', ['L', 0]), P('LocalStop', 'KTime', 'Time', '', ['L', stop]), P('ReferenceStart', 'KTime', 'Time', '', ['L', 0]), P('ReferenceStop', 'KTime', 'Time', '', ['L', stop])]),
  ]));
  objects.push(() => node('AnimationLayer', [['L', LAYER], ['S', 'BaseLayer\0\x01AnimLayer'], ['S', '']]));
  C(LAYER, STACK);

  bones.forEach((b, i) => {
    const curves = b.curves || {};
    [['t', 'T', 'Lcl Translation'], ['r', 'R', 'Lcl Rotation']].forEach(([key, label, prop], k) => {
      const values = curves[key];
      if (!values) return;
      if (values.length !== frames * 3) throw new Error(`fbx take: ${b.name} ${label} has ${values.length} values, expected ${frames * 3}`);
      const cn = 100000 + i * 10 + k * 4;
      const first = xyz([values[0], values[1], values[2]]);
      objects.push(() => node('AnimationCurveNode', [['L', cn], ['S', `${label}\0\x01AnimCurveNode`], ['S', '']], [
        props([P('d|X', 'Number', '', 'A', first[0]), P('d|Y', 'Number', '', 'A', first[1]), P('d|Z', 'Number', '', 'A', first[2])]),
      ]));
      C(cn, LAYER);
      CP(cn, 1000 + i, prop);
      ['d|X', 'd|Y', 'd|Z'].forEach((channel, axis) => {
        const id = cn + 1 + axis;
        const keys = new Float32Array(frames);
        for (let f = 0; f < frames; f++) keys[f] = values[f * 3 + axis];
        objects.push(() => node('AnimationCurve', [['L', id], ['S', '\0\x01AnimCurve'], ['S', '']], [
          () => node('Default', [['D', keys[0]]]),
          () => node('KeyVer', [['I', 4009]]),
          () => node('KeyTime', [['l', times]]),
          () => node('KeyValueFloat', [['f', keys]]),
          () => node('KeyAttrFlags', [['i', [LINEAR]]]),
          () => node('KeyAttrDataFloat', [['f', [0, 0, 0, 0]]]),
          () => node('KeyAttrRefCount', [['i', [frames]]]),
        ]));
        CP(id, cn, channel);
      });
    });
  });

  const mode = TIME_MODES[fps];
  const settings = mode ? [P('TimeMode', 'enum', '', '', ['I', mode])]
    : [P('TimeMode', 'enum', '', '', ['I', TIME_MODE_CUSTOM]), P('CustomFrameRate', 'double', 'Number', '', fps)];
  node('Documents', [], [() => node('Document', [['L', 999], ['S', 'Scene\0\x01Document'], ['S', 'Scene']])]);
  node('GlobalSettings', [], [props(settings)]);
  node('Objects', [], objects);
  node('Connections', [], conns);
  return finish();
}
