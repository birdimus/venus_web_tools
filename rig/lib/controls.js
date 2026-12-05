// The control rig's controls: every animatable channel, its kind and its rest
// value. A clip's tracks are keyed `control.channel`; a channel with no track
// sits at rest, so a clip with no keys is the bind pose. DOM-free.
//
// Kinds:
//   vec3    [x, y, z] meters in the control's space (character space, +Z
//           forward, unless the limb's `space` says otherwise)
//   rot3    [x, y, z] degrees, XYZ Euler (x applied first), relative to rest
//           in world-aligned axes, so the same key means the same motion on
//           every character whatever its bones' roll
//   number  a scalar (degrees, meters or a fraction, as `unit` says)
//   enum    one of `values`; always stepped
// `rest: null` on a vec3 means "measured from the character" (an IK target
// rests on its own wrist or ankle); `rest: 'auto'` means no value at all
// until keyed (a limb's pole, placed automatically each frame).

const LIMB = (end, kind) => ({
  ikfk: { kind: 'number', rest: kind === 'leg' ? 1 : 0, min: 0, max: 1, unit: '0 FK, 1 IK', step: true },
  target: { kind: 'vec3', rest: null, unit: 'm', doc: `the ${end} position (IK)` },
  targetRotate: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg', doc: `the ${end} rotation (IK)` },
  pole: { kind: 'vec3', rest: 'auto', unit: 'm', doc: `where the ${kind === 'leg' ? 'knee' : 'elbow'} points; unkeyed, placed automatically` },
  poleFollow: { kind: 'number', rest: 1, min: 0, max: 1, unit: '0 root, 1 limb' },
  twist: { kind: 'number', rest: 0, unit: 'deg', doc: 'spins the limb plane about the shoulder-to-target line' },
  softDistance: { kind: 'number', rest: 0, min: 0, unit: 'm' },
  stretch: { kind: 'number', rest: 0, min: 0, max: 1, unit: '0 off, 1 on' },
  stretchMax: { kind: 'number', rest: 1.2, min: 1, unit: 'x' },
  space: { kind: 'enum', rest: 'root', values: ['root', 'world', 'cog'] },
  fkUpper: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg' },
  fkLower: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg', doc: 'only the hinge part is used' },
  fkEnd: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg' },
  ...(kind === 'leg' ? { fkToes: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg' } } : {}),
});
const ROT = { rotate: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg' } };
const FOOT = Object.fromEntries(['heelLift', 'ballRoll', 'toeLift', 'heelTwist', 'toeTwist'].map(c => [c, { kind: 'number', rest: 0, unit: 'deg' }]));
export const PRESETS = ['none', 'relaxed', 'fist', 'point', 'grip', 'flat', 'pinch'];
const HAND = {
  curl: { kind: 'number', rest: 0, unit: '0 open, 1 closed' },
  spread: { kind: 'number', rest: 0, unit: '-1 together, 1 apart' },
  preset: { kind: 'enum', rest: 'none', values: PRESETS },
  presetWeight: { kind: 'number', rest: 0, min: 0, max: 1, unit: 'fraction' },
};

export const CONTROLS = {
  root: { translate: { kind: 'vec3', rest: [0, 0, 0], unit: 'm' }, ...ROT },
  cog: { translate: { kind: 'vec3', rest: [0, 0, 0], unit: 'm' }, ...ROT },
  hips: { ...ROT, isolate: { kind: 'number', rest: 0, min: 0, max: 1, unit: 'fraction' } },
  spine: {
    bend: { kind: 'number', rest: 0, unit: 'deg', doc: 'forward' }, side: { kind: 'number', rest: 0, unit: 'deg', doc: 'toward the left' },
    twist: { kind: 'number', rest: 0, unit: 'deg', doc: 'chest toward the left' }, falloff: { kind: 'number', rest: 0, min: -1, max: 1, unit: '-1 low, 1 high' },
    fkSpine: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg' }, fkChest: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg' }, fkUpperChest: { kind: 'rot3', rest: [0, 0, 0], unit: 'deg' },
  },
  chest: { ...ROT },
  shoulderL: { ...ROT }, shoulderR: { ...ROT },
  armL: LIMB('hand', 'arm'), armR: LIMB('hand', 'arm'),
  legL: LIMB('ankle', 'leg'), legR: LIMB('ankle', 'leg'),
  footL: { ...FOOT }, footR: { ...FOOT },
  neck: { ...ROT, follow: { kind: 'number', rest: 1, min: 0, max: 1, unit: '0 world, 1 chest' } },
  head: { ...ROT, follow: { kind: 'number', rest: 1, min: 0, max: 1, unit: '0 world, 1 neck' } },
  lookAt: {
    target: { kind: 'vec3', rest: null, unit: 'm', doc: 'rests 1 m in front of the eyes' },
    weight: { kind: 'number', rest: 0, min: 0, max: 1, unit: 'fraction' },
    offset: { kind: 'number', rest: 0, unit: 'm', doc: 'aims this far past the target' },
  },
  handL: { ...HAND }, handR: { ...HAND },
  jaw: { ...ROT }, eyes: { ...ROT },
};

export const LIMBS = ['armL', 'armR', 'legL', 'legR'];
export const FEET = { footL: 'legL', footR: 'legR' };

export function channelOf(track) {
  const dot = track.indexOf('.');
  if (dot < 0) return null;
  const c = CONTROLS[track.slice(0, dot)];
  return (c && c[track.slice(dot + 1)]) || null;
}
export const allTracks = () => Object.entries(CONTROLS).flatMap(([c, chans]) => Object.keys(chans).map(ch => `${c}.${ch}`));

// The nearest track names by edit distance, for UNKNOWN_CONTROL.
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1].toLowerCase() === b[j - 1].toLowerCase() ? 0 : 1));
  }
  return d[a.length][b.length];
}
export function suggest(track) {
  let best = null, bestD = Infinity;
  for (const t of allTracks()) { const d = distance(track, t); if (d < bestD) { best = t; bestD = d; } }
  return bestD <= Math.max(3, Math.floor(track.length / 3)) ? best : null;
}
