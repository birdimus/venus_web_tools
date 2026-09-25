// The Animation Importer's clip model, DOM-free and network-free: the clip
// and download names, the .anim sniff, event validation, the flag parsers
// the page and `nyx anim` share, the anim_clips.yaml entry the report
// prints, and the one params -> `nyx anim` argv mapping the parity golden
// holds the CLI to. It may import mesh/lib (the driver lives there, because
// it is mesh.wasm's); mesh/lib never imports it.
import { defaultAnimParams } from '../../mesh/lib/anim-job.js';
export { formatBytes } from '../../mesh/lib/report.js';

// venus_animation's MAX_EVENTS_PER_CLIP.
export const MAX_EVENTS = 64;
export const ROOT_LANES = ['xz', 'y', 'yaw'];
export const ADDITIVE = ['off', 'first', 'bind'];
export const LOOP_FRAMES = ['auto', 'append', 'never'];

// A file name's worth of a string: spaces to dashes, anything odd to dashes.
export function slug(s) {
  return String(s == null ? '' : s).trim().replace(/\s+/g, '-').replace(/[^\w.-]+/g, '-');
}

// The clip's default name: the file's stem, and the take's name when the
// file has more than one take (as the mesh page names a geometry).
export function defaultName(fileName, stack, stackCount = 1) {
  const stem = slug(String(fileName || 'clip').replace(/\.[^.]+$/, '')) || 'clip';
  const take = stackCount > 1 && stack && stack.name ? slug(stack.name) : '';
  return take ? `${stem}-${take}` : stem;
}

export function outputName(name) {
  return `${slug(name) || 'clip'}.anim`;
}

// A venus .anim: the extension, the V1 magic ("ANIM"), or a V2 YAML header
// that opens a `clip:` block (a .mesh V2 opens `mesh:`; both start "---").
export function isAnimFile(name, bytes) {
  if (/\.anim$/i.test(name || '')) return true;
  if (!bytes || bytes.length < 8) return false;
  if (bytes[0] === 65 && bytes[1] === 78 && bytes[2] === 73 && bytes[3] === 77) return true;
  if (!(bytes[0] === 45 && bytes[1] === 45 && bytes[2] === 45 && bytes[3] === 10)) return false;
  let head = '';
  for (let i = 0; i < Math.min(bytes.length, 4096); i++) head += String.fromCharCode(bytes[i]);
  return /\nclip:\s*\n/.test(head);
}

const isInt32 = (v) => Number.isInteger(v) && v >= -2147483648 && v <= 2147483647;

// Events as the file takes them: a sorted copy of { time, name, id? } with
// the shape checked; `length` (seconds) bounds the times when given. Ids
// are optional here: venus derives a missing one from the name.
export function validateEvents(events, length) {
  if (!Array.isArray(events)) throw new Error('events must be a list');
  if (events.length > MAX_EVENTS) throw new Error(`at most ${MAX_EVENTS} events per clip, got ${events.length}`);
  const out = events.map((e, i) => {
    if (!e || typeof e !== 'object') throw new Error(`event ${i + 1} is not an object`);
    const time = Number(e.time);
    if (!Number.isFinite(time) || time < 0) throw new Error(`event ${i + 1} needs a time in seconds, got ${e.time}`);
    if (Number.isFinite(length) && time > length + 1e-9) throw new Error(`event '${e.name}' at ${time} s is outside the clip's ${Number(length).toFixed(3)} s`);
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
  return out.map((e, i) => [e, i]).sort((a, b) => a[0].time - b[0].time || a[1] - b[1]).map(([e]) => e);
}

// "T:NAME" or "T:NAME:ID" (the CLI's --event).
export function parseEvent(text) {
  const s = String(text == null ? '' : text).trim();
  const colon = s.indexOf(':');
  if (colon < 0) throw new Error(`--event wants T:NAME[:ID], got "${text}"`);
  const time = Number(s.slice(0, colon));
  if (!Number.isFinite(time) || time < 0) throw new Error(`--event: the time must be seconds >= 0, got "${s.slice(0, colon)}"`);
  let rest = s.slice(colon + 1);
  const r = { time, name: rest };
  const last = rest.lastIndexOf(':');
  if (last > 0 && /^-?\d+$/.test(rest.slice(last + 1))) { r.id = Number(rest.slice(last + 1)); r.name = rest.slice(0, last); }
  r.name = r.name.trim();
  if (!r.name) throw new Error(`--event: an event needs a name, got "${text}"`);
  if (r.id !== undefined && !isInt32(r.id)) throw new Error(`--event: the id must fit 32 bits, got ${r.id}`);
  return r;
}

// "A:B" in seconds of the take; empty is the whole take (null).
export function parseRange(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  const m = s.split(/[:\s]+/);
  if (m.length !== 2) throw new Error(`--range wants A:B in seconds, got "${text}"`);
  const a = Number(m[0]), b = Number(m[1]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0) throw new Error(`--range wants two numbers of seconds, got "${text}"`);
  if (!(b > a)) throw new Error(`--range: the end must come after the start, got ${a}:${b}`);
  return [a, b];
}

// "xz,y,yaw" in any order and separator; empty, "none" and "off" are null.
export function parseRootMotion(text) {
  const s = String(text == null ? '' : text).trim().toLowerCase();
  if (!s || s === 'none' || s === 'off') return null;
  const out = { xz: false, y: false, yaw: false };
  for (const tok of s.split(/[,\s]+/).filter(Boolean)) {
    if (!ROOT_LANES.includes(tok)) throw new Error(`--root-motion wants any of ${ROOT_LANES.join(', ')}, got "${tok}"`);
    out[tok] = true;
  }
  return out;
}

// 'auto' | 'file' | a positive whole number of frames per second.
export function parseFps(v) {
  if (v === 'auto' || v === 'file') return v;
  const n = typeof v === 'string' ? Number(v.trim()) : v;
  if (!(Number.isInteger(n) && n > 0)) throw new Error(`fps must be auto, file or a whole number of frames per second, got ${v}`);
  return n;
}

// The def-table entry venus's zone loader reads (data/core/defs/anim_clips.yaml):
// a name, a content-relative file, and loop_mode only when the clip cycles
// (Default is the manager's).
export function clipsYaml(name, loop, file = `animations/${outputName(name)}`) {
  const lines = [`  - name: ${slug(name) || 'clip'}`, `    file: ${file}`];
  if (loop) lines.push('    loop_mode: Loop');
  return lines.join('\n');
}

const sameRange = (a, b) => (a == null && b == null) || (a && b && a[0] === b[0] && a[1] === b[1]);

// The `nyx anim` argv that reproduces `params` (the page's control values)
// for `clipPath`, against `skeleton` (a .mesh path or 'self'): every flag
// whose value differs from the defaults, spelled as cli/anim.js reads it.
export function paramsToArgv(params, { clipPath = 'clip.fbx', skeleton = 'self', stackName = null } = {}) {
  const d = defaultAnimParams();
  const p = { ...d, ...params };
  const argv = [clipPath, '--skeleton', skeleton];
  if (stackName != null) argv.push('--stack', String(stackName));
  else if (p.stack !== d.stack) argv.push('--stack', String(p.stack));
  if (p.fps !== d.fps) argv.push('--fps', String(p.fps));
  if (p.loop) argv.push('--loop');
  if (p.loopFrame !== d.loopFrame) argv.push('--loop-frame', p.loopFrame);
  if (!sameRange(p.range, d.range)) argv.push('--range', `${p.range[0]}:${p.range[1]}`);
  if (p.loopBlend !== d.loopBlend) argv.push('--loop-blend', String(p.loopBlend));
  if (p.mirror) argv.push('--mirror');
  if (p.additive !== d.additive) argv.push('--additive', p.additive);
  if (p.rootMotion) argv.push('--root-motion', ROOT_LANES.filter(k => p.rootMotion[k]).join(',') || 'none');
  if (p.rootBone) argv.push('--root-bone', p.rootBone);
  if (p.name) argv.push('--name', p.name);
  for (const e of p.events || []) argv.push('--event', `${e.time}:${e.name}${e.id !== undefined ? `:${e.id}` : ''}`);
  if (p.scale !== d.scale) argv.push('--scale', String(p.scale));
  if (p.axes !== d.axes) argv.push('--axes', p.axes);
  return argv;
}
