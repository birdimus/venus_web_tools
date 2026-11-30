// The Mesh Importer as a wasm job: mesh/mesh.wasm is venus-mesh-export
// (venus_engine engine/mesh_export: the .mesh side of venus-mesh-tool) and
// venus-mesh-import (OBJ, FBX, glTF) behind the C ABI of
// engine/mesh_export_wasm, with venus-mesh's own reader for the result. No
// fetch here: the caller supplies the module bytes, so the same code runs
// under jsc.
//
// A source is a file parsed and listed (an FBX keeps its tree); an export is
// one import under a params snapshot and the .mesh it wrote; a file is a
// .mesh read back by the engine's loader and decoded to arrays. The page and
// the CLI show and write the file, never the importer's intermediate data.
import { instantiateCABI, utf8Encode, utf8Decode } from '../../shared/cabi.js';
import { parseAxes, formatAxes } from './axes.js';

export const PARAMS_SIZE = 32;
export const FORMATS = ['', 'obj', 'fbx', 'gltf'];
export const MODEL_KINDS = ['other', 'mesh', 'limb', 'null'];
// mesh_file_arrays(which); indices are their own export.
const ARRAYS = { positions: [0, 3], normals: [1, 3], tangents: [2, 4], uvs: [3, 2], colors: [4, 4], boneIndices: [5, 4], boneWeights: [6, 4], uvs1: [8, 2] };
const FLAGS = { flipWinding: 1, flipV: 2, generateNormals: 4, bakeTransform: 8 };

// The page's controls. `axes` is the string the axes field holds.
export function defaultParams() {
  return { scale: 1, axes: 'x y z', flipWinding: false, flipV: false, generateNormals: true, mesh: 0, bakeTransform: false };
}

export async function createMesh(wasmBytes) {
  const m = await instantiateCABI(wasmBytes, 'mesh');
  const { E, heap, withScratch, lastError, f32, f64s, owner, own } = m;
  if (E.mesh_params_size() !== PARAMS_SIZE) throw new Error(`mesh.wasm params are ${E.mesh_params_size()} bytes, expected ${PARAMS_SIZE}`);

  // A string export: (out, cap) -> length; two calls, the first for the length.
  function str(fn) {
    const len = fn(0, 0);
    if (!len) return '';
    return withScratch(len, p => { fn(p, len); return utf8Decode(heap().slice(p, p + len)); });
  }
  const list = (count, fn) => Array.from({ length: count }, (_, i) => str((o, c) => fn(i, o, c)));

  function sourceInfo(handle) {
    const i = f64s(p => E.mesh_src_info(handle, p), 6);
    const geometries = Array.from({ length: i[2] }, (_, k) => {
      const g = f64s(p => E.mesh_src_geometry(handle, k, p), 10);
      return {
        name: str((o, c) => E.mesh_src_name(handle, k, o, c)),
        controlPoints: g[0], polygons: g[1], triangles: g[2], corners: g[3],
        hasNormals: g[4] !== 0, hasTangents: g[5] !== 0, uvSets: g[6], colorSets: g[7], clusters: g[8],
        model: g[9] < 0 ? null : g[9],
      };
    });
    const models = Array.from({ length: i[3] }, (_, k) => withScratch(8, mp => {
      const name = str((o, c) => E.mesh_src_model(handle, k, o, c, mp));
      const meta = Array.from(new Int32Array(heap().buffer, mp, 2));
      return { name, parent: meta[0] < 0 ? null : meta[0], kind: MODEL_KINDS[meta[1]] || 'other' };
    }));
    return {
      format: FORMATS[i[0]] || '', version: i[1], unitScale: i[5], geometries, models,
      warnings: list(i[4], (k, o, c) => E.mesh_src_warning(handle, k, o, c)),
    };
  }

  // params as the 32-byte struct: flags, mesh index, three packed axes, scale.
  function writeParams(ptr, params) {
    const p = { ...defaultParams(), ...params };
    const axes = typeof p.axes === 'string' ? parseAxes(p.axes) : p.axes;
    if (!(Number.isFinite(p.scale) && p.scale > 0)) throw new Error(`scale must be positive and finite, got ${p.scale}`);
    let flags = 0;
    for (const [k, bit] of Object.entries(FLAGS)) if (p[k]) flags |= bit;
    const v = new DataView(heap().buffer, ptr, PARAMS_SIZE);
    v.setUint32(0, flags, true);
    v.setUint32(4, p.mesh >>> 0, true);
    axes.forEach(([src, sign], k) => v.setUint32(8 + k * 4, src | (sign < 0 ? 4 : 0), true));
    v.setUint32(20, 0, true);
    v.setFloat32(24, p.scale, true);
    v.setFloat32(28, 0, true);
    return { ...p, axes: formatAxes(axes) };
  }

  function wrapExport(handle, params) {
    const r = f64s(p => E.mesh_export_report(handle, p), 16);
    const report = {
      vertices: r[0], indices: r[1], triangles: r[4], bones: r[2], indexWidth: r[3],
      reversed: r[5], split: r[6],
      droppedUv45: [r[7] & 1 ? 'uv4' : null, r[7] & 2 ? 'uv5' : null].filter(Boolean),
      truncatedBoneNames: r[8],
      uvSets: r[9], droppedUvSets: r[10], colorSets: r[11], droppedColorSets: r[12],
      defaultedLookups: r[13], normalsGenerated: r[14], clustersIgnored: r[15],
      params,
    };
    const healthOf = (uv) => {
      const h = f64s(p => E.mesh_export_health(handle, uv ? 1 : 0, p), 9);
      return {
        vertices: h[0], triangles: h[1], degenerate: h[2], woundAgainstNormals: h[3], uvChecked: h[4] !== 0,
        zeroUvArea: h[5], outsideUnitSquare: h[6], uvIslands: h[7], uvOverlap: h[8],
      };
    };
    const bytes = withScratch(4, lp => { const ptr = E.mesh_export_bytes(handle, lp); const len = new Uint32Array(heap().buffer, lp, 1)[0]; return heap().slice(ptr, ptr + len); });
    const warnings = [];
    for (let i = 0; ; i++) { const w = str((o, c) => E.mesh_export_warning(handle, i, o, c)); if (!w) break; warnings.push(w); }
    const problem = str((o, c) => E.mesh_export_problem(handle, 1, o, c)) || null;
    const out = { bytes, report, warnings, health: healthOf(true), problem };
    E.mesh_export_free(handle);
    return out;
  }

  function wrapSource(handle, name) {
    const info = sourceInfo(handle);
    return {
      owner,
      get handle() { return handle; },
      name, info,
      // One import under `params` (defaultParams() shape) and the .mesh it
      // wrote: { bytes, report, warnings, health, problem }.
      export(params = {}) {
        let resolved;
        const h = withScratch(PARAMS_SIZE, pp => { resolved = writeParams(pp, params); return E.mesh_export(handle, pp); });
        if (!h) throw new Error(`mesh: ${lastError() || 'export failed'}`);
        return wrapExport(h, resolved);
      },
      free() { if (handle) { E.mesh_src_free(handle); handle = 0; } },
    };
  }

  // A mesh file: its name picks the format (else the bytes do). A file that
  // is not a mesh reads as an OBJ with nothing in it, and is refused here;
  // `clip: true` takes one without a mesh that has animation takes (a
  // skeleton-only FBX).
  function open(name, bytes, { clip = false } = {}) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!u.length) throw new Error('mesh: empty file');
    const nameBytes = utf8Encode(name || '');
    const handle = withScratch(nameBytes.length, np => withScratch(u.length, bp => {
      heap().set(nameBytes, np);
      heap().set(u, bp);
      return E.mesh_open(np, nameBytes.length, bp, u.length);
    }));
    if (!handle) throw new Error(`mesh: ${lastError() || 'open failed'}`);
    const source = wrapSource(handle, name || '');
    if (!source.info.geometries.some(g => g.triangles > 0) && !(clip && E.anim_src_stacks(handle) > 0)) { source.free(); throw new Error('mesh: no triangles: not a mesh, or an empty one'); }
    return source;
  }

  function wrapFile(handle) {
    const counts = withScratch(20, p => { E.mesh_file_counts(handle, p); return Array.from(new Uint32Array(heap().buffer, p, 5)); });
    const [vertices, indices, triangles, bones, indexWidth] = counts;
    const file = {
      owner,
      get handle() { return handle; },
      counts: () => ({ vertices, indices, triangles, bones, indexWidth }),
      bounds() {
        const b = withScratch(40, p => { E.mesh_file_bounds(handle, p); return Array.from(new Float32Array(heap().buffer, p, 10)); });
        return { sphere: { centre: b.slice(0, 3), radius: b[3] }, aabb: { centre: b.slice(4, 7), extents: b.slice(7, 10) } };
      },
      // [{ name, type, offset, size }] in the header's order.
      attributes: () => str((o, c) => E.mesh_file_attributes(handle, o, c)).trim().split('\n').filter(Boolean).map(l => {
        const [name, type, offset, size] = l.split(' ');
        return { name, type, offset: +offset, size: +size };
      }),
      headerText: () => str((o, c) => E.mesh_file_header(handle, o, c)),
      skeleton() {
        const names = list(bones, (k, o, c) => E.mesh_file_bone_name(handle, k, o, c));
        const p = E.mesh_file_bone_parents(handle);
        const parents = bones ? Array.from(new Int32Array(heap().buffer.slice(p, p + bones * 4))) : [];
        return { names, parents };
      },
      // The vertex arrays the preview draws, decoded by the engine's own
      // codecs; bone lanes only on a skinned mesh.
      arrays() {
        const out = {};
        for (const [key, [which, n]] of Object.entries(ARRAYS)) {
          const ptr = E.mesh_file_arrays(handle, which);
          if (ptr) out[key] = f32(ptr, vertices * n);
        }
        const ip = E.mesh_file_indices(handle);
        out.indices = new Uint32Array(heap().buffer.slice(ip, ip + indices * 4));
        return out;
      },
      free() { if (handle) { E.mesh_file_free(handle); handle = 0; } },
    };
    return file;
  }

  // A .mesh: the engine's loader validates it (V1 is refused by name).
  function openFile(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!u.length) throw new Error('mesh: empty file');
    const handle = withScratch(u.length, p => { heap().set(u, p); return E.mesh_file_open(p, u.length); });
    if (!handle) throw new Error(`mesh: ${lastError() || 'not a venus .mesh'}`);
    return wrapFile(handle);
  }

  return { ...m, open, openFile };
}

// Everything the page's report and preview need of a file, as plain data
// (transferable), and the file freed.
export function fileSummary(file) {
  const out = { counts: file.counts(), bounds: file.bounds(), attributes: file.attributes(), skeleton: file.skeleton(), headerText: file.headerText(), arrays: file.arrays() };
  file.free();
  return out;
}

// Open, export and read back: what one run of the page or the CLI is.
export function runMeshJob(mod, name, bytes, params = {}) {
  const source = mod.open(name, bytes);
  try {
    const exported = source.export(params);
    const file = fileSummary(mod.openFile(exported.bytes));
    return { ...exported, file, source: source.info };
  } finally { source.free(); }
}

// Whether bytes are a venus .mesh (V2 starts with its YAML document; V1's
// magic is refused by the wasm with a message).
export function isMeshFile(name, bytes) {
  if (/\.mesh$/i.test(name || '')) return true;
  if (!bytes || bytes.length < 4) return false;
  return (bytes[0] === 45 && bytes[1] === 45 && bytes[2] === 45 && bytes[3] === 10)
    || (bytes[0] === 77 && bytes[1] === 69 && bytes[2] === 83 && bytes[3] === 72);
}
