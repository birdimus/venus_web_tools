// nyx anim — the Animation Importer (/anim/) without a browser.
//
// Same modules as the page: mesh/lib/anim-job.js drives the animation half
// of mesh.wasm, which is venus's own sampler and venus-mesh-tool anim's
// writer (venus_engine core/mesh_import and engine/anim_export) behind a C
// ABI. The defaults are the page's controls, and the bytes are the tool's
// for the same file and settings: the golden suite holds all three to each
// other. The clip is written for the skeleton --skeleton names: a venus
// .mesh, or the clip file's own skin.

import { createMesh, isMeshFile } from '../mesh/lib/mesh-job.js';
import { animationOf, defaultAnimParams } from '../mesh/lib/anim-job.js';
import { parseAxes, formatAxes, PRESETS } from '../mesh/lib/axes.js';
import { defaultName, outputName, parseEvent, parseRange, parseRootMotion, parseFps, clipsYaml } from '../anim/lib/clips.js';
import { parseArgs, UsageError } from './lib/args.js';
import { joinPath } from './lib/runtime.js';

const FLIP_YZ = PRESETS.find(p => p.id === 'zup').axes;

export const spec = {
  usage: 'nyx anim <clip> [options]',
  summary: 'An FBX take onto a rig as a venus .anim: trim, loop, mirror, additive, root motion and events, byte-identical to venus-mesh-tool anim.',
  positional: [
    { name: 'clip', required: true, help: 'the animation: an FBX 7.x (binary or ASCII) with takes, with or without its skin' },
  ],
  options: {
    skeleton: { type: 'string', def: 'self', value: 'rig.mesh|self', help: 'the venus .mesh whose bones the clip is written for (matched by name), or self: the clip file\'s own skin' },
    out: { type: 'string', def: null, value: 'file', help: 'where the .anim lands (default <name>.anim in the current directory)' },
    stack: { type: 'string', def: '0', value: 'name|index', help: 'which take, by index or by name' },
    fps: { type: 'string', def: 'auto', value: 'auto|file|n', help: 'the clip\'s frame rate: auto picks the smallest of 1-8x the file\'s whose lerp stays within a quarter degree between frames; file is the file\'s; or a whole number' },
    loop: { type: 'flag', def: false, help: 'the clip is a cycle: the file says so, and the last frame is made to meet the first (see --loop-frame and --loop-blend)' },
    'loop-frame': { type: 'choice', def: 'auto', choices: ['auto', 'append', 'never'], help: 'append the first frame after the last: auto does it for a loop whose last frame does not repeat its first' },
    range: { type: 'string', def: null, value: 'A:B', help: 'seconds of the take to keep, both ends inclusive; frame 0 lands on A (a split is two runs)' },
    'loop-blend': { type: 'number', def: 0, min: 0, help: 'seconds eased into the first frame at the end, so the wrap is seamless without an appended frame' },
    'detect-loop': { type: 'flag', def: false, help: 'find where the limbs cycle (the root left out) and take it as --range and --loop' },
    mirror: { type: 'flag', def: false, help: 'reflect across the YZ plane and swap the Left/Right bone pairs' },
    additive: { type: 'choice', def: 'off', choices: ['off', 'first', 'bind'], help: 'write deltas over the first frame or the bind pose, for an additive layer' },
    'root-motion': { type: 'string', def: null, value: 'xz,y,yaw', help: 'take the root\'s planar travel, height and/or yaw out of its track into the file\'s root_motion section' },
    'root-bone': { type: 'string', def: null, value: 'name', help: 'the bone the root motion is taken from (default: the skeleton\'s first root)' },
    name: { type: 'string', def: null, help: 'the clip\'s name in the file (default: the file\'s stem, and the take\'s name when there are several)' },
    event: { type: 'string', def: null, value: 'T:NAME[:ID]', repeat: true, help: 'an event at T seconds of the clip; say it again for another; a missing id is FNV-1a of the name, the same in every clip' },
    scale: { type: 'number', def: 1, min: 0, help: 'the rig\'s scale: the SAME value the mesh was imported with (Unreal FBX: 0.01)' },
    axes: { type: 'string', def: 'x y z', value: 'x y z', help: 'the rig\'s axes: the SAME signed permutation the mesh was imported with' },
    'flip-yz': { type: 'flag', def: false, help: 'the "x z -y" preset (Z-up to Y-up), venus-mesh-tool\'s flip_yz' },
    json: { type: 'flag', def: false, help: 'print the summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no warnings on stderr' },
  },
  notes: [
    'The clip is written in the rig\'s space: pass the scale and axes the mesh was imported with. Bones match by name (30 bytes); a bone the take does not animate holds its bind pose, an animated model with no bone is ignored, both reported.',
    'Times are the file\'s seconds: a take that starts at 8.5 s is trimmed with --range 8.5:9.5; events are seconds of the clip (from its first frame).',
    'Root motion writes per-frame [x, y, z, yaw] displacement since frame 0 and leaves the track at frame 0 on those lanes; the engine consumer is a follow-up. Additive deltas are what the engine\'s additive layer composes with rot * delta.',
    'Byte-identical to venus-mesh-tool anim for the same file and settings; the file is read back through the engine\'s loader and sampled before it is written.',
  ],
  examples: [
    'nyx anim walk.fbx --skeleton hero.mesh --loop',
    'nyx anim walk.fbx --skeleton hero.mesh --detect-loop --root-motion xz,yaw --event 0.25:footstep_l --event 0.75:footstep_r',
    'nyx anim "Samba Dancing.fbx" --stack mixamo.com --range 2:4 --scale 0.01 --name samba',
    'nyx anim hit.fbx --skeleton hero.mesh --additive first --json',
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
  try { source = mod.open(fileName, bytes); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
  let skeletonFile = null;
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
    }
    // The clip's name: the page's default, so the file, its def entry and the download agree.
    if (!params.name) params.name = defaultName(fileName, stack, stacks.length);
    let loopPoints = null;
    if (opts['detect-loop']) {
      try { loopPoints = anim.loopPoints(source, params); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
      if (!given.has('range')) { params.range = [loopPoints.in, loopPoints.out]; params.loop = true; }
    }
    let exported;
    try { exported = anim.export(source, params); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
    try {
      for (const w of exported.warnings) say(`${path}: ${w}`);
      const outPath = opts.out || outputName(params.name);
      io.writeBinary(outPath, exported.bytes);
      const elapsed = (Date.now() - started) / 1000;
      const r = exported.report;
      const def = clipsYaml(params.name, params.loop);
      const summary = {
        tool: 'anim', input: path, skeleton: opts.skeleton, output: outPath,
        stack: { index: params.stack, name: stack.name, of: stacks.length },
        params: { ...r.params, skeleton: opts.skeleton },
        fps: r.fps, keyframes: r.keyframes, duration: r.duration, bones: r.bones, matched: r.matched, restFilled: r.restFilled, unmatchedModels: r.unmatchedModels,
        rate: exported.rate, hasLoopFrame: r.hasLoopFrame, loopFrameAppended: r.loopFrameAppended, range: r.range,
        loopPoints, mirrorPairs: r.mirrorPairs, additive: r.additive, rootMotion: r.rootMotion, travel: r.travel, turnDeg: r.turnDeg,
        events: exported.events, name: params.name, def,
        verifiedDeg: r.verifiedDeg, verifiedPos: r.verifiedPos, warnings: exported.warnings,
        bytes: exported.bytes.length, seconds: +elapsed.toFixed(2),
      };
      if (opts.json) io.out(JSON.stringify(summary, null, 2));
      else {
        if (loopPoints) io.out(`Loop points: ${loopPoints.in.toFixed(3)}–${loopPoints.out.toFixed(3)} s (cost ${loopPoints.cost.toFixed(2)})${given.has('range') ? '' : '; taken as the range, and a loop'}`);
        for (const line of exported.lines) io.out(line);
        io.out(`${params.name} · ${r.keyframes} frames · ${r.fps} fps · ${r.bones} bones · ${exported.bytes.length} bytes · ${elapsed.toFixed(2)}s`);
        io.out(`  ${outPath}`);
      }
      return summary;
    } finally { exported.free(); }
  } finally {
    if (skeletonFile) skeletonFile.free();
    source.free();
  }
}
