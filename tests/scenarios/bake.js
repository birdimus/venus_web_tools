// Golden scenarios for bake/lib and the baker's wasm: the two test pairs
// through every map (both spaces, both conventions, 8 and 16 bits, AO-class
// maps at a few rays), coverage, dilation, supersampling, seeds,
// cancellation, the cage, import of an OBJ, a GLB
// and an FBX (the latter in import.wasm and moved across), a venus .mesh
// through the Mesh Importer's reader, health, and the
// PNG writers. The numbers behind them (the heightfield's angular error, the
// cube's frames, wasm == native) are venus core/bake's tests.
import { tinyFBX, tinyFBXAscii, tinyGLB, tinyOBJ, randomBytes } from '../lib/harness.js';

const ALL = ['normal', 'height', 'ao', 'thickness', 'bent'];
const HF = { width: 64, height: 64, units: true, front: 0.5, back: 0.1, aoRays: 8, padding: 4 };
const CUBE = { width: 64, height: 48, units: true, front: 1, back: 0.2, aoRays: 8, padding: 2 };

function meshSummary(m) {
  return { vertices: m.vertices, triangles: m.triangles, format: m.format, ...m.arrays() };
}

function bakeSummary(res) {
  if (!res) return null;
  const maps = {};
  for (const [name, m] of Object.entries(res.maps)) maps[name] = { u16: m.u16, u8: m.u8 };
  return { maps, coverage: res.coverage, stats: res.stats };
}

async function caught(fn) {
  try { await fn(); return 'no error'; } catch (e) { return String(e.message || e); }
}

export async function run(api) {
  const out = {};
  for (const w of ['bake', 'import']) out[`${w}.wasm`] = api.wasmBytes(w);
  out['params.default'] = api.defaultParams();
  out['params.bits'] = [api.mapBits(['normal']), api.mapBits(ALL), api.mapBits(12)];

  const mod = await api.bake();
  const hf = mod.testPair('heightfield', 48);
  const cube = mod.testPair('cube');
  out['testgeo.heightfield.high'] = meshSummary(hf.high);
  out['testgeo.heightfield.low'] = meshSummary(hf.low);
  out['testgeo.cube.high'] = meshSummary(cube.high);
  out['testgeo.cube.low'] = meshSummary(cube.low);
  out['health.cube.low'] = cube.low.health(true);
  out['health.cube.high'] = cube.high.health(false);
  out['health.problem.cube.low'] = String(cube.low.problem(true));

  const hfHigh = mod.high(hf.high), hfLow = mod.low(hf.low);
  const cubeHigh = mod.high(cube.high), cubeLow = mod.low(cube.low);
  out['high.heightfield.info'] = hfHigh.info;
  // The packed BVH the GPU path uploads as it is.
  out['high.heightfield.packed'] = { nodes: hfHigh.nodes(), tris: hfHigh.tris(), triIds: hfHigh.triIds() };
  out['low.cube.info'] = cubeLow.info;
  out['low.cube.tangents'] = cubeLow.tangents();
  out['low.cube.smoothNormals'] = cubeLow.smoothNormals();

  // Every map on the heightfield, and the variations.
  const hfAll = (await api.run(mod, hfHigh, hfLow, { ...HF, maps: ALL })).res;
  out['hf.all'] = bakeSummary(hfAll);
  out['hf.all.undithered'] = (await api.run(mod, hfHigh, hfLow, { ...HF, maps: ALL }, { dither: false })).res.maps.normal.u8;
  out['hf.normal.dx'] = bakeSummary((await api.run(mod, hfHigh, hfLow, { ...HF, directx: true })).res);
  out['hf.normal.object'] = bakeSummary((await api.run(mod, hfHigh, hfLow, { ...HF, objectSpace: true })).res);
  out['hf.aa2'] = bakeSummary((await api.run(mod, hfHigh, hfLow, { ...HF, aa: 2, maps: ['normal', 'ao'] })).res);
  out['hf.ao.uniform'] = (await api.run(mod, hfHigh, hfLow, { ...HF, maps: ['ao'], aoUniform: true, aoCone: 120, aoLimit: 0.05, aoAtten: [1, 2, 0] })).res.maps.ao.u16;
  out['hf.ao.allowFull'] = (await api.run(mod, hfHigh, hfLow, { ...HF, maps: ['ao'], aoAllowFull: true, aoBias: 0.001 })).res.maps.ao.u16;
  out['hf.seed7'] = (await api.run(mod, hfHigh, hfLow, { ...HF, maps: ['ao'], seed: 7 })).res.maps.ao.u16;
  out['hf.fractions'] = bakeSummary((await api.run(mod, hfHigh, hfLow, { width: 32, height: 32, front: 0.18, back: 0.04 })).res);

  // The cube: tangent against object space, AO, conservative against centres, padding.
  out['cube.tangent'] = bakeSummary((await api.run(mod, cubeHigh, cubeLow, { ...CUBE, maps: ['normal', 'height', 'ao'] })).res);
  out['cube.object'] = bakeSummary((await api.run(mod, cubeHigh, cubeLow, { ...CUBE, objectSpace: true })).res);
  out['cube.centres'] = bakeSummary((await api.run(mod, cubeHigh, cubeLow, { ...CUBE, conservative: false, padding: 0 })).res);
  out['cube.rawProjection'] = bakeSummary((await api.run(mod, cubeHigh, cubeLow, { ...CUBE, smoothProjection: false, ignoreBackface: true })).res);

  // Cancellation: a result of null, and how far it got.
  const cancelled = await api.run(mod, hfHigh, hfLow, { ...HF, maps: ['normal'] }, { cancelAt: 0.3, stepRows: 8 });
  out['cancel.result'] = String(cancelled.res);
  out['cancel.progress'] = cancelled.progress;
  const whole = await api.run(mod, hfHigh, hfLow, { ...HF, maps: ['normal'] }, { stepRows: 13 });
  out['steps.progress'] = whole.progress;
  out['steps.sameBytes'] = JSON.stringify(Array.from(whole.res.maps.normal.u16)) === JSON.stringify(Array.from(hfAll.maps.normal.u16));

  // Split mode (the GPU path's wasm half): the CPU fill is the same bake, the
  // G-buffer and the kernel's uniform block are pinned, and the host's planes
  // land in AO, thickness, bent order.
  const sameMaps = (a, b) => {
    if (!a || !b) return 'MISSING';
    for (const name of Object.keys(b.maps)) {
      const x = a.maps[name].u16, y = b.maps[name].u16;
      if (x.length !== y.length || x.some((v, i) => v !== y[i])) return `DIFFERS in ${name}`;
    }
    if (a.coverage.some((v, i) => v !== b.coverage[i])) return 'DIFFERS in coverage';
    return JSON.stringify(a.stats) === JSON.stringify(b.stats) ? 'identical' : 'DIFFERS in stats';
  };
  const hfSplitParams = { ...HF, aa: 2, maps: ALL };
  const hfPlain = (await api.run(mod, hfHigh, hfLow, hfSplitParams)).res;
  const hfSplit = await api.runSplit(mod, hfHigh, hfLow, hfSplitParams, { samplesPerStrip: 2000 });
  out['split.hf.sameBytes'] = sameMaps(hfSplit.res, hfPlain);
  out['split.hf.strips'] = hfSplit.strips.map(s => `${s.y0}-${s.y1}`).join(' ');
  const cubeSplitParams = { ...CUBE, maps: ['ao', 'bent'], objectSpace: true };
  const cubeSplit = await api.runSplit(mod, cubeHigh, cubeLow, cubeSplitParams, { samplesPerStrip: 1024 });
  out['split.cube.sameBytes'] = sameMaps(cubeSplit.res, (await api.run(mod, cubeHigh, cubeLow, cubeSplitParams)).res);
  out['split.cube.gbuffer'] = cubeSplit.strips[1].gbuffer;
  out['split.cube.uniform'] = cubeSplit.strips[1].uniform;
  const constant = await api.runSplit(mod, hfHigh, hfLow, { ...HF, maps: ['ao', 'thickness', 'bent'], padding: 0 }, {
    samplesPerStrip: 4096,
    fill: ({ y0, y1 }) => {
      const n = 64 * (y1 - y0), planes = new Uint16Array(n * 5);
      planes.fill(1111, 0, n); planes.fill(2222, n, 2 * n);
      for (let i = 0; i < n; i++) planes.set([3333, 4444, 5555], 2 * n + i * 3);
      return planes;
    },
  });
  const m = constant.res.maps, hit = constant.res.coverage.findIndex(c => c === 1);
  out['split.put.order'] = [m.ao.u16[hit], m.thickness.u16[hit], ...m.bent.u16.slice(hit * 3, hit * 3 + 3)];
  out['split.put.rays'] = constant.res.stats.rays;
  out['split.put.wrongLength'] = await caught(() => api.runSplit(mod, hfHigh, hfLow, { ...HF, maps: ['ao'] }, { fill: () => new Uint16Array(3) }));

  // The cage: generate, validate, write and read back, bake through it.
  const cage = cubeLow.cageGenerate(0.5, 2);
  out['cage.generate'] = cage;
  out['cage.validate'] = cubeLow.cageValidate(cage, cubeHigh);
  out['cage.validate.short'] = cubeLow.cageValidate(cubeLow.cageGenerate(0.01, 0), cubeHigh);
  out['cage.validate.noHigh'] = cubeLow.cageValidate(cage, null, 10);
  const objText = mod.cageOBJ(cube.low, cage);
  out['cage.obj'] = objText;
  const cageMesh = mod.importMesh('cage.obj', api.utf8Encode(objText));
  const back = mod.cageFromMesh(cube.low, cageMesh);
  out['cage.roundTrip'] = back.every((v, i) => v === cage[i]);
  cageMesh.free();
  const cagedLow = mod.low(cube.low, cage);
  out['cage.low.info'] = cagedLow.info;
  out['cage.bake'] = bakeSummary((await api.run(mod, cubeHigh, cagedLow, { ...CUBE, front: 0.1, maps: ['normal', 'height'] })).res);
  cagedLow.free();

  // Import: OBJ (with and without normals), GLB, FBX in import.wasm moved across.
  const obj = mod.importMesh('cube.obj', api.utf8Encode(tinyOBJ()));
  out['import.obj'] = meshSummary(obj);
  out['import.obj.health'] = obj.health(true);
  const flat = mod.importMesh('flat.obj', api.utf8Encode(tinyOBJ({ normals: false })));
  out['import.obj.flat'] = meshSummary(flat);
  const glb = mod.importMesh('cube.glb', tinyGLB());
  out['import.glb'] = meshSummary(glb);
  out['import.glb.health'] = glb.health(true);
  out['import.sniffed'] = mod.importMesh('', tinyGLB()).format;
  const imp = await api.importer();
  const fbx = imp.importMesh('cube.fbx', tinyFBX());
  out['fixture.fbx'] = tinyFBX();
  out['import.fbx'] = meshSummary(fbx);
  out['import.fbx.health'] = fbx.health(true);
  const moved = mod.meshFrom(fbx.arrays());
  out['import.fbx.moved'] = meshSummary(moved);
  // A handle is a pointer into its own module: the other one refuses it.
  out['error.foreignMesh'] = await caught(() => mod.high(fbx));
  out['import.fbx.inBake'] = await caught(() => mod.importMesh('cube.fbx', tinyFBX()));
  out['import.garbage'] = await caught(() => mod.importMesh('x.glb', randomBytes(64, 5)));
  out['import.empty'] = await caught(() => mod.importMesh('x.obj', new Uint8Array(0)));
  // An imported mesh bakes: the GLB cube inside the test sphere.
  const glbLow = mod.low(glb);
  out['import.glb.bake'] = bakeSummary((await api.run(mod, cubeHigh, glbLow, { width: 32, height: 32, units: true, front: 1, back: 3, padding: 1 })).res);

  // loadMesh: the one loader the worker and the CLI share, each file through
  // the module that reads it. A venus .mesh is the OBJ cube exported by
  // mesh/mesh.wasm with Flip V (venus stores v down), read back by the
  // engine's loader and flipped up again, so its positions and UVs are the
  // OBJ's own (its normals come back octahedral, so they are not compared).
  const modules = { importer: () => api.importer(), reader: () => api.reader() };
  const cubeMesh = api.runMeshJob(await api.reader(), 'cube.obj', api.utf8Encode(tinyOBJ()), { flipV: true }).bytes;
  const loaded = {};
  for (const [name, bytes] of [['cube.obj', api.utf8Encode(tinyOBJ())], ['cube.glb', tinyGLB()], ['cube.fbx', tinyFBX()], ['cube-ascii.fbx', api.utf8Encode(tinyFBXAscii())], ['cube.mesh', cubeMesh]]) {
    loaded[name] = await api.loadMesh(mod, name, bytes, modules);
  }
  out['load.formats'] = Object.fromEntries(Object.entries(loaded).map(([n, l]) => [n, l.format]));
  out['load.mesh'] = meshSummary(loaded['cube.mesh'].mesh);
  out['load.mesh.health'] = loaded['cube.mesh'].mesh.health(true);
  const placed = (m) => {
    const p = m.positions(), t = m.uvs(), keys = new Set();
    for (let v = 0; v < m.vertices; v++) keys.add([p[v * 3], p[v * 3 + 1], p[v * 3 + 2], t[v * 2], t[v * 2 + 1]].map(x => x.toFixed(6)).join(','));
    return [...keys].sort().join(' ');
  };
  out['load.mesh.uvsAreTheOBJs'] = placed(loaded['cube.mesh'].mesh) === placed(loaded['cube.obj'].mesh) ? 'the OBJ\'s positions and UVs' : 'DIFFER';
  // Sniffed by its bytes: the browser's flat call passes a mesh without a name.
  out['load.mesh.sniffed'] = (await api.loadMesh(mod, '', cubeMesh, modules)).format;
  out['load.fbx.ascii.sniffed'] = (await api.loadMesh(mod, '', api.utf8Encode(tinyFBXAscii()), modules)).format;
  out['load.fbx.ascii.asBinary'] = meshSummary(loaded['cube-ascii.fbx'].mesh).positions.every((v, i) => v === loaded['cube.fbx'].mesh.positions()[i]) ? 'the binary cube' : 'DIFFERS';
  out['load.mesh.v1'] = await caught(() => api.loadMesh(mod, 'old.mesh', api.utf8Encode('MESH\0\0\0\0'), modules));
  out['load.garbage'] = await caught(() => api.loadMesh(mod, 'x.glb', randomBytes(64, 5), modules));
  out['load.empty'] = await caught(() => api.loadMesh(mod, 'x.obj', new Uint8Array(0), modules));
  const meshLow = mod.low(loaded['cube.mesh'].mesh);
  out['load.mesh.bake'] = bakeSummary((await api.run(mod, cubeHigh, meshLow, { width: 32, height: 32, units: true, front: 1, back: 3, padding: 1 })).res);
  for (const m of [obj, flat, glb, fbx, moved, glbLow, meshLow, ...Object.values(loaded).map(l => l.mesh)]) m.free();

  // PNGs of a map (stored zlib under jsc).
  const n = hfAll.maps.normal, h = hfAll.maps.height;
  out['png.normal8'] = await api.encodePNG8(64, 64, 3, n.u8);
  out['png.height16'] = await api.encodePNG16(64, 64, 1, h.u16);
  out['png.normal16'] = await api.encodePNG16(64, 64, 3, n.u16);

  // Refusals.
  out['error.params'] = await caught(() => mod.newJob(hfHigh, hfLow, { width: 0 }));
  out['error.aa'] = await caught(() => mod.newJob(hfHigh, hfLow, { aa: 3 }));
  out['error.map'] = await caught(() => mod.newJob(hfHigh, hfLow, { maps: ['glow'] }));
  out['error.cage'] = await caught(() => mod.cageFromMesh(cube.low, hf.low));
  out['error.cageLength'] = await caught(() => mod.low(cube.low, new Float32Array(3)));

  for (const x of [hfHigh, hfLow, cubeHigh, cubeLow, hf.high, hf.low, cube.high, cube.low]) x.free();
  return out;
}
