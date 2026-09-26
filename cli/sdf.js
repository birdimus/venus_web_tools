// ico sdf — the SDF Generator (/sdf/) without a browser.
//
// Same modules as the page: sdf/lib/sdf-job.js drives sdf.wasm, and the export
// is sdf/lib/preview.js fieldsToRGBA with unused channels at 255, exactly what
// download() puts on the canvas. Defaults are the page's controls.

import { createSdf, runSdfJob } from '../sdf/lib/sdf-job.js';
import { fieldsToRGBA } from '../sdf/lib/preview.js';
import { parseArgs, UsageError } from './lib/args.js';
import { readImage, writePNG8, asBytes } from './lib/pngio.js';
import { joinPath } from './lib/runtime.js';

export const spec = {
  usage: 'ico sdf <input.png> [options]',
  summary: 'Signed distance field from a shape image: 1-channel SDF, 2-channel convex-corner field or 3-channel MSDF.',
  positional: [{ name: 'input.png', required: true, help: 'the shape: alpha when it has any, otherwise luminance' }],
  options: {
    out: { type: 'string', def: null, help: 'output PNG (default sdf-<chan>ch-<w>x<h>.png in --out-dir)' },
    'out-dir': { type: 'string', def: '.', value: 'dir', help: 'where the default name lands' },
    chan: { type: 'int', def: 1, min: 1, max: 3, help: '1 standard, 2 convex corners (Green 2007), 3 MSDF' },
    size: { type: 'int', def: 64, min: 8, max: 4096, help: 'output size on the long edge, in texels' },
    spread: { type: 'number', def: 16, min: 1, max: 256, help: 'distance range in output pixels' },
    pad: { type: 'int', def: 0, help: 'padding in output pixels; negative crops in' },
    threshold: { type: 'int', def: 128, min: 1, max: 254, help: 'alpha or luminance cutoff' },
    sign: { type: 'choice', def: 'inside', choices: ['inside', 'outside'], help: 'which side is positive' },
    json: { type: 'flag', def: false, help: 'print the summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no progress on stderr' },
  },
  notes: [
    'The input is a rasterized shape, not a font: for glyph atlases use `ico font`, which evaluates the outline itself.',
    'A crop stops one texel short of half the output size, the same limit the page enforces.',
  ],
  examples: [
    'ico sdf logo.png',
    'ico sdf logo.png --chan 3 --size 256 --spread 8 --out logo-msdf.png',
  ],
};

const MAX_CROP = 64;

export async function run(io, argv) {
  const { positional, opts } = parseArgs(spec, argv);
  const input = positional[0];
  const image = readImage(io, input);
  if (!image.w || !image.h) throw new Error(`${input} has no pixels`);

  // The page clamps a crop against the chosen output size (app.js setOutSize).
  const minPad = -Math.min(MAX_CROP, Math.floor(opts.size / 2) - 1);
  if (opts.pad < minPad) throw new UsageError(`--pad cannot crop past ${minPad} at --size ${opts.size}`);

  const sdf = await createSdf(io.readBinary(joinPath(io.root, 'sdf/sdf.wasm')));
  const msg = {
    chan: opts.chan, sign: opts.sign === 'inside' ? 1 : -1, spread: opts.spread,
    thr: opts.threshold, pad: opts.pad, outSize: opts.size,
    ww: image.w, wh: image.h, rgba: image.rgba.buffer,
  };
  let lastPercent = -1;
  const started = Date.now();
  const result = await runSdfJob(sdf, msg, {
    yieldFn: () => Promise.resolve(),
    onProgress: (done, total) => {
      if (opts.quiet || !total) return;
      const percent = Math.floor(done / total * 10) * 10;
      if (percent > lastPercent) { lastPercent = percent; io.err(`generating ${percent}%`); }
    },
  });
  const elapsed = (Date.now() - started) / 1000;

  const name = opts.out || joinPath(opts['out-dir'], `sdf-${opts.chan}ch-${result.ow}x${result.oh}.png`);
  const rgba = fieldsToRGBA(result.o1, result.o2, result.o3, result.ow * result.oh, 255);
  const bytes = await writePNG8(io, name, result.ow, result.oh, 4, asBytes(rgba));

  const summary = {
    tool: 'sdf', input, output: name, width: result.ow, height: result.oh,
    channels: opts.chan, spread: opts.spread, pad: opts.pad, threshold: opts.threshold,
    sign: opts.sign, edges: result.numEdges, corners: result.numCorners,
    stats: result.stats, bytes, seconds: +elapsed.toFixed(2),
  };
  // The two contour modes count different things: wedge corners in the
  // two-field, coloured edges in the three-field. The plain EDT counts neither.
  const shape = opts.chan === 3 ? ` · ${result.numEdges} edges` : opts.chan === 2 ? ` · ${result.numCorners} corners` : '';
  if (opts.json) io.out(JSON.stringify(summary, null, 2));
  else io.out(`${name} · ${result.ow}×${result.oh} · ${opts.chan}-channel${shape} · ${elapsed.toFixed(2)}s`);
  return summary;
}
