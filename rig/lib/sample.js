// The sample character: a 1.7 m humanoid in the T-pose, as a skinned binary
// FBX the page turns into a venus .mesh through mesh.wasm, so /rig/ opens
// with something to pose and no binary sits in the repo. Its skeleton is the
// test humanoid's (tests/lib/harness.js tinyHumanoid has the same table, and
// a golden holds the two equal); its body
// is a wooden-mannequin set of boxes, one or more per bone, each weighted
// wholly to its bone. DOM-free and deterministic: the same bytes every call.
//
//   const bytes = sampleCharacterFBX();   // Uint8Array, an FBX 7.4 file
import { fbxWriter } from './fbx-writer.js';
import { sub, add, scale, norm, cross, len } from './math.js';

export const SAMPLE_NAME = 'mannequin.fbx';

// The T-pose of a 1.7-unit character in venus space (Y up, facing +Z, its
// left side on +X): [vrm role, mixamo name, parent role, position].
export const HUMANOID = [
  ['root', null, null, [0, 0, 0]],
  ['hips', 'Hips', 'root', [0, 1, 0]],
  ['spine', 'Spine', 'hips', [0, 1.1, 0]],
  ['chest', 'Spine1', 'spine', [0, 1.25, 0]],
  ['upperChest', 'Spine2', 'chest', [0, 1.38, 0]],
  ['neck', 'Neck', 'upperChest', [0, 1.5, 0]],
  ['head', 'Head', 'neck', [0, 1.6, 0]],
  ['jaw', null, 'head', [0, 1.58, 0.04]],
  ...['left', 'right'].flatMap((side) => {
    const s = side === 'left' ? 1 : -1, M = side === 'left' ? 'Left' : 'Right';
    return [
      [`${side}Eye`, `${M}Eye`, 'head', [0.03 * s, 1.66, 0.08]],
      [`${side}Shoulder`, `${M}Shoulder`, 'upperChest', [0.04 * s, 1.45, 0]],
      [`${side}UpperArm`, `${M}Arm`, `${side}Shoulder`, [0.17 * s, 1.45, 0]],
      [`${side}LowerArm`, `${M}ForeArm`, `${side}UpperArm`, [0.45 * s, 1.45, 0]],
      [`${side}Hand`, `${M}Hand`, `${side}LowerArm`, [0.71 * s, 1.45, 0]],
      [`${side}ThumbMetacarpal`, `${M}HandThumb1`, `${side}Hand`, [0.73 * s, 1.43, 0.03]],
      [`${side}ThumbProximal`, `${M}HandThumb2`, `${side}ThumbMetacarpal`, [0.76 * s, 1.42, 0.05]],
      [`${side}ThumbDistal`, `${M}HandThumb3`, `${side}ThumbProximal`, [0.785 * s, 1.41, 0.065]],
      [`${side}IndexProximal`, `${M}HandIndex1`, `${side}Hand`, [0.79 * s, 1.45, 0.02]],
      [`${side}IndexIntermediate`, `${M}HandIndex2`, `${side}IndexProximal`, [0.83 * s, 1.45, 0.02]],
      [`${side}IndexDistal`, `${M}HandIndex3`, `${side}IndexIntermediate`, [0.855 * s, 1.45, 0.02]],
      [`${side}MiddleProximal`, `${M}HandMiddle1`, `${side}Hand`, [0.795 * s, 1.45, -0.005]],
      [`${side}MiddleIntermediate`, `${M}HandMiddle2`, `${side}MiddleProximal`, [0.84 * s, 1.45, -0.005]],
      [`${side}MiddleDistal`, `${M}HandMiddle3`, `${side}MiddleIntermediate`, [0.865 * s, 1.45, -0.005]],
      [`${side}UpperLeg`, `${M}UpLeg`, 'hips', [0.09 * s, 0.95, 0]],
      [`${side}LowerLeg`, `${M}Leg`, `${side}UpperLeg`, [0.09 * s, 0.52, 0]],
      [`${side}Foot`, `${M}Foot`, `${side}LowerLeg`, [0.09 * s, 0.08, 0]],
      [`${side}Toes`, `${M}ToeBase`, `${side}Foot`, [0.09 * s, 0.02, 0.13]],
    ];
  }),
];

const AT = new Map(HUMANOID.map(r => [r[0], r[3]]));
const at = (role, d = [0, 0, 0]) => add(AT.get(role), d);

// The body: [bone, from, to, width, depth], each a box from `from` to `to`
// with its cross-section `width` by `depth` (width across the character's
// sides for an upright part, across its front for a sideways one).
function parts() {
  const P = [
    ['root', [0, 0.001, -0.05], [0, 0.001, 0.2], 0.06, 0.002],
    ['hips', at('hips', [0, -0.08, 0]), at('spine', [0, -0.02, 0]), 0.3, 0.18],
    ['spine', at('spine'), at('chest', [0, -0.01, 0]), 0.27, 0.16],
    ['chest', at('chest'), at('upperChest', [0, -0.01, 0]), 0.31, 0.19],
    ['upperChest', at('upperChest'), at('neck', [0, -0.02, 0]), 0.36, 0.2],
    ['neck', at('neck', [0, -0.03, 0]), at('head', [0, 0.01, 0]), 0.08, 0.08],
    ['head', at('head', [0, 0.01, 0.01]), at('head', [0, 0.23, 0.01]), 0.17, 0.2],
    ['jaw', at('jaw', [0, -0.03, -0.03]), at('jaw', [0, -0.04, 0.05]), 0.1, 0.05],
  ];
  for (const side of ['left', 'right']) {
    const s = side === 'left' ? 1 : -1;
    const r = (n) => `${side}${n}`;
    P.push(
      [r('Eye'), at(r('Eye'), [0, 0, -0.008]), at(r('Eye'), [0, 0, 0.012]), 0.025, 0.02],
      [r('Shoulder'), at(r('Shoulder')), at(r('UpperArm'), [-0.02 * s, 0, 0]), 0.09, 0.1],
      [r('UpperArm'), at(r('UpperArm')), at(r('LowerArm'), [-0.015 * s, 0, 0]), 0.09, 0.09],
      [r('LowerArm'), at(r('LowerArm')), at(r('Hand'), [-0.01 * s, 0, 0]), 0.075, 0.075],
      [r('Hand'), at(r('Hand')), at(r('MiddleProximal'), [-0.005 * s, 0, 0]), 0.02, 0.085],
      [r('UpperLeg'), at(r('UpperLeg')), at(r('LowerLeg'), [0, 0.02, 0]), 0.13, 0.13],
      [r('LowerLeg'), at(r('LowerLeg')), at(r('Foot'), [0, 0.02, 0]), 0.1, 0.1],
      [r('Foot'), [0.09 * s, 0.045, -0.06], [0.09 * s, 0.045, 0.125], 0.09, 0.1],
      [r('Toes'), at(r('Toes')), at(r('Toes'), [0, 0, 0.07]), 0.04, 0.09],
    );
    for (const f of ['Thumb', 'Index', 'Middle']) {
      const joints = f === 'Thumb' ? ['ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal'] : [`${f}Proximal`, `${f}Intermediate`, `${f}Distal`];
      joints.forEach((j, k) => {
        const a = at(r(j));
        const b = k < 2 ? at(r(joints[k + 1])) : add(a, scale(norm(sub(a, at(r(joints[k - 1])))), 0.025));
        P.push([r(j), a, b, 0.018, 0.018]);
      });
    }
  }
  return P;
}

// A box's eight corners and its six faces (counter-clockwise from outside).
const FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]];
function box(a, b, width, depth) {
  const d = norm(sub(b, a), [0, 1, 0]);
  const ref = Math.abs(d[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  const u = scale(norm(cross(d, ref)), width / 2), v = scale(norm(cross(d, norm(cross(d, ref)))), depth / 2);
  const ring = (p) => [sub(sub(p, u), v), add(sub(p, v), u), add(add(p, u), v), sub(add(p, v), u)];
  const corners = [...ring(a), ...ring(b)];
  // Wind each face outward whatever the frame's handedness came out as.
  const centre = scale(add(a, b), 0.5);
  const faces = FACES.map((f) => {
    const [p0, p1, p2] = f.slice(0, 3).map(i => corners[i]);
    const n = norm(cross(sub(p1, p0), sub(p2, p0)));
    const c = scale(f.map(i => corners[i]).reduce(add, [0, 0, 0]), 0.25);
    const out = sub(c, centre);
    const flip = n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0;
    return { idx: flip ? f.slice().reverse() : f, n: flip ? scale(n, -1) : n };
  });
  return { corners, faces, length: len(sub(b, a)) };
}

const QUAD_UV = [[0, 0], [1, 0], [1, 1], [0, 1]];

export function sampleCharacterFBX() {
  const bones = HUMANOID.map(([role, , parent, t]) => ({ name: role, parent: HUMANOID.findIndex(r => r[0] === parent), t }));
  const index = new Map(bones.map((b, i) => [b.name, i]));
  const positions = [], pvi = [], normals = [], uvIndex = [];
  const influence = bones.map(() => []);
  for (const [bone, a, b, w, d] of parts()) {
    const bx = box(a, b, w, d);
    const base = positions.length / 3;
    for (const c of bx.corners) positions.push(c[0], c[1], c[2]);
    for (const { idx, n } of bx.faces) idx.forEach((c, k) => { pvi.push(k === 3 ? ~(base + c) : base + c); normals.push(n[0], n[1], n[2]); uvIndex.push(k); });
    for (let k = 0; k < 8; k++) influence[index.get(bone)].push(base + k);
  }
  const { node, P, model, finish } = fbxWriter();
  const geometry = [
    () => node('Vertices', [['d', positions]]),
    () => node('PolygonVertexIndex', [['i', pvi]]),
    () => node('LayerElementNormal', [['I', 0]], [() => node('Version', [['I', 101]]), () => node('MappingInformationType', [['S', 'ByPolygonVertex']]), () => node('ReferenceInformationType', [['S', 'Direct']]), () => node('Normals', [['d', normals]])]),
    () => node('LayerElementUV', [['I', 0]], [() => node('Version', [['I', 101]]), () => node('Name', [['S', 'map1']]), () => node('MappingInformationType', [['S', 'ByPolygonVertex']]), () => node('ReferenceInformationType', [['S', 'IndexToDirect']]), () => node('UV', [['d', QUAD_UV.flat()]]), () => node('UVIndex', [['i', uvIndex]])]),
  ];
  const objects = [() => node('Geometry', [['L', 1000], ['S', 'mannequin\0\x01Geometry'], ['S', 'Mesh']], geometry), model(2000, 'mannequin', 'Mesh')];
  const conns = [];
  const C = (child, parent) => conns.push(() => node('C', [['S', 'OO'], ['L', child], ['L', parent]]));
  C(1000, 2000); C(2000, 0);
  objects.push(() => node('Deformer', [['L', 4000], ['S', 'skin\0\x01Deformer'], ['S', 'Skin']], [() => node('Version', [['I', 101]])]));
  C(4000, 1000);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  bones.forEach((b, i) => {
    const pt = b.parent >= 0 ? bones[b.parent].t : [0, 0, 0];
    objects.push(model(3000 + i, b.name, 'LimbNode', [P('Lcl Translation', 'Lcl Translation', '', 'A', ...sub(b.t, pt))]));
    const verts = influence[i];
    objects.push(() => node('Deformer', [['L', 5000 + i], ['S', `${b.name}\0\x01SubDeformer`], ['S', 'Cluster']], [
      () => node('Version', [['I', 100]]),
      () => node('Indexes', [['i', verts]]),
      () => node('Weights', [['d', verts.map(() => 1)]]),
      () => node('Transform', [['d', identity]]),
      () => node('TransformLink', [['d', [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, b.t[0], b.t[1], b.t[2], 1]]]),
    ]));
    C(5000 + i, 4000); C(3000 + i, 5000 + i);
    C(3000 + i, b.parent >= 0 ? 3000 + b.parent : 0);
  });
  node('Documents', [], [() => node('Document', [['L', 999], ['S', 'Scene\0\x01Document'], ['S', 'Scene']])]);
  node('Objects', [], objects);
  node('Connections', [], conns);
  return finish();
}
