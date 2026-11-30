// The animation half of the Mesh Importer's wasm (engine/mesh_export_wasm's
// `anim_*` exports, venus's core/mesh_import sampler and engine/anim_export
// writer): a take of an open source written as a venus `.anim` for a
// skeleton — the source's own skin, or an open `.mesh` file's — with the
// authoring ops (trim, loop blend, mirror, additive, root motion, events),
// and posed by the engine's own sampler. DOM-free and network-free, like
// the rest of lib/: it decorates the module createMesh() returned. The page
// for it is the Animation Importer (anim/).
//
//   const anim = animationOf(mod);
//   anim.stacks(source)                        -> [{ name, start, stop, fps, layers, curves, animatedModels }]
//   const e = anim.export(source, params)      -> { bytes, report, rate, lines, warnings, header, name, fileName, resource, events, rootMotion, pose(t), free() }
//   anim.suggestLoop(source, params, minLoop)  -> { verdict, in, out, gapDeg, stepDeg, line }   (seconds of the take)
//   const f = anim.openFile(bytes)             -> { info, name(), header(), resource(fileName), boneNames(), events(), rootMotion(), pose(meshFile, t), free() }
//
// `params` (defaultAnimParams() shape): stack index, fps 'file' (the
// file's rate) | a number (the report measures what the engine's lerp
// misses between frames at it), loop, loopFrame 'auto' (the last frame is
// the loop frame when it repeats the first within half its own step, else
// the loop point is one file frame later) | 'append' | 'never', skeleton (0
// = the source's own skin, else an open .mesh file's handle), the SAME axes
// and scale the mesh was exported with, range null | [start, stop] seconds
// of the take, loopBlend seconds of the end crossfaded onto the start,
// mirror, additive 'off' | 'first' | 'bind', rootMotion null | { xz, y, yaw
// }, rootBone (null = the skeleton's first root), name (null = venus's
// default: the file's stem, and the take's name when the file has several),
// events [{ time, name, value? }] (an event on the track `name` carrying
// `value`, 0 when none is given). For a clip of another skeleton's:
// retargetFrom null | 'skin' | 'joint_orient' | 'frame K' (how the source's
// rest pose is read; needs a skeleton), rest null (the clip's own file) |
// an open source, or an open .mesh file with 'skin', groundContact (hold the
// feet, and hands near the ground, in place; off), boneMap (a .bonemap's
// text, or null) and target (the skeleton's file name, which the default
// name ends in). An export keeps its wasm handle for
// pose() until free(); the bytes are a copy; `rate` says what was written
// and what the lerp misses; `name`, `fileName` and `resource` (the
// anim_clips.yaml entry) are venus's, `events` and `rootMotion` read back
// from the written clip.
import { utf8Encode, utf8Decode } from '../../shared/cabi.js';
import { parseAxes, formatAxes } from './axes.js';

export const ANIM_PARAMS_SIZE = 120;
export const ANIM_EVENT_RECORD = 24;
export const ANIM_FLAGS = { loop: 1, append: 2, never: 4, range: 16, mirror: 32, additiveFirst: 64, additiveBind: 128, rootXZ: 256, rootY: 512, rootYaw: 1024, groundContact: 2048 };
export const MAX_EVENTS = 64;
const LOOP_FRAME = { auto: 0, append: ANIM_FLAGS.append, never: ANIM_FLAGS.never };
const ADDITIVE = { off: 0, first: ANIM_FLAGS.additiveFirst, bind: ANIM_FLAGS.additiveBind };
const ADDITIVE_NAMES = ['off', 'first', 'bind'];
const LOOP_CLOSES = ['none', 'present', 'oneShort'];
const VERDICTS = ['none', 'present', 'oneShort', 'noCleanLoop'];
// anim_export_report's length (engine/mesh_export_wasm).
const REPORT_LEN = 58;

export function defaultAnimParams() {
  return {
    stack: 0, fps: 'file', loop: false, loopFrame: 'auto', skeleton: 0, axes: 'x y z', scale: 1,
    range: null, loopBlend: 0, mirror: false, additive: 'off', rootMotion: null, rootBone: null, name: null, events: [],
    retargetFrom: null, rest: null, boneMap: null, groundContact: false, target: null,
  };
}

// 'skin', 'joint_orient' or 'frame K' into the params' retarget kind and
// frame; null when nothing is retargeted. venus-mesh-tool's words.
export function parseRetargetFrom(text) {
  if (text == null || text === '') return null;
  const s = String(text).trim();
  if (s === 'skin') return { kind: 1, frame: 0 };
  if (s === 'joint_orient') return { kind: 2, frame: 0 };
  const m = /^frame\s+(\d+)$/.exec(s);
  if (m && +m[1] <= 4294967295) return { kind: 3, frame: +m[1] };
  throw new Error(`retarget_from wants skin, joint_orient or frame <k>, got '${text}'`);
}

const isInt32 = (v) => Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;

// The params checked and normalised: what the record will say.
function resolveParams(params) {
  const p = { ...defaultAnimParams(), ...params };
  const axes = typeof p.axes === 'string' ? parseAxes(p.axes) : p.axes;
  if (!(Number.isFinite(p.scale) && p.scale > 0)) throw new Error(`scale must be positive and finite, got ${p.scale}`);
  if (!(p.loopFrame in LOOP_FRAME)) throw new Error(`loopFrame must be auto, append or never, got ${p.loopFrame}`);
  if (!(p.additive in ADDITIVE)) throw new Error(`additive must be off, first or bind, got ${p.additive}`);
  let fps = 0, flags = 0;
  if (p.fps === 'auto') throw new Error("fps: auto is gone: a clip is written at the file's rate unless fps names one, and the report says what the lerp misses between frames");
  if (p.fps !== 'file') {
    if (!(Number.isInteger(p.fps) && p.fps > 0)) throw new Error(`fps must be file or a whole number of frames per second, got ${p.fps}`);
    fps = p.fps;
  }
  let range = null;
  if (p.range != null) {
    if (!Array.isArray(p.range) || p.range.length !== 2 || !p.range.every(Number.isFinite)) throw new Error(`range must be [start, stop] seconds, got ${JSON.stringify(p.range)}`);
    const [a, b] = p.range;
    if (a < 0 || !(b > a)) throw new Error(`range: the end must come after the start, got ${a}:${b}`);
    range = [a, b];
    flags |= ANIM_FLAGS.range;
  }
  if (!(Number.isFinite(p.loopBlend) && p.loopBlend >= 0)) throw new Error(`loopBlend must be seconds >= 0, got ${p.loopBlend}`);
  if (p.loop) flags |= ANIM_FLAGS.loop;
  flags |= LOOP_FRAME[p.loopFrame] | ADDITIVE[p.additive];
  if (p.mirror) flags |= ANIM_FLAGS.mirror;
  let rootMotion = null;
  if (p.rootMotion) {
    if (typeof p.rootMotion !== 'object') throw new Error('rootMotion must be null or { xz, y, yaw }');
    const rm = { xz: !!p.rootMotion.xz, y: !!p.rootMotion.y, yaw: !!p.rootMotion.yaw };
    if (rm.xz || rm.y || rm.yaw) {
      rootMotion = rm;
      if (rm.xz) flags |= ANIM_FLAGS.rootXZ;
      if (rm.y) flags |= ANIM_FLAGS.rootY;
      if (rm.yaw) flags |= ANIM_FLAGS.rootYaw;
    }
  }
  if (!Array.isArray(p.events)) throw new Error('events must be a list');
  if (p.events.length > MAX_EVENTS) throw new Error(`at most ${MAX_EVENTS} events per clip, got ${p.events.length}`);
  const events = p.events.map((e, i) => {
    if (!e || typeof e !== 'object') throw new Error(`event ${i + 1} is not an object`);
    const time = Number(e.time);
    if (!Number.isFinite(time) || time < 0) throw new Error(`event ${i + 1} needs a time in seconds, got ${e.time}`);
    const name = String(e.name == null ? '' : e.name).trim();
    if (!name) throw new Error(`event ${i + 1} at ${time} s needs a name`);
    const r = { time, name };
    if (e.value !== undefined && e.value !== null && e.value !== '') {
      const value = typeof e.value === 'string' ? Number(e.value) : e.value;
      if (!isInt32(value)) throw new Error(`event '${name}': the value must be a whole 32-bit number, got ${e.value}`);
      r.value = value;
    }
    return r;
  });
  const from = parseRetargetFrom(p.retargetFrom);
  const rest = p.rest == null ? null : p.rest;
  if (!from && rest) throw new Error('rest names the file retargetFrom reads: without it nothing would');
  const boneMap = p.boneMap == null || p.boneMap === '' ? null : String(p.boneMap);
  if (!from && boneMap != null) throw new Error("boneMap is the retarget's: it needs retargetFrom");
  if (!from && p.groundContact) throw new Error("groundContact is the retarget's: it needs retargetFrom");
  if (from && !p.skeleton) throw new Error('retargetFrom writes the clip for another skeleton: self is the one it animates already');
  if (from && from.kind === 3 && rest) throw new Error("a frame is of the clip's own take: rest means nothing with it");
  if (from && rest && rest.isMesh && from.kind === 2) throw new Error('a .mesh holds a bind pose, not joint orients: retarget from its skin');
  if (rest && !rest.handle) throw new Error('rest must be an open source or .mesh file');
  if (p.groundContact) flags |= ANIM_FLAGS.groundContact;
  const retarget = !from ? { kind: 0, rest: 0 } : from.kind === 3 ? { kind: 3, rest: from.frame } : { kind: rest && rest.isMesh ? 4 : from.kind, rest: rest ? rest.handle : 0 };
  const target = from && p.target ? String(p.target) : null;
  const name = p.name == null || String(p.name).trim() === '' ? null : String(p.name).trim();
  const rootBone = p.rootBone == null || String(p.rootBone).trim() === '' ? null : String(p.rootBone).trim();
  return { ...p, axes: formatAxes(axes), range, rootMotion, events, name, rootBone, groundContact: !!p.groundContact, target, boneMap, rest: rest ? rest.name || true : null, resolved: { axes, fps, flags, retarget } };
}

export function animationOf(mod) {
  const { E, heap, withScratch, lastError, f32, f64s } = mod;
  if (E.anim_params_size() !== ANIM_PARAMS_SIZE) throw new Error(`mesh.wasm anim params are ${E.anim_params_size()} bytes, expected ${ANIM_PARAMS_SIZE}`);

  function str(fn) {
    const len = fn(0, 0);
    if (!len) return '';
    return withScratch(len, p => { fn(p, len); return utf8Decode(heap().slice(p, p + len)); });
  }
  const lines = (fn) => { const out = []; for (let i = 0; ; i++) { const l = str((o, c) => fn(i, o, c)); if (!l) break; out.push(l); } return out; };

  function stacks(source) {
    const h = source.handle;
    const n = E.anim_src_stacks(h);
    return Array.from({ length: n }, (_, i) => {
      const s = f64s(p => E.anim_src_stack(h, i, p), 6);
      return { name: str((o, c) => E.anim_src_stack_name(h, i, o, c)), start: s[0], stop: s[1], fps: s[2], layers: s[3], curves: s[4], animatedModels: s[5] };
    });
  }

  // The params block, the event records and every string in one scratch
  // arena for the call: `fn(ptr)` runs with it filled.
  function withParams(params, sourceName, fn) {
    const p = resolveParams(params);
    const enc = (s) => (s ? utf8Encode(s) : new Uint8Array(0));
    const strings = { name: enc(p.name), root: enc(p.rootBone), source: enc(sourceName || ''), target: enc(p.target), map: enc(p.boneMap), events: p.events.map(e => enc(e.name)) };
    let total = ANIM_PARAMS_SIZE + p.events.length * ANIM_EVENT_RECORD;
    const stringBytes = strings.name.length + strings.root.length + strings.source.length + strings.target.length + strings.map.length + strings.events.reduce((n, b) => n + b.length, 0);
    total += stringBytes;
    const result = withScratch(total, base => {
      const v = new DataView(heap().buffer, base, total);
      let cursor = ANIM_PARAMS_SIZE + p.events.length * ANIM_EVENT_RECORD;
      const put = (bytes) => { if (!bytes.length) return [0, 0]; heap().set(bytes, base + cursor); const at = base + cursor; cursor += bytes.length; return [at, bytes.length]; };
      const [namePtr, nameLen] = put(strings.name);
      const [rootPtr, rootLen] = put(strings.root);
      const [sourcePtr, sourceLen] = put(strings.source);
      const [targetPtr, targetLen] = put(strings.target);
      const [mapPtr, mapLen] = put(strings.map);
      p.events.forEach((e, i) => {
        const [ptr, len] = put(strings.events[i]);
        const o = ANIM_PARAMS_SIZE + i * ANIM_EVENT_RECORD;
        v.setFloat64(o, e.time, true);
        v.setInt32(o + 8, e.value === undefined ? 0 : e.value, true);
        v.setUint32(o + 12, ptr, true);
        v.setUint32(o + 16, len, true);
        v.setUint32(o + 20, 0, true);
      });
      v.setUint32(0, p.resolved.flags, true);
      v.setUint32(4, p.stack >>> 0, true);
      v.setUint32(8, p.resolved.fps >>> 0, true);
      v.setUint32(12, p.skeleton >>> 0, true);
      p.resolved.axes.forEach(([src, sign], k) => v.setUint32(16 + k * 4, src | (sign < 0 ? 4 : 0), true));
      v.setFloat32(28, p.scale, true);
      v.setFloat64(32, p.range ? p.range[0] : 0, true);
      v.setFloat64(40, p.range ? p.range[1] : 0, true);
      v.setFloat64(48, p.loopBlend, true);
      v.setFloat64(56, p.minLoop > 0 ? p.minLoop : 0, true);
      v.setUint32(64, p.events.length ? base + ANIM_PARAMS_SIZE : 0, true);
      v.setUint32(68, p.events.length, true);
      v.setUint32(72, namePtr, true);
      v.setUint32(76, nameLen, true);
      v.setUint32(80, rootPtr, true);
      v.setUint32(84, rootLen, true);
      v.setUint32(88, sourcePtr, true);
      v.setUint32(92, sourceLen, true);
      v.setUint32(96, p.resolved.retarget.kind, true);
      v.setUint32(100, p.resolved.retarget.rest, true);
      v.setUint32(104, targetPtr, true);
      v.setUint32(108, targetLen, true);
      v.setUint32(112, mapPtr, true);
      v.setUint32(116, mapLen, true);
      return fn(base);
    });
    const { resolved, minLoop, ...rest } = p;
    return { result, params: rest };
  }

  function poseOf(fn, bones) {
    return withScratch(Math.max(1, bones) * 32, p => { const n = fn(p); return n ? f32(p, n * 8) : null; });
  }
  const floats = (fn) => withScratch(4, lp => { const ptr = fn(lp); if (!ptr) return null; const len = new Uint32Array(heap().buffer, lp, 1)[0]; return f32(ptr, len); });
  // `count` events: (seconds, value) and the track's name.
  function eventsOf(fn, count) {
    return Array.from({ length: count }, (_, i) => {
      const got = withScratch(16, o => { const n = fn(i, o, 0, 0); const f = new Float64Array(heap().buffer, o, 2); return { time: f[0], value: f[1], n }; });
      const name = got.n ? withScratch(got.n, p => { fn(i, 0, p, got.n); return utf8Decode(heap().slice(p, p + got.n)); }) : '';
      return { time: got.time, name, value: got.value };
    });
  }

  const num = (x) => (Number.isNaN(x) ? null : x);
  function wrapExport(handle, params) {
    const r = f64s(p => E.anim_export_report(handle, p), REPORT_LEN);
    const report = {
      fps: r[0], keyframes: r[1], duration: r[2], bones: r[3], matched: r[4], restFilled: r[5], unmatchedModels: r[6],
      variableRotation: r[7], variablePosition: r[8], hasLoopFrame: r[11] !== 0,
      // How the loop closed, read off the take's authored frames: the largest
      // joint gap from its last frame to its first against the largest joint
      // step into the last; the cycle's period, the take's span it samples, and
      // frames eased past the take's end (a one-short loop above the file's rate).
      loop: { close: LOOP_CLOSES[r[12]] || 'none', gapDeg: r[9], gapPos: r[10], stepDeg: r[47], stepPos: r[48], period: r[49], take: r[50], takeFrames: r[51], easedFrames: r[52], spacing: r[53], speed: r[54] },
      rotationStep: r[13], positionStep: r[14], verifiedDeg: r[15], verifiedPos: r[16], bytes: r[17], sourceFps: r[18], start: r[19],
      source: { curves: r[20], keys: r[21], cubic: r[22], weighted: r[23], constant: r[24], linear: r[25], tcb: r[26], sparse: r[27], outsideRange: r[28], layers: r[29], layerConflicts: r[30] },
      events: r[31], range: r[32] !== 0 ? [r[33], r[34]] : null,
      loopBlend: { seconds: r[56], frames: r[35], cut: r[57] !== 0 },
      mirror: { pairs: r[36], offPlane: r[37], inPlace: r[55] },
      rootMotion: r[38] !== 0, travel: [r[39], r[40], r[41]], turnDeg: r[42], additive: ADDITIVE_NAMES[r[43]] || 'off', nameCut: r[44] !== 0, stackRange: [r[45], r[46]],
      params,
    };
    const rr = f64s(p => E.anim_export_rate(handle, p), 5);
    const rate = { fps: rr[0], baseFps: rr[1], gapDeg: num(rr[2]), gapPos: num(rr[3]), file: rr[4] !== 0 };
    const bytes = withScratch(4, lp => { const ptr = E.anim_export_bytes(handle, lp); const len = new Uint32Array(heap().buffer, lp, 1)[0]; return heap().slice(ptr, ptr + len); });
    return {
      get handle() { return handle; },
      bytes, report, rate,
      lines: lines((i, o, c) => E.anim_export_line(handle, i, o, c)),
      warnings: lines((i, o, c) => E.anim_export_warning(handle, i, o, c)),
      header: str((o, c) => E.anim_export_header(handle, o, c)),
      // The clip's name as written (at most 30 bytes), the file it is saved
      // as, and its anim_clips.yaml entry: one spelling, venus's.
      name: str((o, c) => E.anim_export_name(handle, o, c)),
      fileName: str((o, c) => E.anim_export_file_name(handle, o, c)),
      resource: str((o, c) => E.anim_export_resource(handle, o, c)),
      // As written and read back: in firing order, times on venus's 1/8192 s grid.
      events: eventsOf((i, o, n, c) => E.anim_export_event(handle, i, o, n, c), report.events),
      // Float32Array(keyframes × 4) of [x, y, z, yaw] displacement from frame 0, or null.
      rootMotion: floats(lp => E.anim_export_root_motion(handle, lp)),
      // The engine's pose at `t` seconds: one dual quaternion (real xyzw,
      // dual xyzw) per bone, as the vertex shader consumes them; an
      // additive clip composed over its reference at weight 1.
      pose(t) { if (!handle) throw new Error('anim: export freed'); return poseOf(p => E.anim_export_pose(handle, t, p), report.bones); },
      free() { if (handle) { E.anim_export_free(handle); handle = 0; } },
    };
  }

  function exportAnim(source, params = {}) {
    const { result: h, params: resolved } = withParams(params, source.name, pp => E.anim_export(source.handle, pp));
    if (!h) throw new Error(`anim: ${lastError() || 'export failed'}`);
    return wrapExport(h, resolved);
  }

  // Where the whole take cycles, as a suggestion: the pair of its authored
  // frames at least `minLoop` seconds apart whose poses match best (the
  // root's travel and turn left out), in seconds of the file, judged as the
  // loop decision judges a take's ends — verdict 'present' (the out frame
  // repeats the in frame), 'oneShort' (a step short of it), 'noCleanLoop',
  // or 'none' (the take is shorter than minLoop; in and out null) — with the
  // largest joint gap and step in degrees, and venus's line for it.
  function suggestLoop(source, params = {}, minLoop = 0.5) {
    const ask = (cap) => withParams({ ...params, minLoop }, source.name, pp => withScratch(40 + cap, o => {
      const n = E.anim_suggest_loop(source.handle, pp, o, o + 40, cap);
      if (!n) return null;
      const f = Array.from(new Float64Array(heap().buffer, o, 5));
      return { f, n, line: n <= cap ? utf8Decode(heap().slice(o + 40, o + 40 + n)) : null };
    })).result;
    let got = ask(512);
    if (got && got.line === null) got = ask(got.n);
    if (!got) throw new Error(`anim: ${lastError() || 'no suggestion'}`);
    const [a, b, gapDeg, stepDeg, verdict] = got.f;
    return { verdict: VERDICTS[verdict] || 'none', in: num(a), out: num(b), gapDeg: num(gapDeg), stepDeg: num(stepDeg), line: got.line };
  }

  function openFile(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!u.length) throw new Error('anim: empty file');
    let handle = withScratch(u.length, p => { heap().set(u, p); return E.anim_file_open(p, u.length); });
    if (!handle) throw new Error(`anim: ${lastError() || 'not a venus .anim'}`);
    const i = f64s(p => E.anim_file_info(handle, p), 12);
    const info = { bones: i[0], keyframes: i[1], fps: i[2], duration: i[3], hasLoopFrame: i[4] !== 0, named: i[5] !== 0, events: i[6], loop: i[7] !== 0, additive: i[8] !== 0, rootMotion: i[9] !== 0, hasName: i[10] !== 0 };
    const live = () => { if (!handle) throw new Error('anim: file freed'); };
    return {
      get handle() { return handle; },
      info,
      name() { live(); return str((o, c) => E.anim_file_name(handle, o, c)); },
      header() { live(); return str((o, c) => E.anim_file_header(handle, o, c)); },
      // Its anim_clips.yaml entry: under its clip name, or (a clip without
      // one) the stem of `fileName`, the name the file was dropped as.
      resource(fileName = '') {
        live();
        const nb = utf8Encode(String(fileName));
        return withScratch(nb.length, np => { heap().set(nb, np); return str((o, c) => E.anim_file_resource(handle, nb.length ? np : 0, nb.length, o, c)); });
      },
      boneNames() { live(); return info.named ? Array.from({ length: info.bones }, (_, k) => str((o, c) => E.anim_file_bone_name(handle, k, o, c))) : []; },
      events() { live(); return eventsOf((k, o, n, c) => E.anim_file_event(handle, k, o, n, c), info.events); },
      rootMotion() { live(); return floats(lp => E.anim_file_root_motion(handle, lp)); },
      // Posed on an open .mesh file's skeleton (createMesh().openFile); null
      // when the bone counts disagree. An additive file composes over the
      // mesh's bind locals.
      pose(meshFile, t) { live(); return poseOf(p => E.anim_file_pose(handle, meshFile.handle, t, p), info.bones); },
      free() { if (handle) { E.anim_file_free(handle); handle = 0; } },
    };
  }

  return { stacks, export: exportAnim, suggestLoop, openFile };
}
