// ico rig — the control rig without a browser: an ico-clip (controls, IK,
// pins and the exporter's settings) solved on a venus .mesh's skeleton,
// baked to an FBX take and written as a venus .anim through the same
// exporter `ico anim` runs.
//
// Same modules as the page will be: rig/lib/ solves and writes the take,
// mesh/lib/anim-job.js exports it, so `ico anim` on the take with
// --skeleton gives the same .anim byte for byte (the goldens hold it).

import { createMesh, isMeshFile } from '../mesh/lib/mesh-job.js';
import { createRig } from '../rig/lib/rig-job.js';
import { readClip, writeClip, emptyClip } from '../rig/lib/clip.js';
import { applyOps } from '../rig/lib/verbs.js';
import { parseEvent, parseRootMotion } from '../anim/lib/clips.js';
import { parseArgs, UsageError } from './lib/args.js';
import { joinPath } from './lib/runtime.js';
import { utf8Encode, utf8Decode } from '../shared/cabi.js';

export const spec = {
  usage: 'ico rig [clip] --skeleton <rig.mesh> [options]',
  summary: 'An ico-clip (controls, IK, pins) solved on a venus .mesh skeleton, baked to an FBX take and a venus .anim.',
  positional: [
    { name: 'clip', required: false, help: 'the clip: an ico-clip JSON file (walk.clip.json); leave it out to start an empty one (--fps, --frames) for --ops to fill' },
  ],
  options: {
    skeleton: { type: 'string', def: null, value: 'rig.mesh', help: 'the venus .mesh the clip is solved on and written for (from ico mesh)' },
    out: { type: 'string', def: null, value: 'file', help: 'where the .anim lands (default: venus\'s file name for the clip, in the current directory)' },
    fbx: { type: 'string', def: null, value: 'file', help: 'also write the baked FBX take there (the exporter\'s input: ico anim reads it with --skeleton)' },
    ops: { type: 'string', def: null, value: 'file', help: 'a JSON list of verbs ({ "op": "reach", ... }) applied to the clip first (the verbs are in the notes below)' },
    save: { type: 'string', def: null, value: 'file', help: 'write the clip as it stands after --ops (the editable result, keys and all)' },
    check: { type: 'flag', def: false, help: 'solve every frame and report the diagnostics; bake nothing' },
    inspect: { type: 'flag', def: false, help: 'print what the rig found on --skeleton: roles, unroled bones, foot pivots, limb lengths, rest offsets; no clip needed' },
    strict: { type: 'flag', def: false, help: 'warnings block the bake as errors do' },
    'bone-map': { type: 'string', def: null, value: 'file', help: 'a .bonemap whose `map: <role> <bone>` lines name bones the role names miss' },
    fps: { type: 'int', def: 30, min: 1, max: 1000, help: 'with no clip: the new clip\'s frame rate (whole frames per second)' },
    frames: { type: 'int', def: 30, min: 1, help: 'with no clip: the new clip\'s length in frames' },
    loop: { type: 'flag', def: false, neg: true, help: 'the exporter\'s --loop (overrides the clip\'s export block, as every flag below does; --no-loop turns it off)' },
    'loop-frame': { type: 'choice', def: 'auto', choices: ['auto', 'append', 'never'], help: 'the exporter\'s --loop-frame' },
    'loop-blend': { type: 'number', def: 0, min: 0, help: 'the exporter\'s --loop-blend: seconds of the end crossfaded onto the start' },
    mirror: { type: 'flag', def: false, neg: true, help: 'the exporter\'s --mirror: reflect across YZ and swap Left/Right bones' },
    additive: { type: 'choice', def: 'off', choices: ['off', 'first', 'bind'], help: 'the exporter\'s --additive' },
    'root-motion': { type: 'string', def: null, value: 'xz,y,yaw', help: 'the exporter\'s --root-motion' },
    'root-bone': { type: 'string', def: null, value: 'name', help: 'the exporter\'s --root-bone' },
    name: { type: 'string', def: null, value: 'text', help: 'the clip\'s name (the take\'s, and the .anim\'s default file name)' },
    event: { type: 'string', def: null, value: 'T:NAME[:VALUE]', repeat: true, help: 'the exporter\'s --event, seconds of the clip; replaces the clip\'s events' },
    json: { type: 'flag', def: false, help: 'print the summary (diagnostics included) as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no diagnostics on stderr' },
  },
  notes: [
    'A clip is keys on controls (root, cog, hips, spine, chest, shoulderL/R, armL/R, legL/R, footL/R, neck, head, lookAt, handL/R, jaw, eyes), pin constraints and an export block. Positions are meters in character space (Y up, +Z forward, the character\'s left on +X), rotations Euler degrees, keys on whole frames.',
    'Verbs (--ops): key, setPose, reach, plantFoot, rollFoot, lookAt, bendSpine, handPose, matchIkFk, hold, moveBody, retime, clean, setRange, setExport. Each compiles to ordinary keys or pins, and is recorded in the clip\'s meta.history.',
    'Diagnostics carry a code, a severity, the control and the frames. Errors (SCHEMA, VERSION, RATE, UNKNOWN_CONTROL, ROLE_MISSING, SKELETON_LIMIT, BIND_POSE) block the bake; warnings (IK_UNREACHABLE, OVER_STRETCH, JOINT_LIMIT, POLE_FLIP, FOOT_SLIDE, GROUND_PENETRATION, SPACE_POP) block it only with --strict.',
    'The take holds every bone\'s locals for every frame; the exporter runs with axes x y z and scale 1, because the take is already in the mesh\'s space. `ico anim take.fbx --skeleton rig.mesh` writes the same .anim.',
  ],
  examples: [
    'ico rig walk.clip.json --skeleton hero.mesh',
    'ico rig walk.clip.json --skeleton hero.mesh --ops ops.json --save walk2.clip.json',
    'ico rig --skeleton hero.mesh --frames 48 --ops wave.json --save wave.clip.json --fbx wave.fbx',
    'ico rig walk.clip.json --skeleton hero.mesh --check --json',
    'ico rig --skeleton hero.mesh --inspect',
    'ico rig walk.clip.json --skeleton hero.mesh --loop --root-motion xz,yaw --event 0.25:footstep',
  ],
};

const EXPORT_FLAGS = { loop: 'loop', 'loop-frame': 'loopFrame', 'loop-blend': 'loopBlend', mirror: 'mirror', additive: 'additive', 'root-bone': 'rootBone', name: 'name' };

// The exporter settings the typed flags override.
export function overridesFrom(opts, given) {
  const usage = (fn) => { try { return fn(); } catch (e) { throw new UsageError(e.message); } };
  const out = {};
  for (const [flag, key] of Object.entries(EXPORT_FLAGS)) if (given.has(flag)) out[key] = opts[flag];
  if (given.has('root-motion')) out.rootMotion = usage(() => parseRootMotion(opts['root-motion']));
  if (opts.event && opts.event.length) out.events = opts.event.map(e => usage(() => parseEvent(e)));
  return out;
}

const SEVERE = { error: 0, warning: 1, info: 2 };
const line = (d) => `${d.severity}: ${d.code}${d.control ? ` ${d.control}` : ''}: ${d.message}`;
const text = (s) => utf8Encode(s.endsWith('\n') ? s : s + '\n');

export async function run(io, argv) {
  const { positional, opts, given } = parseArgs(spec, argv);
  if (positional.length > 1) throw new UsageError(`one clip at a time, got ${positional.length}`);
  const [path] = positional;
  if (!opts.skeleton) throw new UsageError('--skeleton names the venus .mesh to solve on (make one from an FBX with `ico mesh`)');
  if (path && (given.has('fps') || given.has('frames'))) throw new UsageError('--fps and --frames start a new clip; the clip file has its own (setRange in --ops changes them)');
  if (opts.inspect && (path || opts.ops || opts.check)) throw new UsageError('--inspect reads the skeleton alone: give it no clip, --ops or --check');
  const overrides = overridesFrom(opts, given);
  const say = (d) => { if (!opts.quiet) io.err(line(d)); };

  const meshBytes = io.readBinary(opts.skeleton);
  if (!isMeshFile(opts.skeleton, meshBytes)) throw new Error(`${opts.skeleton}: not a venus .mesh (--skeleton takes a .mesh: make one with \`ico mesh ${opts.skeleton.replace(/\.[^./]*$/, '')}.fbx\`)`);
  const mod = await createMesh(io.readBinary(joinPath(io.root, 'mesh/mesh.wasm')));
  const boneMap = opts['bone-map'] ? utf8Decode(io.readBinary(opts['bone-map'])) : null;
  const rig = createRig(mod, meshBytes, { name: opts.skeleton, boneMap });
  try {
    if (opts.inspect) {
      const info = rig.inspect();
      if (opts.json) io.out(JSON.stringify(info, null, 2));
      else {
        io.out(`${info.mesh} · ${info.bones} bones · ${Object.keys(info.roles).length} roles`);
        for (const [r, b] of Object.entries(info.roles)) io.out(`  ${r.padEnd(26)}${b}`);
        if (info.unroled.length) io.out(`unroled: ${info.unroled.join(', ')}`);
        for (const n of info.notes) io.out(`note: ${n}`);
        for (const [c, l] of Object.entries(info.limbs)) io.out(`${c}: upper ${l.upper} m, lower ${l.lower} m, rest target [${l.restTarget.join(', ')}]`);
        for (const [s, p] of Object.entries(info.pivots)) io.out(`${s} foot: heel [${p.heel.join(', ')}], ball [${p.ball.join(', ')}], tip [${p.tip.join(', ')}]`);
        for (const d of info.diagnostics) io.out(line(d));
      }
      if (info.diagnostics.some(d => d.severity === 'error')) throw new Error(`${opts.skeleton}: the rig cannot drive this skeleton (see the errors above)`);
      return info;
    }

    // The clip: read, or a new empty one.
    let clip, diagnostics = [...rig.diagnostics];
    if (path) {
      const r = readClip(io.readBinary(path));
      diagnostics.push(...r.diagnostics);
      clip = r.clip;
    } else {
      clip = emptyClip({ name: opts.name || 'clip', fps: opts.fps, frames: opts.frames, skeleton: opts.skeleton.split('/').pop() });
    }
    let opsApplied = 0;
    if (clip && opts.ops && !diagnostics.some(d => d.severity === 'error')) {
      let ops;
      try { ops = JSON.parse(utf8Decode(io.readBinary(opts.ops))); } catch (e) { throw new Error(`${opts.ops}: not JSON (${e.message})`); }
      const r = applyOps(clip, ops, rig.solver ? rig : null);
      diagnostics.push(...r.diagnostics.map(d => (d.code === 'SCHEMA' && d.severity === 'error' ? { ...d, message: `${opts.ops}: ${d.message}` } : d)));
      clip = r.clip;
      opsApplied = (clip.meta.history || []).length;
    }
    const blocked = () => diagnostics.some(d => d.severity === 'error');
    if (!blocked() && opts.save) io.writeBinary(opts.save, text(writeClip(clip)));

    let result = null;
    if (!blocked()) {
      if (opts.check) diagnostics.push(...rig.check(clip).diagnostics);
      else {
        result = rig.bake(clip, overrides, { strict: opts.strict });
        diagnostics.push(...result.diagnostics);
      }
    }
    diagnostics.sort((a, b) => SEVERE[a.severity] - SEVERE[b.severity]);
    const errors = diagnostics.filter(d => d.severity === 'error' || (opts.strict && d.severity === 'warning'));

    let outPath = null;
    if (result && result.ok) {
      outPath = opts.out || result.fileName;
      io.writeBinary(outPath, result.bytes);
      if (opts.fbx) io.writeBinary(opts.fbx, result.fbx);
    }
    const summary = {
      tool: 'rig', input: path || null, skeleton: opts.skeleton, output: outPath, fbx: result && result.ok ? opts.fbx : null, saved: !blocked() ? opts.save : null,
      name: result && result.ok ? result.name : clip ? clip.name : null, fps: clip ? clip.fps : null, frames: clip ? clip.range[1] - clip.range[0] + 1 : null,
      ops: opsApplied, ok: !errors.length, diagnostics,
      ...(result && result.ok ? { resource: result.resource, rate: result.rate, events: result.events, rootMotion: result.report.rootMotion, travel: result.report.travel, turnDeg: result.report.turnDeg, warnings: result.warnings, bytes: result.bytes.length, fbxBytes: result.fbx.length } : {}),
    };
    if (opts.json) io.out(JSON.stringify(summary, null, 2));
    else {
      for (const d of diagnostics) say(d);
      if (result && result.ok) {
        for (const l of result.lines) io.out(l);
        for (const w of result.warnings) if (!opts.quiet) io.err(`${outPath}: ${w}`);
        io.out(`${result.name} · ${summary.frames} frames · ${clip.fps} fps · ${rig.skeleton.names.length} bones · ${result.bytes.length} bytes`);
        io.out(`  ${outPath}`);
        if (opts.fbx) io.out(`  ${opts.fbx}`);
      } else if (opts.check && !errors.length) io.out(`${clip.name}: ${diagnostics.length ? `${diagnostics.length} finding${diagnostics.length === 1 ? '' : 's'}` : 'clean'} over ${summary.frames} frames`);
      if (summary.saved) io.out(`  ${summary.saved}`);
    }
    if (errors.length) {
      const first = errors[0];
      throw new Error(`${errors.length} blocking diagnostic${errors.length === 1 ? '' : 's'}${opts.strict ? ' (--strict)' : ''}, first ${first.code}: ${first.message}`);
    }
    return summary;
  } finally { rig.free(); }
}

