// Golden scenarios for the control rig (rig/lib): deterministic math, the
// skeleton read off a .mesh, roles across naming conventions, the ico-clip
// format and its diagnostics, the solver checked against venus's own
// sampler, the verbs, and the bake's two outputs (the FBX take and the
// .anim) pinned byte for byte. `rig.parity.anim.*` holds the bake to `ico
// anim` on its own take: the exporter is the same, so the bytes are.
import { tinyHumanoid } from '../lib/harness.js';

const same = (a, b) => {
  if (!a || !b || a.length !== b.length) return `LENGTH ${a && a.length} vs ${b && b.length}`;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `DIFFERS at ${i}: ${a[i]} vs ${b[i]}`;
  return 'identical';
};
const round = (v, d = 1e6) => (Array.isArray(v) ? v.map(x => round(x, d)) : Math.round(v * d) / d);

// Where venus's dual quaternions put each bone's joint: the bind position
// through the skinning transform.
function venusJoints(dq, sk) {
  const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
  return sk.names.map((_, i) => {
    const r = [dq[i * 8], dq[i * 8 + 1], dq[i * 8 + 2], dq[i * 8 + 3]], d = [dq[i * 8 + 4], dq[i * 8 + 5], dq[i * 8 + 6], dq[i * 8 + 7]], p = sk.bind[i].t;
    const rc = [-r[0], -r[1], -r[2], r[3]];
    const rp = qmul(qmul(r, [p[0], p[1], p[2], 0]), rc), t = qmul(d, rc);
    return [rp[0] + 2 * t[0], rp[1] + 2 * t[1], rp[2] + 2 * t[2]];
  });
}
const gap = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1], p[2] - b[i][2])));

function caught(fn) {
  try { fn(); return 'no error'; } catch (e) { return String(e.message || e); }
}

// The reference clips: every control kind the solver has, on frames 0..10.
const CLIPS = {
  rest: { format: 'ico-clip', version: '1.0', name: 'rest', fps: 30, range: [0, 4], tracks: {} },
  reach: {
    format: 'ico-clip', version: '1.0', name: 'reach', fps: 30, range: [0, 10], tracks: {
      'armL.ikfk': [[0, 1]], 'armL.target': [[0, [0.71, 1.45, 0]], [10, [0.35, 1.2, 0.35]]],
      'legR.target': [[0, [-0.09, 0.08, 0]], [10, [-0.09, 0.3, 0.25]]],
      'footL.heelLift': [[0, 0], [10, 20]], 'spine.bend': [[0, 0], [10, 20]],
      'armR.fkUpper': [[0, [0, 0, 0]], [10, [0, 0, 60]]], 'armR.fkLower': [[0, [0, 0, 0]], [10, [0, 40, 0]]],
      'handL.curl': [[0, 0], [10, 1]], 'lookAt.weight': [[0, 1]], 'lookAt.target': [[0, [0.5, 1.6, 1]]],
      'cog.translate': [[0, [0, 0, 0]], [10, [0, -0.05, 0.02]]], 'root.translate': [[0, [0, 0, 0]], [10, [0, 0, 0.5]]],
    },
  },
  everything: {
    format: 'ico-clip', version: '1.0', name: 'everything', fps: 24, range: [0, 12], tracks: {
      'root.rotate': [[0, [0, 0, 0]], [12, [0, 45, 0], 'linear']],
      'cog.rotate': { rotInterp: 'slerp', keys: [[0, [0, 0, 0]], [12, [10, 20, 0]]] },
      'hips.rotate': [[0, [0, 0, 0]], [6, [0, 10, 5], 'bezier', [0, 0, 0], [0, 0, 0]], [12, [0, 0, 0]]],
      'hips.isolate': [[0, 0.5]], 'spine.side': [[0, 0], [12, 10]], 'spine.twist': [[0, 0], [12, -15]], 'spine.falloff': [[0, 0.5]],
      'chest.rotate': [[0, [5, 0, 0]]], 'shoulderL.rotate': [[0, [0, 0, 10]]],
      'neck.rotate': [[0, [0, 10, 0]]], 'head.follow': [[0, 1], [12, 0]],
      'armL.ikfk': [[0, 1], [6, 0.5, 'linear'], [12, 1]], 'armL.target': [[0, [0.4, 1.3, 0.3]]], 'armL.pole': [[0, [0.4, 1.3, -0.5]]],
      'armL.poleFollow': [[0, 0]], 'armL.twist': [[0, 10]], 'armL.softDistance': [[0, 0.02]], 'armL.fkUpper': [[0, [0, 0, -70]]],
      'armR.ikfk': [[0, 1]], 'armR.target': [[0, [-0.9, 1.45, 0]]], 'armR.stretch': [[0, 1]], 'armR.stretchMax': [[0, 1.1]], 'armR.space': [[0, 'world']],
      'legL.target': [[0, [0.09, 0.08, 0]], [12, [0.1, 0.15, 0.2]]], 'legL.targetRotate': [[0, [0, 0, 0]], [12, [-20, 0, 0]]],
      'footR.ballRoll': [[0, 0], [12, 25]], 'footR.toeTwist': [[0, 5]], 'legR.fkToes': [[0, [10, 0, 0]]],
      'handR.preset': [[0, 'fist']], 'handR.presetWeight': [[0, 0], [12, 1]], 'handL.spread': [[0, 1]],
      'jaw.rotate': [[0, [10, 0, 0]]], 'eyes.rotate': [[0, [0, 5, 0]]],
    },
    constraints: [{ type: 'pin', control: 'legR', range: [0, 12] }],
    export: { loop: true, events: [{ time: 0.25, name: 'step', value: 1 }] },
  },
};

export async function run(api) {
  const out = {};
  const { math } = api;

  // ---------- math ----------
  // The kernels' own bits are what the bake rests on; their distance from
  // the platform's functions is reported as a bound, since that is
  // platform-dependent.
  {
    const xs = [], ys = [];
    for (let i = -40; i <= 40; i++) xs.push(i * 0.173);
    for (let i = -20; i <= 20; i++) ys.push(i * 0.049);
    out['math.values'] = { sin: xs.map(math.sin), cos: xs.map(math.cos), atan: xs.map(math.atan), atan2: xs.map(x => math.atan2(x, 1.3)), asin: ys.map(math.asin), acos: ys.map(math.acos), exp: xs.map(x => math.exp(x * 0.5)) };
    const err = (f, g, list) => Math.max(...list.map(x => Math.abs(f(x) - g(x)) / Math.max(1, Math.abs(g(x)))));
    const worst = Math.max(err(math.sin, Math.sin, xs), err(math.cos, Math.cos, xs), err(math.atan, Math.atan, xs), err(math.asin, Math.asin, ys), err(math.acos, Math.acos, ys), err(x => math.exp(x * 0.5), x => Math.exp(x * 0.5), xs));
    out['math.agreesWithPlatform'] = worst < 1e-14 ? 'within 1e-14' : `OFF BY ${worst}`;
    const q = math.qEulerDeg([10, 20, 30]);
    out['math.euler'] = { q, back: round(math.eulerDegOf(q), 1e9), gimbal: round(math.eulerDegOf(math.qEulerDeg([0, 90, 0])), 1e9) };
  }

  // ---------- skeletons ----------
  const mod = await api.mesh();
  const anim = api.animationOf(mod);
  const meshOf = (opts) => { const s = mod.open('h.fbx', tinyHumanoid(opts).bytes); try { const e = s.export({}); return e.bytes; } finally { s.free(); } };
  const meshes = { vrm: meshOf({}), roll: meshOf({ roll: true }), mixamo: meshOf({ names: 'mixamo', roll: true }) };
  for (const [k, bytes] of Object.entries(meshes)) out[`rig.mesh.${k}`] = bytes;
  {
    const sk = api.readMeshSkeleton(meshes.roll);
    out['skeleton.read.roll'] = { names: sk.names, parents: sk.parents, bind: sk.bind };
    // The bind read off the .mesh against the bind the fixture was built with.
    const built = tinyHumanoid({ roll: true }).bones;
    let dt = 0, dq = 0;
    built.forEach((b, i) => {
      const r = sk.bind[i];
      dt = Math.max(dt, Math.hypot(r.t[0] - b.t[0], r.t[1] - b.t[1], r.t[2] - b.t[2]));
      dq = Math.max(dq, 1 - Math.abs(r.q[0] * b.q[0] + r.q[1] * b.q[1] + r.q[2] * b.q[2] + r.q[3] * b.q[3]));
    });
    out['skeleton.read.matchesFixture'] = dt < 1e-6 && dq < 1e-12 ? 'exact to f32' : `OFF: ${dt} m, ${dq}`;
    out['skeleton.locals.roll'] = api.bindLocals(sk);
    out['skeleton.notAMesh'] = caught(() => api.readMeshSkeleton(new Uint8Array([1, 2, 3])));
  }

  // ---------- roles ----------
  {
    const chain = (names) => names.map((_, i) => i - 1);
    const conventions = {
      vrm: ['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes'],
      mixamo: ['mixamorig:Hips', 'mixamorig:Spine', 'mixamorig:Spine1', 'mixamorig:Spine2', 'mixamorig:Neck', 'mixamorig:Head', 'mixamorig:LeftShoulder', 'mixamorig:LeftArm', 'mixamorig:LeftForeArm', 'mixamorig:LeftHand', 'mixamorig:LeftHandIndex1', 'mixamorig:LeftUpLeg', 'mixamorig:LeftLeg', 'mixamorig:LeftFoot', 'mixamorig:LeftToeBase'],
      mixamoImported: ['mixamorig_Hips', 'mixamorig_Spine', 'mixamorig_LeftArm', 'mixamorig_LeftForeArm', 'mixamorig_RightUpLeg'],
      unreal: ['root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head', 'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'index_01_l', 'pinky_03_r', 'thigh_r', 'calf_r', 'foot_r', 'ball_r'],
      biped: ['Bip01', 'Bip01 Pelvis', 'Bip01 Spine', 'Bip01 Spine1', 'Bip01 Neck', 'Bip01 Head', 'Bip01 L Clavicle', 'Bip01 L UpperArm', 'Bip01 L Forearm', 'Bip01 L Hand', 'Bip01 R Thigh', 'Bip01 R Calf', 'Bip01 R Foot', 'Bip01 R Toe0'],
      blender: ['hips', 'spine', 'chest', 'neck', 'head', 'shoulder.L', 'upper_arm.L', 'forearm.L', 'hand.L', 'thigh.R', 'shin.R', 'foot.R', 'toe.R'],
    };
    for (const [k, names] of Object.entries(conventions)) {
      const { roles, notes } = api.assignRoles(names, chain(names));
      out[`roles.${k}`] = { roles: Object.fromEntries(Object.entries(roles).map(([r, i]) => [r, names[i]])), notes };
    }
    const map = api.assignRoles(['Pelvis_jnt', 'Torso', 'Skull'], [-1, 0, 1], 'map: hips Pelvis_jnt\nmap: spine Torso\nmap: head Skull\n');
    out['roles.boneMap'] = map;
    out['roles.boneMap.bad'] = caught(() => api.parseRoleMap('map: elbow Torso'));
    out['roles.split'] = ['mixamorig:LeftForeArm', 'Bip01 L Hand', 'upper_arm.L', 'clavicle_l', 'Left_Thumb2', 'RightToe_End'].map(n => [n, api.splitName(n), api.roleOfName(n)]);
  }

  // ---------- skeleton checks ----------
  {
    const rigs = { vrm: api.createRig(mod, meshes.vrm, { name: 'vrm.mesh' }), roll: api.createRig(mod, meshes.roll, { name: 'roll.mesh' }), mixamo: api.createRig(mod, meshes.mixamo, { name: 'mixamo.mesh' }) };
    for (const [k, r] of Object.entries(rigs)) out[`rig.inspect.${k}`] = r.inspect();
    for (const r of Object.values(rigs)) r.free();
    // A skeleton with a missing head, one with 129 bones and one lying down.
    const sk = api.readMeshSkeleton(meshes.vrm);
    const roles = api.assignRoles(sk.names, sk.parents).roles;
    const noHead = { ...roles }; delete noHead.head;
    out['check.roleMissing'] = api.checkSkeleton(sk, noHead, 'x.mesh');
    const many = { names: Array.from({ length: 129 }, (_, i) => `bone${i}`), parents: Array.from({ length: 129 }, (_, i) => i - 1), bind: Array.from({ length: 129 }, () => sk.bind[0]) };
    out['check.tooMany'] = api.checkSkeleton(many, {}, 'x.mesh').filter(d => d.code === 'SKELETON_LIMIT');
    const longNames = { ...sk, names: sk.names.map((n, i) => (i < 2 ? `a_very_long_bone_name_that_runs_past_${i}` : n)) };
    out['check.longNames'] = api.checkSkeleton(longNames, roles, 'x.mesh').filter(d => d.code === 'SKELETON_LIMIT');
    const zUp = { ...sk, bind: sk.bind.map(b => ({ ...b, t: [b.t[0], -b.t[2], b.t[1]] })) };
    out['check.zUp'] = api.checkSkeleton(zUp, roles, 'x.mesh').filter(d => d.code === 'BIND_POSE');
    const facingBack = { ...sk, bind: sk.bind.map(b => ({ ...b, t: [-b.t[0], b.t[1], -b.t[2]] })) };
    out['check.facingBack'] = api.checkSkeleton(facingBack, roles, 'x.mesh').filter(d => d.code === 'BIND_POSE');
  }

  // ---------- the clip format ----------
  {
    out['clip.empty'] = api.writeClip(api.emptyClip({ name: 'idle', fps: 30, frames: 24, skeleton: 'hero.mesh' }));
    const read = api.readClip(CLIPS.everything);
    out['clip.read.everything'] = read;
    const text = api.writeClip(read.clip);
    out['clip.write.everything'] = text;
    const again = api.readClip(text);
    out['clip.roundtrip'] = api.writeClip(again.clip) === text && again.diagnostics.length === 0 ? 'stable' : 'CHANGED';
    out['clip.readBytes'] = api.writeClip(api.readClip(api.utf8Encode(text)).clip) === text ? 'same' : 'CHANGED';
    const bad = (patch) => api.readClip({ format: 'ico-clip', version: '1.0', name: 'b', fps: 30, range: [0, 9], tracks: {}, ...patch }).diagnostics;
    // The parser's own words differ by engine, so only the clip's part is pinned.
    out['clip.diag.notJSON'] = api.readClip('{nope').diagnostics.map(d => ({ ...d, message: d.message.replace(/JSON: .*/, 'JSON: <the parser\'s message>') }));
    out['clip.diag.format'] = bad({ format: 'clip' });
    out['clip.diag.version'] = bad({ version: '2.0' });
    out['clip.diag.minor'] = bad({ version: '1.3' });
    out['clip.diag.rate'] = bad({ fps: 29.97 });
    out['clip.diag.range'] = bad({ range: [5, 2] });
    out['clip.diag.unknownControl'] = bad({ tracks: { 'arml.target': [[0, [0, 0, 0]]], 'armL.reach': [[0, 1]], 'tail.rotate': [[0, [0, 0, 0]]] } });
    out['clip.diag.keys'] = bad({ tracks: { 'armL.ikfk': [[0.5, 1], [2, 3]], 'spine.bend': [[0, 'x']], 'armL.target': [[0, [1, 2]]], 'hips.isolate': [[0, 0], [0, 1]], 'armL.space': [[0, 'moon']], 'cog.translate': [[0, [0, 0, 0], 'cubic']] } });
    out['clip.diag.bezier'] = bad({ tracks: { 'spine.bend': [[0, 0, 'bezier']] } });
    out['clip.diag.pins'] = bad({ constraints: [{ type: 'pin', control: 'tail', range: [0, 3] }, { type: 'aim', control: 'head', range: [0, 3] }, { type: 'pin', control: 'footL', range: [8, 20] }] });
    out['clip.diag.later'] = bad({ layers: [{ name: 'add' }], props: [{}] });
    out['clip.diag.export'] = bad({ export: { loop: 'yes', rootMotion: { up: true }, wobble: 1 } });
    // The evaluator: auto (clamped), linear, step, bezier, slerp, enums, holds.
    const ev = api.evaluator(read.clip);
    out['clip.eval'] = [0, 3, 6, 9, 12, 15].map(f => ({
      f, isolate: ev.value('hips.isolate', f), side: ev.value('spine.side', f), ikfk: ev.value('armL.ikfk', f), hips: round(ev.value('hips.rotate', f), 1e9),
      cog: round(ev.rot('cog.rotate', f), 1e12), preset: ev.value('handR.preset', f), weight: ev.value('handR.presetWeight', f), rest: ev.value('legL.softDistance', f),
    }));
    out['controls.tracks'] = api.allTracks();
    out['controls.suggest'] = ['arml.target', 'armL.targt', 'spine.bnd', 'nothing.at.all'].map(t => [t, api.suggest(t)]);
  }

  // ---------- the solver, the bake and venus's pose ----------
  for (const [k, bytes] of Object.entries(meshes)) {
    const rig = api.createRig(mod, bytes, { name: `${k}.mesh` });
    for (const [name, json] of Object.entries(CLIPS)) {
      const { clip } = api.readClip(json);
      const b = rig.bake(clip);
      out[`rig.bake.${k}.${name}.diagnostics`] = b.diagnostics;
      if (!b.ok) continue;
      out[`rig.bake.${k}.${name}.fbx`] = b.fbx;
      out[`rig.bake.${k}.${name}.anim`] = b.bytes;
      out[`rig.bake.${k}.${name}.report`] = { name: b.name, fileName: b.fileName, resource: b.resource, lines: b.lines, warnings: b.warnings, events: b.events };
      // venus's sampler on the .anim against the solver, at every frame.
      const file = anim.openFile(b.bytes);
      let worst = 0;
      for (let f = clip.range[0]; f <= clip.range[1]; f++) {
        const mine = rig.pose(clip, f).P;
        worst = Math.max(worst, gap(venusJoints(file.pose(rig.file, (f - clip.range[0]) / clip.fps), rig.skeleton), mine));
      }
      file.free();
      out[`rig.venus.${k}.${name}`] = worst < 1e-4 ? 'every joint within 0.1 mm' : `OFF BY ${worst} m`;
      // `ico anim` on the take writes the same .anim.
      const source = mod.open(`${clip.name}.fbx`, b.fbx, { clip: true });
      const e = anim.export(source, rig.exportParams(clip));
      out[`rig.parity.anim.${k}.${name}`] = same(e.bytes, b.bytes);
      e.free(); source.free();
    }
    rig.free();
  }

  // The IK end lands on its target, and the rest clip is the bind pose.
  {
    const rig = api.createRig(mod, meshes.roll, { name: 'roll.mesh' });
    const { clip } = api.readClip(CLIPS.reach);
    const p = rig.pose(clip, 10);
    const hand = p.P[rig.roles.leftHand], target = [0.35, 1.2, 0.85];
    out['rig.ik.reaches'] = Math.hypot(hand[0] - target[0], hand[1] - target[1], hand[2] - target[2]) < 1e-9 ? 'on target' : `OFF: ${hand}`;
    const rest = rig.bake(api.readClip(CLIPS.rest).clip);
    const file = anim.openFile(rest.bytes);
    const dq = file.pose(rig.file, 0);
    let off = 0;
    for (let i = 0; i < rig.skeleton.names.length; i++) off = Math.max(off, Math.abs(dq[i * 8 + 3] - 1), ...[0, 1, 2, 4, 5, 6, 7].map(j => Math.abs(dq[i * 8 + j])));
    file.free();
    out['rig.rest.identity'] = off < 1e-6 ? 'the bind pose' : `OFF BY ${off}`;
    // Diagnostics, merged per code and control over frames.
    const probe = (tracks, extra = {}) => rig.check(api.readClip({ format: 'ico-clip', version: '1.0', name: 'd', fps: 30, range: [0, 5], tracks, ...extra }).clip).diagnostics;
    out['rig.diag.unreachable'] = probe({ 'armL.ikfk': [[0, 1]], 'armL.target': [[0, [1.5, 1.45, 0]]] });
    out['rig.diag.overStretch'] = probe({ 'armL.ikfk': [[0, 1]], 'armL.target': [[0, [1.2, 1.45, 0]]], 'armL.stretch': [[0, 1]] });
    out['rig.diag.jointLimit'] = probe({ 'armL.ikfk': [[0, 1]], 'armL.target': [[0, [0.2, 1.45, 0.02]]], 'armR.fkLower': [[0, [0, -40, 0]]] });
    // A pole on the shoulder-to-target line, past the target.
    const shoulder = rig.pose(api.readClip(CLIPS.rest).clip, 0).P[rig.roles.leftUpperArm], aim = [0.6, 1.45, 0.1];
    const onLine = aim.map((v, i) => v + (v - shoulder[i]));
    out['rig.diag.poleOnLine'] = probe({ 'armL.ikfk': [[0, 1]], 'armL.target': [[0, aim]], 'armL.pole': [[0, onLine]] });
    out['rig.diag.footSlide'] = probe({ 'cog.translate': [[0, [0, 0, 0]], [5, [0, 0, 0.6]]], 'root.translate': [[0, [0, 0, 0]], [5, [0, 0, 1]]] }, { constraints: [{ type: 'pin', control: 'legL', range: [0, 5] }] });
    out['rig.diag.ground'] = probe({ 'legL.target': [[0, [0.09, -0.1, 0]]] });
    out['rig.diag.spacePop'] = probe({ 'armL.ikfk': [[0, 1]], 'armL.target': [[0, [0.4, 1.3, 0.3]]], 'armL.space': [[0, 'root'], [3, 'world']], 'root.translate': [[0, [0, 0, 1]]] });
    out['rig.diag.strict'] = rig.bake(api.readClip({ format: 'ico-clip', version: '1.0', name: 'd', fps: 30, range: [0, 2], tracks: { 'armL.ikfk': [[0, 1]], 'armL.target': [[0, [1.5, 1.45, 0]]] } }).clip, {}, { strict: true }).ok;
    out['rig.merge'] = api.mergeFindings([
      { code: 'IK_UNREACHABLE', control: 'armL', frame: 1, amount: 0.1 }, { code: 'IK_UNREACHABLE', control: 'armL', frame: 2, amount: 0.3 },
      { code: 'IK_UNREACHABLE', control: 'armL', frame: 5, amount: 0.2 }, { code: 'POLE_FLIP', control: 'legR', frame: 3, amount: 170, onLine: false },
    ]);
    out['rig.overrides'] = rig.exportParams(api.readClip(CLIPS.everything).clip, { loop: false, mirror: true });

    // ---------- the verbs ----------
    const ops = [
      { op: 'setPose', frame: 0, pose: 'idle' },
      { op: 'reach', limb: 'armL', frame: 15, position: [0.3, 1.3, 0.35] },
      { op: 'handPose', hand: 'handL', frame: 15, preset: 'point' },
      { op: 'lookAt', range: [0, 29], target: [0.3, 1.3, 0.6] },
      { op: 'plantFoot', foot: 'footL', range: [0, 29] },
      { op: 'rollFoot', foot: 'footR', frame: 20, heelLift: 10, ballRoll: 5 },
      { op: 'bendSpine', frame: 15, bend: 10, isolate: true },
      { op: 'key', track: 'jaw.rotate', frame: 10, value: [8, 0, 0], interp: 'linear' },
      { op: 'matchIkFk', limb: 'armR', frame: 25, direction: 'ikToFk' },
      { op: 'matchIkFk', limb: 'legR', frame: 28, direction: 'fkToIk' },
      { op: 'hold', range: [20, 25], controls: ['spine'] },
      { op: 'setExport', loop: true, events: [{ time: 0.5, name: 'point' }] },
      { op: 'clean' },
    ];
    const start = api.emptyClip({ name: 'wave', fps: 30, frames: 30, skeleton: 'roll.mesh' });
    const v = api.applyOps(start, ops, rig);
    out['verbs.wave.clip'] = api.writeClip(v.clip);
    out['verbs.wave.diagnostics'] = v.diagnostics;
    const wave = rig.bake(v.clip);
    out['verbs.wave.bake'] = { ok: wave.ok, diagnostics: wave.diagnostics };
    out['verbs.wave.anim'] = wave.bytes;
    // matchIkFk keeps the limb where it was.
    const before = rig.pose(start, 25).P[rig.roles.rightHand];
    const matched = api.applyOps(start, [{ op: 'matchIkFk', limb: 'armR', frame: 25, direction: 'ikToFk' }], rig).clip;
    const after = rig.pose(matched, 25).P[rig.roles.rightHand];
    out['verbs.matchIkFk.holds'] = Math.hypot(before[0] - after[0], before[1] - after[1], before[2] - after[2]) < 1e-6 ? 'no pop' : `MOVED ${after}`;
    out['verbs.moveBody'] = api.writeClip(api.applyOps(start, [{ op: 'moveBody', range: [0, 29], path: [[0, 0], [0, 1], [1, 2]] }]).clip);
    out['verbs.retime'] = api.writeClip(api.applyOps(v.clip, [{ op: 'retime', range: [0, 15], scale: 2 }]).clip);
    out['verbs.poses'] = Object.keys(api.POSES).map(p => [p, rig.check(api.applyOps(start, [{ op: 'setPose', frame: 0, pose: p }], rig).clip).diagnostics]);
    const fails = [
      [{ op: 'mirror' }], [{ op: 'fly' }], [{ op: 'reach', limb: 'tail', frame: 0, position: [0, 0, 0] }],
      [{ op: 'reach', limb: 'armL', frame: 1.5, position: [0, 0, 0] }], [{ op: 'key', track: 'spine.bend', frame: 0, value: 'x' }],
      [{ op: 'setPose', frame: 0, pose: 'dab' }], [{ op: 'plantFoot', foot: 'footL', range: [5, 2] }],
      [{ op: 'key', track: 'hips.isolate', frame: 0, value: 2 }], [{ op: 'setRange', range: [0, 9], fps: 29.97 }],
      [{ op: 'setPose', frame: 0, pose: 'idle' }, { op: 'reach', limb: 'armL', frame: 3 }, { op: 'clean' }],
    ];
    out['verbs.errors'] = fails.map(o => api.applyOps(start, o).diagnostics);
    out['verbs.notAList'] = api.applyOps(start, { op: 'key' }).diagnostics;
    out['verbs.needsRig'] = api.applyOps(start, [{ op: 'matchIkFk', limb: 'armL', frame: 0, direction: 'fkToIk' }]).diagnostics;
    rig.free();
  }

  // ---------- the page's arithmetic: the sample, the poser, the handles ----------
  {
    // The sample character's skeleton is the test humanoid's.
    const built = tinyHumanoid({}).bones;
    const sample = api.HUMANOID.map(([role, , parent, t]) => ({ role, parent: api.HUMANOID.findIndex(r => r[0] === parent), t }));
    out['page.sample.skeletonIsFixture'] = same(sample, built.map(b => ({ role: b.role, parent: b.parent, t: b.t }))) ? 'same table' : 'DIFFERS';
    const fbx = api.sampleCharacterFBX();
    out['page.sample.fbx'] = fbx;
    out['page.sample.deterministic'] = same(Array.from(fbx), Array.from(api.sampleCharacterFBX())) ? 'same bytes' : 'DIFFERS';
    const src = mod.open(api.SAMPLE_NAME, fbx);
    let meshBytes, arrays;
    try { meshBytes = src.export({}).bytes; } finally { src.free(); }
    out['page.sample.mesh'] = meshBytes;
    const file = mod.openFile(meshBytes);
    try { arrays = file.arrays(); out['page.sample.counts'] = file.counts(); } finally { file.free(); }
    const poser = api.createPoser(meshBytes, { name: 'mannequin.mesh', arrays });
    out['page.sample.roles'] = Object.keys(poser.roles).length;
    out['page.sample.diagnostics'] = poser.diagnostics;
    out['page.sample.pivots'] = round(Object.values(poser.pivots).map(p => [p.heel, p.ball, p.tip]), 1e4);

    // The poser agrees with the rig's own solve, and the rest skins to nothing.
    const rig = api.createRig(mod, meshBytes, { name: 'mannequin.mesh' });
    const idle = api.applyOps(api.emptyClip({ name: 'idle', fps: 30, frames: 10 }), [{ op: 'setPose', frame: 0, pose: 'idle' }, { op: 'reach', limb: 'armL', frame: 9, position: [0.35, 1.2, 0.3] }], rig).clip;
    const session = poser.session(idle);
    out['page.poser.matchesRig'] = gap(session.pose(9).P, rig.pose(idle, 9).P) === 0 ? 'identical' : 'DIFFERS';
    out['page.poser.check'] = poser.check(idle).diagnostics;
    const rest = session.pose(0) && poser.session(api.emptyClip({ name: 'rest', fps: 30, frames: 1 })).pose(0);
    const dq0 = api.skinPose(rest, poser.solver.rest);
    out['page.skin.rest'] = Array.from(dq0).every((x, i) => Math.abs(x - (i % 8 === 3 ? 1 : 0)) < 1e-6) ? 'identity' : 'NOT IDENTITY';
    // A posed frame's dual quaternions carry each bone's rest joint to its posed place.
    const posed = session.pose(9), dq = api.skinPose(posed, poser.solver.rest);
    let far = 0;
    posed.P.forEach((p, i) => {
      const o = i * 8, r = [dq[o], dq[o + 1], dq[o + 2], dq[o + 3]], d = [dq[o + 4], dq[o + 5], dq[o + 6], dq[o + 7]];
      const t = api.math.qmul(d, api.math.qconj(r)).slice(0, 3).map(x => 2 * x);
      const q = api.math.add(api.math.qrot(r, poser.solver.rest.P0[i]), t);
      far = Math.max(far, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]));
    });
    out['page.skin.joints'] = far < 1e-5 ? 'within 0.01 mm' : `OFF BY ${far}`;

    // The handles on a frame, and the keys a drag writes.
    const ctx = { poser, pose: posed, ev: session.ev, frame: 9 };
    const list = api.handlesOf(ctx);
    out['page.handles.ids'] = list.map(h => `${h.id}:${h.shape}:${h.move || '-'}:${h.rotate || '-'}`);
    out['page.handles.at'] = round(list.map(h => h.at), 1e4);
    const H = (id) => list.find(h => h.id === id);
    out['page.handles.moveTarget'] = api.moveOps(ctx, H('armL.target'), [0.1, 0, 0]);
    out['page.handles.moveCog'] = api.moveOps(ctx, H('cog'), [0, -0.1, 0]);
    out['page.handles.movePole'] = api.moveOps(ctx, H('armL.pole'), [0, 0, -0.1]);
    out['page.handles.moveLookAt'] = api.moveOps(ctx, H('lookAt'), [0, 0.2, 0]);
    out['page.handles.rotateFk'] = api.rotateOps(ctx, H('armR.fkUpper'), [0, 0, 1], 30 * Math.PI / 180);
    out['page.handles.rotateSpine'] = api.rotateOps(ctx, H('spine'), [1, 0, 0], 10 * Math.PI / 180);
    out['page.handles.rotateHead'] = api.rotateOps(ctx, H('head'), [0, 1, 0], 20 * Math.PI / 180);
    // A turn about a world axis, keyed, turns the bone by that much in the world.
    {
      const h = H('armR.fkUpper'), R = poser.roles.rightUpperArm;
      const turned = api.applyOps(idle, api.rotateOps(ctx, h, [0, 0, 1], 30 * Math.PI / 180)).clip;
      const W0 = posed.W[R], W1 = poser.session(turned).pose(9).W[R];
      const want = api.math.qmul(api.math.qaxis([0, 0, 1], 30 * Math.PI / 180), W0);
      out['page.handles.rotateExact'] = 1 - Math.abs(want[0] * W1[0] + want[1] * W1[1] + want[2] * W1[2] + want[3] * W1[3]) < 1e-8 ? '30° about world Z' : `OFF: ${W1}`;
      // A move of the IK target moves the wrist by the drag.
      const moved = api.applyOps(idle, api.moveOps(ctx, H('armL.target'), [0.05, 0, 0])).clip;
      const a = posed.limbs.armL.ik.target, b = poser.session(moved).pose(9).limbs.armL.ik.target;
      out['page.handles.moveExact'] = Math.abs(b[0] - a[0] - 0.05) < 1e-4 && Math.abs(b[1] - a[1]) < 1e-4 && Math.abs(b[2] - a[2]) < 1e-4 ? '5 cm along X' : `OFF: ${a} → ${b}`;
    }
    out['page.handles.gizmo'] = round(['world', 'parent', 'local'].map(m => api.gizmoFrame(ctx, H('armR.fkLower'), m)), 1e6);
    out['page.handles.lines'] = api.boneLines(posed, poser.solver.parents).length;

    // The verbs the page's timeline writes.
    const keyed = api.applyOps(idle, [
      { op: 'key', track: 'spine.bend', frame: 3, value: 10 },
      { op: 'key', track: 'spine.bend', frame: 6, value: -5 },
      { op: 'moveKey', track: 'spine.bend', frame: 3, to: 4 },
      { op: 'setInterp', track: 'spine.bend', frame: 4, interp: 'bezier', tangents: [0, 2] },
      { op: 'setInterp', control: 'armL', frame: 9, interp: 'linear' },
      { op: 'rename', name: 'idle reach' },
    ], rig);
    out['page.verbs.clip'] = api.writeClip(keyed.clip);
    out['page.verbs.diagnostics'] = keyed.diagnostics;
    out['page.verbs.replace'] = api.applyOps(keyed.clip, [{ op: 'moveKey', track: 'spine.bend', frame: 4, to: 6 }]).diagnostics;
    out['page.verbs.deleteControl'] = Object.keys(api.applyOps(keyed.clip, [{ op: 'deleteKey', control: 'armL', frame: 9 }]).clip.tracks).filter(t => t.startsWith('armL.'));
    out['page.verbs.errors'] = [
      [{ op: 'deleteKey', track: 'spine.bend', frame: 7 }],
      [{ op: 'moveKey', track: 'spine.bend', frame: 7, to: 8 }],
      [{ op: 'setInterp', track: 'armL.ikfk', frame: 0, interp: 'linear' }],
      [{ op: 'setInterp', track: 'spine.bend', frame: 4, interp: 'linear', tangents: [0, 0] }],
      [{ op: 'setInterp', track: 'spine.bend', frame: 4, interp: 'bezier', tangents: [0] }],
      [{ op: 'rename', name: '' }],
    ].map(o => api.applyOps(keyed.clip, o).diagnostics);
    // A switch either way holds the hand and the foot where they were.
    const hand = (c) => poser.session(c).pose(5).P[poser.roles.leftHand], foot = (c) => poser.session(c).pose(5).P[poser.roles.leftFoot];
    const toIk = api.applyOps(idle, [{ op: 'matchIkFk', limb: 'armL', frame: 5, direction: 'ikToFk' }], rig).clip;
    const toFk = api.applyOps(idle, [{ op: 'matchIkFk', limb: 'legL', frame: 5, direction: 'fkToIk' }], rig).clip;
    out['page.switch.noPop'] = gap([hand(idle), foot(idle)], [hand(toIk), foot(toFk)]) < 1e-3 ? 'under 1 mm' : `MOVED ${gap([hand(idle), foot(idle)], [hand(toIk), foot(toFk)])}`;
    rig.free();
  }
  return out;
}
