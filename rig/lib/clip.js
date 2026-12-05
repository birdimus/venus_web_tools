// The clip document (`.clip.json`): keyframes on the rig's controls, contacts,
// pins and the exporter's settings. This module reads one (with
// diagnostics), writes one byte-stably, and evaluates its tracks.
// DOM-free.
//
//   const { clip, diagnostics } = readClip(textOrObject);
//   const text = writeClip(clip);          // sorted tracks, 4 decimals
//   const ev = evaluator(clip);            // ev.value('armL.target', 12)
//
// A key is [frame, value] or [frame, value, interp] or [frame, value,
// interp, tangents]. `interp` governs the segment from this key to the
// next: 'auto' (the default: clamped, so a curve never overshoots its keys),
// 'linear', 'step' or 'bezier' (tangents [in, out] in units per frame, a
// number or a 3-array). `ikfk` and every enum channel step. A rot3 track
// interpolates its Euler components unless it is written
// { "rotInterp": "slerp", "keys": [...] }.
import { CONTROLS, channelOf, suggest, LIMBS } from './controls.js';
import { qEulerDeg, qslerp } from './math.js';

export const FORMAT = 'ico-clip';
export const VERSION = '1.0';
export const INTERPS = ['auto', 'linear', 'step', 'bezier'];
export const MAX_FRAMES = 100000;
const EXPORT_KEYS = ['name', 'loop', 'loopFrame', 'loopBlend', 'mirror', 'additive', 'rootMotion', 'rootBone', 'events'];

export function diag(code, severity, message, { control = null, frame = null, frames = null } = {}) {
  const d = { code, severity, control, frame, message };
  if (frames) d.frames = frames;
  return d;
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isVec = (v) => Array.isArray(v) && v.length === 3 && v.every(isNum);
const isInt = (v) => Number.isInteger(v);

// A blank clip: no keys, the bind pose.
export function emptyClip({ name = 'clip', fps = 30, frames = 30, skeleton = null } = {}) {
  return { format: FORMAT, version: VERSION, name, fps, range: [0, frames - 1], skeleton, tracks: {}, contacts: [], constraints: [], layers: [], export: {}, meta: {} };
}

export function checkRate(fps) {
  if (!isNum(fps) || fps <= 0) return `fps ${JSON.stringify(fps)} is not a frame rate; use a whole rate such as 24, 25, 30, 60 or 120`;
  if (!Number.isInteger(fps)) return `fps ${fps} is not a whole number, and venus would export it at ${Math.round(fps)}; use a whole rate such as 24, 25, 30, 60 or 120`;
  if (fps > 1000) return `fps ${fps} is above 1000, which venus does not export`;
  return null;
}

function checkValue(track, spec, v, where) {
  if (spec.kind === 'vec3' || spec.kind === 'rot3') {
    if (!isVec(v)) return `${where} has ${JSON.stringify(v)} where three numbers are expected`;
    return null;
  }
  if (spec.kind === 'enum') {
    if (!spec.values.includes(v)) return `${where} has ${JSON.stringify(v)}; ${track} is one of ${spec.values.join(', ')}`;
    return null;
  }
  if (!isNum(v)) return `${where} has ${JSON.stringify(v)} where a number is expected`;
  if (spec.min !== undefined && v < spec.min) return `${where} is ${v}, below ${track}'s minimum ${spec.min}`;
  if (spec.max !== undefined && v > spec.max) return `${where} is ${v}, above ${track}'s maximum ${spec.max}`;
  return null;
}

function checkRange(r, where, out) {
  if (!Array.isArray(r) || r.length !== 2 || !isInt(r[0]) || !isInt(r[1]) || r[0] > r[1]) {
    out.push(diag('SCHEMA', 'error', `${where} is ${JSON.stringify(r)}; a range is [first, last] whole frames, first <= last`));
    return false;
  }
  return true;
}

// Read a clip from JSON text or an object. Never throws for a bad clip:
// everything wrong is a diagnostic, and `clip` is null only when nothing
// usable was there.
export function readClip(input) {
  const out = [];
  let o = input;
  if (typeof input === 'string' || input instanceof Uint8Array) {
    const text = typeof input === 'string' ? input : new TextDecoderLite().decode(input);
    try { o = JSON.parse(text); } catch (e) { return { clip: null, diagnostics: [diag('SCHEMA', 'error', `the clip is not JSON: ${e.message}`)] }; }
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { clip: null, diagnostics: [diag('SCHEMA', 'error', 'the clip is not a JSON object')] };
  if (o.format !== FORMAT) out.push(diag('SCHEMA', 'error', `format is ${JSON.stringify(o.format)}; a clip says "format": "${FORMAT}"`));
  const ver = /^(\d+)\.(\d+)$/.exec(String(o.version ?? ''));
  if (!ver) out.push(diag('SCHEMA', 'error', `version is ${JSON.stringify(o.version)}; this tool writes "${VERSION}"`));
  else if (+ver[1] > 1) out.push(diag('VERSION', 'error', `clip version ${o.version} is newer than this tool (${VERSION}); update the tool`));
  const rate = checkRate(o.fps);
  if (rate) out.push(diag('RATE', 'error', rate));
  const clip = emptyClip({ name: typeof o.name === 'string' && o.name ? o.name : 'clip', fps: isNum(o.fps) ? o.fps : 30, skeleton: typeof o.skeleton === 'string' ? o.skeleton : null });
  if (o.name !== undefined && (typeof o.name !== 'string' || !o.name || /[^\x20-\x7e]/.test(o.name))) out.push(diag('SCHEMA', 'error', `name ${JSON.stringify(o.name)} must be printable ASCII`));
  if (o.range === undefined) out.push(diag('SCHEMA', 'error', 'the clip has no range; give "range": [first, last] in frames'));
  else if (checkRange(o.range, 'range', out)) {
    clip.range = o.range.slice();
    if (o.range[1] - o.range[0] + 1 > MAX_FRAMES) out.push(diag('SCHEMA', 'error', `the range holds ${o.range[1] - o.range[0] + 1} frames; the most is ${MAX_FRAMES}`));
  }
  // Tracks.
  const tracks = o.tracks ?? {};
  if (typeof tracks !== 'object' || Array.isArray(tracks)) out.push(diag('SCHEMA', 'error', 'tracks must be an object of "control.channel": [keys]'));
  else for (const name of Object.keys(tracks).sort()) {
    const spec = channelOf(name);
    if (!spec) {
      const s = suggest(name);
      out.push(diag('UNKNOWN_CONTROL', 'error', `${name} is not a control${s ? `; did you mean ${s}?` : ''}`, { control: name.split('.')[0] }));
      continue;
    }
    let t = tracks[name], rotInterp = null;
    if (t && !Array.isArray(t) && typeof t === 'object') {
      rotInterp = t.rotInterp ?? null;
      if (rotInterp !== null && (rotInterp !== 'slerp' && rotInterp !== 'euler')) out.push(diag('SCHEMA', 'error', `tracks.${name}.rotInterp is ${JSON.stringify(rotInterp)}; it is "euler" or "slerp"`));
      if (rotInterp !== null && spec.kind !== 'rot3') out.push(diag('SCHEMA', 'error', `tracks.${name} is not a rotation, so it takes no rotInterp`));
      t = t.keys;
    }
    if (!Array.isArray(t) || !t.length) { out.push(diag('SCHEMA', 'error', `tracks.${name} must be a non-empty list of keys`)); continue; }
    const keys = [];
    let ok = true;
    t.forEach((k, i) => {
      const where = `tracks.${name} key ${i}`;
      if (!Array.isArray(k) || k.length < 2 || k.length > 4) { out.push(diag('SCHEMA', 'error', `${where} must be [frame, value] or [frame, value, interp, tangents]`)); ok = false; return; }
      if (!isInt(k[0])) { out.push(diag('SCHEMA', 'error', `${where} has frame ${JSON.stringify(k[0])}; frames are whole numbers`)); ok = false; return; }
      const bad = checkValue(name, spec, k[1], where);
      if (bad) { out.push(diag('SCHEMA', 'error', bad)); ok = false; return; }
      const interp = k[2] ?? null;
      if (interp !== null && !INTERPS.includes(interp)) { out.push(diag('SCHEMA', 'error', `${where} has interp ${JSON.stringify(interp)}; it is one of ${INTERPS.join(', ')}`)); ok = false; return; }
      if (interp !== null && interp !== 'step' && (spec.kind === 'enum')) { out.push(diag('SCHEMA', 'error', `${where}: ${name} only steps`)); ok = false; return; }
      let tangents = k[3] ?? null;
      if (tangents !== null) {
        const tv = (x) => (spec.kind === 'number' ? isNum(x) : isVec(x));
        if (interp !== 'bezier' || !Array.isArray(tangents) || tangents.length !== 2 || !tangents.every(tv)) { out.push(diag('SCHEMA', 'error', `${where} has tangents ${JSON.stringify(tangents)}; tangents go on a bezier key as [in, out] slopes per frame`)); ok = false; return; }
      }
      keys.push(tangents ? [k[0], k[1], interp, tangents] : interp ? [k[0], k[1], interp] : [k[0], k[1]]);
    });
    if (!ok) continue;
    keys.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < keys.length; i++) if (keys[i][0] === keys[i - 1][0]) { out.push(diag('SCHEMA', 'error', `tracks.${name} has two keys on frame ${keys[i][0]}`)); ok = false; }
    if (ok) clip.tracks[name] = rotInterp === 'slerp' ? { rotInterp, keys } : keys;
  }
  // Contacts and constraints: v1 has pins.
  const constraint = (c, where, isContact) => {
    if (!c || typeof c !== 'object') { out.push(diag('SCHEMA', 'error', `${where} must be an object`)); return null; }
    const type = isContact ? 'pin' : c.type;
    if (!isContact && type !== 'pin') {
      out.push(diag('SCHEMA', 'error', ['parent', 'point', 'orient', 'aim'].includes(type) ? `${where} is a ${type} constraint; this version solves pins only` : `${where} has type ${JSON.stringify(type)}; v1 constraints are "pin"`));
      return null;
    }
    let control = c.control;
    if (control === 'footL' || control === 'footR') control = control === 'footL' ? 'legL' : 'legR';
    if (control === 'handL' || control === 'handR') control = control === 'handL' ? 'armL' : 'armR';
    if (!LIMBS.includes(control)) { out.push(diag('UNKNOWN_CONTROL', 'error', `${where} pins ${JSON.stringify(c.control)}; a pin holds a limb's target: ${LIMBS.join(', ')}`, { control: String(c.control) })); return null; }
    if (!checkRange(c.range, `${where}.range`, out)) return null;
    const r = { type: 'pin', control, range: c.range.slice() };
    if (c.position !== undefined) { if (!isVec(c.position)) { out.push(diag('SCHEMA', 'error', `${where}.position must be three numbers`)); return null; } r.position = c.position.slice(); }
    if (c.weight !== undefined) { if (!isNum(c.weight) || c.weight < 0 || c.weight > 1) { out.push(diag('SCHEMA', 'error', `${where}.weight must be a number from 0 to 1`)); return null; } r.weight = c.weight; }
    return r;
  };
  for (const [field, isContact] of [['contacts', true], ['constraints', false]]) {
    const list = o[field] ?? [];
    if (!Array.isArray(list)) { out.push(diag('SCHEMA', 'error', `${field} must be a list`)); continue; }
    list.forEach((c, i) => { const r = constraint(c, `${field}[${i}]`, isContact); if (r) clip[field].push(r); });
  }
  if (o.layers !== undefined && (!Array.isArray(o.layers) || o.layers.length)) out.push(diag('SCHEMA', 'error', 'layers are a later phase; leave "layers" empty'));
  if (o.props !== undefined) out.push(diag('SCHEMA', 'error', 'props are a later phase; remove "props"'));
  // The exporter's settings, passed through.
  const ex = o.export ?? {};
  if (typeof ex !== 'object' || Array.isArray(ex)) out.push(diag('SCHEMA', 'error', 'export must be an object'));
  else {
    for (const k of Object.keys(ex)) if (!EXPORT_KEYS.includes(k)) out.push(diag('SCHEMA', 'error', `export.${k} is not an exporter setting; they are ${EXPORT_KEYS.join(', ')}`));
    const exportErr = checkExport(ex);
    if (exportErr) out.push(diag('SCHEMA', 'error', exportErr));
    else for (const k of EXPORT_KEYS) if (ex[k] !== undefined) clip.export[k] = structuredCopy(ex[k]);
  }
  if (o.meta !== undefined) {
    if (!o.meta || typeof o.meta !== 'object' || Array.isArray(o.meta)) out.push(diag('SCHEMA', 'error', 'meta must be an object'));
    else clip.meta = structuredCopy(o.meta);
  }
  for (const c of [...clip.contacts, ...clip.constraints]) {
    if (c.range[0] < clip.range[0] || c.range[1] > clip.range[1]) out.push(diag('SCHEMA', 'warning', `the ${c.control} pin at frames ${c.range[0]} to ${c.range[1]} reaches outside the clip's range ${clip.range[0]} to ${clip.range[1]}`, { control: c.control }));
  }
  return { clip, diagnostics: out };
}

function checkExport(ex) {
  if (ex.name !== undefined && (typeof ex.name !== 'string' || !ex.name)) return 'export.name must be a string';
  for (const k of ['loop', 'mirror']) if (ex[k] !== undefined && typeof ex[k] !== 'boolean') return `export.${k} must be true or false`;
  if (ex.loopFrame !== undefined && !['auto', 'append', 'never'].includes(ex.loopFrame)) return 'export.loopFrame is auto, append or never';
  if (ex.loopBlend !== undefined && (!isNum(ex.loopBlend) || ex.loopBlend < 0)) return 'export.loopBlend is seconds, 0 or more';
  if (ex.additive !== undefined && !['off', 'first', 'bind'].includes(ex.additive)) return 'export.additive is off, first or bind';
  if (ex.rootMotion !== undefined && ex.rootMotion !== null) {
    const r = ex.rootMotion;
    if (typeof r !== 'object' || Array.isArray(r) || Object.keys(r).some(k => !['xz', 'y', 'yaw'].includes(k)) || Object.values(r).some(v => typeof v !== 'boolean')) return 'export.rootMotion is null or { "xz": bool, "y": bool, "yaw": bool }';
  }
  if (ex.rootBone !== undefined && ex.rootBone !== null && typeof ex.rootBone !== 'string') return 'export.rootBone is a bone name';
  if (ex.events !== undefined) {
    if (!Array.isArray(ex.events)) return 'export.events is a list of { "time", "name", "value" }';
    for (const e of ex.events) if (!e || !isNum(e.time) || e.time < 0 || typeof e.name !== 'string' || !e.name || (e.value !== undefined && !isNum(e.value))) return `export.events has ${JSON.stringify(e)}; an event is { "time": seconds, "name": text, "value": number }`;
  }
  return null;
}

const structuredCopy = (v) => JSON.parse(JSON.stringify(v));

// UTF-8 for a clip read as bytes (jsc has no TextDecoder).
class TextDecoderLite { decode(u) { let s = ''; for (let i = 0; i < u.length;) { const b = u[i]; let cp, n; if (b < 0x80) { cp = b; n = 1; } else if (b < 0xe0) { cp = b & 31; n = 2; } else if (b < 0xf0) { cp = b & 15; n = 3; } else { cp = b & 7; n = 4; } for (let k = 1; k < n; k++) cp = (cp << 6) | (u[i + k] & 63); s += String.fromCodePoint(cp); i += n; } return s; } }

// ---- writing ----

// At most 4 decimals, and never -0, so a file is byte-stable.
export function num(v) { const r = Math.round(v * 1e4) / 1e4; return Object.is(r, -0) ? 0 : r; }
const fmt = (v) => (typeof v === 'number' ? String(num(v)) : Array.isArray(v) ? `[${v.map(fmt).join(', ')}]` : v && typeof v === 'object' ? `{ ${Object.keys(v).map(k => `${JSON.stringify(k)}: ${fmt(v[k])}`).join(', ')} }` : JSON.stringify(v));

function block(v, indent) {
  // Objects one key per line; arrays of scalars or short arrays inline.
  const pad = ' '.repeat(indent), inner = ' '.repeat(indent + 2);
  if (Array.isArray(v)) {
    if (!v.length) return '[]';
    if (v.every(x => x === null || typeof x !== 'object' || (Array.isArray(x) && x.every(y => typeof y !== 'object' || y === null)))) return fmt(v);
    return `[\n${v.map(x => inner + block(x, indent + 2)).join(',\n')}\n${pad}]`;
  }
  if (v && typeof v === 'object') {
    const keys = Object.keys(v).filter(k => v[k] !== undefined);
    if (!keys.length) return '{}';
    return `{\n${keys.map(k => `${inner}${JSON.stringify(k)}: ${block(v[k], indent + 2)}`).join(',\n')}\n${pad}}`;
  }
  return fmt(v);
}

export function writeClip(clip) {
  const L = ['{'];
  const field = (k, s, last = false) => L.push(`  ${JSON.stringify(k)}: ${s}${last ? '' : ','}`);
  field('format', JSON.stringify(FORMAT));
  field('version', JSON.stringify(VERSION));
  field('name', JSON.stringify(clip.name));
  field('fps', fmt(clip.fps));
  field('range', fmt(clip.range));
  field('skeleton', JSON.stringify(clip.skeleton ?? null));
  const names = Object.keys(clip.tracks).sort();
  if (!names.length) field('tracks', '{}');
  else {
    L.push('  "tracks": {');
    names.forEach((n, i) => {
      const t = clip.tracks[n], keys = Array.isArray(t) ? t : t.keys;
      const body = `[\n${keys.map(k => `      ${fmt(k)}`).join(',\n')}\n    ]`;
      L.push(`    ${JSON.stringify(n)}: ${Array.isArray(t) ? body : `{ "rotInterp": ${JSON.stringify(t.rotInterp)}, "keys": ${body} }`}${i < names.length - 1 ? ',' : ''}`);
    });
    L.push('  },');
  }
  field('contacts', block(clip.contacts, 2));
  field('constraints', block(clip.constraints, 2));
  field('layers', '[]');
  field('export', block(clip.export, 2));
  field('meta', block(clip.meta, 2), true);
  L.push('}');
  return L.join('\n') + '\n';
}

// ---- evaluation ----

export const keysOf = (t) => (Array.isArray(t) ? t : t.keys);

// Clamped (monotone) slopes, Fritsch-Carlson: a key between a rise and a
// fall is flat, the ends are flat, so an auto curve never overshoots.
function autoSlopes(xs, ys) {
  const n = xs.length, m = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const d0 = (ys[i] - ys[i - 1]) / (xs[i] - xs[i - 1]), d1 = (ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]);
    if (d0 * d1 <= 0) continue;
    const s = (d0 + d1) / 2, lim = 3 * Math.min(Math.abs(d0), Math.abs(d1));
    m[i] = Math.sign(s) * Math.min(Math.abs(s), lim);
  }
  return m;
}

function compileTrack(name, t) {
  const spec = channelOf(name);
  const keys = keysOf(t), slerp = !Array.isArray(t) && t.rotInterp === 'slerp';
  const stepAll = spec.kind === 'enum' || spec.step;
  const xs = keys.map(k => k[0]);
  const dims = spec.kind === 'number' ? 1 : spec.kind === 'enum' ? 0 : 3;
  const comp = (k, c) => (dims === 1 ? k[1] : k[1][c]);
  const slopes = [];
  for (let c = 0; c < dims; c++) slopes.push(autoSlopes(xs, keys.map(k => comp(k, c))));
  const interpOf = (k) => (stepAll && !k[2] ? 'step' : k[2] || 'auto');
  const quats = spec.kind === 'rot3' ? keys.map(k => qEulerDeg(k[1])) : null;
  return (frame) => {
    if (frame <= xs[0] || keys.length === 1) return { value: keys[0][1], q: quats && quats[0] };
    const n = keys.length;
    if (frame >= xs[n - 1]) return { value: keys[n - 1][1], q: quats && quats[n - 1] };
    let i = 0;
    while (xs[i + 1] <= frame) i++;
    const k0 = keys[i], k1 = keys[i + 1], interp = interpOf(k0);
    if (frame === xs[i] || interp === 'step') return { value: k0[1], q: quats && quats[i] };
    const h = xs[i + 1] - xs[i], t = (frame - xs[i]) / h;
    if (slerp) {
      const s = interp === 'linear' ? t : t * t * (3 - 2 * t);
      return { value: null, q: qslerp(quats[i], quats[i + 1], s) };
    }
    const h00 = 2 * t * t * t - 3 * t * t + 1, h10 = t * t * t - 2 * t * t + t, h01 = -2 * t * t * t + 3 * t * t, h11 = t * t * t - t * t;
    const one = (c) => {
      const y0 = comp(k0, c), y1 = comp(k1, c);
      if (interp === 'linear') return y0 + (y1 - y0) * t;
      let m0 = slopes[c][i], m1 = slopes[c][i + 1];
      if (interp === 'bezier') {
        if (k0[3]) m0 = dims === 1 ? k0[3][1] : k0[3][1][c];
        if (k1[3]) m1 = dims === 1 ? k1[3][0] : k1[3][0][c];
      }
      return h00 * y0 + h10 * h * m0 + h01 * y1 + h11 * h * m1;
    };
    if (dims === 1) return { value: one(0) };
    const v = [one(0), one(1), one(2)];
    return { value: v, q: quats ? qEulerDeg(v) : null };
  };
}

// ev.value(track, frame): the keyed value, or the rest value (null for a
// measured rest, 'auto' for an unkeyed pole). ev.rot(track, frame): a rot3
// channel as a quaternion. ev.has(track): whether it is keyed.
export function evaluator(clip) {
  const compiled = new Map();
  for (const [name, t] of Object.entries(clip.tracks)) if (channelOf(name)) compiled.set(name, compileTrack(name, t));
  const rest = (name) => channelOf(name).rest;
  return {
    has: (name) => compiled.has(name),
    value(name, frame) { const f = compiled.get(name); return f ? f(frame).value ?? null : rest(name); },
    rot(name, frame) {
      const f = compiled.get(name);
      if (!f) return [0, 0, 0, 1];
      const r = f(frame);
      return r.q;
    },
  };
}

// Every track name a control has keys on.
export const tracksOf = (clip, control) => Object.keys(clip.tracks).filter(n => n.startsWith(control + '.'));
export { CONTROLS };
