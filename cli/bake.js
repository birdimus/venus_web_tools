// nyx bake — the Texture Baker (/bake/) without a browser.
//
// Same modules as the page: bake/lib/bake-job.js drives bake.wasm (OBJ and
// glTF import, the baker), and import.wasm reads FBX; the maps go out through
// shared/png.js. The defaults are the page's controls, so a default run
// writes the bytes the page's Normal download writes. venus-mesh-tool bake
// (venus_engine mesh_tool) takes the same flags natively, on every core.

import { createBake, createImporter, loadMesh, runBakeJob, MAP_NAMES, CHANNELS } from '../bake/lib/bake-job.js';
import { createMesh } from '../mesh/lib/mesh-job.js';
import { parseArgs, UsageError } from './lib/args.js';
import { writePNG8, writePNG16 } from './lib/pngio.js';
import { joinPath, baseName } from './lib/runtime.js';

export const spec = {
  usage: 'nyx bake <high> <low> [options]',
  summary: 'Normal, height, ambient occlusion, thickness and bent-normal maps of a high mesh, on a low mesh\'s UVs.',
  positional: [
    { name: 'high', required: true, help: 'the detailed mesh: OBJ, glTF, GLB, FBX or venus .mesh' },
    { name: 'low', required: true, help: 'the mesh the maps are for, with UVs; names the outputs' },
  ],
  options: {
    cage: { type: 'string', def: null, value: 'file', help: 'cage mesh: the low mesh\'s triangles, in order, pushed out' },
    'out-dir': { type: 'string', def: '.', value: 'dir', help: 'where <low>-<map>.png land' },
    normal: { type: 'flag', def: false, help: 'bake the normal map (the one baked when no map is named)' },
    height: { type: 'flag', def: false, help: 'bake the height map: -back to +front as 0 to 1' },
    ao: { type: 'flag', def: false, help: 'bake ambient occlusion' },
    thickness: { type: 'flag', def: false, help: 'bake thickness: occlusion cast inward' },
    bent: { type: 'flag', def: false, help: 'bake the bent normal: the mean unoccluded direction' },
    all: { type: 'flag', def: false, help: 'bake every map' },
    size: { type: 'string', def: '1024', value: 'n|WxH', help: 'output size in texels, up to 8192' },
    aa: { type: 'choice', def: '1', choices: ['1', '2', '4'], help: 'samples per texel axis' },
    padding: { type: 'int', def: 12, min: 0, max: 256, help: 'texels the islands are dilated by' },
    bits: { type: 'choice', def: '8', choices: ['8', '16'], help: 'PNG bit depth' },
    dither: { type: 'flag', def: true, neg: true, help: 'ordered 4×4 dither for 8-bit output' },
    front: { type: 'number', def: 0.02, min: 0, help: 'how far outside the low surface a ray starts' },
    back: { type: 'number', def: 0.02, min: 0, help: 'how far inside the low surface a ray still finds the high mesh' },
    units: { type: 'flag', def: false, help: 'front, back, --ao-bias and --ao-limit in mesh units, not fractions of the low mesh\'s diagonal' },
    space: { type: 'choice', def: 'tangent', choices: ['tangent', 'object'], help: 'normal and bent-normal space' },
    convention: { type: 'choice', def: 'gl', choices: ['gl', 'dx'], help: 'tangent-space green: up (OpenGL) or down (DirectX)' },
    'smooth-projection': { type: 'flag', def: true, neg: true, help: 'cast along normals averaged across hard edges' },
    conservative: { type: 'flag', def: true, neg: true, help: 'bake every texel a UV triangle touches, not only covered centres' },
    'ignore-backface': { type: 'flag', def: false, help: 'rays pass through high triangles facing away from them' },
    'ao-rays': { type: 'int', def: 64, min: 1, max: 4096, help: 'hemisphere rays per sample, for AO, thickness and bent normals' },
    'ao-uniform': { type: 'flag', def: false, help: 'uniform directions instead of cosine-weighted' },
    'ao-cone': { type: 'number', def: 162, min: 1, max: 180, help: 'full angle the rays spread over, in degrees' },
    'ao-bias': { type: 'number', def: 0, min: 0, help: 'ray origin offset along the normal' },
    'ao-limit': { type: 'number', def: 0.1, min: 0, help: 'longest occluding ray; 0 for the whole scene' },
    'ao-atten': { type: 'list', def: [1, 0, 0], length: 3, min: 0, help: 'an occluder at distance d weighs 1 / (a0 + a1 d + a2 d²), at most 1' },
    'ao-allow-100': { type: 'flag', def: false, help: 'let a texel reach black (off keeps one ray\'s worth of light)' },
    seed: { type: 'int', def: 0, min: 0, max: 4294967295, help: 'sampling seed; 0 derives one from the other settings' },
    json: { type: 'flag', def: false, help: 'print the summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no progress or mesh warnings on stderr' },
  },
  notes: [
    'Distances are fractions of the low mesh\'s bounding-box diagonal unless --units: 0.02 is 2%, the page\'s default. With a cage, rays start front beyond the cage and run in past the low surface by back.',
    'Tangent space is MikkTSpace on the low mesh as loaded; a renderer decodes with B = sign · cross(N, T) from the interpolated, unnormalised N and T.',
    'A venus .mesh (nyx mesh\'s output) bakes as the engine loads it, its v flipped back up on the way in: venus stores v down, the baker works v up.',
    'glTF\'s UVs are flipped on import so every format bakes with v up: PNG row 0 is v = 1.',
  ],
  examples: [
    'nyx bake rock_high.obj rock_low.obj',
    'nyx bake rock_high.obj rock_low.obj --all --size 2048 --ao-rays 128',
    'nyx bake statue.glb statue_low.glb --cage statue_cage.obj --convention dx --bits 16',
    'nyx bake hi.fbx lo.fbx --normal --ao --front 0.5 --back 0.1 --units',
  ],
};

function parseSize(text) {
  const m = /^(\d+)(?:x(\d+))?$/.exec(String(text).trim());
  if (!m) throw new UsageError(`--size wants n or WxH, got "${text}"`);
  const w = +m[1], h = m[2] === undefined ? w : +m[2];
  if (w < 1 || h < 1 || w > 8192 || h > 8192) throw new UsageError('--size must be between 1 and 8192 on each side');
  return [w, h];
}

// The page's params, from the flags.
export function paramsFrom(opts) {
  const maps = opts.all ? MAP_NAMES.slice() : MAP_NAMES.filter(m => opts[m]);
  if (!maps.length) maps.push('normal');
  const [width, height] = parseSize(opts.size);
  return {
    width, height, aa: +opts.aa, padding: opts.padding, maps,
    objectSpace: opts.space === 'object', directx: opts.convention === 'dx', units: opts.units,
    front: opts.front, back: opts.back,
    smoothProjection: opts['smooth-projection'], conservative: opts.conservative, ignoreBackface: opts['ignore-backface'],
    aoRays: opts['ao-rays'], aoUniform: opts['ao-uniform'], aoCone: opts['ao-cone'],
    aoBias: opts['ao-bias'], aoLimit: opts['ao-limit'], aoAtten: opts['ao-atten'], aoAllowFull: opts['ao-allow-100'],
    seed: opts.seed,
  };
}

export async function run(io, argv) {
  const { positional, opts } = parseArgs(spec, argv);
  const [highPath, lowPath] = positional;
  const params = paramsFrom(opts);
  const say = (text) => { if (!opts.quiet) io.err(text); };

  const bake = await createBake(io.readBinary(joinPath(io.root, 'bake/bake.wasm')));
  // import.wasm (FBX) and mesh/mesh.wasm (a venus .mesh) are read when a file needs them.
  let importer = null, reader = null;
  const modules = {
    importer: async () => (importer ??= await createImporter(io.readBinary(joinPath(io.root, 'bake/import.wasm')))),
    reader: async () => (reader ??= await createMesh(io.readBinary(joinPath(io.root, 'mesh/mesh.wasm')))),
  };
  const load = async (path) => {
    const bytes = io.readBinary(path);
    try { return (await loadMesh(bake, path, bytes, modules)).mesh; }
    catch (e) { throw new Error(`${path}: ${String(e.message || e).replace(/^(?:bake|mesh): /, '')}`); }
  };

  const started = Date.now();
  const highMesh = await load(highPath);
  let lowMesh;
  try { lowMesh = await load(lowPath); } catch (e) { highMesh.free(); throw e; }
  let cage = null, high = null, low = null;
  try {
    const lowProblem = lowMesh.problem(true);
    if (lowProblem) say(`${lowPath}: ${lowProblem}`);
    if (opts.cage) {
      const cageMesh = await load(opts.cage);
      try { cage = bake.cageFromMesh(lowMesh, cageMesh); } finally { cageMesh.free(); }
    }
    high = bake.high(highMesh);
    low = bake.low(lowMesh, cage);
    let lastPercent = -1;
    const result = await runBakeJob(bake, high, low, params, {
      yieldFn: () => Promise.resolve(),
      dither: opts.dither,
      onProgress: (done, total) => {
        const percent = Math.floor(done / total * 10) * 10;
        if (percent > lastPercent) { lastPercent = percent; say(`baking ${percent}% · row ${done} of ${total}`); }
      },
    });
    const elapsed = (Date.now() - started) / 1000;

    const stem = baseName(lowPath), outputs = [], bits = +opts.bits;
    for (const name of params.maps) {
      const path = joinPath(opts['out-dir'], `${stem}-${name}.png`), m = result.maps[name];
      const bytes = bits === 16
        ? await writePNG16(io, path, result.width, result.height, CHANNELS[name], m.u16)
        : await writePNG8(io, path, result.width, result.height, CHANNELS[name], m.u8);
      outputs.push({ path, bytes });
    }

    const s = result.stats, texels = result.width * result.height;
    const summary = {
      tool: 'bake', high: highPath, low: lowPath, cage: opts.cage || null,
      width: result.width, height: result.height, maps: params.maps, bits,
      highTriangles: high.info.triangles, lowTriangles: low.info.triangles, diagonal: low.info.diagonal,
      front: s.front, back: s.back, seed: s.seed, rays: s.rays,
      texelsHit: s.texelsHit, texelsMissed: s.texelsMissed, overlaps: s.overlaps,
      heightMin: s.heightMin, heightMax: s.heightMax, outputs, seconds: +elapsed.toFixed(2),
    };
    if (opts.json) io.out(JSON.stringify(summary, null, 2));
    else {
      const missed = s.texelsMissed ? `, ${s.texelsMissed} texels missed (${(100 * s.texelsMissed / texels).toFixed(1)}%)` : '';
      io.out(`${stem} · ${params.maps.join(', ')} · ${result.width}×${result.height} · ${bits}-bit · ${high.info.triangles} high triangles${missed} · ${elapsed.toFixed(2)}s`);
      for (const f of outputs) io.out(`  ${f.path}`);
      if (!s.texelsHit) io.err('nothing was hit: check the UVs, raise --front and --back, or use a cage');
    }
    return summary;
  } finally {
    if (low) low.free();
    if (high) high.free();
    lowMesh.free();
    highMesh.free();
  }
}
