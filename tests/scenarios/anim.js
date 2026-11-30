// Golden scenarios for the Animation Importer: the harness's animated
// fixtures through mesh.wasm's animation half (venus's sampler, clip writer,
// loader and pose), and the DOM-free helpers the page and `ico anim` share.
// `anim.export.<fixture>.default` digests are the cross-repo byte gate:
// venus's engine/anim_export/tests/fixtures.rs pins the same strings for the
// same files.
import { tinyFBX, digest } from '../lib/harness.js';

const same = (a, b) => {
  if (!a || !b || a.length !== b.length) return `LENGTH ${a && a.length} vs ${b && b.length}`;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `DIFFERS at ${i}: ${a[i]} vs ${b[i]}`;
  return 'identical';
};

// Two arrays equal within `tol` (quantised tracks that differ in their
// extents decode a hair apart), or where they first are not.
const close = (a, b, tol = 1e-5) => {
  if (!a || !b || a.length !== b.length) return `LENGTH ${a && a.length} vs ${b && b.length}`;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > tol) return `DIFFERS at ${i}: ${a[i]} vs ${b[i]}`;
  return 'close';
};

function caught(fn) {
  try { fn(); return 'no error'; } catch (e) { return String(e.message || e); }
}

export async function run(api) {
  const out = {};
  out['mesh.wasm'] = api.wasmBytes();
  out['anim.params.default'] = api.defaultAnimParams();
  out['anim.constants'] = { ANIM_PARAMS_SIZE: api.ANIM_PARAMS_SIZE, MAX_EVENTS: api.MAX_EVENTS, ROOT_LANES: api.ROOT_LANES, ADDITIVE: api.ADDITIVE, LOOP_FRAMES: api.LOOP_FRAMES };

  const mod = await api.mesh();
  const anim = api.animationOf(mod);

  // The skinned cube with a take (the tip turns 0 -> 90 degrees about Z
  // over one second, two linear keys, 30 fps) through the sampler and the
  // clip writer, for the file's own skin; the pose is the engine's own
  // sampler, hierarchy pass and dual quaternions.
  const animBytes = tinyFBX({ skinned: true, animated: true });
  const plainBytes = tinyFBX();
  const animSource = mod.open('tiny-anim.fbx', animBytes);
  out['anim.stacks.tiny-anim.fbx'] = anim.stacks(animSource);
  out['anim.stacks.tiny.fbx'] = anim.stacks(mod.open('tiny.fbx', plainBytes));
  const a = anim.export(animSource);
  out['anim.export.tiny-anim.default'] = a.bytes;
  out['anim.export.tiny-anim.report'] = { report: a.report, lines: a.lines, warnings: a.warnings };
  out['anim.export.tiny-anim.header'] = a.header;
  out['anim.export.tiny-anim.pose'] = { t0: a.pose(0), t05: a.pose(0.5), t1: a.pose(1) };
  out['anim.export.tiny-anim.rate'] = a.rate;
  const a15 = anim.export(animSource, { fps: 15, loop: true });
  out['anim.export.tiny-anim.fps15loop'] = { report: a15.report, lines: a15.lines, rate: a15.rate, bytes: digest(a15.bytes) };
  a15.free();
  // 'file' is the default, spelled out: the same bytes.
  const aFile = anim.export(animSource, { fps: 'file' });
  out['anim.export.tiny-anim.fileRate'] = { rate: aFile.rate, same: same(aFile.bytes, a.bytes) };
  aFile.free();
  out['anim.export.tiny-anim.names'] = { name: a.name, fileName: a.fileName, resource: a.resource };
  out['anim.errors.fps'] = caught(() => anim.export(animSource, { fps: 'sometimes' }));
  out['anim.errors.fpsAuto'] = caught(() => anim.export(animSource, { fps: 'auto' }));
  // The exported mesh as the skeleton: the same bones, the same clip.
  const meshFile = mod.openFile(animSource.export().bytes);
  const aMesh = anim.export(animSource, { skeleton: meshFile.handle });
  out['anim.export.tiny-anim.meshSkeleton'] = same(aMesh.bytes, a.bytes);
  aMesh.free();
  // The clip read back as a file, and posed on that mesh.
  const clip = anim.openFile(a.bytes);
  out['anim.file.info'] = clip.info;
  out['anim.file.boneNames'] = clip.boneNames();
  out['anim.file.name'] = clip.name();
  out['anim.file.resource'] = [clip.resource('tiny-anim.anim'), clip.resource()];
  out['anim.file.pose'] = same(clip.pose(meshFile, 0.5), a.pose(0.5));
  out['anim.file.header'] = same(api.utf8Encode(clip.header()), api.utf8Encode(a.header));
  clip.free();
  meshFile.free();
  // A rig with no L/R pair mirrors in place and says so.
  const aMirror = anim.export(animSource, { mirror: true });
  out['anim.export.tiny-anim.mirror.warns'] = { report: aMirror.report.mirror, line: aMirror.lines.find(l => l.startsWith('Mirror:')), pose: aMirror.pose(1) };
  aMirror.free();
  // Where the take cycles: a one-way turn does not.
  out['anim.suggestLoop.tiny-anim'] = anim.suggestLoop(animSource);
  out['anim.errors.noStack'] = caught(() => anim.export(animSource, { stack: 3 }));
  out['anim.errors.noSkin'] = caught(() => anim.export(mod.open('tiny.fbx', plainBytes)));
  out['anim.errors.loopFrame'] = caught(() => anim.export(animSource, { loopFrame: 'sometimes' }));
  out['anim.errors.notAClip'] = caught(() => anim.openFile(animBytes));

  // The sniff: a clip, a mesh, an FBX, by bytes and by name.
  out['clips.isAnimFile'] = {
    clip: api.isAnimFile('x.bin', a.bytes), named: api.isAnimFile('walk.anim', new Uint8Array(2)),
    mesh: api.isAnimFile('x.bin', animSource.export().bytes), fbx: api.isAnimFile('tiny.fbx', animBytes),
    v1: api.isAnimFile('x', api.utf8Encode('ANIM\u0001\u0000\u0000\u0000')), meshIsMesh: api.isMeshFile('x.bin', a.bytes),
  };
  a.free();
  animSource.free();

  // The cycle: a symmetric rig whose root travels and yaws over two seconds
  // while the arms swing in antiphase with a one-second period — every op
  // has something to do. The bytes of each are the cross-repo gate venus's
  // engine/anim_export/tests/fixtures.rs pins (`tiny_cycle_*`).
  const cycleBytes = tinyFBX({ cycle: true });
  const cycle = mod.open('tiny-cycle.fbx', cycleBytes);
  out['anim.stacks.tiny-cycle.fbx'] = anim.stacks(cycle);
  const summary = (e) => ({ report: e.report, lines: e.lines, warnings: e.warnings });
  const c0 = anim.export(cycle);
  out['anim.export.tiny-cycle.default'] = c0.bytes;
  out['anim.export.tiny-cycle.report'] = summary(c0);
  out['anim.export.tiny-cycle.header'] = c0.header;
  out['anim.export.tiny-cycle.pose'] = { t0: c0.pose(0), t05: c0.pose(0.5), t1: c0.pose(1), t2: c0.pose(2) };
  out['anim.export.tiny-cycle.events.none'] = c0.events;
  out['anim.export.tiny-cycle.rootMotion.none'] = c0.rootMotion;
  // Trim: frame 0 lands on the range's start.
  const cRange = anim.export(cycle, { range: [0.5, 1.5] });
  out['anim.export.tiny-cycle.range'] = cRange.bytes;
  out['anim.export.tiny-cycle.range.report'] = summary(cRange);
  out['anim.export.tiny-cycle.range.pose0'] = close(cRange.pose(0), c0.pose(0.5));
  cRange.free();
  // A start f32 cannot hold: the params carry seconds as f64, so the bytes
  // are venus-mesh-tool's (an f32 block wrote 9b4c2342 here).
  const cInexact = anim.export(cycle, { range: [0.1, 1.1] });
  out['anim.export.tiny-cycle.rangeInexact'] = cInexact.bytes;
  cInexact.free();
  // A loop: the arms' one-second period closes it on the take's last frame.
  const cLoop = anim.export(cycle, { loop: true });
  out['anim.export.tiny-cycle.loop'] = cLoop.bytes;
  out['anim.export.tiny-cycle.loop.report'] = summary(cLoop);
  cLoop.free();
  // A blend closes the loop without a frame.
  const cBlend = anim.export(cycle, { range: [0, 1.2], loop: true, loopBlend: 0.3 });
  out['anim.export.tiny-cycle.loopBlend'] = cBlend.bytes;
  out['anim.export.tiny-cycle.loopBlend.report'] = summary(cBlend);
  cBlend.free();
  // Mirror: one pair, the root in place.
  const cMirror = anim.export(cycle, { mirror: true });
  out['anim.export.tiny-cycle.mirror'] = cMirror.bytes;
  out['anim.export.tiny-cycle.mirror.report'] = summary(cMirror);
  out['anim.export.tiny-cycle.mirror.pose'] = { t1: cMirror.pose(1), t2: cMirror.pose(2) };
  cMirror.free();
  // Additive over the first frame and over the bind pose; the pose is the
  // clip composed over its reference, the source again.
  const cFirst = anim.export(cycle, { additive: 'first' });
  out['anim.export.tiny-cycle.additiveFirst'] = cFirst.bytes;
  out['anim.export.tiny-cycle.additiveFirst.header'] = cFirst.header;
  out['anim.export.tiny-cycle.additiveFirst.pose'] = { t1: cFirst.pose(1), close: close(cFirst.pose(1), c0.pose(1)) };
  cFirst.free();
  const cBind = anim.export(cycle, { additive: 'bind' });
  out['anim.export.tiny-cycle.additiveBind'] = cBind.bytes;
  out['anim.export.tiny-cycle.additiveBind.report'] = summary(cBind);
  cBind.free();
  // Root motion: xz alone, then everything, then from a named bone.
  const cXZ = anim.export(cycle, { rootMotion: { xz: true } });
  out['anim.export.tiny-cycle.rootXZ'] = cXZ.bytes;
  out['anim.export.tiny-cycle.rootXZ.rootMotion'] = cXZ.rootMotion;
  cXZ.free();
  const cRoot = anim.export(cycle, { rootMotion: { xz: true, y: true, yaw: true }, loop: true });
  out['anim.export.tiny-cycle.rootAll'] = cRoot.bytes;
  out['anim.export.tiny-cycle.rootAll.rootMotion'] = cRoot.rootMotion;
  out['anim.export.tiny-cycle.rootAll.report'] = summary(cRoot);
  out['anim.export.tiny-cycle.rootAll.pose'] = cRoot.pose(2);
  // The preview puts the root motion back: the sample at a time, lerped
  // between keyframes, and the pose with `T(d) · R_y(yaw)` applied after
  // every bone. At the end of the take the root has travelled to (0, 0, 2)
  // and turned 90° (arm_L sits at (1, 1, 0) in the rig: turned about +Y it
  // faces −Z, so its posed point lands near (0, 1, 2 − 1)).
  {
    const fps = cRoot.report.fps;
    out['rootPose.at'] = { t0: api.rootMotionAt(cRoot.rootMotion, fps, 0), mid: api.rootMotionAt(cRoot.rootMotion, fps, 1 + 0.5 / fps), end: api.rootMotionAt(cRoot.rootMotion, fps, 2), past: api.rootMotionAt(cRoot.rootMotion, fps, 9) };
    out['rootPose.dq'] = api.rootDQ([1, 2, 3, Math.PI / 2]);
    const identity = new Float32Array([0, 0, 0, 1, 0, 0, 0, 0]);
    const moved = api.applyRootMotion(identity, [1, 2, 3, Math.PI / 2]);
    out['rootPose.applyIdentity'] = { dq: moved, point: api.transformPoint(moved.subarray(0, 4), moved.subarray(4, 8), [1, 0, 0]) };
    const end = api.rootMotionAt(cRoot.rootMotion, fps, 2);
    const posed = api.applyRootMotion(cRoot.pose(2), end);
    out['rootPose.applied'] = posed;
    out['rootPose.applied.armL'] = api.transformPoint(posed.subarray(8, 12), posed.subarray(12, 16), [1, 1, 0]);
    out['rootPose.applied.length'] = `${posed.length} = ${cRoot.pose(2).length}`;
  }
  const cBone = anim.export(cycle, { rootMotion: { xz: true, y: false, yaw: true }, rootBone: 'arm_L' });
  out['anim.export.tiny-cycle.rootBone'] = cBone.bytes;
  out['anim.export.tiny-cycle.rootBone.report'] = summary(cBone);
  cBone.free();
  // Retarget: the take onto the rig at twice its size, facing the other way,
  // through its skin's rest, its joint orients, a frame, and the .mesh of the
  // source rig. The target keeps its lengths and the travel comes doubled.
  {
    const big = mod.openFile(cycle.export({ scale: 2, axes: '-x y -z' }).bytes);
    const own = mod.openFile(cycle.export().bytes);
    const to = { skeleton: big.handle, target: 'big.mesh' };
    const skin = anim.export(cycle, { ...to, retargetFrom: 'skin' });
    out['anim.export.tiny-cycle.retarget'] = skin.bytes;
    out['anim.export.tiny-cycle.retarget.summary'] = { name: skin.name, fileName: skin.fileName, lines: skin.lines, warnings: skin.warnings };
    const joints = anim.export(cycle, { ...to, retargetFrom: 'joint_orient' });
    out['anim.export.tiny-cycle.retargetJoints'] = joints.bytes;
    const frame = anim.export(cycle, { ...to, retargetFrom: 'frame 15' });
    out['anim.export.tiny-cycle.retargetFrame'] = frame.bytes;
    const other = mod.open('rest.fbx', cycleBytes);
    const viaFile = anim.export(cycle, { ...to, retargetFrom: 'skin', rest: other });
    const viaMesh = anim.export(cycle, { ...to, retargetFrom: 'skin', rest: { handle: own.handle, isMesh: true } });
    out['anim.export.tiny-cycle.retarget.rest'] = { file: same(viaFile.bytes, skin.bytes), mesh: close(viaMesh.pose(1), skin.pose(1)) };
    // A bone map: a bone left out, the arms swapped, the facing given.
    const mapText = '# the left arm on the right, the left held at rest\nmap: arm_L arm_R\nmap: - arm_L\nfacing: 180 # they face opposite ways\n';
    const mapped = anim.export(cycle, { ...to, retargetFrom: 'skin', boneMap: mapText });
    out['anim.export.tiny-cycle.retargetMap'] = mapped.bytes;
    out['anim.export.tiny-cycle.retargetMap.lines'] = { lines: mapped.lines.filter(l => l.startsWith('Retarget')), warnings: mapped.warnings };
    mapped.free();
    // Off, the clip is today's, the new params present or not.
    const off = anim.export(cycle, { skeleton: own.handle, retargetFrom: null, rest: null, groundContact: false });
    out['anim.export.tiny-cycle.retarget.off'] = same(off.bytes, c0.bytes);
    out['anim.suggestLoop.tiny-cycle.retarget'] = anim.suggestLoop(cycle, { ...to, retargetFrom: 'skin', rootMotion: { xz: true, yaw: true } });
    out['anim.errors.retarget'] = {
      word: caught(() => anim.export(cycle, { ...to, retargetFrom: 'hero.mesh' })),
      self: caught(() => anim.export(cycle, { retargetFrom: 'skin' })),
      restAlone: caught(() => anim.export(cycle, { ...to, rest: other })),
      contactAlone: caught(() => anim.export(cycle, { ...to, groundContact: true })),
      frameRest: caught(() => anim.export(cycle, { ...to, retargetFrom: 'frame 1', rest: other })),
      mapAlone: caught(() => anim.export(cycle, { ...to, boneMap: 'map: a b' })),
      mapLine: caught(() => anim.export(cycle, { ...to, retargetFrom: 'skin', boneMap: 'map: arm_L arm_R\nmap: arm_L\n' })),
      mapTwice: caught(() => anim.export(cycle, { ...to, retargetFrom: 'skin', boneMap: 'map: arm_L arm_R\nmap: arm_L arm_L\n' })),
      framePast: caught(() => anim.export(cycle, { ...to, retargetFrom: 'frame 900' })),
      meshJoints: caught(() => anim.export(cycle, { ...to, retargetFrom: 'joint_orient', rest: { handle: own.handle, isMesh: true } })),
      noSkin: caught(() => anim.export(cycle, { ...to, retargetFrom: 'skin', rest: mod.open('tiny.fbx', plainBytes) })),
    };
    for (const e of [skin, joints, frame, viaFile, viaMesh, off]) e.free();
    other.free(); big.free(); own.free();
  }
  // A name, and events with and without ids.
  const cNamed = anim.export(cycle, { name: 'Walk Cycle' });
  out['anim.export.tiny-cycle.named'] = cNamed.bytes;
  out['anim.export.tiny-cycle.named.header'] = cNamed.header;
  cNamed.free();
  // The name as venus stores it (a Name: 30 bytes) is the file's and the
  // resource entry's, quoted where YAML needs it.
  out['anim.export.tiny-cycle.names'] = ['Walk Cycle', 'a_clip_name_well_past_thirty_bytes_long'].map(name => {
    const e = anim.export(cycle, { name });
    const r = { name: e.name, cut: e.report.nameCut, fileName: e.fileName, resource: e.resource };
    e.free();
    return r;
  });
  // A name outside venus's grammar is refused, never quoted (venus #488).
  out['anim.export.tiny-cycle.names.refused'] = ['Walk #2', '-lead'].map(name => {
    try {
      anim.export(cycle, { name }).free();
      return 'accepted';
    } catch (e) {
      return String(e.message);
    }
  });
  const events = [{ time: 1.5, name: 'footstep_r' }, { time: 0.5, name: 'footstep_l' }, { time: 0.5, name: 'hit', value: 7 }];
  const cEvents = anim.export(cycle, { events });
  out['anim.export.tiny-cycle.events'] = cEvents.bytes;
  out['anim.export.tiny-cycle.events.readback'] = cEvents.events;
  out['anim.export.tiny-cycle.events.report'] = summary(cEvents);
  // Every op at once: the order gate. The events sit within the 1.3 s the
  // 0.2 s overlap leaves of the 1.5 s range.
  const everything = { range: [0.25, 1.75], loop: true, loopBlend: 0.2, mirror: true, additive: 'bind', rootMotion: { xz: true, y: false, yaw: true }, name: 'Walk Cycle', events: [{ time: 1.0, name: 'footstep_r' }, { time: 0.5, name: 'footstep_l' }, { time: 0.5, name: 'hit', value: 7 }], fps: 60 };
  const cAll = anim.export(cycle, everything);
  out['anim.export.tiny-cycle.everything'] = cAll.bytes;
  out['anim.export.tiny-cycle.everything.report'] = summary(cAll);
  out['anim.export.tiny-cycle.everything.header'] = cAll.header;
  out['anim.export.tiny-cycle.everything.pose'] = { t0: cAll.pose(0), t1: cAll.pose(1) };
  out['anim.export.tiny-cycle.everything.events'] = cAll.events;
  out['anim.export.tiny-cycle.everything.rootMotion'] = cAll.rootMotion;
  // The defaults again give the default bytes (nothing held over).
  const cAgain = anim.export(cycle);
  out['anim.export.tiny-cycle.defaultsAgain'] = same(cAgain.bytes, c0.bytes);
  cAgain.free();
  // The suggested loop: the arms' period once the root is out of the way;
  // none for a take shorter than the shortest cycle asked for.
  out['anim.suggestLoop.tiny-cycle'] = anim.suggestLoop(cycle);
  out['anim.suggestLoop.tiny-cycle.long'] = anim.suggestLoop(cycle, {}, 5);
  // The files read back: events, root motion, metadata, and the pose on the cycle's own mesh.
  const cycleMesh = mod.openFile(cycle.export().bytes);
  const fEvents = anim.openFile(cEvents.bytes);
  out['anim.events.roundtrip'] = { same: JSON.stringify(fEvents.events()) === JSON.stringify(cEvents.events), events: fEvents.events(), info: fEvents.info };
  fEvents.free();
  const fRoot = anim.openFile(cRoot.bytes);
  out['anim.rootMotion.readback'] = { same: same(fRoot.rootMotion(), cRoot.rootMotion), info: fRoot.info, pose: same(fRoot.pose(cycleMesh, 2), cRoot.pose(2)) };
  fRoot.free();
  const fAll = anim.openFile(cAll.bytes);
  out['anim.file.info.everything'] = fAll.info;
  out['anim.file.name.everything'] = fAll.name();
  out['anim.file.header.everything'] = same(api.utf8Encode(fAll.header()), api.utf8Encode(cAll.header));
  // An additive file composes over the mesh's bind locals: exact for a bind-pose clip.
  out['anim.file.pose.additive'] = same(fAll.pose(cycleMesh, 1), cAll.pose(1));
  fAll.free();
  cycleMesh.free();
  cEvents.free();
  cRoot.free();
  cAll.free();
  c0.free();
  // Refusals, each in venus's words.
  out['anim.errors.rangeOutside'] = caught(() => anim.export(cycle, { range: [3, 4] }));
  out['anim.errors.rangeInverted'] = caught(() => anim.export(cycle, { range: [1, 0.5] }));
  out['anim.errors.rangeShape'] = caught(() => anim.export(cycle, { range: [1] }));
  out['anim.errors.loopBlendNegative'] = caught(() => anim.export(cycle, { loopBlend: -1 }));
  out['anim.errors.additive'] = caught(() => anim.export(cycle, { additive: 'sometimes' }));
  out['anim.errors.rootBoneUnknown'] = caught(() => anim.export(cycle, { rootMotion: { xz: true }, rootBone: 'tail' }));
  out['anim.errors.events65'] = caught(() => anim.export(cycle, { events: Array.from({ length: 65 }, (_, i) => ({ time: 0, name: `e${i}` })) }));
  out['anim.errors.eventOutside'] = caught(() => anim.export(cycle, { events: [{ time: 5, name: 'late' }] }));
  out['anim.errors.eventNoName'] = caught(() => anim.export(cycle, { events: [{ time: 0.5, name: ' ' }] }));
  out['anim.errors.eventBadValue'] = caught(() => anim.export(cycle, { events: [{ time: 0.5, name: 'x', value: 1.5 }] }));
  cycle.free();

  // Events: sorted, checked, parsed.
  out['clips.validateEvents.ok'] = api.validateEvents([{ time: 0.5, name: 'b' }, { time: 0.25, name: 'a', value: 7 }, { time: 0.5, name: 'c', value: '-3' }], 1);
  out['clips.validateEvents.errors'] = [
    caught(() => api.validateEvents(Array.from({ length: 65 }, (_, i) => ({ time: i / 100, name: 'e' })), 1)),
    caught(() => api.validateEvents([{ time: 1.5, name: 'late' }], 1)),
    caught(() => api.validateEvents([{ time: 0.5, name: '  ' }], 1)),
    caught(() => api.validateEvents([{ time: 0.5, name: 'x', value: 1.5 }], 1)),
    caught(() => api.validateEvents([{ time: -1, name: 'x' }], 1)),
    caught(() => api.validateEvents([{ time: 0.5, name: 'x', value: 4294967296 }], 1)),
    caught(() => api.validateEvents('nope', 1)),
  ];
  out['clips.parseEvent'] = ['0.25:footstep_l', '0.5:foot:step:17', '1:hit:-2', '0:x:notanumber'].map(api.parseEvent);
  out['clips.parseEvent.errors'] = ['footstep', '-1:x', '0.5:', '0.5:x:99999999999'].map(s => caught(() => api.parseEvent(s)));
  out['clips.parseRange'] = [api.parseRange('0.5:2'), api.parseRange(' 0 1.25 '), api.parseRange(''), api.parseRange(null)];
  out['clips.parseRange.errors'] = ['1', '2:1', 'a:b', '-1:2', '1:2:3'].map(s => caught(() => api.parseRange(s)));
  out['clips.parseRootMotion'] = [api.parseRootMotion('xz,yaw'), api.parseRootMotion('yaw y xz'), api.parseRootMotion(''), api.parseRootMotion('none'), api.parseRootMotion('XZ')];
  out['clips.parseRootMotion.errors'] = ['xz,up', 'all'].map(s => caught(() => api.parseRootMotion(s)));
  out['clips.parseFps'] = [api.parseFps('file'), api.parseFps('30'), api.parseFps(24)];
  out['clips.parseFps.errors'] = ['auto', '29.97', '0', 'sometimes', '-5'].map(s => caught(() => api.parseFps(s)));
  out['clips.argv.default'] = api.paramsToArgv(api.defaultAnimParams());
  out['clips.argv.everything'] = api.paramsToArgv({
    stack: 1, fps: 60, loop: true, loopFrame: 'append', range: [0.5, 1.5], loopBlend: 0.2, mirror: true, additive: 'bind',
    rootMotion: { xz: true, y: false, yaw: true }, rootBone: 'Hips', name: 'walk', events: [{ time: 0.25, name: 'l' }, { time: 0.75, name: 'r', value: 9 }],
    scale: 0.01, axes: 'x z -y',
  }, { clipPath: 'walk.fbx', skeleton: 'hero.mesh' });
  out['clips.argv.stackName'] = api.paramsToArgv({ stack: 2 }, { stackName: 'mixamo.com' });

  // The timeline's arithmetic.
  const W = 400;
  out['timeline.constants'] = { PAD: api.PAD, LANES: api.LANES, HANDLE_HIT: api.HANDLE_HIT, EVENT_HIT: api.EVENT_HIT, TICK_STEPS: api.TICK_STEPS, plot: api.plotWidth(W) };
  out['timeline.map'] = [0, 0.5, 1, 2, 3].map(t => [api.timeToX(t, 2, W), api.xToTime(api.timeToX(t, 2, W), 2, W)]).concat([[api.xToTime(-5, 2, W), api.xToTime(9999, 2, W), api.timeToX(1, 0, W), api.xToTime(50, 0, W)]]);
  out['timeline.tickStep'] = [[0.4, W], [2, W], [2, 120], [10, W], [30, W], [600, W], [0, W], [2, 5000]].map(([d, w]) => api.tickStep(d, w));
  out['timeline.ticks'] = [api.ticks(2, 0.5), api.ticks(1, 0.25), api.ticks(0.3, 0.1), api.ticks(0, 0.05)];
  out['timeline.snap'] = [api.snapFrame(0.51, 30), api.snapFrame(0.51, 0), api.snapFrame(1.999, 24)];
  out['timeline.clampRange'] = [api.clampRange([0.5, 1.5], 2, 30), api.clampRange([-1, 5], 2, 30), api.clampRange([1, 1], 2, 30), api.clampRange([2, 2], 2, 30), api.clampRange([1.5, 0.5], 2, 30)];
  out['timeline.wrap'] = [api.wrapTime(2.25, [0, 2], true), api.wrapTime(-0.5, [0, 2], true), api.wrapTime(2.25, [0, 2], false), api.wrapTime(1.7, [1, 1.5], true), api.wrapTime(3, [1, 1], true), api.wrapTime(0.2, [1, 1.5], false)];
  out['timeline.format'] = [api.formatTime(0.5, 30), api.formatTime(1 / 3, 0), api.formatTime(2, 24)];
  const scene = { width: W, height: 84, duration: 2, range: [0.5, 1.5], events: [{ time: 0.25, name: 'a' }, { time: 1, name: 'b' }] };
  const at = (t, y) => ({ x: api.timeToX(t, 2, W), y });
  out['timeline.hit'] = {
    in: api.hitTest(at(0.5, 30), scene), out: api.hitTest(at(1.5, 30), scene), nearIn: api.hitTest({ x: at(0.5, 30).x + 5, y: 30 }, scene),
    event: api.hitTest(at(1, 60), scene), eventNearHandle: api.hitTest(at(1, 62), { ...scene, range: [1, 1.5] }),
    scrub: api.hitTest(at(0.8, 30), scene), scrubEventsLane: api.hitTest(at(0.6, 60), scene), wholeTake: api.hitTest(at(0, 30), { ...scene, range: null }),
    outside: [api.hitTest({ x: -1, y: 30 }, scene), api.hitTest({ x: 10, y: 90 }, scene)],
    priority: api.hitTest(at(0.25, 30), { ...scene, range: [0.25, 1.5] }),
  };

  // The report formatters on the fixture's export.
  const src2 = mod.open('tiny-anim.fbx', tinyFBX({ skinned: true, animated: true }));
  const e = anim.export(src2, { loop: true });
  const stack = anim.stacks(src2)[0];
  const suggestion = anim.suggestLoop(src2);
  out['report.summary.default'] = api.summaryRows({ report: e.report, rate: e.rate, params: e.report.params, name: e.name, stack, fileName: 'tiny-anim.fbx', bytes: e.bytes.length, elapsed: 0.25 });
  out['report.summary.everything'] = api.summaryRows({ report: { ...e.report, loopBlend: { seconds: 0.1, frames: 3, cut: false } }, rate: e.rate, params: { ...e.report.params, fps: 60, name: 'walk', range: [0.25, 0.75], loopBlend: 0.1, mirror: true, additive: 'bind', rootMotion: { xz: true, y: false, yaw: true }, rootBone: 'root', events: [{ time: 0.5, name: 'x' }] }, name: 'walk', bytes: 1096 });
  out['report.summary.notALoop'] = api.summaryRows({ report: { ...e.report, loop: { ...e.report.loop, close: 'none' } }, rate: e.rate, params: { ...e.report.params, loop: false } });
  out['report.rateLine'] = [api.rateLine(e.rate), api.rateLine({ ...e.rate, fps: 60, file: false }), api.rateLine({ ...e.rate, gapDeg: null }), api.rateLine(null)];
  out['report.loopLine'] = [api.loopLine(e.report.loop), api.loopLine({ close: 'oneShort', easedFrames: 1, speed: 1 / 0.971 }), api.loopLine({ close: 'none' }), api.loopLine(null)];
  out['report.health'] = [
    api.healthItems({ report: e.report, warnings: e.warnings, lines: e.lines, suggestion }),
    api.healthItems({ report: e.report, warnings: ['a warning'] }),
    api.healthItems({ report: { ...e.report, rotationStep: 0, variableRotation: e.report.bones } }),
  ];
  out['report.status'] = api.statusLine(e.report, 0.42);
  e.free();
  src2.free();

  return out;
}
