// Golden scenarios for cli/: the new code (zlib, the PNG reader, the row
// filter, the argument parser) and one run of every tool through the router,
// with the files it writes pinned byte for byte.
//
// The runs end with a parity check: the same job driven straight off the
// page's lib modules, compared with what the CLI wrote. That is the claim the
// CLI makes — a default run writes what the page's download button writes —
// and it is checked here rather than asserted in a README.
import { shapeRGBA, heightField, randomBytes, png16, zlibStored, tinyTTF, tinyTTC, tinyFBX, tinyFBXAscii, tinyGLB, tinyOBJ, concatBytes } from '../lib/harness.js';

// --- the page paths the CLI has to reproduce ---
import { createSdf, runSdfJob } from '../../sdf/lib/sdf-job.js';
import { fieldsToRGBA } from '../../sdf/lib/preview.js';
import { createHeightfield, controlParams } from '../../normals/lib/heightfield.js';
import { adaptiveEQRadii } from '../../normals/lib/eq.js';
import { defaultMappings, packChannels } from '../../dxt/lib/pack.js';
import { buildMipLevels } from '../../dxt/lib/mips.js';
import { buildDDS } from '../../dxt/lib/dds.js';
import { createBCn, encodeLevels, QUALITY_HIGH } from '../../dxt/lib/bcn-codec.js';
import { createFont, runFontJob, MODE } from '../../font/lib/font-job.js';
import { resolve } from '../../font/lib/charset.js';
import { createBake, runBakeJob, defaultParams, utf8Encode } from '../../bake/lib/bake-job.js';
import { createMesh, runMeshJob, defaultParams as defaultMeshParams } from '../../mesh/lib/mesh-job.js';
import { animationOf, defaultAnimParams } from '../../mesh/lib/anim-job.js';
import { paramsToArgv } from '../../anim/lib/clips.js';
import { createRig } from '../../rig/lib/rig-job.js';
import { readClip, writeClip } from '../../rig/lib/clip.js';
import { applyOps } from '../../rig/lib/verbs.js';
import { utf8Decode } from '../../shared/cabi.js';
import { tinyHumanoid } from '../lib/harness.js';

const noYield = () => Promise.resolve();
const same = (a, b) => {
  if (!a || !b || a.length !== b.length) return `LENGTH ${a && a.length} vs ${b && b.length}`;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return `DIFFERS at ${i}: ${a[i]} vs ${b[i]}`;
  return 'identical';
};

export async function run(api) {
  const out = {};

  // ---------- the install manifest ----------
  // cli/manifest.txt is what an agent fetches from the site to run the CLI
  // locally, so a stale one is a broken install, not a cosmetic slip.
  out['manifest.text'] = api.manifest();
  out['manifest.inSync'] = api.manifest() === api.committedManifest()
    ? 'in sync' : 'STALE — run: jsc -m tests/manifest.js';
  const listed = api.manifestFiles();
  const bad = listed.filter((_, i) => api.fileSizes(listed)[i] !== 'ok');
  out['manifest.files'] = bad.length ? `UNREADABLE: ${bad.join(', ')}` : `${listed.length} files, all readable`;

  // ---------- zlib ----------
  // Round trips, and the compressed bytes themselves: the encoder is pure JS,
  // so its output is the same under every engine and can be pinned.
  const corpus = {
    empty: new Uint8Array(0),
    one: new Uint8Array([65]),
    runs: new Uint8Array(3000).fill(7),
    text: (() => {
      const s = 'the quick brown fox jumps over the lazy dog. ';
      const bytes = new Uint8Array(s.length * 60);
      for (let i = 0; i < bytes.length; i++) bytes[i] = s.charCodeAt(i % s.length);
      return bytes;
    })(),
    noise: randomBytes(4096, 99),
    image: (() => {
      const w = 64, h = 64, a = new Uint8Array(w * h * 4), r = heightField(w, h, 5), g = heightField(w, h, 6);
      for (let i = 0; i < w * h; i++) { a[i * 4] = r[i]; a[i * 4 + 1] = g[i]; a[i * 4 + 2] = 128; a[i * 4 + 3] = 255; }
      return a;
    })(),
  };
  for (const [name, data] of Object.entries(corpus)) {
    for (const level of [0, 1, 6]) {
      const encoded = api.deflate(data, level);
      out[`zlib.deflate.${name}.${level}`] = encoded;
      out[`zlib.roundtrip.${name}.${level}`] = same(api.inflate(encoded), data);
    }
    out[`zlib.adler32.${name}`] = api.adler32(data);
  }
  // Stored blocks written by shared/png.js's fallback, read back by the CLI.
  out['zlib.inflate.stored'] = same(api.inflate(zlibStored(corpus.text)), corpus.text);
  out['zlib.errors'] = ['not zlib', 'truncated', 'reserved'].map((_, i) => {
    const bad = [new Uint8Array([1, 2, 3]), api.deflate(corpus.text, 6).subarray(0, 8), new Uint8Array([0x78, 0x9c, 0x07])][i];
    try { api.inflate(bad); return 'NO THROW'; } catch (e) { return e.message; }
  });

  // ---------- the PNG reader ----------
  // Against the repo's own writer, every channel count and both filter modes.
  const shape = shapeRGBA(40, 24, true);
  const grey = heightField(40, 24, 3);
  for (const filter of [null, api.adaptiveFilter]) {
    const tag = filter ? 'filtered' : 'plain';
    const rgba = await api.png(40, 24, 4, shape, filter);
    out[`png.read.rgba.${tag}`] = api.decodePNG(rgba, api.inflate).rgba;
    out[`png.read.rgba.${tag}.match`] = same(api.decodePNG(rgba, api.inflate).rgba, shape);
    const g = await api.png(40, 24, 1, grey, filter);
    const decodedGrey = api.decodePNG(g, api.inflate);
    out[`png.read.grey.${tag}`] = decodedGrey.rgba;
    out[`png.read.grey.${tag}.luma`] = same(api.lumaFromRGBA(decodedGrey.rgba, 40 * 24), grey);
    const rgb = new Uint8Array(40 * 24 * 3);
    for (let i = 0; i < 40 * 24; i++) { rgb[i * 3] = shape[i * 4]; rgb[i * 3 + 1] = grey[i]; rgb[i * 3 + 2] = 255 - grey[i]; }
    out[`png.read.rgb.${tag}`] = api.decodePNG(await api.png(40, 24, 3, rgb, filter), api.inflate).rgba;
    // The filter must not change what comes back out.
    out[`png.filter.${tag}.bytes`] = (await api.png(40, 24, 4, shape, filter)).length;
  }
  // 16-bit, every row filter, through the harness's hand-built file.
  const wide = (() => {
    const w = 12, h = 5, bpp = 2, stride = w * bpp, lines = [];
    const rows = [];
    for (let y = 0; y < h; y++) {
      const row = new Uint8Array(stride);
      for (let x = 0; x < w; x++) { const v = (x * 4096 + y * 700) & 0xffff; row[x * 2] = v >> 8; row[x * 2 + 1] = v & 255; }
      rows.push(row);
    }
    // filter 0 on the first row, then 1..4 so every predictor is exercised
    const prev = new Uint8Array(stride);
    for (let y = 0; y < h; y++) {
      const type = y === 0 ? 0 : y, row = rows[y], encoded = new Uint8Array(stride + 1);
      encoded[0] = type;
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let v = row[i];
        if (type === 1) v = (v - a) & 255;
        else if (type === 2) v = (v - b) & 255;
        else if (type === 3) v = (v - ((a + b) >> 1)) & 255;
        else if (type === 4) {
          const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v = (v - (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 255;
        }
        encoded[i + 1] = v;
      }
      lines.push(encoded);
      prev.set(row);
    }
    return { file: png16(w, h, 0, concatBytes(lines)), w, h };
  })();
  out['png.read.grey16'] = api.decodePNG(wide.file, api.inflate).rgba;
  out['png.read.notpng'] = (() => { try { api.decodePNG(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), api.inflate); return 'NO THROW'; } catch (e) { return e.message; } })();

  // ---------- resampling ----------
  out['image.resample.down'] = api.resampleRGBA(shape, 40, 24, 13, 8);
  out['image.resample.up'] = api.resampleRGBA(shape, 40, 24, 61, 37);
  out['image.resample.same'] = same(api.resampleRGBA(shape, 40, 24, 40, 24), shape);
  out['image.formatBytes'] = [0, 1023, 1024, 1536, 1048576, 5e9].map(api.formatBytes);

  // ---------- the argument parser ----------
  const spec = {
    usage: 'x', options: {
      size: { type: 'int', def: 64, min: 8, max: 512 },
      gamma: { type: 'number', def: 1 },
      mode: { type: 'choice', def: 'a', choices: ['a', 'b'] },
      eq: { type: 'list', def: [1, 2], length: 2 },
      dither: { type: 'flag', def: true, neg: true },
      name: { type: 'string', def: null },
      map: { type: 'string', def: null, repeat: true },
    },
    positional: [{ name: 'in', required: true }],
  };
  const parsed = (argv) => { try { const r = api.parseArgs(spec, argv); return { positional: r.positional, opts: r.opts, given: [...r.given].sort() }; } catch (e) { return `ERROR: ${e.message}`; } };
  out['args.defaults'] = parsed(['file.png']);
  out['args.long'] = parsed(['file.png', '--size', '128', '--gamma=2.2', '--mode', 'b', '--eq', '3,4', '--no-dither', '--name', 'out.png']);
  out['args.repeat'] = parsed(['x', '--map', 'R=A.R', '--map', 'G=B.LUMA']);
  out['args.negatives'] = parsed(['x', '--gamma', '-1.5']);
  out['args.errors'] = [
    [], ['x', '--nope'], ['x', '--size'], ['x', '--size', '4'], ['x', '--size', '1e9'],
    ['x', '--size', 'big'], ['x', '--mode', 'z'], ['x', '--eq', '1,2,3'], ['x', '--dither', 'maybe'],
    ['x', 'y'],
  ].map(parsed);
  out['args.help'] = api.helpText(spec);
  out['args.topHelp'] = api.topHelp();
  out['args.tools'] = api.toolNames();
  for (const tool of api.toolNames()) {
    out[`args.spec.${tool}`] = await api.toolSpec(tool);
    out[`args.help.${tool}`] = await api.toolHelp(tool);
  }

  // ---------- the router ----------
  out['router.help'] = await api.cli(['--help']);
  out['router.bare'] = await api.cli([]);
  out['router.unknown'] = await api.cli(['nope']);
  out['router.toolHelp'] = (await api.cli(['sdf', '--help'])).stdout;
  out['router.usageError'] = await api.cli(['sdf', 'missing.png', '--chan', '9']);
  out['router.missingFile'] = await api.cli(['sdf', 'nope.png']);

  // ---------- sdf ----------
  const shapeW = 64, shapeH = 48, shapeBytes = shapeRGBA(shapeW, shapeH, true);
  const shapePNG = await api.png(shapeW, shapeH, 4, shapeBytes, api.adaptiveFilter);
  {
    const run = await api.cli(['sdf', 'shape.png', '--size', '32', '--spread', '6', '--quiet'], { 'shape.png': shapePNG });
    out['sdf.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`sdf.file.${path}`] = bytes;
    const three = await api.cli(['sdf', 'shape.png', '--chan', '3', '--size', '24', '--spread', '4', '--pad', '-2', '--sign', 'outside', '--json', '--quiet'], { 'shape.png': shapePNG });
    out['sdf.msdf'] = { exit: three.exit, stdout: three.stdout, paths: three.paths };
    for (const [path, bytes] of Object.entries(three.written)) out[`sdf.msdf.file.${path}`] = bytes;

    // Parity: the same job off the page's modules.
    const sdf = await createSdf(readFile('sdf/sdf.wasm', 'binary'));
    const direct = await runSdfJob(sdf, {
      chan: 1, sign: 1, spread: 6, thr: 128, pad: 0, outSize: 32,
      ww: shapeW, wh: shapeH, rgba: shapeBytes.slice().buffer,
    }, { yieldFn: noYield });
    const expected = fieldsToRGBA(direct.o1, direct.o2, direct.o3, direct.ow * direct.oh, 255);
    const written = api.decodePNG(run.written[`sdf-1ch-${direct.ow}x${direct.oh}.png`], api.inflate);
    out['sdf.parity'] = same(written.rgba, new Uint8Array(expected.buffer));
  }

  // ---------- normals ----------
  const heightW = 64, heightH = 48, height = heightField(heightW, heightH, 11);
  const heightPNG = await api.png(heightW, heightH, 1, height, api.adaptiveFilter);
  {
    const run = await api.cli(['normals', 'height.png', '--all', '--quiet'], { 'height.png': heightPNG });
    out['normals.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`normals.file.${path}`] = bytes;
    const tuned = await api.cli(['normals', 'height.png', '--convention', 'dx', '--smooth', '2', '--sharpen', '0.5',
      '--eq', '3,2,2,1,0.5', '--power', '1.8', '--gamma', '1.4', '--black', '5', '--white', '95',
      '--no-dither', '--ao-intensity', '2', '--invert', '--normal', 'n.png', '--json', '--quiet'], { 'height.png': heightPNG });
    out['normals.tuned'] = { exit: tuned.exit, stdout: tuned.stdout, paths: tuned.paths };
    for (const [path, bytes] of Object.entries(tuned.written)) out[`normals.tuned.file.${path}`] = bytes;

    // Parity with a session driven the way app.js drives it.
    const hf = await createHeightfield(readFile('normals/heightfield.wasm', 'binary'));
    const session = hf.createSession(heightW, heightH);
    session.setSourceU8(height);
    const controls = {
      blackPoint: 0, whitePoint: 100, gamma: 1, sharpen: 0, smooth: 1, invert: false,
      power: 100 * Math.log1p(1) / Math.log(101), eqGains: [2, 2, 2, 2, 2],
      convention: 'gl', dithering: true, aoIntensity: 1,
    };
    const maps = await session.generate(controlParams(controls, adaptiveEQRadii(heightW, heightH), null), { yieldFn: noYield });
    const normal = api.decodePNG(run.written['height-normal-gl.png'], api.inflate);
    out['normals.parity.normal'] = same(normal.rgba, new Uint8Array(maps.normalRGBA.buffer));
    out['normals.parity.ao'] = same(api.decodePNG(run.written['height-ao-cavity.png'], api.inflate).rgba, new Uint8Array(maps.aoRGBA.buffer));
    session.free();
  }
  // A 16-bit input: the full-precision path, and the 16-bit height export.
  {
    const w = 24, h = 16, stride = w * 2, lines = [];
    for (let y = 0; y < h; y++) {
      const row = new Uint8Array(stride + 1);
      for (let x = 0; x < w; x++) { const v = ((x * 2731 + y * 4099) & 0xffff); row[1 + x * 2] = v >> 8; row[2 + x * 2] = v & 255; }
      lines.push(row);
    }
    const file = png16(w, h, 0, concatBytes(lines));
    const run = await api.cli(['normals', 'depth.png', '--all', '--quiet'], { 'depth.png': file });
    out['normals.wide'] = { exit: run.exit, stdout: run.stdout, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`normals.wide.file.${path}`] = bytes;
    const refused = await api.cli(['normals', 'height.png', '--height16', 'x.png', '--quiet'], { 'height.png': heightPNG });
    out['normals.wide.refused'] = { exit: refused.exit, stderr: refused.stderr };
    const sixteen = await api.cli(['normals', 'depth.png', '--normal16', 'n16.png', '--quiet'], { 'depth.png': file });
    out['normals.normal16'] = sixteen.written['n16.png'];
  }

  // ---------- dxt ----------
  const texW = 32, texH = 24;
  const texture = (() => {
    const a = new Uint8Array(texW * texH * 4), r = heightField(texW, texH, 21), g = heightField(texW, texH, 22);
    for (let i = 0; i < texW * texH; i++) { a[i * 4] = r[i]; a[i * 4 + 1] = g[i]; a[i * 4 + 2] = (r[i] + g[i]) >> 1; a[i * 4 + 3] = 255 - r[i]; }
    return a;
  })();
  const texPNG = await api.png(texW, texH, 4, texture, api.adaptiveFilter);
  const maskPNG = await api.png(texW, texH, 1, heightField(texW, texH, 23), api.adaptiveFilter);
  {
    const run = await api.cli(['dxt', '-a', 'albedo.png', '--preset', 'passthrough', '--psnr', '--quiet'], { 'albedo.png': texPNG });
    out['dxt.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`dxt.file.${path}`] = bytes;

    const packedRun = await api.cli(['dxt', '-a', 'albedo.png', '-b', 'mask.png', '--format', 'bc5',
      '--map', 'R=A.LUMA,black=12,white=240,gamma=1.7', '--map', 'G=B.R,invert', '--map', 'B=ZERO', '--map', 'A=ONE',
      '--no-mips', '--png', 'packed.png', '--json', '--quiet'], { 'albedo.png': texPNG, 'mask.png': maskPNG });
    out['dxt.packed'] = { exit: packedRun.exit, stdout: packedRun.stdout, paths: packedRun.paths };
    for (const [path, bytes] of Object.entries(packedRun.written)) out[`dxt.packed.file.${path}`] = bytes;

    out['dxt.presets'] = (await api.cli(['dxt', '--list-presets'])).stdout;
    out['dxt.noSources'] = await api.cli(['dxt', '--format', 'bc1']);
    out['dxt.srgbRefused'] = await api.cli(['dxt', '-a', 'albedo.png', '--format', 'bc5', '--srgb'], { 'albedo.png': texPNG });
    const resizedRun = await api.cli(['dxt', '-a', 'albedo.png', '--width', '16', '--height', '12', '--format', 'bc1', '--no-mips'], { 'albedo.png': texPNG });
    out['dxt.resized'] = { exit: resizedRun.exit, stdout: resizedRun.stdout, stderr: resizedRun.stderr };
    for (const [path, bytes] of Object.entries(resizedRun.written)) out[`dxt.resized.file.${path}`] = bytes;

    // Parity: pack, mip and encode the way app.js does, then build the DDS.
    const codec = await createBCn(readFile('dxt/bcn.wasm', 'binary'));
    const packed = packChannels([texture, null, null, null], defaultMappings(), texW, texH);
    // passthrough + an "albedo" name is the sRGB path, which also filters the mips in linear light.
    const levels = buildMipLevels(packed, texW, texH, { mips: true, srgb: true });
    const { encoded } = encodeLevels(codec, {
      fmt: 7, quality: QUALITY_HIGH, levels: levels.map(l => ({ w: l.w, h: l.h, buffer: l.data.buffer })), decodeBase: false,
    }, () => {});
    out['dxt.parity'] = same(run.written['albedo-bc7.dds'], buildDDS(encoded, 7, texW, texH, encoded.length, true));
  }

  // ---------- font ----------
  const ttf = tinyTTF(), ttc = tinyTTC(2);
  {
    const run = await api.cli(['font', 'tiny.ttf', '--charset', 'ascii', '--em', '16', '--px-range', '4', '--quiet'], { 'tiny.ttf': ttf });
    out['font.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`font.file.${path}`] = bytes;

    const sdfRun = await api.cli(['font', 'tiny.ttf', '--mode', 'sdf', '--em', '16', '--px-range', '4', '--outline', 'raster',
      '--raster-factor', '4', '--all', '--charset', 'ascii', '--chars', 'ABCD', '--ranges', 'U+0041-0044', '--quiet'], { 'tiny.ttf': ttf });
    out['font.sdf'] = { exit: sdfRun.exit, stdout: sdfRun.stdout, paths: sdfRun.paths };
    for (const [path, bytes] of Object.entries(sdfRun.written)) out[`font.sdf.file.${path}`] = bytes;

    out['font.info'] = (await api.cli(['font', 'tiny.ttf', '--info', '--charset', 'ascii'], { 'tiny.ttf': ttf })).stdout;
    out['font.infoJSON'] = (await api.cli(['font', 'tiny.ttf', '--info', '--charset', 'ascii', '--json-summary'], { 'tiny.ttf': ttf })).stdout;
    out['font.collection'] = (await api.cli(['font', 'tiny.ttc', '--face', '1', '--info', '--charset', 'ascii'], { 'tiny.ttc': ttc })).stdout;
    out['font.badFace'] = await api.cli(['font', 'tiny.ttf', '--face', '4', '--info'], { 'tiny.ttf': ttf });
    out['font.notAFont'] = await api.cli(['font', 'shape.png', '--info'], { 'shape.png': shapePNG });
    out['font.fontNeedsSDF'] = await api.cli(['font', 'tiny.ttf', '--mode', 'msdf', '--font', 'x.font'], { 'tiny.ttf': ttf });
    out['font.charsets'] = (await api.cli(['font', '--list-charsets'])).stdout;

    // The weight of a variable face: the instance's atlas, named after it; the
    // axis default is no weight; past the axis clamps; a static face says so.
    const vttf = tinyTTF({ variable: true }), vin = { 'tiny-var.ttf': vttf };
    const wArgs = ['font', 'tiny-var.ttf', '--charset', 'ascii', '--chars', 'ABCD', '--em', '16', '--px-range', '4', '--quiet'];
    const bold = await api.cli([...wArgs, '--weight', '700', '--json-summary'], vin);
    out['font.weight.run'] = { exit: bold.exit, stdout: bold.stdout, stderr: bold.stderr, paths: bold.paths };
    for (const [path, bytes] of Object.entries(bold.written)) out[`font.weight.file.${path}`] = bytes;
    out['font.weight.info'] = (await api.cli(['font', 'tiny-var.ttf', '--info', '--charset', 'ascii'], vin)).stdout;
    const atDefault = await api.cli([...wArgs, '--weight', '400'], vin);
    const plain = await api.cli(wArgs, vin);
    out['font.weight.default'] = Object.keys(atDefault.written).join(' ') === Object.keys(plain.written).join(' ') &&
      Object.keys(plain.written).every(k => same(atDefault.written[k], plain.written[k]) === 'identical') ? 'the font\'s own instance' : 'DIFFER';
    const past = await api.cli([...wArgs, '--weight', '1000'], vin), top = await api.cli([...wArgs, '--weight', '900'], vin);
    out['font.weight.clamp'] = same(past.written['tiny-black-msdf-16px.png'], top.written['tiny-black-msdf-16px.png']);
    const flat = await api.cli(['font', 'tiny.ttf', '--charset', 'ascii', '--em', '16', '--px-range', '4', '--weight', '700'], { 'tiny.ttf': ttf });
    out['font.weight.static'] = { exit: flat.exit, stderr: flat.stderr.split('\n').filter(l => l.startsWith('--weight')), paths: flat.paths };
    out['font.weight.bad'] = await api.cli([...wArgs, '--weight', '0'], vin);

    // Parity: the same job off font/lib, atlas bytes against the written PNG.
    const wasm = await createFont(readFile('font/font.wasm', 'binary'));
    const face = wasm.open(ttf, 0);
    const cps = resolve(['ascii'], '', []);
    const result = await runFontJob(face, {
      mode: MODE.MSDF, pxPerEm: 16, pxRange: 4, glyphPadding: 1, atlasMax: 2048, pot: false, upscale: 8, yOrigin: 0, curves: true,
    }, cps, { yieldFn: noYield });
    const atlas = api.decodePNG(run.written['tiny-msdf-16px.png'], api.inflate);
    const rgb = new Uint8Array(result.w * result.h * 3);
    for (let i = 0; i < result.w * result.h; i++) { rgb[i * 3] = atlas.rgba[i * 4]; rgb[i * 3 + 1] = atlas.rgba[i * 4 + 1]; rgb[i * 3 + 2] = atlas.rgba[i * 4 + 2]; }
    out['font.parity.atlas'] = same(rgb, result.atlas);
    face.close();
    const vface = wasm.open(vttf, 0);
    const vres = await runFontJob(vface, {
      mode: MODE.MSDF, pxPerEm: 16, pxRange: 4, glyphPadding: 1, atlasMax: 2048, pot: false, upscale: 8, yOrigin: 0, curves: true, weight: 700,
    }, resolve(['ascii'], 'ABCD', []), { yieldFn: noYield });
    const vatlas = api.decodePNG(bold.written['tiny-bold-msdf-16px.png'], api.inflate);
    const vrgb = new Uint8Array(vres.w * vres.h * 3);
    for (let i = 0; i < vres.w * vres.h; i++) { vrgb[i * 3] = vatlas.rgba[i * 4]; vrgb[i * 3 + 1] = vatlas.rgba[i * 4 + 1]; vrgb[i * 3 + 2] = vatlas.rgba[i * 4 + 2]; }
    out['font.weight.parity.atlas'] = same(vrgb, vres.atlas);
    vface.close();
  }

  // ---------- bake ----------
  // The heightfield pair as OBJ files, written by the wasm's own OBJ writer.
  const bakeWasm = await createBake(readFile('bake/bake.wasm', 'binary'));
  const pair = bakeWasm.testPair('heightfield', 24);
  const asOBJ = (m) => utf8Encode(bakeWasm.cageOBJ(m, m.positions()));
  const hfHigh = asOBJ(pair.high), hfLow = asOBJ(pair.low);
  const meshes = { 'hf-high.obj': hfHigh, 'hf-low.obj': hfLow };
  {
    const run = await api.cli(['bake', 'hf-high.obj', 'hf-low.obj', '--size', '32', '--front', '0.15', '--quiet'], meshes);
    out['bake.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`bake.file.${path}`] = bytes;

    const all = await api.cli(['bake', 'hf-high.obj', 'hf-low.obj', '--all', '--size', '24x16', '--aa', '2', '--front', '0.15',
      '--ao-rays', '4', '--bits', '16', '--convention', 'dx', '--out-dir', 'maps', '--json', '--quiet'], meshes);
    out['bake.all'] = { exit: all.exit, stdout: all.stdout, paths: all.paths };
    for (const [path, bytes] of Object.entries(all.written)) out[`bake.all.file.${path}`] = bytes;

    // A cage: the low quad lifted 0.3, so a short front distance still reaches the field.
    const lifted = pair.low.positions().map((v, i) => (i % 3 === 2 ? v + 0.3 : v));
    const cageOBJ = utf8Encode(bakeWasm.cageOBJ(pair.low, lifted));
    const caged = await api.cli(['bake', 'hf-high.obj', 'hf-low.obj', '--cage', 'cage.obj', '--size', '16', '--front', '0.01', '--json', '--quiet'],
      { ...meshes, 'cage.obj': cageOBJ });
    out['bake.cage'] = { exit: caged.exit, stdout: caged.stdout, paths: caged.paths };
    for (const [path, bytes] of Object.entries(caged.written)) out[`bake.cage.file.${path}`] = bytes;

    // FBX goes through import.wasm.
    const fbx = await api.cli(['bake', 'cube.fbx', 'cube.fbx', '--size', '16', '--json', '--quiet'], { 'cube.fbx': tinyFBX() });
    out['bake.fbx'] = { exit: fbx.exit, stdout: fbx.stdout, paths: fbx.paths };
    // A venus .mesh (the OBJ cube through ico mesh, v flipped down as venus
    // stores it) goes through mesh/mesh.wasm's reader, in the shell and in
    // the browser, where the run has to fetch that wasm for bake.
    const cubeMesh = runMeshJob(await createMesh(readFile('mesh/mesh.wasm', 'binary')), 'cube.obj', utf8Encode(tinyOBJ()), { flipV: true }).bytes;
    const viaMesh = await api.cli(['bake', 'cube.mesh', 'cube.mesh', '--size', '16', '--json', '--quiet'], { 'cube.mesh': cubeMesh });
    out['bake.mesh'] = { exit: viaMesh.exit, stdout: viaMesh.stdout, paths: viaMesh.paths };
    for (const [path, bytes] of Object.entries(viaMesh.written)) out[`bake.mesh.file.${path}`] = bytes;
    const webMesh = await api.browser(['bake', 'cube.mesh', 'cube.mesh', '--size', '16', '--quiet'], { 'cube.mesh': cubeMesh });
    out['browser.bake.mesh'] = { ok: webMesh.ok, paths: Object.keys(webMesh.files), stderr: webMesh.stderr };
    out['browser.bake.mesh.parity'] = same(api.toBytes(webMesh.file), viaMesh.written['cube-normal.png']);

    out['bake.missingLow'] = await api.cli(['bake', 'hf-high.obj'], meshes);
    out['bake.badSize'] = await api.cli(['bake', 'hf-high.obj', 'hf-low.obj', '--size', '9000'], meshes);
    out['bake.notAMesh'] = await api.cli(['bake', 'shape.png', 'hf-low.obj', '--quiet'], { ...meshes, 'shape.png': shapePNG });

    // Parity: the same job off bake/lib with the page's controls, 8-bit
    // normals against the written PNG, and the CLI's defaults against the page's.
    const high = bakeWasm.high(bakeWasm.importMesh('hf-high.obj', hfHigh));
    const low = bakeWasm.low(bakeWasm.importMesh('hf-low.obj', hfLow));
    const result = await runBakeJob(bakeWasm, high, low, { ...defaultParams(), width: 32, height: 32, front: 0.15 }, { yieldFn: noYield });
    const png = api.decodePNG(run.written['hf-low-normal.png'], api.inflate);
    const rgb = new Uint8Array(32 * 32 * 3);
    for (let i = 0; i < 32 * 32; i++) { rgb[i * 3] = png.rgba[i * 4]; rgb[i * 3 + 1] = png.rgba[i * 4 + 1]; rgb[i * 3 + 2] = png.rgba[i * 4 + 2]; }
    out['bake.parity.normal'] = same(rgb, result.maps.normal.u8);
    const { spec, paramsFrom } = await import('../../cli/bake.js');
    const cliDefaults = paramsFrom(api.parseArgs(spec, ['h', 'l']).opts);
    out['bake.parity.defaults'] = JSON.stringify(cliDefaults) === JSON.stringify(defaultParams())
      ? 'the page\'s controls' : `DIFFER: ${JSON.stringify(cliDefaults)}`;
  }

  // ---------- mesh ----------
  // The fixture cube as FBX, OBJ and GLB through ico mesh; the .mesh bytes
  // pinned, the option set exercised, the refusals worded as venus words them.
  {
    const cube = { 'cube.fbx': tinyFBX() };
    const run = await api.cli(['mesh', 'cube.fbx', '--quiet'], cube);
    out['mesh.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`mesh.file.${path}`] = bytes;
    const loud = await api.cli(['mesh', 'cube.fbx', '--json'], cube);
    out['mesh.json'] = { exit: loud.exit, stdout: loud.stdout, stderr: loud.stderr };

    const flatOBJ = { 'flat.obj': utf8Encode(tinyOBJ({ normals: false })) };
    const options = await api.cli(['mesh', 'flat.obj', '--scale', '0.5', '--axes', 'x z -y', '--flip-winding', '--flip-v',
      '--no-generate-normals', '--out', 'out/flat.mesh', '--json', '--quiet'], flatOBJ);
    out['mesh.options'] = { exit: options.exit, stdout: options.stdout, paths: options.paths };
    for (const [path, bytes] of Object.entries(options.written)) out[`mesh.options.file.${path}`] = bytes;
    const glb = await api.cli(['mesh', 'cube.glb', '--quiet'], { 'cube.glb': tinyGLB() });
    out['mesh.glb'] = { exit: glb.exit, stdout: glb.stdout, paths: glb.paths };
    for (const [path, bytes] of Object.entries(glb.written)) out[`mesh.glb.file.${path}`] = bytes;

    // --flip-yz is the "x z -y" preset, and refuses to sit beside --axes.
    const byFlag = await api.cli(['mesh', 'cube.fbx', '--flip-yz', '--quiet'], cube);
    const byAxes = await api.cli(['mesh', 'cube.fbx', '--axes', 'x z -y', '--quiet'], cube);
    out['mesh.flipYz'] = same(byFlag.written['cube.mesh'], byAxes.written['cube.mesh']);
    out['mesh.conflict'] = await api.cli(['mesh', 'cube.fbx', '--flip-yz', '--axes', '-y z -x'], cube);
    for (const bad of ['x y', 'x y q', 'x x y']) out[`mesh.badAxes.${bad.replace(/ /g, '_')}`] = await api.cli(['mesh', 'cube.fbx', '--axes', bad], cube);
    out['mesh.badScale'] = await api.cli(['mesh', 'cube.fbx', '--scale', '0'], cube);
    out['mesh.notAMesh'] = await api.cli(['mesh', 'shape.png', '--quiet'], { 'shape.png': shapePNG });
    out['mesh.badIndex'] = await api.cli(['mesh', 'cube.fbx', '--mesh', '3', '--quiet'], cube);
    out['mesh.badName'] = await api.cli(['mesh', 'cube.fbx', '--mesh', 'nope', '--quiet'], cube);
    const byName = await api.cli(['mesh', 'cube.fbx', '--mesh', 'cube', '--quiet'], cube);
    out['mesh.byName'] = same(byName.written['cube.mesh'], run.written['cube.mesh']);
    const ascii = await api.cli(['mesh', 'cube.fbx', '--quiet'], { 'cube.fbx': utf8Encode(tinyFBXAscii()) });
    out['mesh.ascii'] = same(ascii.written['cube.mesh'], run.written['cube.mesh']);
    out['mesh.help'] = (await api.cli(['mesh', '--help'])).stdout;

    // Parity: the same job off the page's modules, and the CLI's defaults
    // against the page's.
    const meshWasm = await createMesh(readFile('mesh/mesh.wasm', 'binary'));
    const direct = runMeshJob(meshWasm, 'cube.fbx', tinyFBX(), defaultMeshParams());
    out['mesh.parity'] = same(run.written['cube.mesh'], direct.bytes);
    const { spec, paramsFrom } = await import('../../cli/mesh.js');
    const cliDefaults = paramsFrom(api.parseArgs(spec, ['x']).opts);
    out['mesh.parity.defaults'] = JSON.stringify(cliDefaults) === JSON.stringify(defaultMeshParams())
      ? 'the page\'s controls' : `DIFFER: ${JSON.stringify(cliDefaults)}`;
  }

  // ---------- anim ----------
  // The cycle fixture through ico anim: the default clip pinned, every flag
  // exercised, the refusals worded as venus and the page word them, and the
  // parity with the page's driver — for the file's own skin, for a .mesh
  // skeleton, and with every op at once.
  {
    const cycleBytes = tinyFBX({ cycle: true });
    const cycle = { 'tiny-cycle.fbx': cycleBytes };
    const run = await api.cli(['anim', 'tiny-cycle.fbx', '--quiet'], cycle);
    out['anim.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`anim.file.${path}`] = bytes;
    const loud = await api.cli(['anim', 'tiny-cycle.fbx', '--json'], cycle);
    out['anim.json'] = { exit: loud.exit, stdout: loud.stdout, stderr: loud.stderr };

    const meshWasm = await createMesh(readFile('mesh/mesh.wasm', 'binary'));
    const rig = runMeshJob(meshWasm, 'tiny-cycle.fbx', cycleBytes, defaultMeshParams()).bytes;
    const everything = ['--skeleton', 'rig.mesh', '--stack', 'cycle', '--fps', '60', '--loop', '--loop-frame', 'append', '--range', '0.25:1.75', '--loop-blend', '0.2',
      '--mirror', '--additive', 'bind', '--root-motion', 'xz,yaw', '--root-bone', 'root', '--name', 'Walk Cycle', '--event', '0.5:footstep_l', '--event', '1:footstep_r:17'];
    const options = await api.cli(['anim', 'tiny-cycle.fbx', ...everything, '--out', 'out/walk.anim', '--json', '--quiet'], { ...cycle, 'rig.mesh': rig });
    out['anim.options'] = { exit: options.exit, stdout: options.stdout, stderr: options.stderr, paths: options.paths };
    for (const [path, bytes] of Object.entries(options.written)) out[`anim.options.file.${path}`] = bytes;
    // Gone: the suggestion is in every report, and the rate is the file's unless set.
    out['anim.detectLoopGone'] = await api.cli(['anim', 'tiny-cycle.fbx', '--detect-loop'], cycle);
    out['anim.fpsAuto'] = await api.cli(['anim', 'tiny-cycle.fbx', '--fps', 'auto'], cycle);
    const byName = await api.cli(['anim', 'tiny-cycle.fbx', '--stack', 'cycle', '--quiet'], cycle);
    out['anim.stackByName'] = same(byName.written['tiny-cycle.anim'], run.written['tiny-cycle.anim']);
    const named = await api.cli(['anim', 'tiny-cycle.fbx', '--name', 'Walk Cycle', '--quiet'], cycle);
    out['anim.named'] = named.paths;
    out['anim.badStack'] = await api.cli(['anim', 'tiny-cycle.fbx', '--stack', 'nope', '--quiet'], cycle);
    out['anim.badStackIndex'] = await api.cli(['anim', 'tiny-cycle.fbx', '--stack', '4', '--quiet'], cycle);
    out['anim.badFps'] = await api.cli(['anim', 'tiny-cycle.fbx', '--fps', '29.97'], cycle);
    out['anim.badRange'] = await api.cli(['anim', 'tiny-cycle.fbx', '--range', '2:1'], cycle);
    out['anim.rangeOutside'] = await api.cli(['anim', 'tiny-cycle.fbx', '--range', '5:6', '--quiet'], cycle);
    out['anim.badEvent'] = await api.cli(['anim', 'tiny-cycle.fbx', '--event', 'footstep'], cycle);
    out['anim.eventOutside'] = await api.cli(['anim', 'tiny-cycle.fbx', '--event', '9:late', '--quiet'], cycle);
    out['anim.badRootMotion'] = await api.cli(['anim', 'tiny-cycle.fbx', '--root-motion', 'up'], cycle);
    out['anim.badRootBone'] = await api.cli(['anim', 'tiny-cycle.fbx', '--root-motion', 'xz', '--root-bone', 'tail', '--quiet'], cycle);
    out['anim.badAdditive'] = await api.cli(['anim', 'tiny-cycle.fbx', '--additive', 'sometimes'], cycle);
    out['anim.conflict'] = await api.cli(['anim', 'tiny-cycle.fbx', '--flip-yz', '--axes', '-y z -x'], cycle);
    out['anim.notAClip'] = await api.cli(['anim', 'shape.png', '--quiet'], { 'shape.png': shapePNG });
    out['anim.noTakes'] = await api.cli(['anim', 'cube.fbx', '--quiet'], { 'cube.fbx': tinyFBX() });
    out['anim.noSkin'] = await api.cli(['anim', 'still.fbx', '--quiet'], { 'still.fbx': tinyFBX({ animated: true }) });
    out['anim.missingSkeleton'] = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'nope.mesh', '--quiet'], cycle);
    out['anim.badSkeleton'] = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'shape.png', '--quiet'], { ...cycle, 'shape.png': shapePNG });
    out['anim.help'] = (await api.cli(['anim', '--help'])).stdout;

    // Parity: the same jobs off the page's driver, and the CLI's defaults
    // against the page's.
    const anim = animationOf(meshWasm);
    const source = meshWasm.open('tiny-cycle.fbx', cycleBytes);
    const direct = anim.export(source);
    out['anim.parity'] = same(run.written['tiny-cycle.anim'], direct.bytes);
    direct.free();
    const rigFile = meshWasm.openFile(rig);
    const { spec, paramsFrom } = await import('../../cli/anim.js');
    const parsed = api.parseArgs(spec, ['tiny-cycle.fbx', ...everything]);
    const params = { ...paramsFrom(parsed.opts, parsed.given), stack: 0, skeleton: rigFile.handle };
    const all = anim.export(source, params);
    out['anim.parity.everything'] = same(options.written['out/walk.anim'], all.bytes);
    all.free();
    // The page's argv for the same params comes back to the same bytes.
    const argv = paramsToArgv({ ...params, skeleton: 0 }, { clipPath: 'tiny-cycle.fbx', skeleton: 'rig.mesh', stackName: 'cycle' });
    const viaArgv = await api.cli(['anim', ...argv, '--quiet'], { ...cycle, 'rig.mesh': rig });
    out['anim.parity.argv'] = { argv, same: same(viaArgv.written['Walk-Cycle.anim'], options.written['out/walk.anim']) };
    const withMesh = anim.export(source, { skeleton: rigFile.handle });
    const viaMesh = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'rig.mesh', '--quiet'], { ...cycle, 'rig.mesh': rig });
    out['anim.parity.mesh'] = same(viaMesh.written['tiny-cycle.anim'], withMesh.bytes);
    withMesh.free();
    // Retarget: the flags, the driver and the flat call write the same bytes.
    const big = runMeshJob(meshWasm, 'tiny-cycle.fbx', cycleBytes, { ...defaultMeshParams(), scale: 2 }).bytes;
    const bigFile = meshWasm.openFile(big);
    const rested = anim.export(source, { skeleton: bigFile.handle, target: 'big.mesh', retargetFrom: 'joint_orient' });
    const files = { ...cycle, 'big.mesh': big, 'rest.fbx': cycleBytes };
    const viaFlags = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'big.mesh', '--retarget-from', 'joint_orient', '--rest', 'rest.fbx', '--quiet'], files);
    out['anim.retarget'] = { exit: viaFlags.exit, stderr: viaFlags.stderr, paths: viaFlags.paths };
    out['anim.parity.retarget'] = same(viaFlags.written['tiny-cycle-big.anim'], rested.bytes);
    rested.free();
    const flat = await api.browserTool('anim', { clip: { 'tiny-cycle.fbx': cycleBytes }, skeleton: { 'big.mesh': big }, rest: { 'rest.fbx': cycleBytes } }, { retargetFrom: 'joint_orient', groundContact: true, quiet: true });
    out['browser.flat.anim.retarget'] = { ok: flat.ok, paths: Object.keys(flat.files) };
    const mapText = 'map: arm_L arm_R\nmap: - arm_L\nfacing: 0\n';
    const mapFile = new Uint8Array([...mapText].map(c => c.charCodeAt(0)));
    const viaMap = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'big.mesh', '--retarget-from', 'skin', '--bone-map', 'rigs.bonemap', '--quiet'], { ...files, 'rigs.bonemap': mapFile });
    const driven = anim.export(source, { skeleton: bigFile.handle, target: 'big.mesh', retargetFrom: 'skin', boneMap: mapText });
    out['anim.parity.boneMap'] = same(viaMap.written['tiny-cycle-big.anim'], driven.bytes);
    driven.free();
    const flatMap = await api.browserTool('anim', { clip: { 'tiny-cycle.fbx': cycleBytes }, skeleton: { 'big.mesh': big }, boneMap: { 'rigs.bonemap': mapFile } }, { retargetFrom: 'skin', quiet: true });
    out['browser.flat.anim.boneMap'] = { ok: flatMap.ok, paths: Object.keys(flatMap.files) };
    out['anim.mapAlone'] = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'big.mesh', '--bone-map', 'rigs.bonemap'], { ...files, 'rigs.bonemap': mapFile });
    out['anim.argv.boneMap'] = paramsToArgv({ ...defaultAnimParams(), retargetFrom: 'skin' }, { skeleton: 'big.mesh', rest: 'rest.fbx', boneMap: 'rigs.bonemap' });
    out['anim.argv.retarget'] = paramsToArgv({ ...defaultAnimParams(), retargetFrom: 'frame 4', groundContact: true }, { skeleton: 'big.mesh' });
    // A clip file with no mesh at all (a skeleton and its take) is a clip, and a rest; it is no mesh, and no rig.
    // The animated cube with its Geometry nodes renamed, so no reader sees one.
    const bare = tinyFBX({ animated: true }).slice();
    for (let i = 0, word = 'Geometry'; i + word.length <= bare.length; i++) {
      if ([...word].every((c, k) => bare[i + k] === c.charCodeAt(0))) bare[i + 7] = 'z'.charCodeAt(0);
    }
    const still = runMeshJob(meshWasm, 'tiny.fbx', tinyFBX({ skinned: true }), defaultMeshParams()).bytes;
    const bareFiles = { 'bare.fbx': bare, 'rig.mesh': still };
    const bareRun = await api.cli(['anim', 'bare.fbx', '--skeleton', 'rig.mesh', '--quiet'], bareFiles);
    const bareRest = await api.cli(['anim', 'bare.fbx', '--skeleton', 'rig.mesh', '--retarget-from', 'joint_orient', '--rest', 'bare.fbx', '--quiet'], bareFiles);
    out['anim.bare'] = { exit: bareRun.exit, paths: bareRun.paths, rest: bareRest.stderr };
    out['anim.bare.self'] = (await api.cli(['anim', 'bare.fbx', '--quiet'], bareFiles)).stderr;
    out['anim.bare.mesh'] = (await api.cli(['mesh', 'bare.fbx', '--quiet'], bareFiles)).stderr;
    out['anim.badRetargetFrom'] = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'big.mesh', '--retarget-from', 'bones'], files);
    out['anim.retargetSelf'] = await api.cli(['anim', 'tiny-cycle.fbx', '--retarget-from', 'skin'], cycle);
    out['anim.restAlone'] = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'big.mesh', '--rest', 'rest.fbx'], files);
    out['anim.contactAlone'] = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'big.mesh', '--ground-contact'], files);
    out['anim.missingRest'] = await api.cli(['anim', 'tiny-cycle.fbx', '--skeleton', 'big.mesh', '--retarget-from', 'skin', '--rest', 'nope.fbx', '--quiet'], files);
    bigFile.free();
    rigFile.free();
    source.free();
    const cliDefaults = paramsFrom(api.parseArgs(spec, ['x']).opts);
    out['anim.parity.defaults'] = JSON.stringify(cliDefaults) === JSON.stringify(defaultAnimParams())
      ? 'the page\'s controls' : `DIFFER: ${JSON.stringify(cliDefaults)}`;
  }

  // ---------- rig ----------
  // `ico rig` against the rig's own driver: the .anim it writes is the bake's,
  // and `ico anim` on the --fbx take writes the same bytes again.
  {
    const meshWasm = await createMesh(readFile('mesh/mesh.wasm', 'binary'));
    const hero = runMeshJob(meshWasm, 'hero.fbx', tinyHumanoid({ roll: true }).bytes, defaultMeshParams()).bytes;
    const ops = [
      { op: 'setPose', frame: 0, pose: 'idle' },
      { op: 'reach', limb: 'armL', frame: 15, position: [0.3, 1.3, 0.35] },
      { op: 'handPose', hand: 'handL', frame: 15, preset: 'point' },
      { op: 'plantFoot', foot: 'footL', range: [0, 29] },
      { op: 'setExport', loop: true },
    ];
    const enc = (t) => utf8Encode(t);
    const files = { 'hero.mesh': hero, 'wave.json': enc(JSON.stringify(ops)) };
    const run = await api.cli(['rig', '--skeleton', 'hero.mesh', '--name', 'wave', '--ops', 'wave.json', '--save', 'wave.clip.json', '--fbx', 'wave.fbx', '--quiet'], files);
    out['rig.run'] = { exit: run.exit, stdout: run.stdout, stderr: run.stderr, paths: run.paths };
    for (const [path, bytes] of Object.entries(run.written)) out[`rig.file.${path}`] = bytes;
    const clipText = run.written['wave.clip.json'];
    const again = await api.cli(['rig', 'wave.clip.json', '--skeleton', 'hero.mesh', '--json'], { ...files, 'wave.clip.json': clipText });
    out['rig.json'] = { exit: again.exit, stdout: again.stdout, stderr: again.stderr, paths: again.paths };
    out['rig.fromClip'] = same(again.written['wave.anim'], run.written['wave.anim']);
    out['rig.check'] = await api.cli(['rig', 'wave.clip.json', '--skeleton', 'hero.mesh', '--check'], { ...files, 'wave.clip.json': clipText });
    out['rig.inspect'] = (await api.cli(['rig', '--skeleton', 'hero.mesh', '--inspect'], files)).stdout;
    out['rig.overrides'] = (await api.cli(['rig', 'wave.clip.json', '--skeleton', 'hero.mesh', '--no-loop', '--root-motion', 'xz,yaw', '--event', '0.5:point', '--json', '--quiet'], { ...files, 'wave.clip.json': clipText })).stdout;

    // Parity: the driver on the same mesh and ops.
    const rig = createRig(meshWasm, hero, { name: 'hero.mesh' });
    const { clip: base } = readClip({ format: 'ico-clip', version: '1.0', name: 'wave', fps: 30, range: [0, 29], skeleton: 'hero.mesh', tracks: {} });
    const { clip } = applyOps(base, ops, rig);
    const baked = rig.bake(clip);
    out['rig.parity.anim'] = same(run.written['wave.anim'], baked.bytes);
    out['rig.parity.fbx'] = same(run.written['wave.fbx'], baked.fbx);
    out['rig.parity.clip'] = writeClip(clip).replace(/"history": \[[\s\S]*?\]/, '') === utf8Decode(clipText).replace(/"history": \[[\s\S]*?\]/, '') ? 'same clip' : 'DIFFERS';
    rig.free();
    const viaAnim = await api.cli(['anim', 'wave.fbx', '--skeleton', 'hero.mesh', '--loop', '--quiet'], { 'wave.fbx': run.written['wave.fbx'], 'hero.mesh': hero });
    out['rig.parity.icoAnim'] = same(viaAnim.written['wave.anim'], run.written['wave.anim']);

    // The refusals.
    const bad = enc(JSON.stringify({ format: 'ico-clip', version: '1.0', name: 'bad', fps: 29.97, range: [0, 5], tracks: { 'arml.target': [[0, [0, 0, 0]]] } }));
    out['rig.badClip'] = await api.cli(['rig', 'bad.json', '--skeleton', 'hero.mesh'], { ...files, 'bad.json': bad });
    out['rig.noSkeleton'] = await api.cli(['rig', 'wave.clip.json'], { 'wave.clip.json': clipText });
    out['rig.notAMesh'] = await api.cli(['rig', '--skeleton', 'hero.fbx'], { 'hero.fbx': tinyHumanoid({}).bytes });
    out['rig.fpsWithClip'] = await api.cli(['rig', 'wave.clip.json', '--skeleton', 'hero.mesh', '--fps', '24'], { ...files, 'wave.clip.json': clipText });
    out['rig.inspectWithClip'] = await api.cli(['rig', 'wave.clip.json', '--skeleton', 'hero.mesh', '--inspect'], { ...files, 'wave.clip.json': clipText });
    out['rig.badOps'] = await api.cli(['rig', '--skeleton', 'hero.mesh', '--ops', 'ops.json'], { ...files, 'ops.json': enc('[{"op":"mirror"}]') });
    out['rig.strict'] = await api.cli(['rig', '--skeleton', 'hero.mesh', '--ops', 'ops.json', '--strict', '--quiet'], { ...files, 'ops.json': enc('[{"op":"key","track":"armL.ikfk","frame":0,"value":1},{"op":"key","track":"armL.target","frame":0,"value":[2,1.45,0]}]') });
    out['rig.help'] = (await api.cli(['rig', '--help'])).stdout;

    // ico.rig: the clip as an object, the ops as a list, the skeleton by name.
    const flat = await api.browserTool('rig', { skeleton: { 'hero.mesh': hero }, ops }, { name: 'wave', fbx: 'wave.fbx', quiet: true });
    out['browser.flat.rig'] = { ok: flat.ok, paths: Object.keys(flat.files) };
    out['browser.flat.rig.parity'] = same(api.toBytes(flat.files['wave.anim']), run.written['wave.anim']);
    const flatClip = await api.browserTool('rig', { skeleton: hero, clip: JSON.parse(utf8Decode(clipText)) }, { quiet: true });
    out['browser.flat.rig.clip'] = same(api.toBytes(flatClip.files['wave.anim']), run.written['wave.anim']);
    out['browser.flat.rig.badInput'] = await (async () => {
      try { await api.browserTool('rig', hero); return 'NO THROW'; } catch (e) { return e.message; }
    })();
  }

  // ---------- the flag tables ----------
  // llms.txt and the /cli/ page both write out every flag a tool takes. One
  // that has fallen behind is a wrong answer, not a stale document.
  {
    const section = (text, from, to) => {
      const rest = text.slice(text.indexOf(from));
      return rest.slice(0, rest.indexOf(to, from.length));
    };
    const sources = {
      llms: (tool) => section(api.llms(), `## ico ${tool} `, '```').slice(0, -3) +
        section(api.llms().slice(api.llms().indexOf(`## ico ${tool} `)), '```', '```'),
      page: (tool) => section(api.page(), `<dt><code>ico ${tool}</code>`, '</dd>'),
    };
    const pattern = { llms: /^\s+-{1,2}(?:\[no-\])?([a-z0-9][a-z0-9-]*)/gm, page: /<code>-{1,2}(?:\[no-\])?([a-z0-9][a-z0-9-]*)/g };
    for (const tool of api.toolNames()) {
      const expected = Object.keys((await api.toolSpec(tool)).options);
      for (const where of ['llms', 'page']) {
        const listed = new Set([...sources[where](tool).matchAll(pattern[where])].map(m => m[1]));
        const missing = expected.filter(f => !listed.has(f));
        const unknown = [...listed].filter(f => !expected.includes(f));
        out[`${where}.flags.${tool}`] = missing.length || unknown.length
          ? `OUT OF DATE — missing: ${missing.join(', ') || 'none'}; unknown: ${unknown.join(', ') || 'none'}`
          : `${expected.length} flags`;
      }
    }
  }

  // ---------- the browser host ----------
  // api/ico.js is this router with a different transport, so the transport is
  // what to check: a job through it comes back as the bytes the shell wrote.
  {
    const argv = ['sdf', 'shape.png', '--size', '32', '--spread', '6', '--quiet'];
    const shell = await api.cli(argv, { 'shape.png': shapePNG });
    const web = await api.browser(argv, { 'shape.png': api.toBase64(shapePNG) });
    out['browser.run'] = { exitCode: web.exitCode, stdout: web.stdout.replace(/[\d.]+s$/, '<s>'), stderr: web.stderr, paths: Object.keys(web.files) };
    const name = Object.keys(shell.written)[0];
    out['browser.parity'] = same(api.toBytes(web.files[name]), shell.written[name]);

    const json = await api.browser(['sdf', 'shape.png', '--json', '--size', '16', '--quiet'], { 'shape.png': shapePNG });
    out['browser.json'] = json.stdout.replace(/"seconds": [\d.]+/g, '"seconds": <s>');
    out['browser.binary'] = (() => {
      const bytes = json.files['sdf-1ch-16x12.png'];
      return typeof bytes === 'string' ? 'base64' : 'NOT BASE64';
    })();
    out['browser.missingFile'] = await api.browser(['sdf', 'nope.png']);
    out['browser.usageError'] = await api.browser(['sdf', 'shape.png', '--chan', '9'], { 'shape.png': shapePNG });
    out['browser.help'] = (await api.browser(['--help'])).stdout === api.topHelp() ? 'same as the shell' : 'DIFFERS';

    // A command string has to tokenize to the same argv, quotes and a leading
    // `ico` included.
    const quoted = await api.browser("ico sdf 'my shape.png' --size 32 --spread 6 --quiet", { 'my shape.png': shapePNG });
    out['browser.string.parity'] = same(api.toBytes(quoted.files[name]), shell.written[name]);
    out['browser.string.paths'] = Object.keys(quoted.files);
    out['browser.unbalancedQuote'] = await (async () => {
      try { await api.browser("sdf 'in.png"); return 'NO THROW'; } catch (e) { return e.message; }
    })();

    // ---- the flat calls ----
    // The sugar has to reach the same place as the argv, or it is a second
    // behaviour rather than a convenience.
    const flat = await api.browserTool('sdf', shapePNG, { size: 32, spread: 6, quiet: true });
    out['browser.flat.parity'] = same(api.toBytes(flat.file), shell.written[name]);
    out['browser.flat.result'] = { ok: flat.ok, exitCode: flat.exitCode, json: flat.json, paths: Object.keys(flat.files) };
    out['browser.flat.dataURL'] = same(
      api.toBytes((await api.browserTool('sdf', 'data:image/png;base64,' + api.toBase64(shapePNG), { size: 32, spread: 6, quiet: true })).file),
      shell.written[name]);

    const flatNormals = await api.browserTool('normals', heightPNG, { all: true, convention: 'dx', quiet: true });
    out['browser.flat.normals'] = { ok: flatNormals.ok, file: flatNormals.file, paths: Object.keys(flatNormals.files) };
    const flatDxt = await api.browserTool('dxt', { a: shapePNG }, { format: 'bc1', quality: 'fast', quiet: true });
    out['browser.flat.dxt'] = { ok: flatDxt.ok, paths: Object.keys(flatDxt.files) };
    const flatFont = await api.browserTool('font', tinyTTF(), { mode: 'sdf', em: 16, charset: 'ascii', quiet: true });
    out['browser.flat.font'] = { ok: flatFont.ok, paths: Object.keys(flatFont.files) };
    // ico.bake takes named meshes; the low one's name is the output's.
    const bakeShell = await api.cli(['bake', 'hf-high.obj', 'hf-low.obj', '--size', '32', '--front', '0.15', '--quiet'], meshes);
    const flatBake = await api.browserTool('bake', { high: hfHigh, low: { 'hf-low.obj': hfLow } }, { size: '32', front: 0.15, quiet: true });
    out['browser.flat.bake'] = { ok: flatBake.ok, paths: Object.keys(flatBake.files) };
    out['browser.flat.bake.parity'] = same(api.toBytes(flatBake.file), bakeShell.written['hf-low-normal.png']);
    out['browser.flat.bake.badInput'] = await (async () => {
      try { await api.browserTool('bake', hfHigh); return 'NO THROW'; } catch (e) { return e.message; }
    })();
    // ico.mesh takes one mesh; its name is the output's stem.
    const meshShell = await api.cli(['mesh', 'cube.fbx', '--scale', '0.5', '--quiet'], { 'cube.fbx': tinyFBX() });
    const flatMesh = await api.browserTool('mesh', { 'cube.fbx': tinyFBX() }, { scale: 0.5, quiet: true });
    out['browser.flat.mesh'] = { ok: flatMesh.ok, paths: Object.keys(flatMesh.files) };
    out['browser.flat.mesh.parity'] = same(api.toBytes(flatMesh.file), meshShell.written['cube.mesh']);
    out['browser.flat.mesh.bare'] = Object.keys((await api.browserTool('mesh', tinyFBX(), { quiet: true })).files);
    // ico.anim takes { clip, skeleton }; the clip's name is the output's stem.
    const cycleBytes = tinyFBX({ cycle: true });
    const animShell = await api.cli(['anim', 'tiny-cycle.fbx', '--loop', '--quiet'], { 'tiny-cycle.fbx': cycleBytes });
    const flatAnim = await api.browserTool('anim', { clip: { 'tiny-cycle.fbx': cycleBytes }, skeleton: 'self' }, { loop: true, quiet: true });
    out['browser.flat.anim'] = { ok: flatAnim.ok, paths: Object.keys(flatAnim.files) };
    out['browser.flat.anim.parity'] = same(api.toBytes(flatAnim.file), animShell.written['tiny-cycle.anim']);
    const rigBytes = runMeshJob(await createMesh(readFile('mesh/mesh.wasm', 'binary')), 'tiny-cycle.fbx', cycleBytes, defaultMeshParams()).bytes;
    const flatAnimMesh = await api.browserTool('anim', { clip: cycleBytes, skeleton: { 'rig.mesh': rigBytes } }, { rootMotion: 'xz,yaw', event: ['0.5:step'], quiet: true });
    out['browser.flat.anim.mesh'] = { ok: flatAnimMesh.ok, paths: Object.keys(flatAnimMesh.files), stderr: flatAnimMesh.stderr };
    out['browser.flat.anim.badInput'] = await (async () => {
      try { await api.browserTool('anim', cycleBytes); return 'NO THROW'; } catch (e) { return e.message; }
    })();

    // What an array means is the tool's table's business: --eq is one
    // comma-separated value, --map is the flag again.
    const eqArray = await api.browserTool('normals', heightPNG, { eq: [3, 2.5, 2, 1.5, 1], normal: 'n.png', quiet: true });
    const eqString = await api.browserTool('normals', heightPNG, { eq: '3,2.5,2,1.5,1', normal: 'n.png', quiet: true });
    out['browser.flat.listOption'] = eqArray.ok && eqArray.file === eqString.file
      ? 'array is the string' : `DIFFERS — ${eqArray.stderr || 'bytes'}`;
    const mapArray = await api.browserTool('dxt', { a: shapePNG }, { map: ['R=A.LUMA', 'A=ONE'], format: 'bc1', quality: 'fast', quiet: true });
    out['browser.flat.repeatOption'] = { ok: mapArray.ok, paths: Object.keys(mapArray.files) };

    // A caller with no --help in front of it gets the options it could have
    // used, and the near miss named, rather than one word of refusal.
    const unknown = await api.browserTool('sdf', shapePNG, { nope: 1, quiet: true });
    out['browser.flat.unknownFlag'] = { exitCode: unknown.exitCode, stderr: unknown.stderr };
    out['browser.flat.typo'] = (await api.browserTool('sdf', shapePNG, { chann: 3 })).stderr;
    out['browser.flat.twoWrong'] = (await api.browserTool('sdf', shapePNG, { nope: 1, alsoNope: 2 })).stderr;

    // The same table, for a caller that would rather ask than guess.
    out['browser.spec.sdf'] = await api.browserSpec('sdf');
    out['browser.spec.keys'] = Object.fromEntries(await Promise.all(
      api.toolNames().map(async (t) => [t, Object.keys((await api.browserSpec(t)).options).join(' ')])));
    out['browser.flat.negated'] = (await api.browserTool('normals', heightPNG, { simd: false, normal: 'n.png', quiet: true })).ok;
    // Writing out a default that is already off is a no-op, not an error: only
    // a flag with a --no- form has one to send.
    const offByHand = await api.browserTool('sdf', shapePNG, { size: 32, spread: 6, json: false, quiet: true });
    out['browser.flat.falseIsOff'] = offByHand.ok && api.toBytes(offByHand.file).length === shell.written[name].length
      ? 'as if unset' : `DIFFERS — ${offByHand.stderr}`;
    out['browser.flat.badInputKey'] = await (async () => {
      try { await api.browserTool('sdf', { a: shapePNG }); return 'NO THROW'; } catch (e) { return e.message; }
    })();

    // base64 at every length mod 3, since that is where an encoder goes wrong.
    for (const n of [0, 1, 2, 3, 4, 5, 64]) {
      const bytes = randomBytes(n, 5 + n);
      out[`browser.base64.${n}`] = api.toBase64(bytes);
      out[`browser.base64.${n}.roundtrip`] = same(api.toBytes(api.toBase64(bytes)), bytes);
    }
  }
  return out;
}
