// nyx normals — the Normal Map Generator (/normals/) without a browser.
//
// Same modules as the page: normals/lib/heightfield.js drives heightfield.wasm
// with the params controlParams() builds out of the control values, and
// normals/lib/eq.js picks the band radii. The only thing the page does that
// this cannot is the AI depth pass, which is a WebGPU/ONNX runtime: feed it a
// depth image instead.

import { createHeightfield, controlParams, heightToUint16 } from '../normals/lib/heightfield.js';
import { adaptiveEQRadii, powerGain, EQ_LOG_MAX, EQ_REFERENCE_GAIN } from '../normals/lib/eq.js';
import { wasmSimdSupported } from '../shared/wasm.js';
import { parseArgs, UsageError } from './lib/args.js';
import { readDepth, writePNG8, writeNormal16, writeGray16, asBytes } from './lib/pngio.js';
import { joinPath, baseName } from './lib/runtime.js';

export const spec = {
  usage: 'nyx normals <depth.png> [options]',
  summary: 'Normal, height and cavity-AO maps from a height or depth image.',
  positional: [{ name: 'depth.png', required: true, help: 'height or depth image; a 16-bit PNG keeps full precision, anything else is 8-bit luminance' }],
  options: {
    'out-dir': { type: 'string', def: '.', value: 'dir', help: 'where the default names land' },
    normal: { type: 'string', def: null, help: 'write the 8-bit normal map here' },
    normal16: { type: 'string', def: null, help: 'write the 16-bit normal map here (recomputed from the float normals, like the page)' },
    height: { type: 'string', def: null, help: 'write the 8-bit processed height view here' },
    height16: { type: 'string', def: null, help: 'write the input depth as a 16-bit grey PNG (needs 16-bit input)' },
    ao: { type: 'string', def: null, help: 'write the cavity AO map here' },
    all: { type: 'flag', def: false, help: 'write normal, height and AO (and the 16-bit height when the input has it) under the page\'s names' },
    black: { type: 'number', def: 0, min: 0, max: 99, help: 'black point, %' },
    white: { type: 'number', def: 100, min: 1, max: 100, help: 'white point, %' },
    gamma: { type: 'number', def: 1, min: 0.25, max: 4, help: 'height gamma' },
    sharpen: { type: 'number', def: 0, min: 0, max: 2, help: 'unsharp amount' },
    smooth: { type: 'number', def: 1, min: 0, max: 8, help: 'gaussian smoothing sigma, px' },
    invert: { type: 'flag', def: false, neg: true, help: 'dark pixels become high' },
    power: { type: 'number', def: 1, min: 0, max: 100, value: 'gain', help: 'overall height, as the page\'s ×gain' },
    eq: { type: 'list', def: [2, 2, 2, 2, 2], length: 5, min: 0, max: 100, value: 'g1,..,g5', help: 'five band gains, finest to low (×2 is the page\'s reference)' },
    convention: { type: 'choice', def: 'gl', choices: ['gl', 'dx'], help: 'OpenGL +Y or DirectX −Y' },
    dither: { type: 'flag', def: true, neg: true, help: '4×4 Bayer dither on the normal map' },
    'ao-intensity': { type: 'number', def: 1, min: 0, max: 4, help: 'cavity AO strength' },
    simd: { type: 'flag', def: true, neg: true, help: 'use heightfield-simd.wasm where the engine runs it' },
    json: { type: 'flag', def: false, help: 'print the summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no progress on stderr' },
  },
  notes: [
    'With no output flag the normal map is written under the page\'s name, <input>-normal-<gl|dx>.png.',
    'The EQ radii adapt to the image (4 px up to the short edge / 8), so the same gains mean different cutoffs at different sizes, exactly as in the widget.',
  ],
  examples: [
    'nyx normals height.png',
    'nyx normals depth16.png --all --out-dir out/ --convention dx',
    'nyx normals rock.png --smooth 2 --sharpen 0.6 --eq 3,2.5,2,1.5,1 --power 1.8',
  ],
};

// The page's slider is log-mapped and powerGain() reads it; the CLI takes the
// gain the readout shows, so this is that mapping inverted.
function powerSlider(gain) {
  const value = 100 * Math.log1p(Math.max(0, gain)) / EQ_LOG_MAX;
  return Math.max(0, Math.min(100, value));
}

export async function run(io, argv) {
  const { positional, opts } = parseArgs(spec, argv);
  const input = positional[0];
  if (opts.black >= opts.white) throw new UsageError(`--black (${opts.black}) must be below --white (${opts.white})`);

  const source = await readDepth(io, input);
  const { w, h } = source;
  const stem = baseName(input);

  const wantAny = opts.normal || opts.normal16 || opts.height || opts.height16 || opts.ao;
  const dir = opts['out-dir'];
  const targets = {
    normal: opts.normal || (!wantAny || opts.all ? joinPath(dir, `${stem}-normal-${opts.convention}.png`) : null),
    normal16: opts.normal16,
    height: opts.height || (opts.all ? joinPath(dir, `${stem}-height.png`) : null),
    height16: opts.height16 || (opts.all && source.depthFloat ? joinPath(dir, `${stem}-height-16bit.png`) : null),
    ao: opts.ao || (opts.all ? joinPath(dir, `${stem}-ao-cavity.png`) : null),
  };
  if (targets.height16 && !source.depthFloat) {
    throw new UsageError(`--height16 needs a 16-bit PNG: ${input} is ${source.bits}-bit, so there is no extra precision to write (the page disables that button too)`);
  }

  const simd = opts.simd && wasmSimdSupported();
  const file = `normals/heightfield${simd ? '-simd' : ''}.wasm`;
  const hf = await createHeightfield(io.readBinary(joinPath(io.root, file)));
  const session = hf.createSession(w, h);
  try {
    if (source.depthFloat) session.setSourceF32(source.depthFloat); else session.setSourceU8(source.luma);

    const controls = {
      blackPoint: opts.black, whitePoint: opts.white, gamma: opts.gamma,
      sharpen: opts.sharpen, smooth: opts.smooth, invert: opts.invert,
      power: powerSlider(opts.power), eqGains: opts.eq, convention: opts.convention,
      dithering: opts.dither, aoIntensity: opts['ao-intensity'],
    };
    const params = controlParams(controls, adaptiveEQRadii(w, h), null);

    let lastPercent = -1;
    const started = Date.now();
    const maps = await session.generate(params, {
      yieldFn: () => Promise.resolve(),
      onProgress: (done, total) => {
        if (opts.quiet || !total) return;
        const percent = Math.floor(done / total * 10) * 10;
        if (percent > lastPercent) { lastPercent = percent; io.err(`generating ${percent}%`); }
      },
    });
    const elapsed = (Date.now() - started) / 1000;

    const written = [];
    const note = async (path, bytes) => { written.push({ path, bytes }); };
    if (targets.normal) await note(targets.normal, await writePNG8(io, targets.normal, w, h, 4, asBytes(maps.normalRGBA)));
    if (targets.height) await note(targets.height, await writePNG8(io, targets.height, w, h, 4, asBytes(maps.heightRGBA)));
    if (targets.ao) await note(targets.ao, await writePNG8(io, targets.ao, w, h, 4, asBytes(maps.aoRGBA)));
    if (targets.normal16) await note(targets.normal16, await writeNormal16(io, targets.normal16, w, h, session.exportNormals()));
    if (targets.height16) await note(targets.height16, await writeGray16(io, targets.height16, w, h, heightToUint16(source.depthFloat)));

    const summary = {
      tool: 'normals', input, width: w, height: h, inputBits: source.bits,
      convention: opts.convention, wasm: file,
      eqRadii: Array.from(adaptiveEQRadii(w, h)), eqGains: opts.eq,
      power: powerGain(controls.power), bandEnergy: maps.bandEnergy,
      outputs: written, seconds: +elapsed.toFixed(2),
    };
    if (opts.json) io.out(JSON.stringify(summary, null, 2));
    else {
      io.out(`${w}×${h} · ${source.bits}-bit in · ${opts.convention === 'gl' ? 'OpenGL +Y' : 'DirectX −Y'} · EQ ${summary.eqRadii.join('/')} px · ${elapsed.toFixed(2)}s`);
      for (const f of written) io.out(`  ${f.path}`);
    }
    return summary;
  } finally { session.free(); }
}
