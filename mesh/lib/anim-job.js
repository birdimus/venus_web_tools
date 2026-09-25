// The animation half of the Mesh Importer's wasm (engine/mesh_export_wasm's
// `anim_*` exports, venus's core/mesh_import sampler and engine/anim_export
// writer): a take of an open source written as a venus `.anim` for a
// skeleton — the source's own skin, or an open `.mesh` file's — and posed
// by the engine's own sampler. DOM-free and network-free, like the rest of
// lib/: it decorates the module createMesh() returned.
//
//   const anim = animationOf(mod);
//   anim.stacks(source)                       -> [{ name, start, stop, fps, layers, curves, animatedModels }]
//   const e = anim.export(source, params)     -> { bytes, report, lines, warnings, pose(t), free() }
//   const f = anim.openFile(bytes)            -> { info, boneNames(), pose(meshFile, t), free() }
//
// `params` (defaultAnimParams() shape): stack index, fps 'auto' (the
// smallest of 1x/2x/4x/8x the file's rate whose lerp stays within a quarter
// degree between frames, by measure — the engine lerps, so curves a low
// rate cuts get more frames) | 'file' | a number, loop, loopFrame 'auto' |
// 'append' | 'never', skeleton (0 = the source's own skin, else an open
// .mesh file's handle), and the SAME axes and scale the mesh was exported
// with. An export keeps its wasm handle for pose() until free(); the bytes
// are a copy; `rate` says what was chosen and measured.
import { utf8Decode } from '../../shared/cabi.js';
import { parseAxes, formatAxes } from './axes.js';

export const ANIM_PARAMS_SIZE = 32;
const LOOP_FRAME = { auto: 0, append: 2, never: 4 };

const FILE_RATE = 8;

export function defaultAnimParams() {
  return { stack: 0, fps: 'auto', loop: false, loopFrame: 'auto', skeleton: 0, axes: 'x y z', scale: 1 };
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

  function writeParams(ptr, params) {
    const p = { ...defaultAnimParams(), ...params };
    const axes = typeof p.axes === 'string' ? parseAxes(p.axes) : p.axes;
    if (!(Number.isFinite(p.scale) && p.scale > 0)) throw new Error(`scale must be positive and finite, got ${p.scale}`);
    if (!(p.loopFrame in LOOP_FRAME)) throw new Error(`loopFrame must be auto, append or never, got ${p.loopFrame}`);
    let fps = 0, rateFlag = 0;
    if (p.fps === 'file') rateFlag = FILE_RATE;
    else if (p.fps !== 'auto') {
      if (!(Number.isInteger(p.fps) && p.fps > 0)) throw new Error(`fps must be auto, file or a whole number of frames per second, got ${p.fps}`);
      fps = p.fps;
    }
    const v = new DataView(heap().buffer, ptr, ANIM_PARAMS_SIZE);
    v.setUint32(0, (p.loop ? 1 : 0) | LOOP_FRAME[p.loopFrame] | rateFlag, true);
    v.setUint32(4, p.stack >>> 0, true);
    v.setUint32(8, fps >>> 0, true);
    v.setUint32(12, p.skeleton >>> 0, true);
    axes.forEach(([src, sign], k) => v.setUint32(16 + k * 4, src | (sign < 0 ? 4 : 0), true));
    v.setFloat32(28, p.scale, true);
    return { ...p, axes: formatAxes(axes) };
  }

  function poseOf(fn, bones) {
    return withScratch(Math.max(1, bones) * 32, p => { const n = fn(p); return n ? f32(p, n * 8) : null; });
  }

  function wrapExport(handle, params) {
    const r = f64s(p => E.anim_export_report(handle, p), 32);
    const report = {
      fps: r[0], keyframes: r[1], duration: r[2], bones: r[3], matched: r[4], restFilled: r[5], unmatchedModels: r[6],
      variableRotation: r[7], variablePosition: r[8], loopDeltaDeg: r[9], loopDeltaPos: r[10],
      hasLoopFrame: r[11] !== 0, loopFrameAppended: r[12] !== 0, rotationStep: r[13], positionStep: r[14],
      verifiedDeg: r[15], verifiedPos: r[16], bytes: r[17], sourceFps: r[18], start: r[19],
      source: { curves: r[20], keys: r[21], cubic: r[22], weighted: r[23], constant: r[24], linear: r[25], tcb: r[26], sparse: r[27], outsideRange: r[28], layers: r[29], layerConflicts: r[30] },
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
      // The engine's pose at `t` seconds: one dual quaternion (real xyzw,
      // dual xyzw) per bone, as the vertex shader consumes them.
      pose(t) { if (!handle) throw new Error('anim: export freed'); return poseOf(p => E.anim_export_pose(handle, t, p), report.bones); },
      free() { if (handle) { E.anim_export_free(handle); handle = 0; } },
    };
  }

  function exportAnim(source, params = {}) {
    let resolved;
    const h = withScratch(ANIM_PARAMS_SIZE, pp => { resolved = writeParams(pp, params); return E.anim_export(source.handle, pp); });
    if (!h) throw new Error(`anim: ${lastError() || 'export failed'}`);
    return wrapExport(h, resolved);
  }

  function openFile(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!u.length) throw new Error('anim: empty file');
    let handle = withScratch(u.length, p => { heap().set(u, p); return E.anim_file_open(p, u.length); });
    if (!handle) throw new Error(`anim: ${lastError() || 'not a venus .anim'}`);
    const i = f64s(p => E.anim_file_info(handle, p), 6);
    const info = { bones: i[0], keyframes: i[1], fps: i[2], duration: i[3], hasLoopFrame: i[4] !== 0, named: i[5] !== 0 };
    return {
      get handle() { return handle; },
      info,
      boneNames() { return info.named ? Array.from({ length: info.bones }, (_, k) => str((o, c) => E.anim_file_bone_name(handle, k, o, c))) : []; },
      // Posed on an open .mesh file's skeleton (createMesh().openFile); null
      // when the bone counts disagree.
      pose(meshFile, t) { if (!handle) throw new Error('anim: file freed'); return poseOf(p => E.anim_file_pose(handle, meshFile.handle, t, p), info.bones); },
      free() { if (handle) { E.anim_file_free(handle); handle = 0; } },
    };
  }

  return { stacks, export: exportAnim, openFile };
}
