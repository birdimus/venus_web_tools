// The agent verbs: pure functions, clip in, clip out, plus diagnostics.
// Each compiles to ordinary keys, pins or export settings, so anything an
// agent writes is editable like any other key. DOM-free.
//
//   const { clip, diagnostics } = applyOps(clip, [{ op: 'reach', limb: 'armL', frame: 12, position: [0.3, 1.2, 0.4] }], rig);
//   const r = verbs.reach(clip, { limb: 'armL', frame: 12, position: [...] }, rig);
//
// `rig` (rig-job.js createRig) is needed only by the verbs that measure the
// character: setPose with a pose that places feet, and matchIkFk.
import { channelOf, CONTROLS, LIMBS, PRESETS } from './controls.js';
import { evaluator, keysOf, diag, num, checkRate } from './clip.js';
import { eulerDegOf, qconj, qmul, qrot, sub, add, len, norm, scale, dot, DEG, atan2 } from './math.js';

export class VerbError extends Error {}
const fail = (m) => { throw new VerbError(m); };
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every(isNum);
const intFrame = (f, what = 'frame') => { if (!Number.isInteger(f)) fail(`${what} must be a whole frame, got ${JSON.stringify(f)}`); return f; };
const range2 = (r, what = 'range') => { if (!Array.isArray(r) || r.length !== 2 || !Number.isInteger(r[0]) || !Number.isInteger(r[1]) || r[0] > r[1]) fail(`${what} must be [first, last] whole frames, got ${JSON.stringify(r)}`); return r; };
const limbName = (s, kinds = LIMBS) => {
  const map = { footL: 'legL', footR: 'legR', handL: 'armL', handR: 'armR' };
  const l = map[s] || s;
  if (!kinds.includes(l)) fail(`${JSON.stringify(s)} is not a limb; it is one of ${kinds.join(', ')}`);
  return l;
};

const clone = (clip) => JSON.parse(JSON.stringify(clip));

// Set one key, replacing any key on that frame; keeps the track sorted.
function setKey(clip, track, frame, value, interp = null) {
  const spec = channelOf(track);
  if (!spec) fail(`${track} is not a control channel`);
  if ((spec.kind === 'vec3' || spec.kind === 'rot3') && !isVec(value)) fail(`${track} takes three numbers, got ${JSON.stringify(value)}`);
  if (spec.kind === 'number' && !isNum(value)) fail(`${track} takes a number, got ${JSON.stringify(value)}`);
  if (spec.kind === 'enum' && !spec.values.includes(value)) fail(`${track} is one of ${spec.values.join(', ')}, got ${JSON.stringify(value)}`);
  if (spec.kind === 'number' && ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max))) fail(`${track} runs from ${spec.min ?? '-inf'} to ${spec.max ?? 'inf'}, got ${value}`);
  const v = Array.isArray(value) ? value.map(num) : typeof value === 'number' ? num(value) : value;
  const t = clip.tracks[track];
  const keys = t ? keysOf(t) : [];
  const k = interp ? [frame, v, interp] : [frame, v];
  const i = keys.findIndex(x => x[0] >= frame);
  if (i < 0) keys.push(k);
  else if (keys[i][0] === frame) keys[i] = k;
  else keys.splice(i, 0, k);
  if (!t) clip.tracks[track] = keys;
}

const history = (clip, op) => {
  clip.meta = clip.meta || {};
  clip.meta.history = [...(clip.meta.history || []), op];
};

// ---- named poses ----
// Each names the controls it sets; anything it does not name is untouched.
export const POSES = {
  tpose: () => ({
    'cog.translate': [0, 0, 0], 'cog.rotate': [0, 0, 0], 'hips.rotate': [0, 0, 0], 'spine.bend': 0, 'spine.side': 0, 'spine.twist': 0,
    'armL.ikfk': 0, 'armR.ikfk': 0, 'armL.fkUpper': [0, 0, 0], 'armR.fkUpper': [0, 0, 0], 'armL.fkLower': [0, 0, 0], 'armR.fkLower': [0, 0, 0], 'armL.fkEnd': [0, 0, 0], 'armR.fkEnd': [0, 0, 0],
    'legL.ikfk': 1, 'legR.ikfk': 1, 'legL.target': null, 'legR.target': null, 'neck.rotate': [0, 0, 0], 'head.rotate': [0, 0, 0], 'handL.curl': 0, 'handR.curl': 0,
  }),
  apose: () => ({ ...POSES.tpose(), 'armL.fkUpper': [0, 0, -45], 'armR.fkUpper': [0, 0, 45] }),
  idle: () => ({
    ...POSES.tpose(), 'armL.fkUpper': [10, 0, -72], 'armR.fkUpper': [10, 0, 72], 'armL.fkLower': [0, -15, 0], 'armR.fkLower': [0, 15, 0],
    'handL.preset': 'relaxed', 'handR.preset': 'relaxed', 'handL.presetWeight': 1, 'handR.presetWeight': 1, 'spine.bend': 2,
  }),
  crouch: () => ({ ...POSES.tpose(), 'cog.translate': [0, -0.35, -0.05], 'spine.bend': 25, 'head.rotate': [-15, 0, 0], 'armL.fkUpper': [30, 0, -70], 'armR.fkUpper': [30, 0, 70], 'armL.fkLower': [0, -30, 0], 'armR.fkLower': [0, 30, 0] }),
  sit: () => ({ ...POSES.tpose(), 'cog.translate': [0, -0.45, -0.2], 'spine.bend': 5, 'legL.target': [0, 0, 0.3], 'legR.target': [0, 0, 0.3], 'armL.fkUpper': [20, 0, -75], 'armR.fkUpper': [20, 0, 75], 'armL.fkLower': [0, -40, 0], 'armR.fkLower': [0, 40, 0] }),
};
// In a pose, a leg target is an offset from the foot's rest (null: at rest).
const POSE_OFFSETS = new Set(['legL.target', 'legR.target']);

// ---- the verbs ----
export const verbs = {
  key(clip, a) {
    const track = a.track || (a.control && a.channel ? `${a.control}.${a.channel}` : null);
    if (!track) fail('key wants track ("armL.ikfk") or control and channel');
    if (a.interp !== undefined && !['auto', 'linear', 'step', 'bezier'].includes(a.interp)) fail(`interp is auto, linear, step or bezier, got ${JSON.stringify(a.interp)}`);
    setKey(clip, track, intFrame(a.frame), a.value, a.interp || null);
    return [];
  },
  // The keys a UI edits: delete, move and the segment's interpolation. Each
  // takes a track ("armL.target") or a control ("armL": every track it keys).
  deleteKey(clip, a) {
    const f = intFrame(a.frame);
    const list = keyedTracks(clip, a, 'deleteKey');
    let n = 0;
    for (const t of list) {
      const keys = keysOf(clip.tracks[t]);
      const i = keys.findIndex(k => k[0] === f);
      if (i < 0) continue;
      keys.splice(i, 1); n++;
      if (!keys.length) delete clip.tracks[t];
    }
    if (!n) fail(`no key on frame ${f} in ${list.length === 1 ? list[0] : a.control || a.track}`);
    return [];
  },
  moveKey(clip, a) {
    const f = intFrame(a.frame), to = intFrame(a.to, 'to');
    const list = keyedTracks(clip, a, 'moveKey');
    const out = [];
    let n = 0;
    for (const t of list) {
      const keys = keysOf(clip.tracks[t]);
      const i = keys.findIndex(k => k[0] === f);
      if (i < 0 || f === to) continue;
      const k = keys.splice(i, 1)[0];
      const j = keys.findIndex(x => x[0] === to);
      if (j >= 0) { keys.splice(j, 1); out.push(diag('SCHEMA', 'info', `moveKey replaced the ${t} key on frame ${to}`, { control: t.split('.')[0], frame: to })); }
      k[0] = to;
      const at = keys.findIndex(x => x[0] > to);
      if (at < 0) keys.push(k); else keys.splice(at, 0, k);
      n++;
    }
    if (!n && f !== to) fail(`no key on frame ${f} in ${list.length === 1 ? list[0] : a.control || a.track}`);
    return out;
  },
  setInterp(clip, a) {
    const f = intFrame(a.frame);
    if (!['auto', 'linear', 'step', 'bezier'].includes(a.interp)) fail(`interp is auto, linear, step or bezier, got ${JSON.stringify(a.interp)}`);
    const list = keyedTracks(clip, a, 'setInterp');
    let n = 0;
    for (const t of list) {
      const spec = channelOf(t);
      const keys = keysOf(clip.tracks[t]);
      const i = keys.findIndex(k => k[0] === f);
      if (i < 0) continue;
      if ((spec.kind === 'enum' || spec.step) && a.interp !== 'step') { if (list.length === 1) fail(`${t} only steps`); continue; }
      const k = keys[i];
      let tan = null;
      if (a.tangents !== undefined) {
        if (a.interp !== 'bezier') fail('tangents go with interp bezier');
        const ok = (x) => (spec.kind === 'number' ? isNum(x) : isVec(x));
        if (!Array.isArray(a.tangents) || a.tangents.length !== 2 || !a.tangents.every(ok)) fail(`${t} tangents are [in, out] slopes per frame, ${spec.kind === 'number' ? 'numbers' : 'three numbers each'}`);
        tan = a.tangents.map(x => (Array.isArray(x) ? x.map(num) : num(x)));
      }
      keys[i] = tan ? [k[0], k[1], 'bezier', tan] : a.interp === 'auto' ? [k[0], k[1]] : [k[0], k[1], a.interp];
      n++;
    }
    if (!n) fail(`no key on frame ${f} in ${list.length === 1 ? list[0] : a.control || a.track}`);
    return [];
  },
  rename(clip, a) {
    if (typeof a.name !== 'string' || !a.name || /[^\x20-\x7e]/.test(a.name)) fail('rename wants name: printable ASCII text');
    clip.name = a.name;
    return [];
  },
  setPose(clip, a, rig) {
    const f = intFrame(a.frame);
    let map = a.pose;
    if (typeof map === 'string') {
      if (!POSES[map]) fail(`no pose called ${JSON.stringify(map)}; the poses are ${Object.keys(POSES).join(', ')}, or pass a map of track: value`);
      map = POSES[map]();
      for (const t of POSE_OFFSETS) if (t in map) {
        if (!rig) fail(`setPose ${a.pose} places the feet, so it needs the skeleton`);
        const rest = rig.restTarget(t.split('.')[0]);
        if (!rest) { delete map[t]; continue; }
        map[t] = map[t] === null ? rest : add(rest, map[t]);
      }
    } else if (!map || typeof map !== 'object' || Array.isArray(map)) fail('pose is a pose name or a map of "control.channel": value');
    for (const [t, v] of Object.entries(map)) {
      if (!channelOf(t)) fail(`${t} is not a control channel`);
      if (v === null) { if (rig && channelOf(t).rest === null) setKey(clip, t, f, rig.restTarget(t.split('.')[0])); continue; }
      setKey(clip, t, f, v, channelOf(t).kind === 'enum' || channelOf(t).step ? null : null);
    }
    return [];
  },
  reach(clip, a) {
    const c = limbName(a.limb);
    const f = intFrame(a.frame);
    if (!isVec(a.position)) fail('reach wants position: [x, y, z] meters in character space');
    setKey(clip, `${c}.target`, f, a.position);
    if (a.rotation !== undefined) setKey(clip, `${c}.targetRotate`, f, a.rotation);
    if (a.space !== undefined) setKey(clip, `${c}.space`, f, a.space);
    const out = [];
    if (a.pole !== undefined) setKey(clip, `${c}.pole`, f, a.pole);
    else if (a.autoPole && clip.tracks[`${c}.pole`]) out.push(diag('POLE_FLIP', 'info', `${c} has a pole track, which overrides autoPole on every frame; remove ${c}.pole to place the pole automatically`, { control: c, frame: f }));
    setKey(clip, `${c}.ikfk`, f, 1);
    return out;
  },
  plantFoot(clip, a) {
    const c = limbName(a.foot ?? a.limb, ['legL', 'legR', 'armL', 'armR']);
    const r = range2(a.range);
    const pin = { type: 'pin', control: c, range: r.slice() };
    if (a.position !== undefined) { if (!isVec(a.position)) fail('position is [x, y, z] meters'); pin.position = a.position.map(num); }
    if (a.weight !== undefined) { if (!isNum(a.weight) || a.weight < 0 || a.weight > 1) fail('weight runs from 0 to 1'); pin.weight = a.weight; }
    clip.constraints = [...clip.constraints.filter(p => !(p.control === c && p.range[0] === r[0] && p.range[1] === r[1])), pin];
    setKey(clip, `${c}.ikfk`, r[0], 1);
    return [];
  },
  rollFoot(clip, a) {
    const foot = { legL: 'footL', legR: 'footR', footL: 'footL', footR: 'footR' }[a.foot];
    if (!foot) fail(`foot is footL or footR, got ${JSON.stringify(a.foot)}`);
    const f = intFrame(a.frame);
    let any = false;
    for (const ch of ['heelLift', 'ballRoll', 'toeLift', 'heelTwist', 'toeTwist']) if (a[ch] !== undefined) { setKey(clip, `${foot}.${ch}`, f, a[ch]); any = true; }
    if (!any) fail('rollFoot wants at least one of heelLift, ballRoll, toeLift, heelTwist, toeTwist (degrees)');
    return [];
  },
  lookAt(clip, a) {
    const r = a.range ? range2(a.range) : [intFrame(a.frame), intFrame(a.frame)];
    if (!isVec(a.target)) fail('lookAt wants target: [x, y, z] meters in character space');
    const w = a.weight ?? 1;
    for (const f of new Set(r)) { setKey(clip, 'lookAt.target', f, a.target); setKey(clip, 'lookAt.weight', f, w); }
    if (a.offset !== undefined) setKey(clip, 'lookAt.offset', r[0], a.offset);
    return [];
  },
  bendSpine(clip, a) {
    const f = intFrame(a.frame);
    for (const ch of ['bend', 'side', 'twist', 'falloff']) if (a[ch] !== undefined) setKey(clip, `spine.${ch}`, f, a[ch]);
    if (a.isolate !== undefined) setKey(clip, 'hips.isolate', f, a.isolate === true ? 1 : a.isolate === false ? 0 : a.isolate);
    return [];
  },
  handPose(clip, a) {
    const hand = { handL: 'handL', handR: 'handR', armL: 'handL', armR: 'handR' }[a.hand];
    if (!hand) fail(`hand is handL or handR, got ${JSON.stringify(a.hand)}`);
    const f = intFrame(a.frame);
    if (a.preset !== undefined) {
      if (!PRESETS.includes(a.preset)) fail(`preset is one of ${PRESETS.join(', ')}`);
      setKey(clip, `${hand}.preset`, f, a.preset);
      setKey(clip, `${hand}.presetWeight`, f, a.weight ?? 1);
    }
    if (a.curl !== undefined) setKey(clip, `${hand}.curl`, f, a.curl);
    if (a.spread !== undefined) setKey(clip, `${hand}.spread`, f, a.spread);
    if (a.preset === undefined && a.curl === undefined && a.spread === undefined) fail('handPose wants preset, curl or spread');
    return [];
  },
  matchIkFk(clip, a, rig) {
    if (!rig) fail('matchIkFk solves the limb, so it needs the skeleton');
    const c = limbName(a.limb);
    const f = intFrame(a.frame);
    const dir = a.direction;
    if (dir !== 'ikToFk' && dir !== 'fkToIk') fail('direction is ikToFk (put the IK target on the FK pose, then switch to IK) or fkToIk (copy the IK pose onto the FK controls, then switch to FK)');
    const lb = rig.solver.limbs[c];
    if (!lb) fail(`the character has no ${c}`);
    const ev = evaluator(clip);
    const pose = rig.pose(clip, f);
    let fkRef = null, ikRef = null;
    const out = [];
    const ev3 = (q) => eulerDegOf(q).map(num);
    if (dir === 'ikToFk') {
      // Solve the FK side alone, then key the IK target there.
      const fk = rig.pose(withKey(clip, `${c}.ikfk`, f, 0), f);
      fkRef = fk;
      const P = fk.P, W = fk.W;
      const space = ev.value(`${c}.space`, f);
      if (space !== 'root') fail(`matchIkFk keys the target in root space; ${c}.space is ${space} at frame ${f}`);
      const rootQ = ev.rot('root.rotate', f), rootT = ev.value('root.translate', f);
      const toRoot = (p) => qrot(qconj(rootQ), sub(p, rootT));
      if (!c.startsWith('arm')) {
        const rolled = ['heelLift', 'ballRoll', 'toeLift', 'heelTwist', 'toeTwist'].some(ch => ev.value(`${c.replace('leg', 'foot')}.${ch}`, f) !== 0);
        if (rolled) out.push(diag('JOINT_LIMIT', 'info', `${c.replace('leg', 'foot')} is rolled at frame ${f}; the match keys the ankle, so zero the roll there for an exact match`, { control: c, frame: f }));
      }
      setKey(clip, `${c}.target`, f, toRoot(P[lb.E]));
      setKey(clip, `${c}.targetRotate`, f, ev3(qmul(qconj(rootQ), W[lb.E])));
      // The pole one limb length out from the FK elbow or knee, in its bend plane.
      const S = P[lb.U], K = P[lb.L], E = P[lb.E];
      const u = norm(sub(E, S)), off = sub(K, S), side = sub(off, scale(u, dot(off, u)));
      const bend = len(side) > 1e-4 ? norm(side) : qrot(W[lb.U], lb.b0);
      setKey(clip, `${c}.pole`, f, toRoot(add(K, scale(bend, lb.l1 + lb.l2))));
      setKey(clip, `${c}.poleFollow`, f, 0);
      setKey(clip, `${c}.twist`, f, 0);
      setKey(clip, `${c}.ikfk`, f, 1);
    } else {
      // Solve the IK side alone, then copy its rotations onto the FK controls.
      const ikPose = ev.value(`${c}.ikfk`, f) >= 1 ? pose : rig.pose(withKey(clip, `${c}.ikfk`, f, 1), f);
      ikRef = ikPose;
      const ik = ikPose.limbs[c].ik;
      const parentW = lb.parent >= 0 ? ikPose.W[lb.parent] : [0, 0, 0, 1];
      if (ik.s && Math.abs(ik.s - 1) > 1e-6) out.push(diag('OVER_STRETCH', 'info', `${c} is stretched ${num(ik.s)}x at frame ${f}, which FK cannot hold; the match keeps the angles`, { control: c, frame: f }));
      setKey(clip, `${c}.fkUpper`, f, ev3(qmul(qconj(parentW), ik.U)));
      setKey(clip, `${c}.fkLower`, f, ev3(qmul(qconj(ik.U), ik.L)));
      setKey(clip, `${c}.fkEnd`, f, ev3(qmul(qconj(ik.L), ik.E)));
      if (lb.T !== undefined) setKey(clip, `${c}.fkToes`, f, ev3(qmul(qconj(ik.E), ikPose.W[lb.T])));
      setKey(clip, `${c}.ikfk`, f, 0);
    }
    // The check: re-solve and compare the joints the match moved.
    const ref = dir === 'ikToFk' ? fkRef : ikRef;
    const after = rig.pose(clip, f);
    let gap = 0;
    for (const j of [lb.L, lb.E]) gap = Math.max(gap, len(sub(ref.P[j], after.P[j])));
    if (gap > 1e-3) out.push(diag('IK_UNREACHABLE', 'warning', `${c} moved ${Math.round(gap * 1000)} mm when matched at frame ${f}; the ${dir === 'ikToFk' ? 'FK pose is out of the IK chain\'s reach' : 'IK pose is stretched or past the hinge'}`, { control: c, frame: f }));
    return out;
  },
  hold(clip, a) {
    const r = range2(a.range);
    const names = a.tracks || [];
    const controls = a.controls || [];
    if (!names.length && !controls.length) fail('hold wants controls (["armL"]) or tracks (["armL.target"])');
    for (const c of controls) if (!CONTROLS[c]) fail(`${c} is not a control`);
    const ev = evaluator(clip);
    const list = new Set([...names, ...Object.keys(clip.tracks).filter(t => controls.includes(t.split('.')[0]))]);
    for (const t of list) {
      const spec = channelOf(t);
      if (!spec) fail(`${t} is not a control channel`);
      if (!clip.tracks[t]) continue;
      const v = spec.kind === 'rot3' && !Array.isArray(clip.tracks[t]) ? eulerDegOf(ev.rot(t, r[0])) : ev.value(t, r[0]);
      setKey(clip, t, r[0], v, spec.kind === 'enum' || spec.step ? null : 'linear');
      setKey(clip, t, r[1], v);
    }
    return [];
  },
  moveBody(clip, a) {
    const r = range2(a.range);
    const path = a.path;
    if (!Array.isArray(path) || path.length < 2 || !path.every(p => Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(isNum))) fail('moveBody wants path: two or more [x, z] (or [x, y, z]) points in meters');
    const pts = path.map(p => (p.length === 2 ? [p[0], 0, p[1]] : p.slice()));
    const seg = pts.slice(1).map((p, i) => len(sub(p, pts[i])));
    const total = seg.reduce((x, y) => x + y, 0);
    if (!(total > 0)) fail('the path has no length');
    let acc = 0;
    const span = r[1] - r[0];
    pts.forEach((p, i) => {
      if (i > 0) acc += seg[i - 1];
      const f = r[0] + Math.round((span * acc) / total);
      setKey(clip, 'root.translate', f, p, 'linear');
    });
    const facing = a.facing ?? 'path';
    if (facing === 'path') {
      acc = 0;
      pts.forEach((p, i) => {
        if (i > 0) acc += seg[i - 1];
        const d = i < pts.length - 1 ? sub(pts[i + 1], p) : sub(p, pts[i - 1]);
        const yaw = atan2(d[0], d[2]) / DEG;
        setKey(clip, 'root.rotate', r[0] + Math.round((span * acc) / total), [0, yaw, 0], 'linear');
      });
    } else if (isNum(facing)) { setKey(clip, 'root.rotate', r[0], [0, facing, 0]); setKey(clip, 'root.rotate', r[1], [0, facing, 0]); }
    else if (facing !== 'keep') fail('facing is "path" (turn along it), "keep" or a yaw in degrees');
    if (a.cog !== undefined) { if (!isVec(a.cog)) fail('cog is [x, y, z]'); setKey(clip, 'cog.translate', r[0], a.cog); }
    return [];
  },
  retime(clip, a) {
    const r = range2(a.range);
    if (!isNum(a.scale) || a.scale <= 0) fail('retime wants scale > 0 (2 is twice as long)');
    const map = (f) => (f <= r[0] ? f : f <= r[1] ? r[0] + Math.round((f - r[0]) * a.scale) : f + Math.round((r[1] - r[0]) * a.scale) - (r[1] - r[0]));
    const out = [];
    for (const [t, tr] of Object.entries(clip.tracks)) {
      const keys = keysOf(tr);
      const moved = new Map();
      for (const k of keys) { const nf = map(k[0]); if (moved.has(nf)) out.push(diag('SCHEMA', 'info', `retime put two ${t} keys on frame ${nf}; the later one is kept`, { control: t.split('.')[0], frame: nf })); moved.set(nf, [nf, ...k.slice(1)]); }
      const nk = [...moved.values()].sort((x, y) => x[0] - y[0]);
      if (Array.isArray(tr)) clip.tracks[t] = nk; else tr.keys = nk;
    }
    for (const c of [...clip.contacts, ...clip.constraints]) c.range = [map(c.range[0]), map(c.range[1])];
    clip.range = [map(clip.range[0]), map(clip.range[1])];
    return out;
  },
  clean(clip, a = {}) {
    const tol = a.tolerance ?? 1e-4;
    const out = [];
    let removed = 0;
    for (const [t, tr] of Object.entries(clip.tracks)) {
      const spec = channelOf(t);
      let keys = keysOf(tr);
      const same = (x, y) => (Array.isArray(x) ? x.every((v, i) => Math.abs(v - y[i]) <= tol) : typeof x === 'number' ? Math.abs(x - y) <= tol : x === y);
      // A key between two equal neighbours of the same value adds nothing.
      let keep = keys.filter((k, i) => i === 0 || i === keys.length - 1 || !(same(k[1], keys[i - 1][1]) && same(k[1], keys[i + 1][1])));
      // A track that never changes is one key.
      if (keep.every(k => same(k[1], keep[0][1]))) keep = [[keep[0][0], keep[0][1]]];
      removed += keys.length - keep.length;
      keys = keep;
      // A single key at the rest value is no key.
      if (keys.length === 1 && spec.rest !== null && spec.rest !== 'auto' && same(keys[0][1], spec.rest)) { delete clip.tracks[t]; removed++; continue; }
      if (Array.isArray(tr)) clip.tracks[t] = keys; else tr.keys = keys;
    }
    if (removed) out.push(diag('SCHEMA', 'info', `clean removed ${removed} redundant key${removed === 1 ? '' : 's'}`));
    return out;
  },
  setRange(clip, a) {
    clip.range = range2(a.range).slice();
    if (a.fps !== undefined) { const bad = checkRate(a.fps); if (bad) fail(bad); clip.fps = a.fps; }
    return [];
  },
  setExport(clip, a) {
    const { op, ...rest } = a;
    clip.export = { ...clip.export, ...rest };
    return [];
  },
};
const LATER = ['setSpace', 'constrain', 'mirror', 'blend', 'loopify'];

// The keyed tracks an op names: { track } or { control }.
function keyedTracks(clip, a, verb) {
  if (a.track) {
    if (!channelOf(a.track)) fail(`${a.track} is not a control channel`);
    if (!clip.tracks[a.track]) fail(`${a.track} has no keys`);
    return [a.track];
  }
  if (a.control) {
    if (!CONTROLS[a.control]) fail(`${a.control} is not a control`);
    const list = Object.keys(clip.tracks).filter(t => t.startsWith(a.control + '.'));
    if (!list.length) fail(`${a.control} has no keys`);
    return list;
  }
  return fail(`${verb} wants track ("armL.target") or control ("armL")`);
}

function withKey(clip, track, frame, value) { const c = clone(clip); setKey(c, track, frame, value); return c; }

// Apply a list of ops ({ op, ...args }) in order. A failing op stops the
// list: its error is a diagnostic and the clip is the one before it.
export function applyOps(clip, ops, rig = null) {
  if (!Array.isArray(ops)) return { clip, diagnostics: [diag('SCHEMA', 'error', 'ops must be a JSON list of { "op": ... }')] };
  let cur = clone(clip);
  const out = [];
  for (let i = 0; i < ops.length; i++) {
    const a = ops[i];
    const name = a && a.op;
    if (LATER.includes(name)) { out.push(diag('SCHEMA', 'error', `ops[${i}]: ${name} is a later phase of the rig; this version has ${Object.keys(verbs).join(', ')}`)); break; }
    if (!verbs[name]) { out.push(diag('SCHEMA', 'error', `ops[${i}]: ${JSON.stringify(name)} is not a verb; the verbs are ${Object.keys(verbs).join(', ')}`)); break; }
    const next = clone(cur);
    try {
      const d = verbs[name](next, a, rig);
      history(next, JSON.parse(JSON.stringify(a)));
      out.push(...d);
      cur = next;
    } catch (e) {
      if (!(e instanceof VerbError)) throw e;
      out.push(diag('SCHEMA', 'error', `ops[${i}] ${name}: ${e.message}`));
      break;
    }
  }
  return { clip: cur, diagnostics: out };
}
