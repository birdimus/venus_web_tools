// ico in the tab: the CLI's own router, with fetch and base64 where
// cli/lib/runtime.js has readFile and writeFile. /cli/ loads it, so a browser
// with no shell behind it can run the tools — no file input, no download:
//
//   const out = await ico.sdf(pngBase64, { chan: 3, size: 256 });   // out.file
//
// It sits outside cli/ because that directory stays DOM-free and network-free.
// See cli/README.md; the goldens compare a job run through here with the same
// job run through the shell.

import { WASM, wasmFor } from '../cli/lib/manifest.js';
import { memoryIO } from '../cli/lib/runtime.js';
import { main } from '../cli/lib/router.js';
import { utf8Encode } from '../shared/cabi.js';

// This module's URL, not the page's: a cross-origin importer still gets the
// wasm from the site this came from.
const assetURL = (path) => new URL('../' + path, import.meta.url).href;

async function fetchBinary(path) {
  const url = assetURL(path);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`ico: cannot fetch ${url} (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

const loaded = new Map(); // path -> Promise<Uint8Array>

// The tools read their wasm synchronously, so it has to be in hand before a
// run starts. The list is the install manifest's, so the two routes cannot
// disagree about what is needed; a run fetches its own tool's (wasmFor: the
// tool's directory, plus the Mesh Importer's module for bake, anim and rig) and keeps them,
// and preload() with no list fetches all nine, ~2.3 MB, early.
export async function preload(load = fetchBinary, paths = WASM) {
  const files = new Map();
  await Promise.all(paths.map(async (path) => {
    if (!loaded.has(path)) {
      const pending = Promise.resolve().then(() => load(path));
      loaded.set(path, pending);
      pending.catch(() => loaded.delete(path)); // a failed fetch must not poison the page
    }
    files.set(path, await loaded.get(path));
  }));
  return files;
}

// One `ico ...` invocation: `command` is the line you would type or the argv
// it splits into, `inputs` the files it names. Written files come back as
// base64, which survives page.evaluate; { binary: true } gives Uint8Arrays.
export async function run(command, inputs = {}, { binary = false, load } = {}) {
  const argv = typeof command === 'string' ? tokenize(command) : Array.from(command, String);
  if (argv[0] === 'ico') argv.shift();
  const files = await preload(load, wasmFor(argv[0]));
  for (const [path, value] of Object.entries(inputs)) files.set(path, toBytes(value));
  const io = memoryIO({ argv, root: '.', files });
  await main(io);
  const written = {};
  for (const [path, bytes] of [...io.written].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    written[path] = binary ? bytes : toBase64(bytes);
  }
  const names = Object.keys(written);
  const stdout = io.stdout.join('\n');
  return {
    ok: (io.exitCode === null ? 0 : io.exitCode) === 0,
    exitCode: io.exitCode === null ? 0 : io.exitCode,
    // Most runs write one file, and a map lookup for it is noise.
    file: names.length === 1 ? written[names[0]] : null,
    files: written,
    json: parseJSON(stdout),
    stdout,
    stderr: io.stderr.join('\n'),
  };
}

function tokenize(line) {
  const argv = [];
  let word = '', quote = null, started = false;
  for (const ch of String(line)) {
    if (quote) { if (ch === quote) quote = null; else word += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; started = true; }
    else if (/\s/.test(ch)) { if (word || started) { argv.push(word); word = ''; started = false; } }
    else word += ch;
  }
  if (quote) throw new Error('ico: the command has an unbalanced quote');
  if (word || started) argv.push(word);
  return argv;
}

function parseJSON(stdout) {
  const text = stdout.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return null;
  try { return JSON.parse(text); } catch (_) { return null; }
}

// One call per tool, returning what run() returns. `input` is the file the
// tool reads, or `{ 'logo.png': bytes }` when the name matters — some outputs
// are named after it; ico dxt takes source slots, `{ a: bytes, b: bytes }`,
// and ico bake its meshes, `{ high, low, cage }`, each bytes or a one-entry
// `{ 'rock.obj': bytes }` (the low mesh's name is the maps'); ico mesh one
// mesh, bytes or `{ 'dog.fbx': bytes }` (the name picks the format and the
// output's stem); ico anim `{ clip, skeleton }`: the clip FBX (bytes or a
// one-entry `{ 'walk.fbx': bytes }`, the name is the clip's) and the rig as
// `.mesh` bytes, `{ 'hero.mesh': bytes }` or 'self' (the clip's own skin),
// and with `retargetFrom` optionally `rest`, the file the source's rest pose
// is read from, and `boneMap`, the .bonemap of the two rigs; ico rig
// `{ clip, skeleton, ops, boneMap }`: the clip as the ico-clip object itself,
// its JSON bytes or `{ 'walk.clip.json': bytes }` (none starts an empty one),
// the skeleton as for anim (a .mesh only), and ops as the list of verbs.
const INPUT_NAME = { normals: 'depth.png', sdf: 'input.png', font: 'font.ttf', dxt: 'a.png', mesh: 'model.fbx' };

export const normals = (input, options) => runTool('normals', input, options);
export const sdf = (input, options) => runTool('sdf', input, options);
export const dxt = (input, options) => runTool('dxt', input, options);
export const font = (input, options) => runTool('font', input, options);
export const bake = (input, options) => runTool('bake', input, options);
export const mesh = (input, options) => runTool('mesh', input, options);
export const anim = (input, options) => runTool('anim', input, options);
export const rig = (input, options) => runTool('rig', input, options);

async function runTool(tool, input, options = {}) {
  const { files, args } = toolInputs(tool, input);
  const table = await spec(tool);
  // A caller with no --help in front of it should not have to guess twice, so
  // an option the tool does not have is answered with the ones it does.
  const wrong = Object.keys(options).filter((key) => key !== 'binary' && !table.options[key]);
  if (wrong.length) return usageError(tool, `${wrong.map((k) => `"${k}"`).join(', ')} ${wrong.length > 1 ? 'are not options' : 'is not an option'}${nearest(wrong[0], table)}. ${tool} takes: ${Object.keys(table.options).join(', ')}`);
  return run([tool, ...args, ...toFlags(options, table)], files, options.binary ? { binary: true } : {});
}

// The tool's own table, keyed the way a caller writes it. One call is enough to
// discover every option, its default and what it means, without reading a page.
export async function spec(tool) {
  const loaded = SPECS[tool] ?? (SPECS[tool] = import(`../cli/${tool}.js`).then(({ spec }) => ({
    tool,
    usage: spec.usage,
    summary: spec.summary,
    input: (spec.positional || []).map((p) => ({ name: p.name, required: !!p.required, help: p.help })),
    options: Object.fromEntries(Object.entries(spec.options).map(([flag, o]) => [camel(flag), {
      flag: (flag.length === 1 ? '-' : '--') + flag,
      type: o.type,
      default: o.def === undefined ? null : o.def,
      choices: o.choices || null,
      min: o.min === undefined ? null : o.min,
      max: o.max === undefined ? null : o.max,
      repeat: !!o.repeat,
      help: o.help,
    }])),
  })));
  return loaded;
}

const SPECS = {};
const camel = (flag) => flag.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

// An option's own name is the closest thing to it, so say so when one is near.
function nearest(key, table) {
  const lower = key.toLowerCase();
  const near = Object.keys(table.options).find((name) => {
    const other = name.toLowerCase();
    return other.startsWith(lower.slice(0, 3)) || lower.startsWith(other) || other.includes(lower);
  });
  return near ? ` (did you mean ${near}?)` : '';
}

function usageError(tool, message) {
  return { ok: false, exitCode: 1, file: null, files: {}, json: null, stdout: '', stderr: `ico ${tool}: ${message}` };
}

// A plain object is a name -> bytes map, so it is not bytes itself.
const looksLikeBytes = (v) =>
  typeof v === 'string' || v instanceof Uint8Array || v instanceof ArrayBuffer ||
  ArrayBuffer.isView(v) || Array.isArray(v);

function toolInputs(tool, input) {
  const files = {}, args = [];
  if (tool === 'bake') return meshInputs(input);
  if (tool === 'anim') return animInputs(input);
  if (tool === 'rig') return rigInputs(input);
  if (input === undefined || input === null) return { files, args };
  if (looksLikeBytes(input)) {
    files[INPUT_NAME[tool]] = input;
    args.push(...(tool === 'dxt' ? ['-a', INPUT_NAME.dxt] : [INPUT_NAME[tool]]));
    return { files, args };
  }
  for (const [key, value] of Object.entries(input)) {
    if (tool === 'dxt' && /^[a-d]$/.test(key)) { files[`${key}.png`] = value; args.push(`-${key}`, `${key}.png`); }
    else if (key.includes('.')) { files[key] = value; args.push(...(tool === 'dxt' ? ['-a', key] : [key])); }
    else throw new Error(`ico ${tool}: "${key}" is not a file name${tool === 'dxt' ? ' or a source slot (a to d)' : ''}`);
  }
  return { files, args };
}

// ico bake's three meshes: high and low are the positionals, cage its flag.
// A mesh without a name is sniffed, so bytes alone are enough.
function meshInputs(input) {
  const files = {}, args = [];
  const bad = input === undefined || input === null || looksLikeBytes(input) || !input.high || !input.low;
  if (bad) throw new Error('ico bake: pass { high, low } and optionally cage: each bytes, or { "name.obj": bytes }');
  for (const key of Object.keys(input)) {
    if (!['high', 'low', 'cage'].includes(key)) throw new Error(`ico bake: "${key}" is not a mesh (high, low or cage)`);
  }
  for (const slot of ['high', 'low', 'cage']) {
    const value = input[slot];
    if (value === undefined || value === null) continue;
    let name = slot, bytes = value;
    if (!looksLikeBytes(value)) {
      const entries = Object.entries(value);
      if (entries.length !== 1) throw new Error(`ico bake: ${slot} wants bytes or one { "name": bytes }`);
      [name, bytes] = entries[0];
    }
    if (files[name] !== undefined && files[name] !== bytes) throw new Error(`ico bake: two meshes are called "${name}"`);
    files[name] = bytes;
    args.push(...(slot === 'cage' ? ['--cage', name] : [name]));
  }
  return { files, args };
}

// ico anim's clip and rig: the clip is the positional, the rig its
// --skeleton flag (a .mesh), or 'self' for the clip file's own skin.
function animInputs(input) {
  const files = {}, args = [];
  const bad = input === undefined || input === null || looksLikeBytes(input) || !input.clip;
  if (bad) throw new Error('ico anim: pass { clip, skeleton } and optionally rest and boneMap: the clip FBX as bytes or { "walk.fbx": bytes }, the skeleton as .mesh bytes, { "hero.mesh": bytes } or "self"');
  for (const key of Object.keys(input)) {
    if (!['clip', 'skeleton', 'rest', 'boneMap'].includes(key)) throw new Error(`ico anim: "${key}" is not an input (clip, skeleton, rest or boneMap)`);
  }
  const one = (slot, value, fallback) => {
    if (looksLikeBytes(value)) return [fallback, value];
    const entries = Object.entries(value);
    if (entries.length !== 1) throw new Error(`ico anim: ${slot} wants bytes or one { "name": bytes }`);
    return entries[0];
  };
  const [clipName, clipBytes] = one('clip', input.clip, 'clip.fbx');
  files[clipName] = clipBytes;
  args.push(clipName);
  if (input.skeleton !== undefined && input.skeleton !== null && input.skeleton !== 'self') {
    const [name, bytes] = one('skeleton', input.skeleton, 'rig.mesh');
    if (files[name] !== undefined && files[name] !== bytes) throw new Error(`ico anim: the clip and the skeleton are both called "${name}"`);
    files[name] = bytes;
    args.push('--skeleton', name);
  }
  // With retargetFrom: the file the source's rest pose is read from.
  if (input.rest !== undefined && input.rest !== null) {
    const [name, bytes] = one('rest', input.rest, 'rest.fbx');
    if (files[name] !== undefined && files[name] !== bytes) throw new Error(`ico anim: two inputs are called "${name}"`);
    files[name] = bytes;
    args.push('--rest', name);
  }
  // And the .bonemap of the two rigs, as bytes.
  if (input.boneMap !== undefined && input.boneMap !== null) {
    const [name, bytes] = one('boneMap', input.boneMap, 'rigs.bonemap');
    if (files[name] !== undefined && files[name] !== bytes) throw new Error(`ico anim: two inputs are called "${name}"`);
    files[name] = bytes;
    args.push('--bone-map', name);
  }
  return { files, args };
}

// ico rig's clip, skeleton, verbs and bone map. The clip and the verbs may be
// the objects themselves, which go in as their JSON.
function rigInputs(input) {
  const files = {}, args = [];
  const bad = input === undefined || input === null || looksLikeBytes(input) || !input.skeleton || input.skeleton === 'self';
  if (bad) throw new Error('ico rig: pass { skeleton } and optionally clip, ops and boneMap: the skeleton as .mesh bytes or { "hero.mesh": bytes }, the clip as the ico-clip object or its JSON, ops as the list of verbs');
  for (const key of Object.keys(input)) {
    if (!['clip', 'skeleton', 'ops', 'boneMap'].includes(key)) throw new Error(`ico rig: "${key}" is not an input (clip, skeleton, ops or boneMap)`);
  }
  const json = (v) => utf8Encode(JSON.stringify(v));
  const one = (slot, value, fallback) => {
    if (slot === 'clip' && value && value.format !== undefined && !looksLikeBytes(value)) return [fallback, json(value)];
    if (slot === 'ops' && Array.isArray(value) && value.some((v) => v && typeof v === 'object')) return [fallback, json(value)];
    if (looksLikeBytes(value)) return [fallback, value];
    const entries = Object.entries(value);
    if (entries.length !== 1) throw new Error(`ico rig: ${slot} wants bytes or one { "name": bytes }`);
    return entries[0];
  };
  const add = (slot, flag, fallback) => {
    const value = input[slot];
    if (value === undefined || value === null) return;
    const [name, bytes] = one(slot, value, fallback);
    if (files[name] !== undefined && files[name] !== bytes) throw new Error(`ico rig: two inputs are called "${name}"`);
    files[name] = bytes;
    args.push(...(flag ? [flag, name] : [name]));
  };
  add('clip', null, 'clip.clip.json');
  add('skeleton', '--skeleton', 'rig.mesh');
  add('ops', '--ops', 'ops.json');
  add('boneMap', '--bone-map', 'rig.bonemap');
  return { files, args };
}

// { atlasMax: 4096, psnr: true, simd: false } -> --atlas-max 4096 --psnr
// --no-simd. The table says what an array means: the five gains of --eq are
// one comma-separated value, a repeatable flag like --map wants saying again.
function toFlags(options = {}, table = { options: {} }) {
  const argv = [];
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null || key === 'binary') continue;
    const option = table.options[key];
    const flag = option ? option.flag : (key.length === 1 ? `-${key}` : '--' + key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()));
    if (value === true) argv.push(flag);
    // false is the --no- form where there is one, and otherwise the absence of
    // the flag: writing out a default that is already off must not be an error.
    else if (value === false) { if (option && option.neg) argv.push(`--no-${flag.slice(2)}`); }
    else if (Array.isArray(value) && !(option && option.repeat)) argv.push(flag, value.join(','));
    else for (const one of Array.isArray(value) ? value : [value]) argv.push(flag, String(one));
  }
  return argv;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Written out rather than handed to btoa/atob, so the module is plain
// JavaScript and the goldens can run a whole invocation under jsc.
export function toBase64(bytes) {
  const input = toBytes(bytes);
  let out = '';
  for (let i = 0; i < input.length; i += 3) {
    const a = input[i], b = input[i + 1], c = input[i + 2];
    const left = input.length - i;
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (left > 1 ? b >> 4 : 0)];
    out += left > 1 ? B64[((b & 15) << 2) | (left > 2 ? c >> 6 : 0)] : '=';
    out += left > 2 ? B64[c & 63] : '=';
  }
  return out;
}

export function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (Array.isArray(value)) return Uint8Array.from(value);
  if (typeof value !== 'string') throw new Error('ico: expected base64, a Uint8Array or an ArrayBuffer');
  const base64 = value.startsWith('data:') ? value.slice(value.indexOf(',') + 1) : value;
  const text = base64.replace(/[\s=]/g, '');
  const out = new Uint8Array((text.length * 3) >> 2);
  let bits = 0, held = 0, n = 0;
  for (let i = 0; i < text.length; i++) {
    const v = B64.indexOf(text[i]);
    if (v < 0) throw new Error(`ico: "${text[i]}" is not base64`);
    held = (held << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = (held >> bits) & 255; }
  }
  return n === out.length ? out : out.subarray(0, n);
}

// `??=`: a cross-origin import must not take a name its page is already using.
if (typeof globalThis !== 'undefined') {
  globalThis.ico ??= { normals, dxt, sdf, font, bake, mesh, anim, rig, run, spec, preload, toBase64, toBytes };
}
