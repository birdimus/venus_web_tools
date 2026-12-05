// ico font — the Font Atlas Generator (/font/) without a browser.
//
// Same modules as the page: font/lib/font-job.js drives font.wasm, charset.js
// resolves the code points and layout.js writes msdf-atlas-gen's JSON. The
// atlas PNG goes through shared/png.js encodePNG8, which is what the page uses
// (canvas.toBlob would premultiply the MTSDF alpha).

import { PRESETS, presetCount, parseRanges, resolve } from '../font/lib/charset.js';
import { createFont, runFontJob, metricsObject, MODE } from '../font/lib/font-job.js';
import { layoutJSON, exportBaseName, modeName, instanceNames } from '../font/lib/layout.js';
import { parseArgs, UsageError } from './lib/args.js';
import { writePNG8 } from './lib/pngio.js';
import { joinPath, baseName, writeText } from './lib/runtime.js';

const MODES = { sdf: MODE.SDF, msdf: MODE.MSDF, mtsdf: MODE.MTSDF };

export const spec = {
  usage: 'ico font <font.ttf> [options]',
  summary: 'SDF, MSDF or MTSDF glyph atlas with metrics and kerning, straight from a TTF, OTF or TTC.',
  positional: [{ name: 'font.ttf', required: true, help: 'TrueType, OpenType or a TrueType collection (WOFF is not supported)' }],
  options: {
    'out-dir': { type: 'string', def: '.', value: 'dir', help: 'where the default names land' },
    png: { type: 'string', def: null, help: 'atlas PNG (default <font>-<mode>-<em>px.png)' },
    json: { type: 'string', def: null, help: 'layout JSON (default <font>-<mode>-<em>px.json)' },
    font: { type: 'string', def: null, help: 'venus .font bytes (SDF mode only)' },
    all: { type: 'flag', def: false, help: 'also write the .font when the mode is sdf' },
    mode: { type: 'choice', def: 'msdf', choices: ['sdf', 'msdf', 'mtsdf'], help: '1, 3 or 4 channels' },
    em: { type: 'number', def: 48, min: 4, max: 512, help: 'glyph size, pixels per em' },
    'px-range': { type: 'number', def: 8, min: 1, max: 64, help: 'distance range in texels (the shader\'s pxRange)' },
    padding: { type: 'int', def: 1, min: 0, max: 16, help: 'texels between glyph boxes' },
    'atlas-max': { type: 'int', def: 2048, min: 64, max: 16384, help: 'largest atlas edge' },
    pot: { type: 'flag', def: false, neg: true, help: 'power-of-two atlas height (otherwise a multiple of 32)' },
    outline: { type: 'choice', def: 'curves', choices: ['curves', 'raster'], help: 'evaluate the outline exactly, or rasterize it first' },
    'raster-factor': { type: 'choice', def: '8', choices: ['4', '8', '12', '16'], help: 'raster upscale, and the curve path\'s fallback' },
    'y-origin': { type: 'choice', def: 'bottom', choices: ['bottom', 'top'], help: 'atlas bounds origin' },
    charset: { type: 'string', def: 'latin', value: 'ids', help: 'comma-separated presets; ASCII is always included' },
    chars: { type: 'string', def: '', value: 'text', help: 'extra characters, literally' },
    ranges: { type: 'string', def: '', value: 'spec', help: 'extra code points, e.g. "U+2190-21FF,20AC"' },
    face: { type: 'int', def: 0, min: 0, max: 255, help: 'face index in a collection' },
    weight: { type: 'number', def: null, min: 1, max: 1000, help: 'a variable font\'s wght, clamped to its axis (default: the font\'s own instance)' },
    info: { type: 'flag', def: false, help: 'print the face, its metrics and the charset coverage, and stop' },
    'list-charsets': { type: 'flag', def: false, help: 'print the charset presets and exit' },
    'json-summary': { type: 'flag', def: false, help: 'print the run summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no progress on stderr' },
  },
  notes: [
    'Curves is the page default and evaluates the outline\'s own lines and Béziers; a glyph whose contour overlaps itself cannot be signed that way and falls back to the raster path, counted in the summary and in the JSON\'s generator block.',
    'The atlas PNG and the layout JSON belong together, so both are written unless you name only one of them.',
    '--json names the layout file; the run summary is --json-summary.',
    '--weight bakes that instance of a variable font (--info prints its axis) and names the outputs after it, 700 as Bold; a font without a weight axis is baked as it is.',
  ],
  examples: [
    'ico font Inter.ttf',
    'ico font Inter.ttf --mode sdf --em 64 --all --out-dir atlas/',
    'ico font NotoSans.ttf --charset latin,greek,cyrillic --ranges "U+2190-21FF"',
    'ico font Fonts.ttc --face 2 --info',
    'ico font InterVariable.ttf --weight 700',
  ],
};

function charsetIds(text) {
  const ids = String(text || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const id of ids) {
    if (!PRESETS.some(p => p.id === id)) {
      throw new UsageError(`--charset: "${id}" is not a preset (${PRESETS.map(p => p.id).join(', ')})`);
    }
  }
  return ids;
}

export async function run(io, argv) {
  const { positional, opts } = parseArgs(spec, argv);
  if (opts['list-charsets']) {
    io.out('id                 code points  name');
    for (const p of PRESETS) io.out(`${p.id.padEnd(19)}${String(presetCount(p.id)).padStart(11)}  ${p.label}`);
    return { tool: 'font', charsets: PRESETS.map(p => p.id) };
  }

  const input = positional[0];
  const bytes = io.readBinary(input);
  const tag = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (tag === 'wOFF' || tag === 'wOF2') throw new Error('WOFF is not supported: convert to TTF or OTF first');

  const wasm = await createFont(io.readBinary(joinPath(io.root, 'font/font.wasm')));
  const faces = wasm.faceCount(bytes);
  if (!faces) throw new Error(`${input} is not a TrueType or OpenType font`);
  if (opts.face >= faces) throw new UsageError(`--face ${opts.face} is out of range: ${input} has ${faces} face${faces === 1 ? '' : 's'}`);
  const face = wasm.open(bytes, opts.face);
  if (!face) throw new Error(`cannot open face ${opts.face} of ${input}`);

  try {
    const cps = resolve(charsetIds(opts.charset), opts.chars, parseRanges(opts.ranges));
    const metrics = metricsObject(face.metrics);
    const coverage = face.coverage(cps);
    let missing = 0;
    for (const c of coverage) if (!c) missing++;
    // The page's rule: a weight is clamped to the axis, and the axis default is no weight.
    const axis = face.weight;
    let weight = 0;
    if (opts.weight !== null) {
      if (!axis) { if (!opts.quiet) io.err(`--weight: ${input} has no weight axis, so it is baked as it is`); }
      else {
        const w = Math.min(axis.max, Math.max(axis.min, opts.weight));
        weight = w === axis.default ? 0 : w;
      }
    }
    const names = instanceNames(face.names, weight);
    const name = `${names.family || baseName(input)} ${names.style || ''}`.trim();

    if (opts.info) {
      const summary = {
        tool: 'font', input, face: opts.face, faces, name, names: face.names,
        metrics, codePoints: cps.length, missing,
      };
      if (axis) summary.weightAxis = axis;
      if (opts['json-summary']) io.out(JSON.stringify(summary, null, 2));
      else {
        io.out(`${name} · face ${opts.face} of ${faces} · ${metrics.glyphCount} glyphs · ${metrics.unitsPerEm} upem${metrics.hasKern ? ' · kerning' : ''}`);
        io.out(`  ascender ${metrics.ascender.toFixed(3)} descender ${metrics.descender.toFixed(3)} line height ${(metrics.lineHeight + metrics.lineGap).toFixed(3)} em`);
        if (axis) io.out(`  weight axis ${axis.min}..${axis.max}, default ${axis.default} (--weight)`);
        io.out(`  charset ${cps.length} code points, ${missing} missing in this font`);
      }
      return summary;
    }

    const mode = MODES[opts.mode];
    if (opts.font && mode !== MODE.SDF) throw new UsageError('--font writes venus .font bytes, which only the sdf mode produces');
    const params = {
      mode, pxPerEm: opts.em, pxRange: opts['px-range'], glyphPadding: opts.padding,
      atlasMax: opts['atlas-max'], pot: opts.pot, upscale: +opts['raster-factor'],
      curves: opts.outline === 'curves', yOrigin: opts['y-origin'] === 'top' ? 1 : 0,
      weight,
    };

    let lastPercent = -1;
    const started = Date.now();
    const result = await runFontJob(face, params, cps, {
      yieldFn: () => Promise.resolve(),
      onProgress: (done, total, glyphsDone, glyphCount) => {
        if (opts.quiet || !total) return;
        const percent = Math.floor(done / total * 10) * 10;
        if (percent > lastPercent) { lastPercent = percent; io.err(`generating ${percent}% · ${glyphsDone} of ${glyphCount} glyphs`); }
      },
    });
    const elapsed = (Date.now() - started) / 1000;

    const stem = exportBaseName(names.family, names.style, input, mode, params.pxPerEm);
    const onlyOne = (opts.png && !opts.json) || (opts.json && !opts.png);
    const targets = {
      png: opts.png || (onlyOne ? null : joinPath(opts['out-dir'], `${stem}.png`)),
      json: opts.json || (onlyOne ? null : joinPath(opts['out-dir'], `${stem}.json`)),
      font: opts.font || (opts.all && result.venus ? joinPath(opts['out-dir'], `${(names.family ? `${names.family}-${names.style || 'Regular'}` : baseName(input)).replace(/\s+/g, '')}.font`) : null),
    };
    const outputs = [];
    if (targets.png) outputs.push({ path: targets.png, bytes: await writePNG8(io, targets.png, result.w, result.h, result.channels, result.atlas) });
    if (targets.json) {
      const text = layoutJSON(result, params, result.metrics, names);
      outputs.push({ path: targets.json, bytes: writeText(io, targets.json, text) });
    }
    if (targets.font) {
      if (!result.venus) throw new Error('the .font bytes are only produced in sdf mode');
      io.writeBinary(targets.font, result.venus);
      outputs.push({ path: targets.font, bytes: result.venus.length });
    }

    const summary = {
      tool: 'font', input, face: opts.face, name, mode: modeName(mode),
      width: result.w, height: result.h, channels: result.channels,
      glyphs: result.glyphCount, requested: cps.length, missing,
      kerningPairs: result.kerningCount, fallbacks: result.fallbacks,
      outline: params.curves ? 'curves' : 'raster', rasterFactor: params.upscale,
      pxPerEm: params.pxPerEm, pxRange: params.pxRange, outputs, seconds: +elapsed.toFixed(2),
    };
    if (weight) summary.weight = weight;
    if (opts['json-summary']) io.out(JSON.stringify(summary, null, 2));
    else {
      io.out(`${name} · ${modeName(mode).toUpperCase()} · ${result.w}×${result.h} · ${result.channels} ch · ${result.glyphCount} glyphs${result.kerningCount ? `, ${result.kerningCount} kerning pairs` : ''}${result.fallbacks ? `, ${result.fallbacks} by the raster path` : ''} · ${elapsed.toFixed(2)}s`);
      for (const f of outputs) io.out(`  ${f.path}`);
      if (missing) io.err(`${missing} of ${cps.length} code points are not in this font`);
    }
    return summary;
  } finally { face.close(); }
}
