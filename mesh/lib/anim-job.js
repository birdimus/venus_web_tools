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
//   anim.stacks(source)                       -> [{ name, start, stop, fps, layers, curves, animatedModels }]
//   const e = anim.export(source, params)     -> { bytes, report, rate, lines, warnings, header, events, rootMotion, pose(t), free() }
//   anim.loopPoints(source, params, minLoop)  -> { in, out, cost }   (seconds of the take)
//   const f = anim.openFile(bytes)            -> { info, name(), header(), boneNames(), events(), rootMotion(), pose(meshFile, t), free() }
//
// `params` (defaultAnimParams() shape): stack index, fps 'auto' (the
// smallest of 1x/2x/4x/8x the file's rate whose lerp stays within a quarter
// degree between frames, by measure — the engine lerps, so curves a low
// rate cuts get more frames) | 'file' | a number, loop, loopFrame 'auto' |
// 'append' | 'never', skeleton (0 = the source's own skin, else an open
// .mesh file's handle), the SAME axes and scale the mesh was exported with,
// range null | [start, stop] seconds of the take, loopBlend seconds eased
// into frame 0, mirror, additive 'off' | 'first' | 'bind', rootMotion null |
// { xz, y, yaw }, rootBone (null = the skeleton's first root), name (null =
// the take's), events [{ time, name, id? }] (a missing id is FNV-1a of the
// name, computed by venus). An export keeps its wasm handle for pose()
// until free(); the bytes are a copy; `rate` says what was chosen and
// measured; `events` and `rootMotion` are read back from the written clip.
import { utf8Encode, utf8Decode } from '../../shared/cabi.js';
import { parseAxes, formatAxes } from './axes.js';

export const ANIM_PARAMS_SIZE = 80;
export const ANIM_EVENT_RECORD = 24;
export const ANIM_FLAGS = { loop: 1, append: 2, never: 4, fileRate: 8, range: 16, mirror: 32, additiveFirst: 64, additiveBind: 128, rootXZ: 256, rootY: 512, rootYaw: 1024 };
export const MAX_EVENTS = 64;
const LOOP_FRAME = { auto: 0, append: ANIM_FLAGS.append, never: ANIM_FLAGS.never };
const ADDITIVE = { off: 0, first: ANIM_FLAGS.additiveFirst, bind: ANIM_FLAGS.additiveBind };
const ADDITIVE_NAMES = ['off', 'first', 'bind'];

export function defaultAnimParams() {
  return {
    stack: 0, fps: 'auto', loop: false, loopFrame: 'auto', skeleton: 0, axes: 'x y z', scale: 1,
    range: null, loopBlend: 0, mirror: false, additive: 'off', rootMotion: null, rootBone: null, name: null, events: [],
  };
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
  if (p.fps === 'file') flags |= ANIM_FLAGS.fileRate;
  else if (p.fps !== 'auto') {
    if (!(Number.isInteger(p.fps) && p.fps > 0)) throw new Error(`fps must be auto, file or a whole number of frames per second, got ${p.fps}`);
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
    if (e.id !== undefined && e.id !== null && e.id !== '') {
      const id = typeof e.id === 'string' ? Number(e.id) : e.id;
      if (!isInt32(id)) throw new Error(`event '${name}': the id must be a whole 32-bit number, got ${e.id}`);
      r.id = id;
    }
    return r;
  });
  const name = p.name == null || String(p.name).trim() === '' ? null : String(p.name).trim();
  const rootBone = p.rootBone == null || String(p.rootBone).trim() === '' ? null : String(p.rootBone).trim();
  return { ...p, axes: formatAxes(axes), range, rootMotion, events, name, rootBone, resolved: { axes, fps, flags } };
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
    const strings = { name: enc(p.name), root: enc(p.rootBone), source: enc(sourceName || ''), events: p.events.map(e => enc(e.name)) };
    let total = ANIM_PARAMS_SIZE + p.events.length * ANIM_EVENT_RECORD;
    const stringBytes = strings.name.length + strings.root.length + strings.source.length + strings.events.reduce((n, b) => n + b.length, 0);
    total += stringBytes;
    const result = withScratch(total, base => {
      const v = new DataView(heap().buffer, base, total);
      let cursor = ANIM_PARAMS_SIZE + p.events.length * ANIM_EVENT_RECORD;
      const put = (bytes) => { if (!bytes.length) return [0, 0]; heap().set(bytes, base + cursor); const at = base + cursor; cursor += bytes.length; return [at, bytes.length]; };
      const [namePtr, nameLen] = put(strings.name);
      const [rootPtr, rootLen] = put(strings.root);
      const [sourcePtr, sourceLen] = put(strings.source);
      p.events.forEach((e, i) => {
        const [ptr, len] = put(strings.events[i]);
        const o = ANIM_PARAMS_SIZE + i * ANIM_EVENT_RECORD;
        v.setFloat32(o, e.time, true);
        v.setInt32(o + 4, e.id === undefined ? 0 : e.id, true);
        v.setUint32(o + 8, ptr, true);
        v.setUint32(o + 12, len, true);
        v.setUint32(o + 16, e.id === undefined ? 0 : 1, true);
        v.setUint32(o + 20, 0, true);
      });
      v.setUint32(0, p.resolved.flags, true);
      v.setUint32(4, p.stack >>> 0, true);
      v.setUint32(8, p.resolved.fps >>> 0, true);
      v.setUint32(12, p.skeleton >>> 0, true);
      p.resolved.axes.forEach(([src, sign], k) => v.setUint32(16 + k * 4, src | (sign < 0 ? 4 : 0), true));
      v.setFloat32(28, p.scale, true);
      v.setFloat32(32, p.range ? p.range[0] : 0, true);
      v.setFloat32(36, p.range ? p.range[1] : 0, true);
      v.setFloat32(40, p.loopBlend, true);
      v.setFloat32(44, p.minLoop > 0 ? p.minLoop : 0, true);
      v.setUint32(48, p.events.length ? base + ANIM_PARAMS_SIZE : 0, true);
      v.setUint32(52, p.events.length, true);
      v.setUint32(56, namePtr, true);
      v.setUint32(60, nameLen, true);
      v.setUint32(64, rootPtr, true);
      v.setUint32(68, rootLen, true);
      v.setUint32(72, sourcePtr, true);
      v.setUint32(76, sourceLen, true);
      return fn(base);
    });
    const { resolved, minLoop, ...rest } = p;
    return { result, params: rest };
  }

  function poseOf(fn, bones) {
    return withScratch(Math.max(1, bones) * 32, p => { const n = fn(p); return n ? f32(p, n * 8) : null; });
  }
  const floats = (fn) => withScratch(4, lp => { const ptr = fn(lp); if (!ptr) return null; const len = new Uint32Array(heap().buffer, lp, 1)[0]; return f32(ptr, len); });
  function eventsOf(fn) {
    const out = [];
    for (let i = 0; ; i++) {
      const got = withScratch(16, o => { const n = fn(i, o, 0, 0); if (!n) return null; const time = new Float64Array(heap().buffer, o, 2); return { time: time[0], id: time[1], n }; });
      if (!got) break;
      const name = withScratch(got.n, p => { fn(i, 0, p, got.n); return utf8Decode(heap().slice(p, p + got.n)); });
      out.push({ time: got.time, name, id: got.id });
    }
    return out;
  }

  function wrapExport(handle, params) {
    const r = f64s(p => E.anim_export_report(handle, p), 48);
    const report = {
      fps: r[0], keyframes: r[1], duration: r[2], bones: r[3], matched: r[4], restFilled: r[5], unmatchedModels: r[6],
      variableRotation: r[7], variablePosition: r[8], loopDeltaDeg: r[9], loopDeltaPos: r[10],
      hasLoopFrame: r[11] !== 0, loopFrameAppended: r[12] !== 0, rotationStep: r[13], positionStep: r[14],
      verifiedDeg: r[15], verifiedPos: r[16], bytes: r[17], sourceFps: r[18], start: r[19],
      source: { curves: r[20], keys: r[21], cubic: r[22], weighted: r[23], constant: r[24], linear: r[25], tcb: r[26], sparse: r[27], outsideRange: r[28], layers: r[29], layerConflicts: r[30] },
      events: r[31], range: r[32] !== 0 ? [r[33], r[34]] : null, loopBlendFrames: r[35], mirrorPairs: r[36], mirrorAsymmetric: r[37],
      rootMotion: r[38] !== 0, travel: [r[39], r[40], r[41]], turnDeg: r[42], additive: ADDITIVE_NAMES[r[43]] || 'off', nameCut: r[44] !== 0, stackRange: [r[45], r[46]],
      params,
    };
    const rr = f64s(p => E.anim_export_rate(handle, p), 8);
    const num = (x) => (Number.isNaN(x) ? null : x);
    const rate = { fps: rr[0], baseFps: rr[1], multiple: rr[2], gapDeg: num(rr[3]), gapPos: num(rr[4]), baseGapDeg: num(rr[5]), baseGapPos: num(rr[6]), capped: rr[7] !== 0 };
    const bytes = withScratch(4, lp => { const ptr = E.anim_export_bytes(handle, lp); const len = new Uint32Array(heap().buffer, lp, 1)[0]; return heap().slice(ptr, ptr + len); });
    return {
      get handle() { return handle; },
      bytes, report, rate,
      lines: lines((i, o, c) => E.anim_export_line(handle, i, o, c)),
      warnings: lines((i, o, c) => E.anim_export_warning(handle, i, o, c)),
      header: str((o, c) => E.anim_export_header(handle, o, c)),
      // As written and read back: sorted, ids filled in.
      events: eventsOf((i, o, n, c) => E.anim_export_event(handle, i, o, n, c)),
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

  // Where the take cycles: the pair of frames at least `minLoop` seconds
  // apart whose poses match best (the root's position left out), in seconds
  // of the take, with the pose cost. Throws when no such pair exists.
  function loopPoints(source, params = {}, minLoop = 0.5) {
    const { result } = withParams({ ...params, minLoop }, source.name, pp => f64s(o => E.anim_loop_points(source.handle, pp, o), 3));
    if (!result) throw new Error(`anim: ${lastError() || 'no loop found'}`);
    return { in: result[0], out: result[1], cost: result[2] };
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
      boneNames() { live(); return info.named ? Array.from({ length: info.bones }, (_, k) => str((o, c) => E.anim_file_bone_name(handle, k, o, c))) : []; },
      events() { live(); return eventsOf((k, o, n, c) => E.anim_file_event(handle, k, o, n, c)); },
      rootMotion() { live(); return floats(lp => E.anim_file_root_motion(handle, lp)); },
      // Posed on an open .mesh file's skeleton (createMesh().openFile); null
      // when the bone counts disagree. An additive file composes over the
      // mesh's bind locals.
      pose(meshFile, t) { live(); return poseOf(p => E.anim_file_pose(handle, meshFile.handle, t, p), info.bones); },
      free() { if (handle) { E.anim_file_free(handle); handle = 0; } },
    };
  }

  return { stacks, export: exportAnim, loopPoints, openFile };
}
