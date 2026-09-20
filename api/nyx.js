// nyx in the tab: the CLI's own router, with fetch and base64 where
// cli/lib/runtime.js has readFile and writeFile. /cli/ loads it, so a browser
// with no shell behind it can run the tools — no file input, no download:
//
//   const out = await nyx.sdf(pngBase64, { chan: 3, size: 256 });   // out.file
//
// It sits outside cli/ because that directory stays DOM-free and network-free.
// See cli/README.md; the goldens compare a job run through here with the same
// job run through the shell.

import { WASM } from '../cli/lib/manifest.js';
import { memoryIO } from '../cli/lib/runtime.js';
import { main } from '../cli/lib/router.js';

// This module's URL, not the page's: a cross-origin importer still gets the
// wasm from the site this came from.
const assetURL = (path) => new URL('../' + path, import.meta.url).href;

async function fetchBinary(path) {
  const url = assetURL(path);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`nyx: cannot fetch ${url} (${response.status})`);
  return new Uint8Array(await response.arrayBuffer());
}

let loading = null;

// The tools read their wasm synchronously, so it has to be in hand before a
// run starts: six binaries, ~900 KB, fetched once and kept. The list is the
// install manifest's, so the two routes cannot disagree about what is needed.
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

// One `nyx ...` invocation: `command` is the line you would type or the argv
// it splits into, `inputs` the files it names. Written files come back as
// base64, which survives page.evaluate; { binary: true } gives Uint8Arrays.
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
  if (quote) throw new Error('nyx: the command has an unbalanced quote');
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
// are named after it; nyx dxt takes source slots, `{ a: bytes, b: bytes }`.
const INPUT_NAME = { normals: 'depth.png', sdf: 'input.png', font: 'font.ttf', dxt: 'a.png' };

export const normals = (input, options) => runTool('normals', input, options);
export const sdf = (input, options) => runTool('sdf', input, options);
export const dxt = (input, options) => runTool('dxt', input, options);
export const font = (input, options) => runTool('font', input, options);

async function runTool(tool, input, options = {}) {
  const { files, args } = toolInputs(tool, input);
  const { spec } = await import(`../cli/${tool}.js`);   // already in cache by the time the router asks
  return run([tool, ...args, ...toFlags(options, spec)], files, options.binary ? { binary: true } : {});
}

// A plain object is a name -> bytes map, so it is not bytes itself.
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

// { atlasMax: 4096, psnr: true, simd: false } -> --atlas-max 4096 --psnr
// --no-simd. The tool's own table is consulted for one thing only, what an
// array means: the five gains of --eq are one comma-separated value, while a
// repeatable flag like --map wants saying again. An option the table does not
// have is passed through, so the answer comes from the tool, in its words.
function toFlags(options = {}, spec = null) {
  const argv = [];
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null || key === 'binary') continue;
    const name = key.length === 1 ? key : key.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
    const flag = (key.length === 1 ? '-' : '--') + name;
    const option = spec && spec.options[name];
    if (value === true) argv.push(flag);
    else if (value === false) argv.push(key.length === 1 ? flag : `--no-${name}`);
    else if (Array.isArray(value) && option && !option.repeat) argv.push(flag, value.join(','));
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
  if (typeof value !== 'string') throw new Error('nyx: expected base64, a Uint8Array or an ArrayBuffer');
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

// `??=`: a cross-origin import must not take a name its page is already using.
if (typeof globalThis !== 'undefined') {
  globalThis.nyx ??= { normals, dxt, sdf, font, run, preload, toBase64, toBytes };
}
