// The texture baker as a wasm job: bake/bake.wasm is venus-bake (venus_engine
// core/bake) behind the C ABI of core/bake_wasm, with OBJ and glTF import;
// bake/import.wasm has the same import exports with FBX, and is fetched only
// when an FBX arrives; a venus .mesh comes in through the Mesh Importer's
// reader (mesh/mesh.wasm, mesh/lib/mesh-job.js), fetched only when one does.
// `loadMesh` is the one loader the worker and `nyx bake` share. No fetch
// here: the caller supplies the module bytes, so the same code runs under jsc.
//
// A mesh is a handle over positions, normals, UVs (v up: glTF is flipped on
// import, and so is a .mesh, because venus stores v down) and triangles. A high mesh is its BVH; a low mesh its MikkTSpace
// frames and projection normals, and optionally a cage. A job bakes STEP_ROWS
// rows per step; its last step dilates and fills. Results are 16-bit planes
// and, on request, 8-bit ones with /normals/' 4×4 Bayer dither.

import { instantiateCABI, utf8Encode, utf8Decode } from '../../shared/cabi.js';
import { isMeshFile } from '../../mesh/lib/mesh-job.js';

export const PARAMS_SIZE = 64;
export const MAP_NAMES = ['normal', 'height', 'ao', 'thickness', 'bent'];
export const MAP_BITS = { normal: 1, height: 2, ao: 4, thickness: 8, bent: 16 };
export const CHANNELS = { normal: 3, height: 1, ao: 1, thickness: 1, bent: 3 };
export const FORMATS = ['made', 'obj', 'fbx', 'gltf'];
export const COVERAGE = ['outside', 'hit', 'missed'];
export const CAGE_STATUS = ['ok', 'inside', 'tangential', 'behind'];
export const STEP_ROWS = 8;
export const ERRORS = {
  1: 'the mesh\'s arrays disagree or an index is out of range',
  2: 'the cage does not match the low mesh\'s triangles',
  3: 'a parameter is out of range',
  4: 'the job has finished',
  5: 'a strip is waiting for its hemisphere maps, or none is',
};
// f32 per sample in a split job's G-buffer (venus_bake::bake::GSAMPLE): the
// hit's position, shading and geometric normals, the low frame n and t, and
// its sign (0: no hit).
export const GSAMPLE = 16;
const FLAGS = {
  objectSpace: 1, directx: 2, units: 4, smoothProjection: 8,
  conservative: 16, ignoreBackface: 32, aoUniform: 64, aoAllowFull: 128,
};
const defaultYield = () => new Promise(r => setTimeout(r, 0));

// The page's controls. Distances are fractions of the low mesh's bounding
// diagonal unless `units`.
export function defaultParams() {
  return {
    width: 1024, height: 1024, aa: 1, padding: 12, maps: ['normal'],
    objectSpace: false, directx: false, units: false, front: 0.02, back: 0.02,
    smoothProjection: true, conservative: true, ignoreBackface: false,
    aoRays: 64, aoUniform: false, aoCone: 162, aoBias: 0, aoLimit: 0.1, aoAtten: [1, 0, 0], aoAllowFull: false,
    seed: 0,
  };
}

// `maps` as names or a bit mask, to the mask.
export function mapBits(maps) {
  if (typeof maps === 'number') return maps;
  let bits = 0;
  for (const m of maps) {
    if (!(m in MAP_BITS)) throw new Error(`bake: no map called ${m}`);
    bits |= MAP_BITS[m];
  }
  return bits;
}

// utf8Encode / utf8Decode live in shared/cabi.js; re-exported for the tests and the CLI.
export { utf8Encode, utf8Decode };

// Whether a file goes to import.wasm: bake.wasm reads OBJ and glTF itself.
// By name, or by the binary magic, or by an ASCII file's header comment or
// FBXHeaderExtension near the top (the same rule as venus's Format::sniff).
export function isFBX(name, bytes) {
  if (/\.fbx$/i.test(name || '')) return true;
  if (!bytes || bytes.length < 5) return false;
  const head = String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, 4096)));
  return head.startsWith('Kaydara FBX Binary') || head.startsWith('; FBX') || head.includes('FBXHeaderExtension');
}

// A file into a bake module: OBJ and glTF directly, an FBX through
// import.wasm, a venus .mesh through mesh/mesh.wasm's reader. `importer()`
// and `reader()` give those modules (createImporter here, createMesh in
// mesh/lib/mesh-job.js) when first asked, so neither loads until its file
// arrives. { mesh, format }: one of FORMATS, or 'mesh'.
export async function loadMesh(bake, name, bytes, { importer, reader }) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let mesh, format;
  if (isMeshFile(name, u)) {
    const file = (await reader()).openFile(u);
    try { mesh = bake.meshFromVenus(file.arrays()); } finally { file.free(); }
    format = 'mesh';
  } else if (isFBX(name, u)) {
    const fbx = (await importer()).importMesh(name, u);
    try { mesh = bake.meshFrom(fbx.arrays()); } finally { fbx.free(); }
    format = 'fbx';
  } else {
    mesh = bake.importMesh(name, u);
    format = mesh.format;
  }
  // An unknown file reads as an OBJ with nothing in it.
  if (!mesh.triangles) { mesh.free(); throw new Error('bake: no triangles: not a mesh, or an empty one'); }
  return { mesh, format };
}

// The shared part of both modules: memory, errors (shared/cabi.js) and the
// import exports.
async function instantiate(wasmBytes) {
  const m = await instantiateCABI(wasmBytes, 'bake');
  const { E, heap, withScratch, lastError, f32, f64s, owner } = m;

  function wrapMesh(handle) {
    const vertices = E.bake_mesh_vertices(handle), triangles = E.bake_mesh_triangles(handle);
    const format = FORMATS[E.bake_mesh_format(handle)] || 'made';
    const mesh = {
      owner,
      get handle() { return handle; },
      vertices, triangles, format,
      positions: () => f32(E.bake_mesh_positions(handle), vertices * 3),
      normals: () => f32(E.bake_mesh_normals(handle), vertices * 3),
      uvs: () => f32(E.bake_mesh_uvs(handle), vertices * 2),
      indices: () => { const p = E.bake_mesh_indices(handle); return new Uint32Array(heap().buffer.slice(p, p + triangles * 12)); },
      arrays() { return { positions: mesh.positions(), normals: mesh.normals(), uvs: mesh.uvs(), indices: mesh.indices() }; },
      // Nine figures; `uv` adds the UV ones (a high mesh's UVs play no part).
      health(uv = true) {
        const h = f64s(p => E.bake_mesh_health(handle, uv ? 1 : 0, p), 9);
        if (!h) throw new Error(`bake: ${lastError() || 'no health for this mesh'}`);
        return {
          vertices: h[0], triangles: h[1], degenerate: h[2], woundAgainstNormals: h[3], uvChecked: h[4] !== 0,
          zeroUvArea: h[5], outsideUnitSquare: h[6], uvIslands: h[7], uvOverlap: h[8],
        };
      },
      // The drop card's line, or null when the mesh is clean.
      problem(uv = true) {
        const len = E.bake_mesh_problem(handle, uv ? 1 : 0, 0, 0);
        if (!len) return null;
        return withScratch(len, p => { E.bake_mesh_problem(handle, uv ? 1 : 0, p, len); return utf8Decode(heap().slice(p, p + len)); });
      },
      free() { if (handle) { E.bake_mesh_free(handle); handle = 0; } },
    };
    return mesh;
  }

  // A mesh file: its name picks the format (else the bytes do).
  function importMesh(name, bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!u.length) throw new Error('bake: empty file');
    const nameBytes = utf8Encode(name || '');
    const handle = withScratch(nameBytes.length, np => withScratch(u.length, bp => {
      heap().set(nameBytes, np);
      heap().set(u, bp);
      return E.bake_import(np, nameBytes.length, bp, u.length);
    }));
    if (!handle) throw new Error(`bake: ${lastError() || 'import failed'}`);
    return wrapMesh(handle);
  }

  // A mesh from arrays (another module's import, or the page's own).
  function meshFrom({ positions, normals, uvs, indices }) {
    const vertices = positions.length / 3, triangles = indices.length / 3;
    const handle = E.bake_mesh_new(vertices, triangles);
    if (!handle) throw new Error(`bake: ${lastError() || 'out of memory'}`);
    new Float32Array(E.memory.buffer, E.bake_mesh_positions(handle), vertices * 3).set(positions);
    new Float32Array(E.memory.buffer, E.bake_mesh_normals(handle), vertices * 3).set(normals || new Float32Array(vertices * 3));
    new Float32Array(E.memory.buffer, E.bake_mesh_uvs(handle), vertices * 2).set(uvs || new Float32Array(vertices * 2));
    new Uint32Array(E.memory.buffer, E.bake_mesh_indices(handle), triangles * 3).set(indices);
    return wrapMesh(handle);
  }

  // A venus .mesh's decoded arrays (mesh/lib/mesh-job.js `arrays()`) into
  // this module. Venus stores v down and the baker works v up, so v becomes
  // 1 − v on the way in, as glTF's does on import.
  function meshFromVenus({ positions, normals, uvs, indices }) {
    const up = uvs ? Float32Array.from(uvs) : null;
    if (up) for (let i = 1; i < up.length; i += 2) up[i] = 1 - up[i];
    return meshFrom({ positions, normals, uvs: up, indices });
  }

  return { ...m, wrapMesh, importMesh, meshFrom, meshFromVenus };
}

// bake/import.wasm: the import exports alone (with FBX).
export async function createImporter(wasmBytes) {
  const m = await instantiate(wasmBytes);
  return { importMesh: m.importMesh, meshFrom: m.meshFrom };
}

// bake/bake.wasm (or bake-simd.wasm): import (OBJ, glTF) and the baker.
export async function createBake(wasmBytes) {
  const m = await instantiate(wasmBytes);
  const { E, heap, withScratch, lastError, f32, f64s, owner, own, wrapMesh } = m;
  if (E.bake_params_size() !== PARAMS_SIZE) throw new Error(`bake.wasm params are ${E.bake_params_size()} bytes, expected ${PARAMS_SIZE}`);

  // The two test pairs as meshes: 'heightfield' (an n × n grid over a quad)
  // or 'cube' (a sphere over a cube).
  function testPair(which, n = 96) {
    const [h, l] = withScratch(8, p => {
      if (!E.bake_testgeo(which === 'cube' ? 1 : 0, n, p)) throw new Error('bake: no such test pair');
      return Array.from(new Uint32Array(heap().buffer, p, 2));
    });
    return { high: wrapMesh(h), low: wrapMesh(l) };
  }

  function high(mesh) {
    let handle = E.bake_high_new(own(mesh));
    if (!handle) throw new Error(`bake: ${lastError() || 'high mesh rejected'}`);
    const i = f64s(p => E.bake_high_info(handle, p), 4);
    const info = { triangles: i[0], nodes: i[1], depth: i[2], diagonal: i[3] };
    return {
      owner,
      get handle() { return handle; },
      info,
      // The packed BVH, copied out for the GPU: 32-byte nodes (min, a, max, b),
      // nine floats per slot (v0, e1, e2) and each slot's mesh triangle.
      nodes: () => heap().slice(E.bake_high_nodes(handle), E.bake_high_nodes(handle) + info.nodes * 32),
      tris: () => f32(E.bake_high_tris(handle), info.triangles * 9),
      triIds: () => { const p = E.bake_high_tri_ids(handle); return new Uint32Array(heap().buffer.slice(p, p + info.triangles * 4)); },
      free() { if (handle) { E.bake_high_free(handle); handle = 0; } },
    };
  }

  // cage: null, or three floats per low vertex.
  function low(mesh, cage = null) {
    const vertices = mesh.vertices;
    if (cage && cage.length !== vertices * 3) throw new Error(`bake: the cage has ${cage.length / 3} positions, the low mesh ${vertices} vertices`);
    const mh = own(mesh);
    let handle = cage
      ? withScratch(vertices * 12, p => { new Float32Array(heap().buffer, p, vertices * 3).set(cage); return E.bake_low_new(mh, p); })
      : E.bake_low_new(mh, 0);
    if (!handle) throw new Error(`bake: ${lastError() || 'low mesh rejected'}`);
    const i = f64s(p => E.bake_low_info(handle, p), 5);
    const info = { vertices: i[0], triangles: i[1], diagonal: i[2], reversed: i[3], cageReach: i[4] };
    return {
      owner,
      get handle() { return handle; },
      info,
      // Four floats per corner: the frames the bake encodes in (the preview decodes with them).
      tangents: () => f32(E.bake_low_tangents(handle), info.triangles * 12),
      smoothNormals: () => f32(E.bake_low_smooth_normals(handle), info.vertices * 3),
      // A cage `distance` (mesh units) out along the smooth normals, relaxed `relax` times.
      cageGenerate(distance, relax = 2) {
        return withScratch(info.vertices * 12, p => {
          if (!E.bake_cage_generate(handle, distance, relax, p)) throw new Error('bake: cage generation failed');
          return f32(p, info.vertices * 3);
        });
      },
      // One status per cage vertex (CAGE_STATUS). `highObj` is a high() object
      // (its BVH answers the inside test); null skips that test.
      cageValidate(cagePositions, highObj = null, maxAngle = 75) {
        return withScratch(info.vertices * 12, cp => withScratch(info.vertices, op => {
          new Float32Array(heap().buffer, cp, info.vertices * 3).set(cagePositions);
          if (!E.bake_cage_validate(handle, cp, highObj ? own(highObj) : 0, maxAngle, op)) throw new Error('bake: cage validation failed');
          return heap().slice(op, op + info.vertices);
        }));
      },
      free() { if (handle) { E.bake_low_free(handle); handle = 0; } },
    };
  }

  // A cage from a mesh with the low mesh's triangles in the same order.
  function cageFromMesh(lowMesh, cageMesh) {
    return withScratch(lowMesh.vertices * 12, p => {
      if (!E.bake_cage_from_mesh(own(lowMesh), own(cageMesh), p)) throw new Error(`bake: ${lastError() || 'cage rejected'}`);
      return f32(p, lowMesh.vertices * 3);
    });
  }

  // The cage as OBJ text with the low mesh's UVs, normals and triangles.
  function cageOBJ(lowMesh, cagePositions) {
    return withScratch(lowMesh.vertices * 12, cp => withScratch(4, lp => {
      new Float32Array(heap().buffer, cp, lowMesh.vertices * 3).set(cagePositions);
      const tp = E.bake_cage_obj(own(lowMesh), cp, lp);
      if (!tp) throw new Error('bake: no cage text');
      const len = new Uint32Array(heap().buffer, lp, 1)[0];
      return utf8Decode(heap().slice(tp, tp + len));
    }));
  }

  // params: see defaultParams().
  function newJob(highObj, lowObj, params) {
    const p = { ...defaultParams(), ...params };
    let flags = 0;
    for (const [k, bit] of Object.entries(FLAGS)) if (p[k]) flags |= bit;
    let job = withScratch(PARAMS_SIZE, pp => {
      const v = new DataView(heap().buffer, pp, PARAMS_SIZE);
      const u32s = [p.width, p.height, p.aa, p.padding, mapBits(p.maps), flags, p.aoRays, p.seed >>> 0];
      u32s.forEach((x, k) => v.setUint32(k * 4, x, true));
      const f32s = [p.front, p.back, p.aoCone, p.aoBias, p.aoLimit, p.aoAtten[0], p.aoAtten[1], p.aoAtten[2]];
      f32s.forEach((x, k) => v.setFloat32(32 + k * 4, x, true));
      return E.bake_job_new(own(highObj), own(lowObj), pp);
    });
    if (!job) throw new Error(`bake: ${lastError() || 'parameters rejected'}`);
    const bits = mapBits(p.maps);
    const texels = p.width * p.height;

    function progress() {
      return withScratch(8, ptr => { E.bake_job_progress(job, ptr); return Array.from(new Uint32Array(heap().buffer, ptr, 2)); });
    }
    function step(rows = STEP_ROWS) {
      const r = E.bake_job_step(job, rows);
      if (!r) throw new Error(`bake: ${ERRORS[E.bake_job_error(job)] || 'job failed'}`);
      const [done, total] = progress();
      return { done, total, finished: r === 2 };
    }
    // A finished map's 16-bit samples, or null for a map not baked.
    function map16(name) {
      const ptr = E.bake_job_map(job, MAP_BITS[name]);
      if (!ptr) return null;
      const n = texels * CHANNELS[name];
      return new Uint16Array(heap().buffer.slice(ptr, ptr + n * 2));
    }
    function map8(name, dither = true) {
      const ptr = E.bake_job_map8(job, MAP_BITS[name], dither ? 1 : 0);
      if (!ptr) return null;
      return heap().slice(ptr, ptr + texels * CHANNELS[name]);
    }
    function coverage() {
      const ptr = E.bake_job_coverage(job);
      return ptr ? heap().slice(ptr, ptr + texels) : null;
    }
    function stats() {
      const s = f64s(q => E.bake_job_stats(job, q), 9);
      return {
        rays: s[0], overlaps: s[1], texelsHit: s[2], texelsMissed: s[3],
        heightMin: Number.isNaN(s[4]) ? null : s[4], heightMax: Number.isNaN(s[5]) ? null : s[5],
        front: s[6], back: s[7], seed: s[8],
      };
    }
    // Every baked map: { u16, u8 (dithered as asked), channels }.
    function result({ dither = true } = {}) {
      const maps = {};
      for (const name of MAP_NAMES) {
        if (!(bits & MAP_BITS[name])) continue;
        maps[name] = { u16: map16(name), u8: map8(name, dither), channels: CHANNELS[name] };
      }
      return { width: p.width, height: p.height, maps, coverage: coverage(), stats: stats() };
    }
    // Split mode (before the first step): each step leaves its strip waiting
    // for the hemisphere maps, which putHemisphere (the GPU's) or
    // fillHemisphere (the CPU's) supply.
    function split(on = true) { E.bake_job_split(job, on ? 1 : 0); }
    function pending() {
      return withScratch(8, q => (E.bake_job_pending(job, q) ? Array.from(new Uint32Array(heap().buffer, q, 2)) : null));
    }
    function gbuffer() {
      return withScratch(4, q => {
        const ptr = E.bake_job_gbuffer(job, q);
        if (!ptr) return null;
        return f32(ptr, new Uint32Array(heap().buffer, q, 1)[0]);
      });
    }
    function hemisphereUniform() {
      return withScratch(64, q => (E.bake_job_hemisphere_uniform(job, q) ? heap().slice(q, q + 64) : null));
    }
    function putHemisphere(planes) {
      const ok = withScratch(planes.length * 2, q => {
        new Uint16Array(heap().buffer, q, planes.length).set(planes);
        return E.bake_job_put_hemisphere(job, q, planes.length);
      });
      if (!ok) throw new Error(`bake: ${ERRORS[E.bake_job_error(job)] || 'hemisphere maps rejected'}`);
    }
    function fillHemisphere() {
      if (!E.bake_job_fill_hemisphere(job)) throw new Error(`bake: ${ERRORS[E.bake_job_error(job)] || 'hemisphere pass failed'}`);
    }
    function free() { if (job) { E.bake_job_free(job); job = 0; } }
    return { step, progress, map16, map8, coverage, stats, result, split, pending, gbuffer, hemisphereUniform, putHemisphere, fillHemisphere, free };
  }

  return { ...m, testPair, high, low, cageFromMesh, cageOBJ, newJob };
}

// The whole job: step, report, yield, check for cancellation; null once
// isCancelled(). Progress is in rows. With `targetMs`, a step holds as many
// rows as would take about that long if every texel were covered (rows
// outside the UV islands cost nothing, so the time a step took says little
// about the next): the worst-case rays per row over a ray rate measured as
// the job runs. Rows are independent, so the bytes do not depend on the
// stepping.
export async function runBakeJob(mod, highObj, lowObj, params, { isCancelled = () => false, onProgress = null, yieldFn = defaultYield, stepRows = STEP_ROWS, targetMs = 0, dither = true } = {}) {
  const job = mod.newJob(highObj, lowObj, params);
  const p = { ...defaultParams(), ...params }, bits = mapBits(p.maps);
  const hemisphere = ((bits & (MAP_BITS.ao | MAP_BITS.bent)) ? p.aoRays : 0) + ((bits & MAP_BITS.thickness) ? p.aoRays : 0);
  const worstPerRow = p.width * p.aa * p.aa * (1 + hemisphere);
  let rate = 1e6; // rays/s until measured
  const sized = () => Math.max(1, Math.min(256, Math.floor(targetMs / 1000 * rate / worstPerRow)));
  let rows = targetMs ? sized() : stepRows, rays = 0;
  try {
    for (;;) {
      const t0 = targetMs ? Date.now() : 0;
      const s = job.step(rows);
      if (targetMs) {
        const dt = Date.now() - t0, total = job.stats().rays, done = total - rays;
        rays = total;
        if (dt >= 20 && done > 0) { rate = done / (dt / 1000); rows = sized(); }
      }
      if (onProgress) onProgress(s.done, s.total);
      if (s.finished) break;
      await yieldFn();
      if (isCancelled()) return null;
    }
    return job.result({ dither });
  } finally { job.free(); }
}

// A split job: the wasm bakes each strip's one-ray maps and records its
// samples, and `fill({ y0, y1, gbuffer, uniform })` returns the strip's
// hemisphere planes (the GPU's: AO, thickness, bent, the baked ones, as
// Uint16Array) or null for the CPU's. A strip holds about `samplesPerStrip`
// samples (16 MB of G-buffer at the default). null once isCancelled().
export async function runSplitJob(mod, highObj, lowObj, params, { fill = async () => null, isCancelled = () => false, onProgress = null, yieldFn = defaultYield, samplesPerStrip = 262144, dither = true } = {}) {
  const job = mod.newJob(highObj, lowObj, params);
  const p = { ...defaultParams(), ...params };
  const rows = Math.max(1, Math.min(256, Math.floor(samplesPerStrip / (p.width * p.aa * p.aa))));
  job.split(true);
  try {
    for (;;) {
      const s = job.step(rows);
      const strip = job.pending();
      if (strip) {
        const planes = await fill({ y0: strip[0], y1: strip[1], gbuffer: job.gbuffer(), uniform: job.hemisphereUniform() });
        if (isCancelled()) return null;
        if (planes) job.putHemisphere(planes); else job.fillHemisphere();
      }
      if (onProgress) onProgress(s.done, s.total);
      if (s.finished) break;
      await yieldFn();
      if (isCancelled()) return null;
    }
    return job.result({ dither });
  } finally { job.free(); }
}
