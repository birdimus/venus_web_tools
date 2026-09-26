// ico mesh — the Mesh Importer (/mesh/) without a browser.
//
// Same modules as the page: mesh/lib/mesh-job.js drives mesh.wasm, which is
// venus-mesh-tool's own import and export code (venus_engine
// core/mesh_import and engine/mesh_export) behind a C ABI. The defaults are
// the page's controls, and the bytes are venus-mesh-tool's for the same file
// and settings: the golden suite holds all three to each other.

import { createMesh, defaultParams } from '../mesh/lib/mesh-job.js';
import { parseAxes, formatAxes, PRESETS } from '../mesh/lib/axes.js';
import { parseArgs, UsageError } from './lib/args.js';
import { baseName, joinPath } from './lib/runtime.js';

const FLIP_YZ = PRESETS.find(p => p.id === 'zup').axes;

export const spec = {
  usage: 'ico mesh <file> [options]',
  summary: 'An FBX, OBJ, glTF or GLB into a venus .mesh: MikkTSpace tangents, the engine\'s vertex format, byte-identical to venus-mesh-tool.',
  positional: [
    { name: 'file', required: true, help: 'the mesh: OBJ, FBX 7.x (binary or ASCII), glTF (buffers inside) or GLB' },
  ],
  options: {
    out: { type: 'string', def: null, value: 'file', help: 'where the .mesh lands (default <file>.mesh in the current directory)' },
    scale: { type: 'number', def: 1, min: 0, help: 'uniform scale on positions (Unreal FBX: 0.01)' },
    axes: { type: 'string', def: 'x y z', value: 'x y z', help: 'a signed permutation of the file\'s axes: venus.x, .y, .z in turn, "-y z -x" for Unreal\'s FBX' },
    'flip-yz': { type: 'flag', def: false, help: 'the "x z -y" preset (Z-up to Y-up), venus-mesh-tool\'s flip_yz' },
    'flip-winding': { type: 'flag', def: false, help: 'reverse every triangle (generated normals follow)' },
    'flip-v': { type: 'flag', def: false, help: 'v → 1 − v on every UV set' },
    'generate-normals': { type: 'flag', def: true, neg: true, help: 'flat normals where the file has none' },
    mesh: { type: 'string', def: '0', value: 'name|index', help: 'which FBX geometry, by index or by name' },
    'bake-transform': { type: 'flag', def: false, help: 'apply the owner model\'s world transform to an FBX geometry (its model chain with pivots and pre/post rotation, then the geometric transform)' },
    json: { type: 'flag', def: false, help: 'print the summary as JSON on stdout' },
    quiet: { type: 'flag', def: false, help: 'no mesh warnings on stderr' },
  },
  notes: [
    'Axes: "x z -y" means venus.x = in.x, venus.y = in.z, venus.z = -in.y; each of x, y and z once, "-" for a flip.',
    'OBJ and FBX store V up and venus samples V down: --flip-v for sources not already in venus space. glTF stores V down already. Unreal FBX is meant with --scale 0.01 --flip-winding --flip-v.',
    'Tangents are always MikkTSpace on uv0, vertices split where corners disagree. uv2–uv5 are stored as f16; a skinned mesh drops uv4 and uv5.',
    'Byte-identical to venus-mesh-tool for the same file and settings. --bake-transform applies the owner model\'s world transform (pivots, pre- and post-rotation, the geometric transform) in f64 before scale and axes; a mirroring transform reverses the triangles. Bind poses are left as stored.',
  ],
  examples: [
    'ico mesh dog.fbx --scale 0.1',
    'ico mesh rock.obj --flip-yz --flip-v --out content/rock.mesh',
    'ico mesh door.fbx --axes "-y z -x" --scale 0.01 --flip-winding --flip-v',
    'ico mesh scene.fbx --mesh Door_01 --json',
  ],
};

// The page's params, from the flags. The conflicts and messages are
// venus-mesh-tool's config.rs and options.rs, word for word.
export function paramsFrom(opts, given = new Set()) {
  if (!(opts.scale > 0) || !Number.isFinite(opts.scale)) throw new UsageError(`scale must be positive and finite, got ${opts.scale}`);
  let axes = opts.axes;
  if (opts['flip-yz']) {
    if (given.has('axes')) throw new UsageError('\'axes\' and \'flip_yz: true\' are mutually exclusive (flip_yz is the alias for axes: "x z -y")');
    axes = FLIP_YZ;
  }
  try { axes = formatAxes(parseAxes(axes)); } catch (e) { throw new UsageError(e.message); }
  return {
    scale: opts.scale,
    axes,
    flipWinding: opts['flip-winding'],
    flipV: opts['flip-v'],
    generateNormals: opts['generate-normals'],
    mesh: /^\d+$/.test(opts.mesh) ? +opts.mesh : opts.mesh,
    bakeTransform: opts['bake-transform'],
  };
}

const strip = (e) => String(e && e.message || e).replace(/^mesh: /, '');

export async function run(io, argv) {
  const { positional, opts, given } = parseArgs(spec, argv);
  const [path] = positional;
  const params = paramsFrom(opts, given);
  const say = (text) => { if (!opts.quiet) io.err(text); };

  const mod = await createMesh(io.readBinary(joinPath(io.root, 'mesh/mesh.wasm')));
  const bytes = io.readBinary(path);
  const started = Date.now();
  let source;
  try { source = mod.open(path, bytes); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
  try {
    const info = source.info;
    for (const w of info.warnings) say(`${path}: ${w}`);
    // --mesh by name: the geometry list is the source's.
    if (typeof params.mesh === 'string') {
      const i = info.geometries.findIndex(g => g.name === params.mesh);
      if (i < 0) throw new Error(`${path}: no geometry called "${params.mesh}" (it has: ${info.geometries.map(g => g.name).join(', ')})`);
      params.mesh = i;
    }
    let exported;
    try { exported = source.export(params); } catch (e) { throw new Error(`${path}: ${strip(e)}`); }
    for (const w of exported.warnings) say(`${path}: ${w}`);
    if (exported.problem) say(`${path}: ${exported.problem}`);
    // Read it back with the engine's loader: what was written is what loads.
    const file = mod.openFile(exported.bytes);
    const bounds = file.bounds();
    file.free();

    const outPath = opts.out || `${baseName(path)}.mesh`;
    io.writeBinary(outPath, exported.bytes);
    const elapsed = (Date.now() - started) / 1000;
    const r = exported.report, stem = baseName(path);
    const summary = {
      tool: 'mesh', input: path, output: outPath, format: info.format,
      geometry: { index: params.mesh, name: (info.geometries[params.mesh] || {}).name || null, of: info.geometries.length },
      params: r.params,
      vertices: r.vertices, indices: r.indices, triangles: r.triangles, bones: r.bones, indexWidth: r.indexWidth,
      split: r.split, reversed: r.reversed,
      droppedUvSets: r.droppedUvSets, droppedColorSets: r.droppedColorSets, droppedUv45: r.droppedUv45,
      normalsGenerated: r.normalsGenerated, defaultedLookups: r.defaultedLookups,
      health: exported.health, problem: exported.problem, bounds,
      bytes: exported.bytes.length, seconds: +elapsed.toFixed(2),
    };
    if (opts.json) io.out(JSON.stringify(summary, null, 2));
    else {
      io.out(`${stem} · ${r.vertices} vertices · ${r.triangles} tris · ${r.bones} bones · u${r.indexWidth} · ${exported.bytes.length} bytes · ${elapsed.toFixed(2)}s`);
      io.out(`  ${outPath}`);
    }
    return summary;
  } finally { source.free(); }
}
