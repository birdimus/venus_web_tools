// The character's skeleton, read from its venus .mesh, and the roles the rig
// gives its bones. DOM-free and network-free.
//
//   const sk = readMeshSkeleton(meshBytes);   // { names, parents, bind: [{ t, q }] world binds }
//   const roles = assignRoles(sk.names, sk.parents, boneMapText);  // { roles: { hips: 3, ... }, notes }
//   const diags = checkSkeleton(sk, roles);   // ROLE_MISSING, SKELETON_LIMIT, BIND_POSE
//
// The .mesh (V2) is a YAML document, then binary sections at the next
// 16-byte boundary. Its `bones` section is one 48-byte record per bone: the
// inverse bind pose as a dual quaternion (real xyzw, dual xyzw, f32), three
// reserved floats and the parent index (i32). mesh.wasm's reader gives the
// names and parents but not the binds, which the bake needs (its take
// writes each bone's bind locals), so they are read here; the rig checks
// the names and parents it reads against the engine's (rig-job.js), and the
// tests check the binds by posing them through venus's own sampler.
//
// Roles are VRM 1.0's humanoid bone names plus `root`, the vocabulary the
// spec settles on. A bone keeps its own name in every file; the role is how
// the rig finds it. Names are matched after dropping a namespace
// ("mixamorig:"), a side token (Left/Right, L/R as their own word: "_l",
// "L_", "Bip01 L Thigh") and anything that is not a letter or digit, so
// VRM, Mixamo and Unreal names all resolve; a `.bonemap` (`map: <role>
// <bone>` lines, the line shape `ico anim --bone-map` reads) names the rest.
import { utf8Decode } from '../../shared/cabi.js';
import { qconj, qmul, qrot, qnorm, sub, len, dot } from './math.js';

export const MAX_BONES = 128;     // venus's skinning UBO
export const NAME_BYTES = 30;     // venus matches names on their first 30 bytes
const RECORD = 48;

function utf8Length(s) { let n = 0; for (const ch of s) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return n; }

export function readMeshSkeleton(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // The YAML ends at the first "\n...\n".
  let end = -1;
  for (let i = 0; i + 4 < u.length; i++) {
    if (u[i] === 10 && u[i + 1] === 46 && u[i + 2] === 46 && u[i + 3] === 46 && u[i + 4] === 10) { end = i + 5; break; }
  }
  if (u[0] !== 45 || u[1] !== 45 || u[2] !== 45 || end < 0) throw new Error('not a venus .mesh (V2): no YAML header');
  const yaml = utf8Decode(u.subarray(0, end));
  const lines = yaml.split('\n');
  const names = [], parents = [], sections = {};
  let block = null, cur = null;
  const unquote = (s) => { s = s.trim(); if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1); return s.replace(/\\"/g, '"').replace(/\\\\/g, '\\'); };
  for (const line of lines) {
    if (/^[A-Za-z_]/.test(line)) { block = line.replace(/:.*$/, ''); cur = null; continue; }
    if (block === 'skeleton') {
      let m = /^- name: (.*)$/.exec(line);
      if (m) { names.push(unquote(m[1])); parents.push(null); continue; }
      m = /^ {2}parent: (-?\d+)\s*$/.exec(line);
      if (m && parents.length) parents[parents.length - 1] = +m[1];
    } else if (block === 'binary_sections') {
      let m = /^- id: (\S+)/.exec(line);
      if (m) { cur = { id: m[1] }; sections[m[1]] = cur; continue; }
      m = /^ {2}(offset|size): (\d+)/.exec(line);
      if (m && cur) cur[m[1]] = +m[2];
    }
  }
  if (parents.some(p => p === null)) throw new Error('.mesh skeleton: a bone has no parent line');
  const bonesSection = sections.bones;
  if (!names.length) return { names, parents, bind: [], reserved: [] };
  if (!bonesSection) throw new Error('.mesh: a skeleton but no bones section');
  if (bonesSection.size !== names.length * RECORD) throw new Error(`.mesh: the bones section is ${bonesSection.size} bytes for ${names.length} bones, expected ${names.length * RECORD}`);
  const base = (end + 15) & ~15;
  const last = Object.values(sections).reduce((n, s) => Math.max(n, (s.offset || 0) + (s.size || 0)), 0);
  if (base + last !== u.length) throw new Error(`.mesh: the binary sections end at ${base + last}, the file at ${u.length}`);
  const view = new DataView(u.buffer, u.byteOffset + base + bonesSection.offset, bonesSection.size);
  const bind = [], reserved = [];
  for (let i = 0; i < names.length; i++) {
    const f = (k) => view.getFloat32(i * RECORD + k * 4, true);
    const r = [f(0), f(1), f(2), f(3)], d = [f(4), f(5), f(6), f(7)];
    const parent = view.getInt32(i * RECORD + 44, true);
    if (parent !== parents[i]) throw new Error(`.mesh: bone ${names[i]}'s record says parent ${parent}, the header ${parents[i]}`);
    // The world bind is the inverse of the inverse bind: q = r*, t = -q·ti,
    // with ti = 2·(d r*).xyz the inverse bind's translation.
    const ti = qmul(d, qconj(r));
    const q = qnorm(qconj(r));
    const t = qrot(q, [-2 * ti[0], -2 * ti[1], -2 * ti[2]]);
    bind.push({ t, q, unit: Math.abs(r[0] * r[0] + r[1] * r[1] + r[2] * r[2] + r[3] * r[3] - 1), rigid: Math.abs(r[0] * d[0] + r[1] * d[1] + r[2] * d[2] + r[3] * d[3]) });
    reserved.push([f(8), f(9), f(10)]);
  }
  return { names, parents, bind, reserved };
}

// The bind locals: each bone's transform relative to its parent's.
export function bindLocals(sk) {
  return sk.bind.map((b, i) => {
    const p = sk.parents[i];
    if (p < 0) return { t: b.t.slice(), q: b.q.slice() };
    const pq = sk.bind[p].q, pinv = qconj(pq);
    return { t: qrot(pinv, sub(b.t, sk.bind[p].t)), q: qnorm(qmul(pinv, b.q)) };
  });
}

// ---- roles ----

export const CENTRE_ROLES = ['root', 'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'jaw'];
const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
const SIDED = ['Shoulder', 'UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot', 'Toes', 'Eye',
  'ThumbMetacarpal', 'ThumbProximal', 'ThumbDistal',
  ...FINGERS.flatMap(f => [`${f}Proximal`, `${f}Intermediate`, `${f}Distal`])];
export const ROLES = [...CENTRE_ROLES, ...['left', 'right'].flatMap(s => SIDED.map(b => s + b))];
export const REQUIRED_ROLES = ['hips', 'spine', 'head', ...['left', 'right'].flatMap(s => ['UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'].map(b => s + b))];

// Normalised base names (no side, lower case, letters and digits) per role.
const CENTRE_NAMES = {
  root: ['root', 'armature'], hips: ['hips', 'pelvis', 'hip'], spine: ['spine', 'spine01', 'spine0'], chest: ['chest', 'spine1', 'spine02'],
  upperChest: ['upperchest', 'spine2', 'spine03'], neck: ['neck', 'neck01'], head: ['head'], jaw: ['jaw'],
};
const SIDED_NAMES = {
  Shoulder: ['shoulder', 'clavicle', 'collar'], UpperArm: ['upperarm', 'arm'], LowerArm: ['lowerarm', 'forearm'], Hand: ['hand'],
  UpperLeg: ['upperleg', 'upleg', 'thigh'], LowerLeg: ['lowerleg', 'leg', 'calf', 'shin'], Foot: ['foot'], Toes: ['toes', 'toebase', 'ball', 'toe'], Eye: ['eye'],
  ThumbMetacarpal: ['thumbmetacarpal', 'handthumb1', 'thumb01', 'thumb1'], ThumbProximal: ['thumbproximal', 'handthumb2', 'thumb02', 'thumb2'], ThumbDistal: ['thumbdistal', 'handthumb3', 'thumb03', 'thumb3'],
};
for (const f of FINGERS) {
  const n = f.toLowerCase(), alt = f === 'Little' ? ['pinky'] : [];
  [['Proximal', 1], ['Intermediate', 2], ['Distal', 3]].forEach(([j, k]) => {
    SIDED_NAMES[f + j] = [n + j.toLowerCase(), `hand${n}${k}`, `${n}0${k}`, `${n}${k}`, ...alt.flatMap(a => [`hand${a}${k}`, `${a}0${k}`, `${a}${k}`])];
  });
}
const LOOKUP = new Map();
for (const [role, list] of Object.entries(CENTRE_NAMES)) for (const n of list) LOOKUP.set('|' + n, role);
for (const [base, list] of Object.entries(SIDED_NAMES)) for (const n of list) { LOOKUP.set('L' + n, 'left' + base); LOOKUP.set('R' + n, 'right' + base); }

// A bone name as (side, base): side 'L', 'R' or '|'.
export function splitName(name) {
  let s = String(name);
  const colon = s.lastIndexOf(':');
  if (colon >= 0) s = s.slice(colon + 1);
  // venus turns a namespace's ':' into '_' on import: mixamorig_Hips.
  s = s.replace(/^(mixamorig\d*|bip0?1)[_\s]/i, '');
  let side = '|';
  const word = (re, sd) => { const m = re.exec(s); if (m) { side = sd; s = s.slice(0, m.index) + (m[1] || '') + ' ' + (m[3] || '') + s.slice(m.index + m[0].length); return true; } return false; };
  if (/^left/i.test(s)) { side = 'L'; s = s.slice(4); }
  else if (/^right/i.test(s)) { side = 'R'; s = s.slice(5); }
  else if (word(/(^|[_.\s-])(left|l)([_.\s-]|$)/i, 'L')) { /* */ }
  else word(/(^|[_.\s-])(right|r)([_.\s-]|$)/i, 'R');
  return { side, base: s.toLowerCase().replace(/[^a-z0-9]/g, '') };
}

export function roleOfName(name) {
  const { side, base } = splitName(name);
  return LOOKUP.get(side + base) || null;
}

// `map: <role> <bone>` lines; everything else (comments, venus's other
// .bonemap keys) is left alone.
export function parseRoleMap(text) {
  const out = new Map();
  if (!text) return out;
  String(text).split(/\r?\n/).forEach((line, i) => {
    const m = /^\s*map:\s*(\S+)\s+(.+?)\s*$/.exec(line);
    if (!m) return;
    if (!ROLES.includes(m[1])) throw new Error(`bonemap line ${i + 1}: ${m[1]} is not a role (roles are VRM 1.0's humanoid names, e.g. leftUpperArm)`);
    out.set(m[1], m[2]);
  });
  return out;
}

// { roles: { role: boneIndex }, notes: [text] }: the map first, then names.
export function assignRoles(names, parents, roleMapText = null) {
  const roles = {}, notes = [];
  const map = parseRoleMap(roleMapText);
  for (const [role, bone] of map) {
    const i = names.indexOf(bone);
    if (i < 0) throw new Error(`bonemap: ${role} names ${bone}, which is not a bone of this skeleton`);
    roles[role] = i;
  }
  const taken = new Set(Object.values(roles));
  names.forEach((name, i) => {
    if (taken.has(i)) return;
    const role = roleOfName(name);
    if (!role || map.has(role)) return;
    if (role in roles) { notes.push(`${name} also reads as ${role}; ${names[roles[role]]} keeps it`); return; }
    roles[role] = i;
  });
  // A root role is only a bone above the hips.
  if ('root' in roles && 'hips' in roles) {
    let p = parents[roles.hips], above = false;
    while (p >= 0) { if (p === roles.root) above = true; p = parents[p]; }
    if (!above) { notes.push(`${names[roles.root]} is not above the hips, so it is not the root`); delete roles.root; }
  }
  return { roles, notes };
}

const isAncestor = (parents, a, b) => { for (let p = parents[b]; p >= 0; p = parents[p]) if (p === a) return true; return false; };

// The load-time checks: { code, severity, control: null, frame: null, message }.
export function checkSkeleton(sk, roles, meshName = 'the .mesh') {
  const out = [];
  const err = (code, message) => out.push({ code, severity: 'error', frame: null, control: null, message });
  if (sk.names.length > MAX_BONES) err('SKELETON_LIMIT', `${meshName} has ${sk.names.length} bones; venus allows ${MAX_BONES}`);
  const seen = new Map();
  sk.names.forEach((n) => {
    if (utf8Length(n) > NAME_BYTES) err('SKELETON_LIMIT', `bone ${n} is ${utf8Length(n)} bytes long; venus matches names on their first ${NAME_BYTES}`);
    const key = n.slice(0, NAME_BYTES);
    if (seen.has(key) && seen.get(key) !== n) err('SKELETON_LIMIT', `bones ${seen.get(key)} and ${n} share their first ${NAME_BYTES} bytes, so venus cannot tell them apart`);
    seen.set(key, n);
  });
  for (const role of REQUIRED_ROLES) if (!(role in roles)) err('ROLE_MISSING', `no bone found for ${role}; name it in the character's .bonemap (map: ${role} <bone>)`);
  const chains = [['UpperArm', 'LowerArm', 'Hand'], ['UpperLeg', 'LowerLeg', 'Foot'], ['LowerLeg', 'Foot', 'Toes']];
  for (const side of ['left', 'right']) for (const c of chains) for (let k = 0; k + 1 < c.length; k++) {
    const a = roles[side + c[k]], b = roles[side + c[k + 1]];
    if (a !== undefined && b !== undefined && !isAncestor(sk.parents, a, b)) err('ROLE_MISSING', `${side}${c[k + 1]} (${sk.names[b]}) is not under ${side}${c[k]} (${sk.names[a]}); fix the roles in the .bonemap`);
  }
  if (roles.hips !== undefined && roles.spine !== undefined && !isAncestor(sk.parents, roles.hips, roles.spine)) err('ROLE_MISSING', `spine (${sk.names[roles.spine]}) is not under hips (${sk.names[roles.hips]})`);
  if (roles.spine !== undefined && roles.head !== undefined && !isAncestor(sk.parents, roles.spine, roles.head)) err('ROLE_MISSING', `head (${sk.names[roles.head]}) is not under spine (${sk.names[roles.spine]})`);
  sk.bind.forEach((b, i) => {
    if (b.unit > 1e-3 || b.rigid > 1e-3) err('BIND_POSE', `${sk.names[i]} has a scaled or sheared bind pose; re-export the rig with transforms applied`);
  });
  // venus space: Y up, the character facing +Z with its left side on +X.
  const P = (r) => sk.bind[roles[r]].t;
  if (out.some(d => d.code === 'ROLE_MISSING')) return out;
  if (!(P('head')[1] > P('hips')[1])) err('BIND_POSE', 'the head is not above the hips: the skeleton is not Y-up; import the mesh with the axes that make it so (ico mesh --flip-yz for a Z-up source)');
  else if (!(P('leftUpperArm')[0] > P('rightUpperArm')[0])) err('BIND_POSE', 'the left arm is not on +X: the character must face +Z with its left side on +X; import the mesh with axes that turn it so');
  else if (roles.leftToes !== undefined && !(dot(sub(P('leftToes'), P('leftFoot')), [0, 0, 1]) > 0)) err('BIND_POSE', 'the toes point backward: the character must face +Z; import the mesh with axes that turn it so');
  for (const side of ['left', 'right']) for (const c of [['UpperArm', 'LowerArm', 'Hand'], ['UpperLeg', 'LowerLeg', 'Foot']]) {
    const a = P(side + c[0]), b = P(side + c[1]), e = P(side + c[2]);
    if (len(sub(b, a)) < 1e-4 || len(sub(e, b)) < 1e-4) err('BIND_POSE', `${side}${c[1]} sits on its parent joint, so the limb has no length`);
  }
  return out;
}
