// nyx dxt — the BCn Texture Exporter (/dxt/) without a browser.
//
// Same modules as the page: dxt/lib/pack.js packs the channels, mips.js builds
// the chain, bcn-codec.js drives bcn.wasm and dds.js writes the container. The
// page's defaults are BC7 High with mips, linear, the four channels straight
// off slot A.
//
// The one place a run cannot match the page is --width/--height: resizing a
// source is the browser's canvas filter there and cli/lib/image.js here.

import { FORMATS } from '../dxt/lib/formats.js';
import { CHANNELS, SOURCE_LETTERS, PRESETS, defaultMappings, presetMappings, guessSpace, packChannels } from '../dxt/lib/pack.js';
import { buildMipLevels } from '../dxt/lib/mips.js';
import { buildDDS } from '../dxt/lib/dds.js';
import { computePSNR, formatPSNR } from '../dxt/lib/views.js';
import { createBCn, encodeLevels, QUALITY_FAST, QUALITY_HIGH } from '../dxt/lib/bcn-codec.js';
import { sanitizeName } from '../dxt/lib/util.js';
import { wasmSimdSupported } from '../shared/wasm.js';
import { parseArgs, UsageError } from './lib/args.js';
import { readImage, writePNG8, asBytes } from './lib/pngio.js';
import { resampleRGBA, formatBytes } from './lib/image.js';
import { joinPath } from './lib/runtime.js';

const FORMAT_NAMES = { bc1: 1, bc3: 3, bc4: 4, bc5: 5, bc7: 7, 1: 1, 3: 3, 4: 4, 5: 5, 7: 7 };
const CHANNEL_SOURCES = ['R', 'G', 'B', 'A', 'LUMA', 'ONE', 'ZERO'];

export const spec = {
  usage: 'nyx dxt -a <source.png> [-b/-c/-d ...] [options]',
  summary: 'Pack up to four sources into RGBA, compress to BC1/3/4/5/7 and write a DDS.',
  options: {
    a: { type: 'string', def: null, value: 'png', help: 'source slot A' },
    b: { type: 'string', def: null, value: 'png', help: 'source slot B' },
    c: { type: 'string', def: null, value: 'png', help: 'source slot C' },
    d: { type: 'string', def: null, value: 'png', help: 'source slot D' },
    preset: { type: 'choice', def: 'custom', choices: Object.keys(PRESETS), help: 'channel layout, format and colour space in one' },
    map: {
      type: 'string', def: null, repeat: true, value: 'spec',
      help: 'one output channel, e.g. R=A.LUMA or G=B.R,invert,black=12,white=240,gamma=1.7 or A=ONE. Repeatable; overrides the preset',
    },
    format: { type: 'choice', def: 'bc7', choices: ['bc1', 'bc3', 'bc4', 'bc5', 'bc7'], help: 'block format' },
    quality: { type: 'choice', def: 'high', choices: ['fast', 'high'], help: 'encoder tier' },
    srgb: { type: 'flag', def: false, neg: true, help: 'tag the DXGI format sRGB and filter mips in linear light (BC1, BC3 and BC7 only)' },
    mips: { type: 'flag', def: true, neg: true, help: 'write the whole mip chain' },
    width: { type: 'int', def: null, min: 1, max: 16384, help: 'output width; the first slot in use sets it by default' },
    height: { type: 'int', def: null, min: 1, max: 16384, help: 'output height' },
    dds: { type: 'string', def: null, help: 'output DDS (default <source>-<format>.dds in --out-dir)' },
    png: { type: 'string', def: null, help: 'also write the packed RGBA as a PNG' },
    'out-dir': { type: 'string', def: '.', value: 'dir', help: 'where the default names land' },
    psnr: { type: 'flag', def: false, help: 'decode the base level back and report PSNR over the channels the format stores' },
    'list-presets': { type: 'flag', def: false, help: 'print the preset table and exit' },
    simd: { type: 'flag', def: true, neg: true, help: 'use bcn-simd.wasm where the engine runs it' },
    json: { type: 'flag', def: false, help: 'print the summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no progress on stderr' },
  },
  notes: [
    'An empty slot reads as 0, as on the page. CONST is the constant source: A=ONE writes 255, A=ZERO writes 0.',
    'BC1 always takes the opaque path, which never spends the 3-colour transparent index, so engines that sample BC1 alpha read the file correctly.',
    'Sources of different sizes are resampled to the output size by cli/lib/image.js, which is not the browser\'s canvas filter: only a run that resizes nothing matches the page byte for byte.',
  ],
  examples: [
    'nyx dxt -a albedo.png --preset passthrough',
    'nyx dxt -a ao.png -b rough.png -c metal.png --preset ue-orm --psnr',
    'nyx dxt -a normal.png --format bc5 --map R=A.R --map G=A.G --map B=ZERO --map A=ONE',
    'nyx dxt -a height.png --format bc4 --map R=A.LUMA --no-mips --dds height-bc4.dds',
  ],
};

// "G=B.R,invert,black=12,white=240,gamma=1.7" -> [channelIndex, mapping]
function parseMapping(text) {
  const parts = String(text).split(',');
  const head = parts.shift();
  const eq = head.indexOf('=');
  if (eq < 0) throw new UsageError(`--map wants <channel>=<slot>.<channel>, got "${text}"`);
  const out = head.slice(0, eq).trim().toUpperCase();
  const index = CHANNELS.indexOf(out);
  if (index < 0) throw new UsageError(`--map: "${out}" is not an output channel (R, G, B or A)`);
  const right = head.slice(eq + 1).trim().toUpperCase();
  const dot = right.indexOf('.');
  let source = dot < 0 ? right : right.slice(0, dot);
  let channel = dot < 0 ? '' : right.slice(dot + 1);
  if (source === 'ONE' || source === 'ZERO' || source === '1' || source === '0') {
    channel = source === 'ONE' || source === '1' ? 'ONE' : 'ZERO';
    source = 'CONST';
  } else if (!channel) channel = out;          // --map R=A means slot A's red
  if (source !== 'CONST' && !SOURCE_LETTERS.includes(source)) {
    throw new UsageError(`--map: "${source}" is not a slot (A-D) or a constant (ONE, ZERO)`);
  }
  if (source === 'CONST' ? !['ONE', 'ZERO'].includes(channel) : !CHANNEL_SOURCES.includes(channel)) {
    throw new UsageError(`--map: "${channel}" is not a source channel (${CHANNEL_SOURCES.join(', ')})`);
  }
  const mapping = { source, channel, invert: false, black: 0, white: 255, gamma: 1 };
  for (const part of parts) {
    const option = part.trim().toLowerCase();
    if (!option) continue;
    if (option === 'invert') { mapping.invert = true; continue; }
    const split = option.indexOf('=');
    const key = split < 0 ? option : option.slice(0, split);
    const value = split < 0 ? NaN : Number(option.slice(split + 1));
    if (!['black', 'white', 'gamma'].includes(key)) throw new UsageError(`--map: unknown option "${part}" (invert, black=, white=, gamma=)`);
    if (!Number.isFinite(value)) throw new UsageError(`--map: ${key} wants a number, got "${part}"`);
    mapping[key] = value;
  }
  if (mapping.black >= mapping.white) throw new UsageError(`--map: black (${mapping.black}) must be below white (${mapping.white})`);
  return [index, mapping];
}

function presetTable() {
  const lines = ['preset        format  channels'];
  for (const [name, preset] of Object.entries(PRESETS)) {
    const format = preset.format ? FORMATS[preset.format].name : '—';
    const mapped = preset.mappings
      ? preset.mappings.map((m, i) => `${CHANNELS[i]}=${m.source === 'CONST' ? m.channel : `${m.source}.${m.channel}`}`).join(' ')
      : 'whatever the flags say';
    lines.push(`${name.padEnd(14)}${format.padEnd(8)}${mapped}`);
    lines.push(`${' '.repeat(14)}slots: ${preset.roles.join(', ')}`);
  }
  return lines.join('\n');
}

export async function run(io, argv) {
  const { opts } = parseArgs(spec, argv);
  if (opts['list-presets']) { io.out(presetTable()); return { tool: 'dxt', presets: Object.keys(PRESETS) }; }

  const paths = SOURCE_LETTERS.map(letter => opts[letter.toLowerCase()]);
  if (!paths.some(Boolean)) throw new UsageError('no sources: pass at least -a <file.png>');

  const sources = paths.map(path => (path ? readImage(io, path) : null));
  const first = sources.findIndex(Boolean);
  const w = opts.width || sources[first].w, h = opts.height || sources[first].h;

  // Preset first, then any --map on top; touching a mapping is what the page
  // calls custom, so the preset only survives when no --map is given.
  const preset = PRESETS[opts.preset];
  let mappings = preset.mappings ? presetMappings(opts.preset) : defaultMappings();
  for (const text of opts.map || []) {
    const [index, mapping] = parseMapping(text);
    mappings[index] = mapping;
  }

  // A preset sets the format and the colour space once, and editing a mapping
  // does not put them back, exactly as applyPreset() leaves them on the page.
  let format = FORMAT_NAMES[opts.format];
  if (preset.format && !argvHas(argv, 'format')) format = +preset.format;
  const info = FORMATS[format];

  let srgb = opts.srgb;
  if (!argvHas(argv, 'srgb') && !argvHas(argv, 'no-srgb')) {
    if (preset.srgb === 'from-source-a') srgb = !!paths[0] && guessSpace(fileNameOf(paths[0])) === 'srgb';
    else if (typeof preset.srgb === 'boolean') srgb = preset.srgb;
  }
  if (srgb && !info.dxgiSrgb) {
    if (argvHas(argv, 'srgb')) throw new UsageError(`BC${format} has no sRGB DXGI variant; only BC1, BC3 and BC7 do`);
    srgb = false;
  }

  // The page resizes through a canvas; here it is a triangle filter, so say so.
  const resized = sources.map((image, index) => {
    if (!image) return null;
    if (image.w !== w || image.h !== h) {
      if (!opts.quiet) io.err(`slot ${SOURCE_LETTERS[index]}: resampling ${image.w}×${image.h} to ${w}×${h} (not the page's canvas filter)`);
      return resampleRGBA(image.rgba, image.w, image.h, w, h);
    }
    return image.rgba;
  });

  const packed = packChannels(resized, mappings, w, h);
  const levels = buildMipLevels(packed, w, h, { mips: opts.mips, srgb });

  const wasmFile = `dxt/bcn${opts.simd && wasmSimdSupported() ? '-simd' : ''}.wasm`;
  const codec = await createBCn(io.readBinary(joinPath(io.root, wasmFile)));
  let lastPercent = -1;
  const started = Date.now();
  const { encoded, decoded } = encodeLevels(codec, {
    fmt: format, quality: opts.quality === 'high' ? QUALITY_HIGH : QUALITY_FAST,
    levels: levels.map(l => ({ w: l.w, h: l.h, buffer: l.data.buffer })),
    decodeBase: opts.psnr,
  }, (done, total) => {
    if (opts.quiet || !total) return;
    const percent = Math.floor(done / total * 10) * 10;
    if (percent > lastPercent) { lastPercent = percent; io.err(`encoding ${percent}%`); }
  });
  const elapsed = (Date.now() - started) / 1000;

  const stem = sanitizeName(fileNameOf(paths[first]));
  const ddsPath = opts.dds || joinPath(opts['out-dir'], `${stem}-${info.name.toLowerCase()}.dds`);
  const dds = buildDDS(encoded, format, w, h, encoded.length, srgb);
  io.writeBinary(ddsPath, dds);
  const outputs = [{ path: ddsPath, bytes: dds.length }];
  if (opts.png) outputs.push({ path: opts.png, bytes: await writePNG8(io, opts.png, w, h, 4, asBytes(packed)) });

  const psnr = decoded ? computePSNR(packed, new Uint8Array(decoded), w, h, format) : null;
  const summary = {
    tool: 'dxt', sources: Object.fromEntries(SOURCE_LETTERS.map((l, i) => [l, paths[i]]).filter(([, p]) => p)),
    width: w, height: h, format: info.name, quality: opts.quality, srgb, mips: encoded.length,
    dxgi: srgb && info.dxgiSrgb ? info.dxgiSrgb : info.dxgi, preset: opts.preset,
    mappings: mappings.map((m, i) => ({ out: CHANNELS[i], ...m })),
    psnr: psnr === null ? null : (psnr === Infinity ? 'lossless' : +psnr.toFixed(2)),
    outputs, wasm: wasmFile, seconds: +elapsed.toFixed(2),
  };
  if (opts.json) io.out(JSON.stringify(summary, null, 2));
  else {
    io.out(`${ddsPath} · ${w}×${h} · ${info.name}${srgb ? ' sRGB' : ''} · ${opts.quality} · ${encoded.length} mip${encoded.length === 1 ? '' : 's'} · ${formatBytes(dds.length)} · ${elapsed.toFixed(2)}s`);
    if (psnr !== null) io.out(`  PSNR ${formatPSNR(psnr)} over ${info.channels}`);
    if (opts.png) io.out(`  ${opts.png}`);
  }
  return summary;
}

// Whether the user typed a flag, so a preset only overrides what was left alone.
function argvHas(argv, name) {
  return argv.some(a => a === `--${name}` || a.startsWith(`--${name}=`));
}

function fileNameOf(path) {
  const slash = String(path).lastIndexOf('/');
  return slash < 0 ? String(path) : String(path).slice(slash + 1);
}
