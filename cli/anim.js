// ico anim — the Animation Importer (/anim/) without a browser.
//
// Same modules as the page: mesh/lib/anim-job.js drives the animation half
// of mesh.wasm, which is venus's own sampler and venus-mesh-tool anim's
// writer (venus_engine core/mesh_import and engine/anim_export) behind a C
// ABI. The defaults are the page's controls, and the bytes are the tool's
// for the same file and settings: the golden suite holds all three to each
// other. The clip is written for the skeleton --skeleton names: a venus
// .mesh, or the clip file's own skin.

import { createMesh, isMeshFile } from '../mesh/lib/mesh-job.js';
import { animationOf, defaultAnimParams, parseRetargetFrom } from '../mesh/lib/anim-job.js';
import { parseAxes, formatAxes, PRESETS } from '../mesh/lib/axes.js';
import { parseEvent, parseRange, parseRootMotion, parseFps } from '../anim/lib/clips.js';
import { parseArgs, UsageError } from './lib/args.js';
import { joinPath } from './lib/runtime.js';
import { utf8Decode } from '../shared/cabi.js';

const FLIP_YZ = PRESETS.find(p => p.id === 'zup').axes;

export const spec = {
  usage: 'ico anim <clip> [options]',
  summary: 'An FBX take onto a rig as a venus .anim: trim, loop, mirror, additive, root motion and events, byte-identical to venus-mesh-tool anim.',
  positional: [
    { name: 'clip', required: true, help: 'the animation: an FBX 7.x (binary or ASCII) with takes, with or without its skin' },
  ],
  options: {
    skeleton: { type: 'string', def: 'self', value: 'rig.mesh|self', help: 'the venus .mesh whose bones the clip is written for (matched by name), or self: the clip file\'s own skin' },
    out: { type: 'string', def: null, value: 'file', help: 'where the .anim lands (default <name>.anim in the current directory)' },
    stack: { type: 'string', def: '0', value: 'name|index', help: 'which take, by index or by name' },
    fps: { type: 'string', def: 'file', value: 'file|n', help: 'the clip\'s frame rate: the file\'s, or a whole number; the report says what the engine\'s lerp misses between frames at it' },
    loop: { type: 'flag', def: false, help: 'the clip is a cycle: the file says so, and its loop frame lands on a frame at any rate (see --loop-frame and --loop-blend)' },
    'loop-frame': { type: 'choice', def: 'auto', choices: ['auto', 'append', 'never'], help: 'where the loop frame sits: auto reads it off the take\'s ends (the last frame when it repeats the first within half its step, else one file frame later); append and never force it' },
    range: { type: 'string', def: null, value: 'A:B', help: 'seconds of the take to keep, both ends inclusive; frame 0 lands on A (a split is two runs)' },
    'loop-blend': { type: 'number', def: 0, min: 0, help: 'seconds of the end crossfaded onto the start: the clip ends that much sooner, pose and motion running on across the wrap' },
    mirror: { type: 'flag', def: false, help: 'reflect across the YZ plane and swap the Left/Right bone pairs' },
    additive: { type: 'choice', def: 'off', choices: ['off', 'first', 'bind'], help: 'write deltas over the first frame or the bind pose, for an additive layer' },
    'root-motion': { type: 'string', def: null, value: 'xz,y,yaw', help: 'take the root\'s planar travel, height and/or yaw out of its track into the file\'s root_motion section' },
    'root-bone': { type: 'string', def: null, value: 'name', help: 'the bone the root motion is taken from (default: the skeleton\'s first root)' },
    name: { type: 'string', def: null, help: 'the clip\'s name in the file (default: the file\'s stem, and the take\'s name when there are several)' },
    event: { type: 'string', def: null, value: 'T:NAME[:VALUE]', repeat: true, help: 'an event at T seconds of the clip on the track NAME, carrying the whole number VALUE (default 0); say it again for another' },
    'retarget-from': { type: 'string', def: null, value: 'skin|joint_orient|frame K', help: 'the clip is another skeleton\'s, written for --skeleton\'s: how its rest pose is read, off its skin, its joint orients (every rotation zero) or a frame of its take' },
    rest: { type: 'string', def: null, value: 'file', help: 'with --retarget-from: the FBX, or the .mesh whose bind it is, that the rest is read from (default: the clip)' },
    'bone-map': { type: 'string', def: null, value: 'file', help: 'with --retarget-from: the .bonemap of the two rigs: which model each bone takes, and what else every clip between them shares' },
    'ground-contact': { type: 'flag', def: false, help: 'with --retarget-from: hold the feet, and hands near the ground, in place' },
    scale: { type: 'number', def: 1, min: 0, help: 'the rig\'s scale: the SAME value the mesh was imported with (Unreal FBX: 0.01)' },
    axes: { type: 'string', def: 'x y z', value: 'x y z', help: 'the rig\'s axes: the SAME signed permutation the mesh was imported with' },
    'flip-yz': { type: 'flag', def: false, help: 'the "x z -y" preset (Z-up to Y-up), venus-mesh-tool\'s flip_yz' },
    json: { type: 'flag', def: false, help: 'print the summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no warnings on stderr' },
  },
  notes: [
    'The clip is written in the rig\'s space: pass the scale and axes the mesh was imported with. Bones match by name (30 bytes); a bone the take does not animate holds its bind pose, an animated model with no bone is ignored, both reported.',
    'Times are the file\'s seconds: a take that starts at 8.5 s is trimmed with --range 8.5:9.5; events are seconds of the clip (from its first frame).',
    'Every run prints where the whole take cycles (the suggested loop: present, one file frame short, or no clean loop); give it as --range and --loop.',
    'Root motion writes per-frame [x, y, z, yaw] displacement since frame 0 and pins the root\'s track on those lanes (x and z at 0, height at frame 0\'s); the engine\'s AnimController hands the step to scripts as RootDelta. Additive deltas are what the engine\'s additive layer composes with rot * delta.',
    'Retargeting keeps the rig\'s own bone lengths: a bone named as a model of the take turns as it does since its rest, the hips move scaled, the rest hold theirs. A default name ends in the rig\'s.',
    'Byte-identical to venus-mesh-tool anim for the same file and settings; the file is read back through the engine\'s loader and sampled before it is written.',
  ],
  examples: [
    'ico anim walk.fbx --skeleton hero.mesh --loop',
    'ico anim walk.fbx --skeleton hero.mesh --loop --range 0.1:1.2 --root-motion xz,yaw --event 0.25:footstep_l --event 0.75:footstep_r',
    'ico anim "Samba Dancing.fbx" --stack mixamo.com --range 2:4 --scale 0.01 --name samba',
    'ico anim hit.fbx --skeleton hero.mesh --additive first --json',
    'ico anim sit.fbx --skeleton robot.mesh --scale 0.01 --retarget-from joint_orient --rest idle.fbx --ground-contact',
  ],
};

// The page's params, from the flags. The messages are venus-mesh-tool's and
// the page's, word for word.
export function paramsFrom(opts, given = new Set()) {
  if (!(opts.scale > 0) || !Number.isFinite(opts.scale)) throw new UsageError(`scale must be positive and finite, got ${opts.scale}`);
  let axes = opts.axes;
  if (opts['flip-yz']) {
    if (given.has('axes')) throw new UsageError('\'axes\' and \'flip_yz: true\' are mutually exclusive (flip_yz is the alias for axes: "x z -y")');
    axes = FLIP_YZ;
  }
  const usage = (fn) => { try { return fn(); } catch (e) { throw new UsageError(e.message); } };
  axes = usage(() => formatAxes(parseAxes(axes)));
  const p = defaultAnimParams();
  p.stack = /^\d+$/.test(opts.stack) ? +opts.stack : opts.stack;
  p.fps = usage(() => parseFps(opts.fps));
  p.loop = opts.loop;
  p.loopFrame = opts['loop-frame'];
  p.range = usage(() => parseRange(opts.range));
  p.loopBlend = opts['loop-blend'];
  p.mirror = opts.mirror;
  p.additive = opts.additive;
  p.rootMotion = usage(() => parseRootMotion(opts['root-motion']));
  p.rootBone = opts['root-bone'] || null;
  p.name = opts.name || null;
  usage(() => parseRetargetFrom(opts['retarget-from']));
  p.retargetFrom = opts['retarget-from'] || null;
  p.groundContact = opts['ground-contact'];
  if (opts.rest && !p.retargetFrom) throw new UsageError('rest names the file retarget_from reads: without it nothing would');
  if (opts['bone-map'] && !p.retargetFrom) throw new UsageError('bone_map_file is the retarget\'s: it needs retarget_from');
  if (p.groundContact && !p.retargetFrom) throw new UsageError('ground_contact is the retarget\'s: it needs retarget_from');
  if (p.retargetFrom && opts.skeleton === 'self') throw new UsageError('retarget_from writes the clip for another skeleton: self is the one it animates already');
  p.events = (opts.event || []).map(e => usage(() => parseEvent(e)));
  p.scale = opts.scale;
  p.axes = axes;
  return p;
}

const strip = (e) => String(e && e.message || e).replace(/^(?:mesh|anim): /, '');

export async function run(io, argv) {
  const { positional, opts, given } = parseArgs(spec, argv);
  const [path] = positional;
  const params = paramsFrom(opts, given);
  const say = (text) => { if (!opts.quiet) io.err(text); };
  const fileName = path.split('/').pop();

  const mod = await createMesh(io.readBinary(joinPath(io.root, 'mesh/mesh.wasm')));
  const anim = animationOf(mod);
  const bytes = io.readBinary(path);
  const started = Date.now();
  let source;
  // Opened by its file name, which is what the clip's `source` records.
  try { source = mod.open(fileName, bytes, { clip: true }); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
  let skeletonFile = null, restFile = null;
  try {
    for (const w of source.info.warnings) say(`${path}: ${w}`);
    const stacks = anim.stacks(source);
    if (!stacks.length) throw new Error(`${path}: no animation takes in this file`);
    if (typeof params.stack === 'string') {
      const i = stacks.findIndex(s => s.name === params.stack);
      if (i < 0) throw new Error(`${path}: no take called "${params.stack}" (it has: ${stacks.map(s => s.name).join(', ')})`);
      params.stack = i;
    } else if (params.stack >= stacks.length) throw new Error(`${path}: animation stack ${params.stack} does not exist: the file has ${stacks.length}`);
    const stack = stacks[params.stack];
    // The skeleton: a venus .mesh the clip is written for, or the file's own skin.
    if (opts.skeleton !== 'self') {
      const meshBytes = io.readBinary(opts.skeleton);
      if (!isMeshFile(opts.skeleton, meshBytes)) throw new Error(`${opts.skeleton}: not a venus .mesh (--skeleton takes a .mesh, or self)`);
      try { skeletonFile = mod.openFile(meshBytes); } catch (e) { throw new Error(`${opts.skeleton}: ${strip(e)}`); }
      params.skeleton = skeletonFile.handle;
      params.target = opts.skeleton.split('/').pop();
    }
    if (opts['bone-map']) params.boneMap = utf8Decode(io.readBinary(opts['bone-map']));
    // The file the source's rest pose is read from, when it is not the clip.
    if (opts.rest) {
      const restBytes = io.readBinary(opts.rest);
      const isMesh = isMeshFile(opts.rest, restBytes);
      try { restFile = isMesh ? mod.openFile(restBytes) : mod.open(opts.rest.split('/').pop(), restBytes, { clip: true }); } catch (e) { throw new Error(`${opts.rest}: ${strip(e)}`); }
      params.rest = { handle: restFile.handle, isMesh, name: opts.rest };
    }
    // Where the whole take cycles, as a suggestion: printed, never applied.
    let suggestion;
    try { suggestion = anim.suggestLoop(source, params); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
    let exported;
    try { exported = anim.export(source, params); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
    try {
      for (const w of exported.warnings) say(`${path}: ${w}`);
      // The file is named as venus names it: the clip's name through the site's slug.
      const outPath = opts.out || exported.fileName;
      io.writeBinary(outPath, exported.bytes);
      const elapsed = (Date.now() - started) / 1000;
      const r = exported.report;
      const summary = {
        tool: 'anim', input: path, skeleton: opts.skeleton, output: outPath,
        stack: { index: params.stack, name: stack.name, of: stacks.length },
        params: { ...r.params, skeleton: opts.skeleton, boneMap: opts['bone-map'] },
        fps: r.fps, keyframes: r.keyframes, duration: r.duration, bones: r.bones, matched: r.matched, restFilled: r.restFilled, unmatchedModels: r.unmatchedModels,
        rate: exported.rate, hasLoopFrame: r.hasLoopFrame, loop: r.loop, range: r.range,
        suggestion, mirror: r.mirror, additive: r.additive, rootMotion: r.rootMotion, travel: r.travel, turnDeg: r.turnDeg,
        events: exported.events, name: exported.name, resource: exported.resource,
        verifiedDeg: r.verifiedDeg, verifiedPos: r.verifiedPos, warnings: exported.warnings,
        bytes: exported.bytes.length, seconds: +elapsed.toFixed(2),
      };
      if (opts.json) io.out(JSON.stringify(summary, null, 2));
      else {
        for (const line of exported.lines) io.out(line);
        io.out(suggestion.line);
        io.out(`${exported.name} · ${r.keyframes} frames · ${r.fps} fps · ${r.bones} bones · ${exported.bytes.length} bytes · ${elapsed.toFixed(2)}s`);
        io.out(`  ${outPath}`);
      }
      return summary;
    } finally { exported.free(); }
  } finally {
    if (skeletonFile) skeletonFile.free();
    if (restFile) restFile.free();
    source.free();
  }
}
