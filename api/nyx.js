// nyx in the tab: the CLI's own router, driven from a browser instead of a
// shell. The /cli/ page loads this, so an agent with a headless browser and no
// shell can do the work without a file input, a download or an install:
//
//   await page.goto('https://icosahedra.com/cli/');
//   const out = await page.evaluate(`nyx.sdf('${pngBase64}', { chan: 3, size: 256 })`);
//   // out.file is the PNG, base64; out.ok is false when the run failed
//
// One function per tool, an option per flag, and nyx.run for anything the four
// do not reach. The flat calls add no flags of their own and hold no table of
// their own: an option becomes --kebab-case, true becomes the flag, false the
// --no- form, and the tool rejects what it does not know, with the message the
// shell would have given. So the only thing copied here is four names.
//
// It is the browser half of cli/lib/runtime.js — fetch and base64 where that
// file has readFile and writeFile — which is why it lives here rather than in
// cli/: that directory stays DOM-free and network-free so jsc can load all of
// it. Nothing is reimplemented: the tools, the flags, the defaults and the
// wasm are the ones the page and the shell use, and tests/scenarios/cli.js
// runs a job through here and through the CLI and compares the bytes.
//
// Everything below the transport is synchronous file access, so the wasm has
// to be in hand before a run starts: the six binaries (about 900 KB) are
// fetched once, on the first run, and kept for the life of the page.

import { WASM } from '../cli/lib/manifest.js';
import { memoryIO } from '../cli/lib/runtime.js';
import { main } from '../cli/lib/router.js';

// Resolved against this module's URL, not the page's, so a page on another
// origin can import this and still get the wasm from the site it came from.
const assetURL = (path) => new URL('../' + path, import.meta.url).href;

async function fetchBinary(path) {
  const url = assetURL(path);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`nyx: cannot fetch ${url} (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

let loading = null;

// The wasm the tools load by path, keyed the way joinPath('.', file) spells
// it. The list is the install manifest's, so the two routes cannot disagree
// about what the CLI needs.
export async function preload(load = fetchBinary) {
  if (!loading) {
    loading = (async () => {
      const files = new Map();
      await Promise.all(WASM.map(async (path) => { files.set(path, await load(path)); }));
      return files;
    })();
    loading.catch(() => { loading = null; });  // a failed fetch must not poison the page
  }
  return loading;
}

// One `nyx ...` invocation. The command is the line you would type — a string,
// quotes respected, a leading `nyx` allowed — or the argv array it splits into.
// `inputs` are the files the arguments name, as base64, a data: URL, a
// Uint8Array or an ArrayBuffer.
//
// Written files come back as base64, which survives structured clone and
// page.evaluate; { binary: true } gives Uint8Arrays instead, which is what you
// want when you have imported this module directly.
export async function run(command, inputs = {}, { binary = false, load } = {}) {
  const argv = typeof command === 'string' ? tokenize(command) : Array.from(command, String);
  if (argv[0] === 'nyx') argv.shift();
  const files = new Map(await preload(load));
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
    // Most runs write one file, and digging it out of a map is noise.
    file: names.length === 1 ? written[names[0]] : null,
    files: written,
    // --json on the tools that have it; null when stdout is prose.
    json: parseJSON(stdout),
    stdout,
    stderr: io.stderr.join('\n'),
  };
}

// `nyx sdf 'my shape.png' --chan 3` -> the argv a shell would have built.
function tokenize(line) {
  const argv = [];
  let word = '', quote = null, started = false;
  for (const ch of String(line)) {
    if (quote) { if (ch === quote) quote = null; else word += ch; }
    else if (ch === '"' || ch === "'") { quote = ch; started = true; }
    else if (/\s/.test(ch)) { if (word || started) { argv.push(word); word = ''; started = false; } }
    else word += ch;
  }
  if (quote) throw new Error('nyx: the command has an unbalanced quote');
  if (word || started) argv.push(word);
  return argv;
}

function parseJSON(stdout) {
  const text = stdout.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return null;
  try { return JSON.parse(text); } catch (_) { return null; }
}

// ---------------------------------------------------------------------------
// One call per tool. `input` is the file the tool reads — bytes, base64 or a
// data: URL — or an object naming it, `{ 'logo.png': bytes }`, when the name
// matters (some outputs are named after the input). `nyx dxt` takes its four
// source slots the same way: { a: bytes, b: bytes }.
//
//   await nyx.sdf(png, { chan: 3, size: 256, spread: 8 })
//   await nyx.normals(depth, { all: true, convention: 'dx' })
//   await nyx.font(ttf, { mode: 'msdf', em: 48, charset: 'latin' })
//   await nyx.dxt({ a: albedo, b: rough }, { preset: 'ue-orm', psnr: true })
//
// Each returns exactly what run() returns.
const INPUT_NAME = { normals: 'depth.png', sdf: 'input.png', font: 'font.ttf', dxt: 'a.png' };

export const normals = (input, options) => runTool('normals', input, options);
export const sdf = (input, options) => runTool('sdf', input, options);
export const dxt = (input, options) => runTool('dxt', input, options);
export const font = (input, options) => runTool('font', input, options);

function runTool(tool, input, options = {}) {
  const { files, args } = toolInputs(tool, input);
  return run([tool, ...args, ...toFlags(options)], files, options.binary ? { binary: true } : {});
}

// Bytes in any of the shapes toBytes takes. A plain object is a name -> bytes
// map (or, for dxt, a slot -> bytes map), so it is not bytes itself.
const looksLikeBytes = (v) =>
  typeof v === 'string' || v instanceof Uint8Array || v instanceof ArrayBuffer ||
  ArrayBuffer.isView(v) || Array.isArray(v);

function toolInputs(tool, input) {
  const files = {}, args = [];
  if (input === undefined || input === null) return { files, args };
  if (looksLikeBytes(input)) {
    files[INPUT_NAME[tool]] = input;
    args.push(...(tool === 'dxt' ? ['-a', INPUT_NAME.dxt] : [INPUT_NAME[tool]]));
    return { files, args };
  }
  for (const [key, value] of Object.entries(input)) {
    if (tool === 'dxt' && /^[a-d]$/.test(key)) { files[`${key}.png`] = value; args.push(`-${key}`, `${key}.png`); }
    else if (key.includes('.')) { files[key] = value; args.push(...(tool === 'dxt' ? ['-a', key] : [key])); }
    else throw new Error(`nyx ${tool}: "${key}" is not a file name${tool === 'dxt' ? ' or a source slot (a to d)' : ''}`);
  }
  return { files, args };
}

// { chan: 3, atlasMax: 4096, psnr: true, simd: false } ->
// --chan 3 --atlas-max 4096 --psnr --no-simd. Nothing here knows which flags
// exist: the tool's own table does, and says so when one does not.
function toFlags(options = {}) {
  const argv = [];
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null || key === 'binary') continue;
    const flag = key.length === 1 ? `-${key}` : '--' + key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    if (value === true) argv.push(flag);
    else if (value === false) argv.push(key.length === 1 ? flag : `--no-${flag.slice(2)}`);
    else for (const one of Array.isArray(value) ? value : [value]) argv.push(flag, String(one));
  }
  return argv;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Written out rather than handed to btoa/atob: this module is then plain
// JavaScript, and the golden tests can run a whole invocation under jsc.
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
  if (typeof value !== 'string') throw new Error('nyx: expected base64, a Uint8Array or an ArrayBuffer');
  // A data: URL is what a page has in hand often enough to be worth taking.
  const base64 = value.startsWith('data:') ? value.slice(value.indexOf(',') + 1) : value;
  const text = base64.replace(/[\s=]/g, '');
  const out = new Uint8Array((text.length * 3) >> 2);
  let bits = 0, held = 0, n = 0;
  for (let i = 0; i < text.length; i++) {
    const v = B64.indexOf(text[i]);
    if (v < 0) throw new Error(`nyx: "${text[i]}" is not base64`);
    held = (held << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; out[n++] = (held >> bits) & 255; }
  }
  return n === out.length ? out : out.subarray(0, n);
}

// The page's own handle. `??=` because a cross-origin import should not take
// a name the importing page may be using itself.
if (typeof globalThis !== 'undefined') {
  globalThis.nyx ??= { normals, dxt, sdf, font, run, preload, toBase64, toBytes };
}
