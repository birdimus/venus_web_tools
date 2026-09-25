// Golden scenarios for the Animation Importer: the harness's animated
// fixtures through mesh.wasm's animation half (venus's sampler, clip writer,
// loader and pose), and the DOM-free helpers the page and `nyx anim` share.
// `anim.export.<fixture>.default` digests are the cross-repo byte gate:
// venus's engine/anim_export/tests/fixtures.rs pins the same strings for the
// same files.
import { tinyFBX, digest } from '../lib/harness.js';

const same = (a, b) => {
  if (!a || !b || a.length !== b.length) return `LENGTH ${a && a.length} vs ${b && b.length}`;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `DIFFERS at ${i}: ${a[i]} vs ${b[i]}`;
  return 'identical';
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
  out['anim.export.tiny-anim.pose'] = { t0: a.pose(0), t05: a.pose(0.5), t1: a.pose(1) };
  out['anim.export.tiny-anim.rate'] = a.rate;
  const a15 = anim.export(animSource, { fps: 15, loop: true });
  out['anim.export.tiny-anim.fps15loop'] = { report: a15.report, lines: a15.lines, rate: a15.rate, bytes: digest(a15.bytes) };
  a15.free();
  const aFile = anim.export(animSource, { fps: 'file' });
  out['anim.export.tiny-anim.fileRate'] = { rate: aFile.rate, same: same(aFile.bytes, a.bytes) };
  aFile.free();
  out['anim.errors.fps'] = caught(() => anim.export(animSource, { fps: 'sometimes' }));
  // The exported mesh as the skeleton: the same bones, the same clip.
  const meshFile = mod.openFile(animSource.export().bytes);
  const aMesh = anim.export(animSource, { skeleton: meshFile.handle });
  out['anim.export.tiny-anim.meshSkeleton'] = same(aMesh.bytes, a.bytes);
  aMesh.free();
  // The clip read back as a file, and posed on that mesh.
  const clip = anim.openFile(a.bytes);
  out['anim.file.info'] = clip.info;
  out['anim.file.boneNames'] = clip.boneNames();
  out['anim.file.pose'] = same(clip.pose(meshFile, 0.5), a.pose(0.5));
  clip.free();
  meshFile.free();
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

  // Names and the def entry.
  out['clips.slug'] = ['Walk Cycle', 'mixamo.com', 'Take 001', ' a/b:c ', ''].map(api.slug);
  out['clips.defaultName'] = [
    api.defaultName('Samba Dancing.fbx', { name: 'mixamo.com' }, 2), api.defaultName('walk.fbx', { name: 'Take 001' }, 1),
    api.defaultName('walk.fbx', { name: 'Take 001' }, 3), api.defaultName('', null, 1), api.defaultName('.fbx', null, 1),
  ];
  out['clips.outputName'] = ['walk', 'Walk Cycle', '', 'a.b'].map(api.outputName);
  out['clips.yaml'] = [api.clipsYaml('walk', true), api.clipsYaml('Idle Pose', false), api.clipsYaml('hit', false, 'clips/hit.anim')];

  // Events: sorted, checked, parsed.
  out['clips.validateEvents.ok'] = api.validateEvents([{ time: 0.5, name: 'b' }, { time: 0.25, name: 'a', id: 7 }, { time: 0.5, name: 'c', id: '-3' }], 1);
  out['clips.validateEvents.errors'] = [
    caught(() => api.validateEvents(Array.from({ length: 65 }, (_, i) => ({ time: i / 100, name: 'e' })), 1)),
    caught(() => api.validateEvents([{ time: 1.5, name: 'late' }], 1)),
    caught(() => api.validateEvents([{ time: 0.5, name: '  ' }], 1)),
    caught(() => api.validateEvents([{ time: 0.5, name: 'x', id: 1.5 }], 1)),
    caught(() => api.validateEvents([{ time: -1, name: 'x' }], 1)),
    caught(() => api.validateEvents([{ time: 0.5, name: 'x', id: 4294967296 }], 1)),
    caught(() => api.validateEvents('nope', 1)),
  ];
  out['clips.parseEvent'] = ['0.25:footstep_l', '0.5:foot:step:17', '1:hit:-2', '0:x:notanid'].map(api.parseEvent);
  out['clips.parseEvent.errors'] = ['footstep', '-1:x', '0.5:', '0.5:x:99999999999'].map(s => caught(() => api.parseEvent(s)));
  out['clips.parseRange'] = [api.parseRange('0.5:2'), api.parseRange(' 0 1.25 '), api.parseRange(''), api.parseRange(null)];
  out['clips.parseRange.errors'] = ['1', '2:1', 'a:b', '-1:2', '1:2:3'].map(s => caught(() => api.parseRange(s)));
  out['clips.parseRootMotion'] = [api.parseRootMotion('xz,yaw'), api.parseRootMotion('yaw y xz'), api.parseRootMotion(''), api.parseRootMotion('none'), api.parseRootMotion('XZ')];
  out['clips.parseRootMotion.errors'] = ['xz,up', 'all'].map(s => caught(() => api.parseRootMotion(s)));
  out['clips.parseFps'] = [api.parseFps('auto'), api.parseFps('file'), api.parseFps('30'), api.parseFps(24)];
  out['clips.parseFps.errors'] = ['29.97', '0', 'sometimes', '-5'].map(s => caught(() => api.parseFps(s)));
  out['clips.argv.default'] = api.paramsToArgv(api.defaultAnimParams());
  out['clips.argv.everything'] = api.paramsToArgv({
    stack: 1, fps: 60, loop: true, loopFrame: 'append', range: [0.5, 1.5], loopBlend: 0.2, mirror: true, additive: 'bind',
    rootMotion: { xz: true, y: false, yaw: true }, rootBone: 'Hips', name: 'walk', events: [{ time: 0.25, name: 'l' }, { time: 0.75, name: 'r', id: 9 }],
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
  out['report.summary.default'] = api.summaryRows({ report: e.report, rate: e.rate, params: e.report.params, stack, fileName: 'tiny-anim.fbx', bytes: e.bytes.length, elapsed: 0.25 });
  out['report.summary.everything'] = api.summaryRows({ report: e.report, rate: e.rate, params: { ...e.report.params, fps: 60, name: 'walk', range: [0.25, 0.75], loopBlend: 0.1, mirror: true, additive: 'bind', rootMotion: { xz: true, y: false, yaw: true }, rootBone: 'root', events: [{ time: 0.5, name: 'x' }] }, bytes: 1096 });
  out['report.summary.fileRate'] = api.summaryRows({ report: e.report, rate: e.rate, params: { ...e.report.params, fps: 'file', loop: false } });
  out['report.rateLine'] = [api.rateLine(e.rate), api.rateLine(e.rate, 'file'), api.rateLine(e.rate, 24), api.rateLine({ ...e.rate, gapDeg: null, capped: true }), api.rateLine(null)];
  out['report.health'] = [api.healthItems(e.report, e.warnings, e.report.params), api.healthItems(e.report, ['a warning'], { loop: false }), api.healthItems({ ...e.report, loopDeltaDeg: 0, loopDeltaPos: 0, rotationStep: 0, variableRotation: e.report.bones }, [], { loop: false })];
  out['report.status'] = api.statusLine(e.report, 0.42);
  e.free();
  src2.free();

  return out;
}
