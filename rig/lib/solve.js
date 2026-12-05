// The control rig's solver: control values in, every bone's world rotation
// and position out. Analytic and deterministic (rig/lib/math.js only, no
// iteration, nothing time-based), so the same keys give the same pose on
// every machine. DOM-free.
//
//   const solver = createSolver(skeleton, roles, { pivots });
//   const pose = solver.solve(ev, frame, pins);  // { W, P, scale, diags, limbs }
//   const { q, t } = solver.locals(pose);         // bind-relative locals per bone
//
// Frames: the rig works in each bone's normalized frame, world-aligned axes
// at rest (three-vrm's approach), so a key means the same motion on every
// character whatever its bones' roll. W[i] is bone i's rotation away from
// rest in those axes; its actual world rotation is W[i]·bind[i], and a bone
// the rig does not drive keeps its bind relative to its parent (W = the
// parent's W). Positions follow from the rest offsets: P[i] = P[parent] +
// W[parent]·(rest[i] - rest[parent])·scale[i], scale being limb stretch.
//
// Character space: venus space, Y up, facing +Z, left on +X. The `root`
// control moves character space through the world; IK targets, poles and
// the look-at target are keyed in character space unless their limb's
// `space` says otherwise.
import {
  DEG, add, sub, scale, dot, cross, len, norm, lerp, exp, acos, cos,
  QI, qmul, qconj, qnorm, qrot, qaxis, qEulerDeg, qslerp, qalign, qFrame, qtwist, atan2,
} from './math.js';
import { LIMBS } from './controls.js';

const UP = [0, 1, 0], FWD = [0, 0, 1];
const HINGE_MAX = 150 * DEG;

// Finger poses: [proximal, intermediate, distal] curl in degrees (the thumb:
// metacarpal, proximal, distal), and a spread from -1 to 1.
const FIST = [85, 100, 70], THUMB_FIST = [20, 40, 50];
export const HAND_PRESETS = {
  relaxed: { Thumb: [5, 10, 10], Index: [15, 20, 10], Middle: [20, 25, 12], Ring: [25, 30, 15], Little: [30, 35, 18], spread: 0.1 },
  fist: { Thumb: THUMB_FIST, Index: FIST, Middle: FIST, Ring: FIST, Little: FIST, spread: 0 },
  point: { Thumb: THUMB_FIST, Index: [0, 0, 0], Middle: FIST, Ring: FIST, Little: FIST, spread: 0 },
  grip: { Thumb: [25, 30, 25], Index: [55, 65, 45], Middle: [55, 65, 45], Ring: [55, 65, 45], Little: [55, 65, 45], spread: 0 },
  flat: { Thumb: [0, 0, 0], Index: [0, 0, 0], Middle: [0, 0, 0], Ring: [0, 0, 0], Little: [0, 0, 0], spread: 0 },
  pinch: { Thumb: [30, 30, 30], Index: [40, 55, 35], Middle: [25, 30, 15], Ring: [30, 35, 18], Little: [35, 40, 20], spread: 0 },
};
const CURL = { Thumb: [20, 35, 45], other: [80, 95, 70] };
const SPREAD = { Index: 1, Middle: 0, Ring: -0.5, Little: -1 };
const SPREAD_DEG = 15;
const FINGER_JOINTS = { Thumb: ['Metacarpal', 'Proximal', 'Distal'], Index: ['Proximal', 'Intermediate', 'Distal'], Middle: ['Proximal', 'Intermediate', 'Distal'], Ring: ['Proximal', 'Intermediate', 'Distal'], Little: ['Proximal', 'Intermediate', 'Distal'] };
// Look-at limits and shares.
const LOOK = { neck: 30 * DEG, head: 60 * DEG, eyes: 30 * DEG };

const sideOf = (c) => (c.endsWith('L') ? 'left' : 'right');

// The foot's pivots in rest world space, measured from the foot and toes
// bones and, when given, the vertices weighted to them ({ minY, minZ, maxZ }).
export function footPivots(sk, roles, side, bounds = null) {
  const foot = roles[`${side}Foot`], toes = roles[`${side}Toes`];
  if (foot === undefined) return null;
  const a = sk.bind[foot].t;
  const fwdH = (p) => norm([p[0] - a[0], 0, p[2] - a[2]], FWD);
  const b = toes !== undefined ? sk.bind[toes].t : add(a, [0, -a[1] * 0.5, Math.max(0.05, a[1])]);
  const dir = fwdH(b);
  const footLen = Math.max(1e-3, len([b[0] - a[0], 0, b[2] - a[2]]));
  const y = bounds ? bounds.minY : Math.max(0, Math.min(a[1], b[1]) - 0.02);
  const along = (p) => dot([p[0] - a[0], 0, p[2] - a[2]], dir);
  const back = bounds ? Math.min(-1e-3, bounds.minAlong) : -0.25 * footLen;
  const front = bounds ? Math.max(along(b) + 1e-3, bounds.maxAlong) : along(b) + 0.5 * footLen;
  const at = (d) => [a[0] + dir[0] * d, y, a[2] + dir[2] * d];
  return { heel: at(back), ball: [b[0], y, b[2]], tip: at(front), dir, side: norm(cross(UP, dir), [1, 0, 0]), ground: y };
}

export function createSolver(sk, roles, { pivots = {} } = {}) {
  const n = sk.names.length, parents = sk.parents;
  const P0 = sk.bind.map(b => b.t), B = sk.bind.map(b => b.q);
  const off = P0.map((p, i) => (parents[i] >= 0 ? sub(p, P0[parents[i]]) : p.slice()));
  const R = (name) => roles[name];
  const has = (name) => roles[name] !== undefined;
  const rootBone = R('root'), hips = R('hips');
  const spineChain = ['spine', 'chest', 'upperChest'].filter(has).map(R);
  const spineFk = { spine: 'spine.fkSpine', chest: 'spine.fkChest', upperChest: 'spine.fkUpperChest' };
  const spineNames = ['spine', 'chest', 'upperChest'].filter(has);

  // Limbs: the chain, its rest lengths, directions and hinge.
  const limbs = {};
  for (const c of LIMBS) {
    const side = sideOf(c), arm = c.startsWith('arm');
    const U = R(side + (arm ? 'UpperArm' : 'UpperLeg')), L = R(side + (arm ? 'LowerArm' : 'LowerLeg')), E = R(side + (arm ? 'Hand' : 'Foot'));
    if (U === undefined || L === undefined || E === undefined) continue;
    const T = arm ? undefined : R(side + 'Toes');
    const l1 = len(sub(P0[L], P0[U])), l2 = len(sub(P0[E], P0[L]));
    const u0 = norm(sub(P0[E], P0[U]));
    const bendDef = arm ? [0, 0, -1] : [0, 0, 1];
    const g = sub(sub(P0[L], P0[U]), scale(u0, dot(sub(P0[L], P0[U]), u0)));
    const b0 = len(g) > 1e-3 * l1 && dot(g, bendDef) > 0 ? norm(g) : norm(sub(bendDef, scale(u0, dot(bendDef, u0))), arm ? [0, 1, 0] : [1, 0, 0]);
    const h0 = norm(cross(b0, u0));
    const a0 = norm(sub(P0[L], P0[U])), a0L = norm(sub(P0[E], P0[L]));
    const flex0 = atan2(dot(cross(a0, a0L), h0), dot(a0, a0L));
    limbs[c] = { c, side, arm, U, L, E, T, l1, l2, u0, b0, h0, a0, a0L, flex0, parent: parents[U], pivots: arm ? null : pivots[side] || footPivots(sk, roles, side) };
  }
  // Fingers: each joint's flex and spread axis at rest.
  const hands = {};
  for (const side of ['left', 'right']) {
    if (!has(side + 'Hand')) continue;
    const H = R(side + 'Hand');
    const ref = (f) => (has(`${side}${f}Proximal`) ? P0[R(`${side}${f}Proximal`)] : null);
    const handDir = norm(sub(ref('Middle') || ref('Index') || add(P0[H], [side === 'left' ? 1 : -1, 0, 0]), P0[H]));
    const thumbSide = ref('Index') && (ref('Little') || ref('Middle')) ? norm(sub(ref('Index'), ref('Little') || ref('Middle'))) : FWD;
    const sideV = norm(sub(thumbSide, scale(handDir, dot(thumbSide, handDir))), FWD);
    const fingers = [];
    for (const [f, joints] of Object.entries(FINGER_JOINTS)) {
      const idx = joints.map(j => R(`${side}${f}${j}`));
      if (idx.every(i => i === undefined)) continue;
      const list = [];
      idx.forEach((j, k) => {
        if (j === undefined) return;
        const next = idx.slice(k + 1).find(x => x !== undefined);
        const fd = norm(next !== undefined ? sub(P0[next], P0[j]) : sub(P0[j], P0[parents[j]]), handDir);
        // Curl turns the finger toward the palm (down, palms down in the T-pose).
        const flex = norm(cross(fd, [0, -1, 0]), norm(cross(fd, FWD)));
        const spread = norm(cross(fd, sideV), UP);
        list.push({ bone: j, k, flex, spread });
      });
      fingers.push({ f, joints: list });
    }
    hands[side] = { fingers };
  }
  const eyes = ['leftEye', 'rightEye'].filter(has).map(R);

  // ---- per-frame ----
  function solve(ev, frame, pins = {}, state = null) {
    const W = new Array(n).fill(null), scaleF = new Array(n).fill(1);
    const diags = [];
    const warn = (code, control, amount, extra = {}) => diags.push({ code, control, frame, amount, ...extra });
    const getW = (i) => { while (i >= 0) { if (W[i]) return W[i]; i = parents[i]; } return QI; };
    const fixedP = new Map();
    const posOf = (i) => {
      if (fixedP.has(i)) return fixedP.get(i);
      const p = parents[i];
      if (p < 0) return P0[i];
      return add(posOf(p), scale(qrot(getW(p), off[i]), scaleF[i]));
    };
    const V = (t) => ev.value(t, frame), Q = (t) => ev.rot(t, frame);

    // Root, cog, hips.
    const rootQ = Q('root.rotate'), rootT = V('root.translate');
    const C = (p) => add(rootT, qrot(rootQ, p));
    if (rootBone !== undefined) { W[rootBone] = rootQ; fixedP.set(rootBone, C(P0[rootBone])); }
    const cogQ = qmul(rootQ, Q('cog.rotate'));
    const hipsP = hips !== undefined ? C(add(P0[hips], V('cog.translate'))) : C(V('cog.translate'));
    if (hips !== undefined) {
      W[hips] = qmul(cogQ, Q('hips.rotate'));
      fixedP.set(hips, hipsP);
    }
    const hipsRest = hips !== undefined ? P0[hips] : [0, 0, 0];
    // Spine: the master's bend, side and twist spread by falloff, then each
    // segment's own FK, then the chest on top.
    if (spineChain.length) {
      const iso = V('hips.isolate');
      let w = iso > 0 ? qslerp(getW(parents[spineChain[0]]), cogQ, iso) : getW(parents[spineChain[0]]);
      const m = spineChain.length, fall = Math.max(-1, Math.min(1, V('spine.falloff')));
      const weights = spineChain.map((_, k) => (m > 1 ? 1 + fall * (2 * k / (m - 1) - 1) : 1));
      const sum = weights.reduce((a, b) => a + b, 0);
      const bend = V('spine.bend'), side = V('spine.side'), twist = V('spine.twist');
      spineChain.forEach((bone, k) => {
        const f = weights[k] / sum;
        const master = qmul(qaxis(UP, twist * f * DEG), qmul(qaxis([1, 0, 0], bend * f * DEG), qaxis([0, 0, 1], -side * f * DEG)));
        // A bone between two spine roles (a helper) holds; the segment's parent is its own parent.
        const parentW = k === 0 ? w : getW(parents[bone]);
        W[bone] = qmul(qmul(parentW, master), Q(spineFk[spineNames[k]]));
        if (k === m - 1) W[bone] = qmul(W[bone], Q('chest.rotate'));
      });
    }
    // Neck and head: follow blends between the parent and character space.
    for (const [role, ctl] of [['neck', 'neck'], ['head', 'head']]) {
      if (!has(role)) continue;
      const i = R(role), r = Q(`${ctl}.rotate`), follow = V(`${ctl}.follow`);
      const parented = qmul(getW(parents[i]), r);
      W[i] = follow >= 1 ? parented : qslerp(qmul(rootQ, r), parented, follow);
    }

    // Limb targets, in their space.
    const space = (c) => {
      const s = V(`${c}.space`);
      if (s === 'world') return { pos: (p) => p, rot: QI };
      if (s === 'cog') return { pos: (p) => add(hipsP, qrot(cogQ, sub(p, hipsRest))), rot: cogQ };
      return { pos: C, rot: rootQ };
    };
    const limbOut = {};
    const solveLimb = (c) => {
      const lb = limbs[c];
      if (!lb) return;
      const { U, L, E, T: toes } = lb;
      const k = V(`${c}.ikfk`);
      const parentW = getW(lb.parent);
      // FK, with the lower joint held to its hinge.
      const fkU = qmul(parentW, Q(`${c}.fkUpper`));
      const lowerR = Q(`${c}.fkLower`);
      const tw = qtwist(lowerR, lb.h0);
      let flex = 2 * atan2(dot([tw[0], tw[1], tw[2]], lb.h0), tw[3]);
      if (flex > Math.PI) flex -= 2 * Math.PI;
      if (flex < -Math.PI) flex += 2 * Math.PI;
      const total = flex + lb.flex0;
      if (k < 1 && (total < -1e-6 || total > HINGE_MAX + 1e-6)) warn('JOINT_LIMIT', c, (total < 0 ? -total : total - HINGE_MAX) / DEG, { fk: true, backward: total < 0 });
      flex = Math.max(-lb.flex0, Math.min(HINGE_MAX - lb.flex0, flex));
      const fkL = qmul(fkU, qaxis(lb.h0, flex));
      const fkE = qmul(fkL, Q(`${c}.fkEnd`));
      const out = { fk: { U: fkU, L: fkL, E: fkE }, ik: null, k };
      let ikT = null, s = 1;
      if (k > 0) {
        const sp = space(c);
        let target = V(`${c}.target`) ?? P0[E];
        let T = sp.pos(target);
        const pin = pins[c];
        if (pin) T = lerp(T, pin.position, pin.weight);
        const ctlQ = qmul(sp.rot, Q(`${c}.targetRotate`));
        let endQ = ctlQ, toesQ = null, ankle = T;
        if (!lb.arm && lb.pivots) {
          // The reverse foot: heel twist and lift, toe lift, toe twist and ball
          // roll, each about its pivot in the control's rest-aligned frame.
          const pv = lb.pivots, a0 = P0[E];
          const at = (p, q) => ({ q, t: sub(sub(p, a0), qrot(q, sub(p, a0))) });
          const compose = (x, y) => ({ q: qmul(x.q, y.q), t: add(x.t, qrot(x.q, y.t)) });
          const deg = (ch) => V(`${c.replace('leg', 'foot')}.${ch}`) * DEG;
          const steps = [
            at(pv.heel, qaxis(UP, deg('heelTwist'))),
            at(pv.heel, qaxis(pv.side, -deg('heelLift'))),
            at(pv.tip, qaxis(pv.side, deg('toeLift'))),
            at(pv.ball, qaxis(UP, deg('toeTwist'))),
          ];
          const g = steps.reduce(compose, { q: QI, t: [0, 0, 0] });
          const gFoot = compose(g, at(pv.ball, qaxis(pv.side, deg('ballRoll'))));
          ankle = add(T, qrot(ctlQ, gFoot.t));
          endQ = qmul(ctlQ, gFoot.q);
          toesQ = qmul(ctlQ, g.q);
        }
        // Two-bone IK in the plane of the shoulder (or hip), the target and the pole.
        const S = posOf(U);
        const D = sub(ankle, S);
        const d = len(D);
        let l1 = lb.l1, l2 = lb.l2;
        const reach = l1 + l2;
        if (V(`${c}.stretch`) > 0 && d > reach) {
          const want = d / reach, max = V(`${c}.stretchMax`);
          s = Math.min(want, max);
          if (want > max + 1e-9) warn('OVER_STRETCH', c, want, { max });
          l1 *= s; l2 *= s;
        } else if (d > reach + 1e-3) warn('IK_UNREACHABLE', c, d - reach);
        let dEff = d;
        const soft = V(`${c}.softDistance`), r2 = l1 + l2;
        if (soft > 0 && dEff > r2 - soft) { const da = r2 - soft; dEff = da + soft * (1 - exp(-(dEff - da) / soft)); }
        dEff = Math.min(dEff, r2);
        const dMin = Math.sqrt(Math.max(0, l1 * l1 + l2 * l2 - 2 * l1 * l2 * cos(Math.PI - HINGE_MAX)));
        if (dEff < dMin) {
          const cg = (l1 * l1 + l2 * l2 - dEff * dEff) / (2 * l1 * l2);
          warn('JOINT_LIMIT', c, (Math.PI - acos(Math.max(-1, Math.min(1, cg))) - HINGE_MAX) / DEG, { fk: false });
          dEff = dMin;
        }
        const u = d > 1e-9 ? scale(D, 1 / d) : qrot(parentW, lb.u0);
        const ortho = (v) => sub(v, scale(u, dot(v, u)));
        let vRaw = null, flip = false;
        if (ev.has(`${c}.pole`)) {
          const pole = V(`${c}.pole`);
          const pw0 = C(pole);
          const anchor = lb.parent >= 0 ? lb.parent : U;
          const pw1 = add(posOf(anchor), qrot(getW(anchor), sub(pole, P0[anchor])));
          const pw = lerp(pw0, pw1, V(`${c}.poleFollow`));
          vRaw = ortho(sub(pw, S));
          if (len(vRaw) < 1e-4 * reach) { warn('POLE_FLIP', c, 0, { onLine: true }); vRaw = null; flip = true; }
        }
        if (!vRaw) {
          const autoDir = lb.arm ? qrot(parentW, lb.b0) : norm(add(qrot(ctlQ, lb.b0), qrot(getW(lb.parent), lb.b0)), lb.b0);
          vRaw = ortho(autoDir);
          if (len(vRaw) < 1e-6) vRaw = ortho(qrot(getW(lb.parent), cross(lb.h0, lb.u0)));
        }
        let v = norm(vRaw, lb.b0);
        const twist = V(`${c}.twist`);
        if (twist) v = qrot(qaxis(u, twist * DEG), v);
        if (state && !flip) {
          const prev = state[c];
          if (prev && dot(prev.v, v) < -0.5 && dot(prev.u, u) > 0.9) warn('POLE_FLIP', c, acos(Math.max(-1, Math.min(1, dot(prev.v, v)))) / DEG, { onLine: false });
          state[c] = { u, v };
        }
        const cosA = Math.max(-1, Math.min(1, (l1 * l1 + dEff * dEff - l2 * l2) / (2 * l1 * dEff)));
        const sinA = Math.sqrt(1 - cosA * cosA);
        const K = add(S, scale(add(scale(u, cosA), scale(v, sinA)), l1));
        const E1 = add(S, scale(u, dEff));
        const h1 = norm(cross(v, u));
        const ikU = qFrame(lb.a0, lb.h0, norm(sub(K, S)), h1);
        const ikL = qFrame(lb.a0L, lb.h0, norm(sub(E1, K)), h1);
        out.ik = { U: ikU, L: ikL, E: endQ, toes: toesQ, ankle, target: T, S, K, s };
        ikT = ankle;
      }
      const blend = (a, b) => (k >= 1 ? b : k <= 0 ? a : qslerp(a, qalign(b, a), k));
      if (out.ik) {
        W[U] = blend(fkU, out.ik.U);
        W[L] = blend(fkL, out.ik.L);
        W[E] = blend(fkE, out.ik.E);
        const sk_ = 1 + (s - 1) * Math.min(1, Math.max(0, k));
        scaleF[L] = sk_; scaleF[E] = sk_;
      } else { W[U] = fkU; W[L] = fkL; W[E] = fkE; }
      if (toes !== undefined) {
        const fkT = qmul(fkE, Q(`${c}.fkToes`));
        const ikT_ = out.ik && out.ik.toes ? qmul(out.ik.toes, Q(`${c}.fkToes`)) : null;
        W[toes] = ikT_ ? blend(fkT, ikT_) : fkT;
      }
      out.want = ikT;
      limbOut[c] = out;
    };
    solveLimb('legL'); solveLimb('legR');
    for (const side of ['left', 'right']) if (has(side + 'Shoulder')) { const i = R(side + 'Shoulder'); W[i] = qmul(getW(parents[i]), Q(`shoulder${side === 'left' ? 'L' : 'R'}.rotate`)); }
    solveLimb('armL'); solveLimb('armR');
    for (const c of Object.keys(limbOut)) {
      const lb = limbs[c], o = limbOut[c];
      o.end = posOf(lb.E);
      if (o.want && pins[c] && len(sub(o.end, o.want)) > 0.01) warn('FOOT_SLIDE', c, len(sub(o.end, o.want)));
    }

    // Look-at: neck, head, then eyes, each within its limit.
    const lw = V('lookAt.weight');
    const headI = R('head'), neckI = R('neck');
    const eyeOrigin = () => (eyes.length ? scale(eyes.map(posOf).reduce(add, [0, 0, 0]), 1 / eyes.length) : headI !== undefined ? posOf(headI) : [0, 0, 0]);
    if (lw > 0 && headI !== undefined) {
      const restTarget = add(eyes.length ? scale(eyes.map(i => P0[i]).reduce(add, [0, 0, 0]), 1 / eyes.length) : P0[headI], FWD);
      let target = C(V('lookAt.target') ?? restTarget);
      const o0 = eyeOrigin();
      target = add(target, scale(norm(sub(target, o0)), V('lookAt.offset')));
      const aim = () => { const f = qrot(W[headI], FWD), d = norm(sub(target, eyeOrigin())); return { f, d, angle: acos(Math.max(-1, Math.min(1, dot(f, d)))) }; };
      const turn = (bones, axis, angle) => { const q = qaxis(axis, angle); for (const b of bones) if (b !== undefined && W[b]) W[b] = qnorm(qmul(q, W[b])); };
      const a0_ = aim(), total = a0_.angle * lw;
      const neckA = neckI !== undefined ? Math.min(total * 0.25, LOOK.neck) : 0;
      const eyeA0 = eyes.length ? Math.min(total * 0.25, LOOK.eyes) : 0;
      const headA = Math.min(total - neckA - eyeA0, LOOK.head);
      if (neckA > 0) { const a = aim(); turn([neckI, headI], norm(cross(a.f, a.d), UP), Math.min(neckA, a.angle)); }
      if (headA > 0) { const a = aim(); turn([headI], norm(cross(a.f, a.d), UP), Math.min(headA, a.angle)); }
      const eyeBudget = Math.min(LOOK.eyes, Math.max(0, total - neckA - headA));
      solveFace();
      for (const e of eyes) {
        const f = qrot(W[e], FWD), d = norm(sub(target, posOf(e)));
        const ang = acos(Math.max(-1, Math.min(1, dot(f, d))));
        if (ang > 1e-9) W[e] = qnorm(qmul(qaxis(norm(cross(f, d), UP), Math.min(ang, eyeBudget)), W[e]));
      }
    } else solveFace();
    function solveFace() {
      if (has('jaw')) { const i = R('jaw'); W[i] = qmul(getW(parents[i]), Q('jaw.rotate')); }
      for (const e of eyes) W[e] = qmul(getW(parents[e]), Q('eyes.rotate'));
    }

    // Hands: grouped curl and spread, blended toward a preset.
    for (const [side, h] of Object.entries(hands)) {
      const c = side === 'left' ? 'handL' : 'handR';
      const curl = V(`${c}.curl`), spread = V(`${c}.spread`), preset = HAND_PRESETS[V(`${c}.preset`)], pw = V(`${c}.presetWeight`);
      if (!curl && !spread && !(preset && pw > 0)) continue;
      for (const { f, joints } of h.fingers) {
        const base = f === 'Thumb' ? CURL.Thumb : CURL.other;
        const sp = f === 'Thumb' ? 0 : SPREAD[f];
        for (const { bone, k, flex, spread: sAxis } of joints) {
          let ang = base[k] * curl, spr = k === 0 ? sp * spread * SPREAD_DEG : 0;
          if (preset && pw > 0) {
            ang += (preset[f][k] - ang) * pw;
            spr += ((k === 0 ? sp * preset.spread * SPREAD_DEG : 0) - spr) * pw;
          }
          W[bone] = qmul(getW(parents[bone]), qmul(qaxis(sAxis, spr * DEG), qaxis(flex, ang * DEG)));
        }
      }
    }

    // Every bone's world rotation and position.
    const Wout = new Array(n), P = new Array(n);
    for (let i = 0; i < n; i++) Wout[i] = getW(i);
    for (let i = 0; i < n; i++) P[i] = posOf(i);

    // Ground: no pivot of a planted foot below the floor.
    for (const c of ['legL', 'legR']) {
      const lb = limbs[c];
      if (!lb || !lb.pivots) continue;
      const floor = Math.min(0, lb.pivots.ground);
      const pts = [lb.pivots.heel, lb.pivots.ball, lb.pivots.tip].map((p, j) => {
        const bone = j > 0 && lb.T !== undefined ? lb.T : lb.E;
        return add(P[bone], qrot(Wout[bone], sub(p, P0[bone])));
      });
      const low = Math.min(...pts.map(p => p[1]));
      if (low < floor - 0.01) warn('GROUND_PENETRATION', c, floor - low);
    }
    return { W: Wout, P, scale: scaleF, diags, limbs: limbOut };
  }

  // Bind-relative locals: q = A[parent]⁻¹·A[i], t = A[parent]⁻¹·(P[i] - P[parent]).
  function locals(pose) {
    const A = pose.W.map((w, i) => qnorm(qmul(w, B[i])));
    const q = new Array(n), t = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = parents[i];
      if (p < 0) { q[i] = A[i]; t[i] = pose.P[i].slice(); continue; }
      const inv = qconj(A[p]);
      q[i] = qnorm(qmul(inv, A[i]));
      t[i] = qrot(inv, sub(pose.P[i], pose.P[p]));
    }
    return { q, t };
  }

  return {
    names: sk.names, parents, roles, limbs, hands, n,
    rest: { P0, B },
    restTarget: (c) => (limbs[c] ? P0[limbs[c].E].slice() : null),
    solve, locals,
  };
}
