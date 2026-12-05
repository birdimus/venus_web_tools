// The control rig on a character: load its venus .mesh, give its bones
// roles, check a clip by solving every frame, and bake it to a venus .anim
// through the exporter `ico anim` runs (mesh.wasm's animation half), with
// the FBX take in between. DOM-free and network-free: the caller hands in
// the mesh module (mesh/lib/mesh-job.js createMesh), so the page, the CLI
// and the tests share one driver.
//
//   const rig = createRig(mod, meshBytes, { name: 'hero.mesh', boneMap });
//   rig.diagnostics                       // the skeleton's: ROLE_MISSING, ...
//   const { diagnostics } = rig.check(clip);
//   const out = rig.bake(clip, { loop: true });  // { ok, fbx, bytes, name, fileName, ... }
//   rig.free();
import { animationOf, defaultAnimParams } from '../../mesh/lib/anim-job.js';
import { readMeshSkeleton, bindLocals, assignRoles, checkSkeleton } from './skeleton.js';
import { createSolver, footPivots } from './solve.js';
import { evaluator } from './clip.js';
import { writeTake } from './fbx-take.js';
import { eulerDegOf, unwrapEuler, qconj, qmul, qnorm, dot, sub, len, norm, add, scale, qrot, QI } from './math.js';
import { LIMBS } from './controls.js';

const JOINT = { arm: 'elbow', leg: 'knee' };
const ROOT = { arm: 'shoulder', leg: 'hip' };
const cm = (m) => `${Math.round(m * 100)} cm`;
const m2 = (m) => (m < 0.1 ? `${Math.round(m * 1000)} mm` : `${(Math.round(m * 100) / 100).toFixed(2)} m`);
const degs = (d) => `${Math.round(d)}°`;
const framesText = (a, b) => (a === b ? `at frame ${a}` : `at frames ${a} to ${b}`);

// One message per code, worst value over the frames it covers.
function message(d, a, b) {
  const kind = d.control && d.control.startsWith('arm') ? 'arm' : 'leg';
  const at = framesText(a, b);
  switch (d.code) {
    case 'IK_UNREACHABLE': return `${d.control} target is ${m2(d.amount)} beyond reach ${at}; move it closer or enable stretch`;
    case 'OVER_STRETCH': return `${d.control} wants ${d.amount.toFixed(2)}x stretch ${at}, past stretchMax ${d.max}; clamped`;
    case 'JOINT_LIMIT':
      if (d.fk && d.backward) return `${d.control} ${JOINT[kind]} bends backward ${degs(d.amount)} ${at}; key ${d.control}.fkLower the other way`;
      if (d.fk) return `${d.control} ${JOINT[kind]} bends ${degs(d.amount)} past its 150° limit ${at}; clamped`;
      return `${d.control} target is too close to the ${ROOT[kind]}, so the ${JOINT[kind]} would bend ${degs(d.amount)} past its 150° limit ${at}; move the target away`;
    case 'POLE_FLIP':
      return d.onLine ? `${d.control} pole lies on the limb ${at}, so the ${JOINT[kind]} has no direction; move the pole off the line, or remove the ${d.control}.pole track for autoPole`
        : `${d.control} ${JOINT[kind]} flips ${degs(d.amount)} ${at}; move the pole, or remove the ${d.control}.pole track for autoPole`;
    case 'FOOT_SLIDE': return `${d.control} slides ${cm(d.amount)} off its pin ${at}; the pin is out of reach, or ${d.control}.ikfk is below 1`;
    case 'GROUND_PENETRATION': return `${d.control.replace('leg', 'foot')} is ${cm(d.amount)} below ground ${at}; raise ${d.control}.target or the cog`;
    case 'SPACE_POP': return `${d.control} target jumps ${cm(d.amount)} ${at} because its space changed; key ${d.control}.target in the new space on that frame`;
    default: return `${d.code} ${at}`;
  }
}
const SEVERITY = { IK_UNREACHABLE: 'warning', OVER_STRETCH: 'warning', JOINT_LIMIT: 'warning', POLE_FLIP: 'warning', FOOT_SLIDE: 'warning', GROUND_PENETRATION: 'warning', SPACE_POP: 'warning' };

// Per-frame findings to diagnostics: a run of consecutive frames with the
// same code and control is one entry, at its worst.
export function mergeFindings(found) {
  const groups = new Map();
  for (const d of found) {
    const key = `${d.code}|${d.control}|${d.fk ? 1 : 0}|${d.backward ? 1 : 0}|${d.onLine ? 1 : 0}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  const out = [];
  for (const list of groups.values()) {
    list.sort((x, y) => x.frame - y.frame);
    let run = [list[0]];
    const flush = () => {
      const worst = run.reduce((w, d) => (d.amount > w.amount ? d : w), run[0]);
      const a = run[0].frame, b = run[run.length - 1].frame;
      const e = { code: worst.code, severity: SEVERITY[worst.code] || 'warning', control: worst.control, frame: a, message: message(worst, a, b) };
      if (b !== a) e.frames = [a, b];
      out.push(e);
    };
    for (let i = 1; i < list.length; i++) {
      if (list[i].frame === run[run.length - 1].frame + 1) run.push(list[i]);
      else if (list[i].frame !== run[run.length - 1].frame) { flush(); run = [list[i]]; }
    }
    flush();
  }
  return out.sort((x, y) => x.frame - y.frame || (x.control || '').localeCompare(y.control || '') || x.code.localeCompare(y.code));
}

// The foot's extent from the vertices weighted to the foot and toes.
function footBounds(arrays, sk, roles, side) {
  const foot = roles[`${side}Foot`], toes = roles[`${side}Toes`];
  if (foot === undefined || !arrays.boneIndices || !arrays.boneWeights) return null;
  const a = sk.bind[foot].t;
  const b = toes !== undefined ? sk.bind[toes].t : null;
  const dir = b ? norm([b[0] - a[0], 0, b[2] - a[2]], [0, 0, 1]) : [0, 0, 1];
  const pos = arrays.positions, bi = arrays.boneIndices, bw = arrays.boneWeights;
  let minY = Infinity, minAlong = Infinity, maxAlong = -Infinity, count = 0;
  for (let v = 0; v < pos.length / 3; v++) {
    let w = 0;
    for (let k = 0; k < 4; k++) { const j = bi[v * 4 + k]; if (j === foot || j === toes) w += bw[v * 4 + k]; }
    if (w < 0.5) continue;
    const p = [pos[v * 3], pos[v * 3 + 1], pos[v * 3 + 2]];
    const along = (p[0] - a[0]) * dir[0] + (p[2] - a[2]) * dir[2];
    if (p[1] < minY) minY = p[1];
    if (along < minAlong) minAlong = along;
    if (along > maxAlong) maxAlong = along;
    count++;
  }
  return count ? { minY, minAlong, maxAlong } : null;
}

// The rig without the exporter: the skeleton read from the .mesh bytes by
// hand, its roles, pivots and solver, and every frame's solve. No wasm, so
// the page poses on the main thread while the bake runs in its worker. Pass
// the mesh's decoded arrays (mesh-job's file.arrays()) for the foot pivots;
// without them the pivots come from the bones alone.
//
//   const poser = createPoser(meshBytes, { name, boneMap, arrays });
//   const session = poser.session(clip);  // one evaluator for many frames
//   const pose = session.pose(12);        // { W, P, limbs, diags, ... }
export function createPoser(meshBytes, { name = 'character.mesh', boneMap = null, arrays = null, skeleton = null } = {}) {
  const sk = skeleton || readMeshSkeleton(meshBytes);
  if (!sk.names.length) throw new Error(`${name}: the mesh has no skeleton; export it from a skinned source`);
  const { roles, notes } = assignRoles(sk.names, sk.parents, boneMap);
  const diagnostics = checkSkeleton(sk, roles, name).map(d => ({ ...d }));
  const pivots = {};
  for (const side of ['left', 'right']) {
    const bounds = arrays ? footBounds(arrays, sk, roles, side) : null;
    const p = footPivots(sk, roles, side, bounds);
    if (p) pivots[side] = p;
  }
  const ok = !diagnostics.some(d => d.severity === 'error');
  const solver = ok ? createSolver(sk, roles, { pivots }) : null;
  const need = () => { if (!solver) throw new Error(`${name}: the skeleton has errors; ${diagnostics.filter(d => d.severity === 'error').map(d => d.message).join('; ')}`); };

  // Pins per frame: { limb: { position (world), weight } }. A pin with no
  // position holds where the limb's target is on its first frame.
  function pinsOf(clip, ev) {
    const list = [...clip.contacts, ...clip.constraints];
    const byFrame = new Map();
    for (const c of list) {
      let pos = c.position;
      if (!pos) {
        const pose = solver.solve(ev, c.range[0], {});
        const o = pose.limbs[c.control];
        pos = o ? (o.ik ? o.ik.target : o.end) : null;
        if (!pos) continue;
      }
      for (let f = c.range[0]; f <= c.range[1]; f++) {
        if (!byFrame.has(f)) byFrame.set(f, {});
        byFrame.get(f)[c.control] = { position: pos, weight: c.weight ?? 1 };
      }
    }
    return (f) => byFrame.get(f) || {};
  }

  // Solve every frame: the poses and the merged diagnostics.
  function run(clip) {
    need();
    const ev = evaluator(clip);
    const pins = pinsOf(clip, ev);
    const state = {}, found = [], poses = [];
    const prevSpace = {}, prevTarget = {};
    for (let f = clip.range[0]; f <= clip.range[1]; f++) {
      const pose = solver.solve(ev, f, pins(f), state);
      for (const d of pose.diags) found.push(d);
      for (const c of LIMBS) {
        const o = pose.limbs[c];
        if (!o) continue;
        const s = ev.value(`${c}.space`, f), t = o.ik ? o.ik.target : null;
        if (f > clip.range[0] && s !== prevSpace[c] && t && prevTarget[c] && len(sub(t, prevTarget[c])) > 0.01) found.push({ code: 'SPACE_POP', control: c, frame: f, amount: len(sub(t, prevTarget[c])) });
        prevSpace[c] = s; prevTarget[c] = t;
      }
      poses.push(pose);
    }
    return { poses, diagnostics: mergeFindings(found) };
  }

  function check(clip) { return { diagnostics: run(clip).diagnostics }; }

  // One frame's pose: world rotations and positions per bone, and each
  // limb's FK and IK solutions (the verbs' matchIkFk reads these).
  function pose(clip, frame) {
    need();
    const ev = evaluator(clip);
    return solver.solve(ev, frame, pinsOf(clip, ev)(frame));
  }

  // One clip, many frames: the evaluator and the pins built once. A frame
  // may be fractional (the page plays between keys); pins hold on whole ones.
  function session(clip) {
    need();
    const ev = evaluator(clip);
    const pins = pinsOf(clip, ev);
    return { clip, ev, pose: (frame) => solver.solve(ev, frame, pins(Math.round(frame))) };
  }

  function inspect() {
    const role = Object.fromEntries(Object.entries(roles).sort((a, b) => a[1] - b[1]).map(([r, i]) => [r, sk.names[i]]));
    const unroled = sk.names.filter((_, i) => !Object.values(roles).includes(i));
    const round = (v) => v.map(x => Math.round(x * 1e4) / 1e4);
    const restOffsets = Object.fromEntries(Object.entries(roles).sort((a, b) => a[1] - b[1]).map(([r, i]) => [r, round(sk.bind[i].q)]));
    const feet = Object.fromEntries(Object.entries(pivots).map(([s, p]) => [s, { heel: round(p.heel), ball: round(p.ball), tip: round(p.tip) }]));
    const limbs = solver ? Object.fromEntries(Object.entries(solver.limbs).map(([c, l]) => [c, { upper: Math.round(l.l1 * 1e4) / 1e4, lower: Math.round(l.l2 * 1e4) / 1e4, restTarget: round(sk.bind[l.E].t) }])) : {};
    return { mesh: name, bones: sk.names.length, roles: role, unroled, notes, pivots: feet, limbs, restOffsets, diagnostics };
  }

  return {
    name, skeleton: sk, roles, notes, pivots, diagnostics, solver,
    restTarget: (c) => (solver ? solver.restTarget(c) : null),
    run, check, pose, session, inspect,
  };
}

export function createRig(mod, meshBytes, { name = 'character.mesh', boneMap = null } = {}) {
  const file = mod.openFile(meshBytes);
  try {
    const sk = readMeshSkeleton(meshBytes);
    const engine = file.skeleton();
    if (JSON.stringify(engine.names) !== JSON.stringify(sk.names) || JSON.stringify(Array.from(engine.parents)) !== JSON.stringify(sk.parents)) {
      throw new Error(`${name}: the skeleton read from the file disagrees with venus's reader`);
    }
    if (!sk.names.length) throw new Error(`${name}: the mesh has no skeleton; export it from a skinned source`);
    let arrays = null;
    try { arrays = file.arrays(); } catch { arrays = null; }
    const poser = createPoser(meshBytes, { name, boneMap, arrays, skeleton: sk });
    return makeRig({ mod, anim: animationOf(mod), file, poser, locals0: bindLocals(sk), name });
  } catch (e) { file.free(); throw e; }
}

function makeRig({ mod, anim, file, poser, locals0, name }) {
  const { skeleton: sk, roles, solver, run } = poser;

  // The take: every bone's bind locals as its static Lcl, R curves where a
  // bone turns away from its bind, T curves on the root, the hips and any
  // bone that moves (stretch).
  function take(clip, poses) {
    const frames = poses.length;
    const bones = sk.names.map((boneName, i) => {
      const b = locals0[i];
      const bindE = eulerDegOf(b.q);
      const r = new Float64Array(frames * 3), t = new Float64Array(frames * 3);
      let turns = false, moves = i === roles.root || i === roles.hips, prev = bindE;
      poses.forEach((pose, f) => {
        const L = pose.locals;
        const q = L.q[i];
        if (1 - Math.abs(dot4(q, b.q)) > 1e-12) turns = true;
        const e = unwrapEuler(eulerDegOf(q), prev);
        r.set(e, f * 3); prev = e;
        t.set(L.t[i], f * 3);
        if (len(sub(L.t[i], b.t)) > 1e-7) moves = true;
      });
      return { name: boneName, parent: sk.parents[i], bind: { t: b.t, r: bindE }, curves: { r: turns ? r : null, t: moves ? t : null } };
    });
    return writeTake({ name: clip.name, fps: clip.fps, frames, bones });
  }

  // The exporter's params: the clip's export block, then the caller's overrides.
  function exportParams(clip, overrides = {}) {
    const ex = { ...clip.export, ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)) };
    const p = defaultAnimParams();
    p.skeleton = file.handle;
    p.target = name.split('/').pop();
    p.axes = 'x y z';
    p.scale = 1;
    if (ex.name) p.name = ex.name;
    if (ex.loop !== undefined) p.loop = ex.loop;
    if (ex.loopFrame !== undefined) p.loopFrame = ex.loopFrame;
    if (ex.loopBlend !== undefined) p.loopBlend = ex.loopBlend;
    if (ex.mirror !== undefined) p.mirror = ex.mirror;
    if (ex.additive !== undefined) p.additive = ex.additive;
    if (ex.rootMotion !== undefined) p.rootMotion = ex.rootMotion;
    if (ex.rootBone !== undefined) p.rootBone = ex.rootBone;
    if (ex.events !== undefined) p.events = ex.events.map(e => ({ ...e }));
    return p;
  }

  function bake(clip, overrides = {}, { strict = false } = {}) {
    const { poses, diagnostics } = run(clip);
    const blocking = diagnostics.filter(d => d.severity === 'error' || (strict && d.severity === 'warning'));
    if (blocking.length) return { ok: false, diagnostics };
    for (const pose of poses) pose.locals = solver.locals(pose);
    const fbx = take(clip, poses);
    const source = mod.open(`${clip.name}.fbx`, fbx, { clip: true });
    try {
      const e = anim.export(source, exportParams(clip, overrides));
      try {
        return {
          ok: true, diagnostics, fbx, bytes: e.bytes, name: e.name, fileName: e.fileName, resource: e.resource,
          report: e.report, lines: e.lines, warnings: e.warnings, events: e.events, rootMotion: e.rootMotion, rate: e.rate,
          frames: poses.length, fps: clip.fps,
        };
      } finally { e.free(); }
    } finally { source.free(); }
  }

  return {
    name, skeleton: sk, roles, notes: poser.notes, pivots: poser.pivots, diagnostics: poser.diagnostics, solver, file, poser,
    restTarget: poser.restTarget,
    check: poser.check, bake, pose: poser.pose, session: poser.session, inspect: poser.inspect, exportParams,
    free() { file.free(); },
  };
}

const dot4 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
