// The animator's handles: where each control sits on the posed character,
// what a drag on it keys, and the pose as the dual quaternions a skinned
// preview draws. DOM-free and deterministic, so the arithmetic the page
// does on a drag is tested like the solver's.
//
//   const ctx = { poser, pose, ev, frame };         // poser: createPoser(); pose: session.pose(frame)
//   const list = handlesOf(ctx);                      // [{ id, control, shape, at, move, rotate, ... }]
//   moveOps(ctx, handle, [dx, dy, dz]);               // [{ op: 'key', track, frame, value }]
//   rotateOps(ctx, handle, axis, radians);            // the same, about a world axis through the handle
//   gizmoFrame(ctx, handle, 'world' | 'local' | 'parent');  // the frame the gizmo's axes are drawn in
//   skinPose(pose, poser.solver.rest);                // Float32Array, 8 per bone (mesh-preview setPose)
//
// A rotation key is the control's Euler triple, so a turn of the gizmo about
// world axis a by θ keys Q' = Pre⁻¹·R(a, θ)·Pre·Q, Pre being the world frame
// the control's rotation is applied in (its parent's, or its space's), and
// writes the Euler triple nearest the one already there, so the curve does
// not jump a turn. Moves are deltas in the control's space added to its value.
import { LIMBS } from './controls.js';
import { add, sub, scale, dot, len, norm, lerp, QI, qmul, qconj, qnorm, qrot, qaxis, eulerDegOf, unwrapEuler, RAD } from './math.js';

const FWD = [0, 0, 1];
const round4 = (v) => (Array.isArray(v) ? v.map(round4) : Math.round(v * 1e4) / 1e4 || 0);
const sideOf = (c) => (c.endsWith('L') ? 'left' : c.endsWith('R') ? 'right' : null);

// What the editor needs of a frame, measured once per pose.
function frameOf(ctx) {
  const { poser, ev, frame } = ctx;
  const rootQ = ev.rot('root.rotate', frame), rootT = ev.value('root.translate', frame);
  const cogQ = qmul(rootQ, ev.rot('cog.rotate', frame));
  const S = poser.solver, R = poser.roles;
  const spine = ['spine', 'chest', 'upperChest'].filter(r => R[r] !== undefined).map(r => R[r]);
  const P0 = S.rest.P0;
  const height = Math.max(0.1, ...P0.map(p => p[1]));
  return { rootQ, rootT, cogQ, spine, P0, height, C: (p) => add(rootT, qrot(rootQ, p)), toRoot: (p) => qrot(qconj(rootQ), sub(p, rootT)) };
}

// Where a limb's pole is drawn: its keyed position as the solver places it,
// or, unkeyed, half a limb out from the elbow or knee in the bend plane.
export function poleAt(ctx, c) {
  const { poser, pose, ev, frame } = ctx;
  const lb = poser.solver.limbs[c], o = pose.limbs[c];
  if (!lb || !o) return null;
  const f = frameOf(ctx);
  if (ev.has(`${c}.pole`)) {
    const pole = ev.value(`${c}.pole`, frame);
    const anchor = lb.parent >= 0 ? lb.parent : lb.U;
    const pw1 = add(pose.P[anchor], qrot(pose.W[anchor], sub(pole, f.P0[anchor])));
    return lerp(f.C(pole), pw1, ev.value(`${c}.poleFollow`, frame));
  }
  const S = o.ik ? o.ik.S : pose.P[lb.U], K = o.ik ? o.ik.K : pose.P[lb.L], E = o.ik ? o.ik.ankle : pose.P[lb.E];
  const u = norm(sub(E, S)), off = sub(K, S), side = sub(off, scale(u, dot(off, u)));
  const bend = len(side) > 1e-4 ? norm(side) : qrot(pose.W[lb.U], lb.b0);
  return add(K, scale(bend, 0.5 * (lb.l1 + lb.l2)));
}

// The look-at target in the world: keyed, or 1 m in front of the eyes.
function lookAtPoint(ctx) {
  const { poser, ev, frame } = ctx;
  const f = frameOf(ctx), R = poser.roles;
  const eyes = ['leftEye', 'rightEye'].filter(r => R[r] !== undefined).map(r => f.P0[R[r]]);
  const rest = add(eyes.length ? scale(eyes.reduce(add, [0, 0, 0]), 1 / eyes.length) : f.P0[R.head], FWD);
  return f.C(ev.value('lookAt.target', frame) ?? rest);
}

// Every control's handle on this pose. `shape`: 'ground' (a ring on the
// floor, world-sized), 'square' (the body's square round the hips),
// 'ring', 'dot', 'box' (an IK target), 'diamond' (a pole), 'cross' (the
// look-at target). `move` and `rotate` name what a drag keys: a track,
// 'spine' (the spine's bend, side and twist), or null.
export function handlesOf(ctx) {
  const { poser, pose, ev, frame } = ctx;
  const S = poser.solver, R = poser.roles, P = pose.P, W = pose.W;
  const f = frameOf(ctx), H = f.height;
  const out = [];
  const push = (h) => out.push({ side: sideOf(h.control), move: null, rotate: null, hinge: null, ...h });
  const has = (r) => R[r] !== undefined;
  if (has('root')) push({ id: 'root', control: 'root', label: 'Root', shape: 'ground', at: P[R.root], radius: 0.22 * H, move: 'root.translate', rotate: 'root.rotate' });
  else push({ id: 'root', control: 'root', label: 'Root', shape: 'ground', at: f.rootT, radius: 0.22 * H, move: 'root.translate', rotate: 'root.rotate' });
  if (has('hips')) {
    push({ id: 'cog', control: 'cog', label: 'Body (cog)', shape: 'square', at: P[R.hips], radius: 0.13 * H, move: 'cog.translate', rotate: 'cog.rotate' });
    push({ id: 'hips', control: 'hips', label: 'Hips', shape: 'ring', at: add(P[R.hips], qrot(W[R.hips], [0, -0.05 * H, 0])), rotate: 'hips.rotate' });
  }
  if (f.spine.length) {
    push({ id: 'spine', control: 'spine', label: 'Spine', shape: 'ring', at: P[f.spine[0]], rotate: 'spine' });
    const last = f.spine[f.spine.length - 1];
    if (f.spine.length > 1) push({ id: 'chest', control: 'chest', label: 'Chest', shape: 'ring', at: P[last], rotate: 'chest.rotate' });
  }
  for (const s of ['L', 'R']) {
    const side = s === 'L' ? 'left' : 'right';
    if (has(side + 'Shoulder')) push({ id: `shoulder${s}`, control: `shoulder${s}`, label: `Shoulder ${s}`, shape: 'ring', at: P[R[side + 'Shoulder']], rotate: `shoulder${s}.rotate` });
  }
  if (has('neck')) push({ id: 'neck', control: 'neck', label: 'Neck', shape: 'ring', at: P[R.neck], rotate: 'neck.rotate' });
  if (has('head')) push({ id: 'head', control: 'head', label: 'Head', shape: 'ring', at: add(P[R.head], qrot(W[R.head], [0, 0.07 * H, 0])), rotate: 'head.rotate' });
  if (has('jaw')) push({ id: 'jaw', control: 'jaw', label: 'Jaw', shape: 'dot', at: add(P[R.jaw], qrot(W[R.jaw], [0, -0.02 * H, 0.02 * H])), rotate: 'jaw.rotate' });
  const eyes = ['leftEye', 'rightEye'].filter(has).map(r => R[r]);
  if (eyes.length) push({ id: 'eyes', control: 'eyes', label: 'Eyes', shape: 'dot', at: add(scale(eyes.map(i => P[i]).reduce(add, [0, 0, 0]), 1 / eyes.length), qrot(W[R.head] || QI, [0, 0, 0.04 * H])), rotate: 'eyes.rotate' });
  for (const c of LIMBS) {
    const lb = S.limbs[c], o = pose.limbs[c];
    if (!lb || !o) continue;
    const k = o.k, s = c.slice(-1), what = lb.arm ? 'Arm' : 'Leg';
    if (k < 1) {
      push({ id: `${c}.fkUpper`, control: c, label: `${what} ${s} upper (FK)`, shape: 'ring', at: P[lb.U], rotate: `${c}.fkUpper` });
      push({ id: `${c}.fkLower`, control: c, label: `${what} ${s} lower (FK)`, shape: 'ring', at: P[lb.L], rotate: `${c}.fkLower`, hinge: qrot(o.fk.U, lb.h0) });
      push({ id: `${c}.fkEnd`, control: c, label: `${lb.arm ? 'Hand' : 'Foot'} ${s} (FK)`, shape: 'ring', at: P[lb.E], rotate: `${c}.fkEnd` });
    }
    if (lb.T !== undefined) push({ id: `${c}.fkToes`, control: c, label: `Toes ${s}`, shape: 'dot', at: add(P[lb.T], qrot(W[lb.T], [0, 0, 0.04 * H])), rotate: `${c}.fkToes` });
    if (k > 0 && o.ik) {
      push({ id: `${c}.target`, control: c, label: `${what} ${s} target (IK)`, shape: 'box', at: o.ik.target, move: `${c}.target`, rotate: `${c}.targetRotate` });
      push({ id: `${c}.pole`, control: c, label: `${what} ${s} pole`, shape: 'diamond', at: poleAt(ctx, c), move: `${c}.pole`, link: P[lb.L] });
    }
    // The fingers and the foot roll live in the panel; their handles select them.
    if (lb.arm) {
      const fingers = ['Middle', 'Index', 'Ring'].map(n => R[`${lb.side}${n}Proximal`]).find(i => i !== undefined);
      push({ id: `hand${s}`, control: `hand${s}`, label: `Fingers ${s}`, shape: 'dot', at: fingers !== undefined ? add(P[fingers], qrot(W[fingers], [0, 0.02 * H, 0])) : add(P[lb.E], [0, 0.03 * H, 0]) });
    } else if (lb.pivots) {
      push({ id: `foot${s}`, control: `foot${s}`, label: `Foot roll ${s}`, shape: 'dot', at: add(P[lb.E], qrot(W[lb.E], sub(lb.pivots.heel, f.P0[lb.E]))) });
    }
  }
  if (has('head')) push({ id: 'lookAt', control: 'lookAt', label: 'Look-at target', shape: 'cross', at: lookAtPoint(ctx), move: 'lookAt.target', dim: !(ev.value('lookAt.weight', frame) > 0) });
  return out;
}

// The world frame a rotation channel's value is applied in.
function preOf(ctx, track) {
  const { poser, pose, ev, frame } = ctx;
  const f = frameOf(ctx), R = poser.roles, par = poser.solver.parents, W = pose.W;
  const parentW = (i) => (i !== undefined && par[i] >= 0 ? W[par[i]] : QI);
  const [c, ch] = track.split('.');
  if (track === 'root.rotate') return QI;
  if (track === 'cog.rotate') return f.rootQ;
  if (track === 'hips.rotate') return f.cogQ;
  if (track === 'chest.rotate') return qmul(W[f.spine[f.spine.length - 1]], qconj(ev.rot(track, frame)));
  if (c === 'shoulderL' || c === 'shoulderR') return parentW(R[(c === 'shoulderL' ? 'left' : 'right') + 'Shoulder']);
  if (c === 'neck' || c === 'head' || c === 'jaw') return parentW(R[c]);
  if (c === 'eyes') return parentW(R.leftEye ?? R.rightEye);
  const lb = poser.solver.limbs[c], o = pose.limbs[c];
  if (lb && o) {
    if (ch === 'fkUpper') return lb.parent >= 0 ? W[lb.parent] : QI;
    if (ch === 'fkLower') return o.fk.U;
    if (ch === 'fkEnd') return o.fk.L;
    if (ch === 'fkToes') return o.fk.E;
    if (ch === 'targetRotate') {
      const s = ev.value(`${c}.space`, frame);
      return s === 'world' ? QI : s === 'cog' ? f.cogQ : f.rootQ;
    }
  }
  throw new Error(`${track} is not a rotation the gizmo edits`);
}
const spinePre = (ctx) => { const f = frameOf(ctx), par = ctx.poser.solver.parents; return par[f.spine[0]] >= 0 ? ctx.pose.W[par[f.spine[0]]] : f.cogQ; };

// The gizmo's axes as a rotation: 'world' (the identity), 'parent' (the
// frame the control turns in) or 'local' (the control's own, turned with it).
export function gizmoFrame(ctx, handle, mode = 'world') {
  if (mode === 'world') return QI;
  const f = frameOf(ctx);
  const t = handle.rotate || handle.move;
  if (!t) return QI;
  if (t === 'spine') return spinePre(ctx);
  if (t === 'root.translate') return mode === 'local' ? f.rootQ : QI;
  if (t === 'cog.translate') return mode === 'local' ? f.cogQ : f.rootQ;
  if (t === 'lookAt.target' || t.endsWith('.pole')) return f.rootQ;
  const pre = preOf(ctx, handle.rotate);
  return mode === 'parent' ? pre : qnorm(qmul(pre, ctx.ev.rot(handle.rotate, ctx.frame)));
}

const key = (ctx, track, value) => ({ op: 'key', track, frame: Math.round(ctx.frame), value: round4(value) });

// Keys that move a handle by a world delta.
export function moveOps(ctx, handle, d) {
  const { poser, ev, frame } = ctx;
  const f = frameOf(ctx);
  const t = handle.move;
  if (!t) return [];
  const local = (q) => qrot(qconj(q), d);
  if (t === 'root.translate') return [key(ctx, t, add(ev.value(t, frame), d))];
  if (t === 'cog.translate') return [key(ctx, t, add(ev.value(t, frame), local(f.rootQ)))];
  if (t === 'lookAt.target') {
    const ops = [key(ctx, t, f.toRoot(add(lookAtPoint(ctx), d)))];
    if (!(ev.value('lookAt.weight', frame) > 0)) ops.push(key(ctx, 'lookAt.weight', 1));
    return ops;
  }
  const c = t.split('.')[0], lb = poser.solver.limbs[c];
  if (t.endsWith('.target')) {
    const s = ev.value(`${c}.space`, frame);
    const base = ev.value(t, frame) ?? f.P0[lb.E];
    return [key(ctx, t, add(base, s === 'world' ? d : local(s === 'cog' ? f.cogQ : f.rootQ)))];
  }
  if (t.endsWith('.pole')) {
    if (!ev.has(t)) return [key(ctx, t, f.toRoot(add(poleAt(ctx, c), d))), key(ctx, `${c}.poleFollow`, 0)];
    const follow = ev.value(`${c}.poleFollow`, frame);
    const anchor = lb.parent >= 0 ? lb.parent : lb.U;
    return [key(ctx, t, add(ev.value(t, frame), local(follow > 0.5 ? ctx.pose.W[anchor] : f.rootQ)))];
  }
  return [];
}

// Keys that turn a handle by `angle` radians about world axis `axis`.
export function rotateOps(ctx, handle, axis, angle) {
  const { ev, frame } = ctx;
  const t = handle.rotate;
  if (!t || !angle) return [];
  const a = norm(axis);
  if (t === 'spine') {
    const l = qrot(qconj(spinePre(ctx)), a), deg = angle * RAD;
    const ops = [];
    if (Math.abs(l[0]) > 1e-6) ops.push(key(ctx, 'spine.bend', ev.value('spine.bend', frame) + deg * l[0]));
    if (Math.abs(l[2]) > 1e-6) ops.push(key(ctx, 'spine.side', ev.value('spine.side', frame) - deg * l[2]));
    if (Math.abs(l[1]) > 1e-6) ops.push(key(ctx, 'spine.twist', ev.value('spine.twist', frame) + deg * l[1]));
    return ops;
  }
  const pre = preOf(ctx, t), q = ev.rot(t, frame);
  const turned = qnorm(qmul(qmul(qconj(pre), qmul(qaxis(a, angle), pre)), q));
  const prev = ev.value(t, frame) || eulerDegOf(q);
  return [key(ctx, t, unwrapEuler(eulerDegOf(turned), prev))];
}

// The FK and IK chains of a limb while it blends: shoulder (or hip), elbow
// (or knee), wrist (or ankle) each way, for the ghosts.
export function limbGhosts(ctx) {
  const { poser, pose } = ctx;
  const out = {};
  for (const c of LIMBS) {
    const lb = poser.solver.limbs[c], o = pose.limbs[c];
    if (!lb || !o || !o.ik || !(o.k > 0 && o.k < 1)) continue;
    const P0 = poser.solver.rest.P0, S = pose.P[lb.U];
    const K = add(S, qrot(o.fk.U, sub(P0[lb.L], P0[lb.U])));
    out[c] = { fk: [S, K, add(K, qrot(o.fk.L, sub(P0[lb.E], P0[lb.L])))], ik: [o.ik.S, o.ik.K, o.ik.ankle] };
  }
  return out;
}

// The pose as dual quaternions, bind to posed (world × inverse bind): the
// real part the bone's turn away from rest, the dual ½·t·real with t what
// the turn leaves of the move, as venus's vertex shader reads them.
export function skinPose(pose, rest, out = null) {
  const n = pose.W.length;
  const dq = out && out.length >= n * 8 ? out : new Float32Array(n * 8);
  for (let i = 0; i < n; i++) {
    const r = qnorm(pose.W[i]);
    const t = sub(pose.P[i], qrot(r, rest.P0[i]));
    const d = qmul([t[0], t[1], t[2], 0], r);
    dq.set([r[0], r[1], r[2], r[3], d[0] / 2, d[1] / 2, d[2] / 2, d[3] / 2], i * 8);
  }
  return dq;
}

// The bones as lines, parent to child, for the overlay and the onion skin.
export function boneLines(pose, parents) {
  const lines = [];
  for (let i = 0; i < parents.length; i++) if (parents[i] >= 0) lines.push([pose.P[parents[i]], pose.P[i]]);
  return lines;
}

