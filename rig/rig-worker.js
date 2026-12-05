// The animator off the main thread: mesh.wasm (the Mesh Importer's module)
// reads the character, turns a skinned FBX or glTF (or the sample) into a
// venus .mesh, and bakes the clip through the exporter `ico anim` runs
// (rig/lib/rig-job.js createRig). The page poses on the main thread with
// the same solver; this worker holds the rig for the bake and the baked
// .anim for the engine's own sampler. Messages run one at a time.
// Protocol:
//   in  { type:'character', jobId, kind:'sample', scale }                 the sample mannequin, built here
//       { type:'character', jobId, kind:'mesh' | 'source', name, bytes, scale } a .mesh as is; an FBX or glTF exported first
//       scale: 'auto' or a number, the import's uniform scale (a .mesh keeps its own)
//       { type:'bake', jobId, clip, overrides, strict }                  rig.bake: the .anim and the FBX take
//       { type:'baked-pose', jobId, time }                               the last bake at `time` seconds, by venus's sampler
//   out { type:'character', jobId, name, meshBytes, arrays, counts, bounds, report, warnings, scale, size, elapsed }   arrays and meshBytes transferred
//       scale: the one applied (null for a .mesh); size: the character's largest extent before it
//       { type:'baked', jobId, ok, diagnostics, bytes, fbx, name, fileName, resource, report, lines, warnings, frames, fps, elapsed }
//       { type:'baked-pose', jobId, time, dq }
//       { type:'error', jobId, message }
import { createMesh, defaultParams } from '../mesh/lib/mesh-job.js';
import { animationOf } from '../mesh/lib/anim-job.js';
import { createRig } from './lib/rig-job.js';
import { sampleCharacterFBX, SAMPLE_NAME } from './lib/sample.js';

const fetchWasm = (file) => fetch(new URL(file, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => new Uint8Array(buf));
const modPromise = fetchWasm('../mesh/mesh.wasm').then(createMesh);
modPromise.catch(() => {});

let rig = null, baked = null;
let queue = Promise.resolve();
const stem = (n) => n.replace(/\.[^./]+$/, '');
// The rig works in metres. Auto reads the character's largest extent at
// scale 1: anything over 20 units is taken for centimetres (Mixamo, Unreal),
// over 2000 for millimetres; a person in metres is 1-2 units tall.
const autoScale = (size) => (size > 2000 ? 0.001 : size > 20 ? 0.01 : 1);
const sizeOf = (bounds) => 2 * Math.max(...bounds.aabb.extents);
const transfers = (arrays) => Object.values(arrays).filter(v => ArrayBuffer.isView(v)).map(v => v.buffer);

function drop() {
  if (baked) { baked.free(); baked = null; }
  if (rig) { rig.free(); rig = null; }
}

async function handle(msg) {
  const mod = await modPromise;
  const { jobId } = msg;
  if (msg.type === 'character') {
    const t0 = performance.now();
    let name = msg.name, meshBytes, report = null, warnings = [], scale = null, size;
    if (msg.kind === 'sample' || msg.kind === 'source') {
      const src = msg.kind === 'sample' ? sampleCharacterFBX() : new Uint8Array(msg.bytes);
      const srcName = msg.kind === 'sample' ? SAMPLE_NAME : msg.name;
      const source = mod.open(srcName, src);
      try {
        let e = source.export(defaultParams());
        const file = mod.openFile(e.bytes);
        try { size = sizeOf(file.bounds()); } finally { file.free(); }
        scale = msg.scale === 'auto' || msg.scale === undefined ? autoScale(size) : Number(msg.scale);
        if (!(scale > 0)) throw new Error('the scale must be a positive number');
        if (scale !== 1) e = source.export({ ...defaultParams(), scale });
        meshBytes = e.bytes; report = e.report; warnings = e.warnings;
      } finally { source.free(); }
      name = `${stem(srcName)}.mesh`;
    } else meshBytes = new Uint8Array(msg.bytes);
    const next = createRig(mod, meshBytes, { name });
    drop();
    rig = next;
    const arrays = rig.file.arrays(), counts = rig.file.counts(), bounds = rig.file.bounds();
    if (size === undefined) size = sizeOf(bounds);
    const copy = meshBytes.slice();
    postMessage({ type: 'character', jobId, name, meshBytes: copy, arrays, counts, bounds, report, warnings, scale, size, elapsed: (performance.now() - t0) / 1000 }, [copy.buffer, ...transfers(arrays)]);
  } else if (msg.type === 'bake') {
    if (!rig) throw new Error('load a character first');
    const t0 = performance.now();
    const out = rig.bake(msg.clip, msg.overrides || {}, { strict: !!msg.strict });
    if (!out.ok) { postMessage({ type: 'baked', jobId, ok: false, diagnostics: out.diagnostics }); return; }
    if (baked) baked.free();
    baked = animationOf(mod).openFile(out.bytes);
    const bytes = out.bytes.slice(), fbx = out.fbx.slice();
    postMessage({
      type: 'baked', jobId, ok: true, diagnostics: out.diagnostics, bytes, fbx, name: out.name, fileName: out.fileName, resource: out.resource,
      report: out.report, lines: out.lines, warnings: out.warnings, frames: out.frames, fps: out.fps, elapsed: (performance.now() - t0) / 1000,
    }, [bytes.buffer, fbx.buffer]);
  } else if (msg.type === 'baked-pose') {
    const dq = baked && rig ? baked.pose(rig.file, msg.time) : null;
    postMessage({ type: 'baked-pose', jobId, time: msg.time, dq }, dq ? [dq.buffer] : []);
  } else throw new Error(`unknown message ${msg.type}`);
}

self.onmessage = (e) => {
  const msg = e.data;
  queue = queue.then(() => handle(msg)).catch(err => {
    postMessage({ type: 'error', jobId: msg.jobId, message: String(err && err.message || err).replace(/^(?:mesh|anim): /, '') });
  });
};
