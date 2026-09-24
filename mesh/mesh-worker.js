// The Mesh Importer off the main thread. mesh.wasm (venus-mesh-import,
// venus-mesh-export and venus-mesh's reader) is fetched once, here; the open
// source lives in its memory, an FBX with its parsed tree, so a knob change
// re-imports without re-parsing the file. Messages run one at a time; `open`
// and `export` are single wasm calls (a 100 MB FBX parses in about a
// second), so there is no resumable phase machinery: a newer export
// supersedes an older one's result, which is dropped on the way back.
// Protocol:
//   in  { type:'open', jobId, name, bytes }      bytes transferred; replaces the held source
//       { type:'export', jobId, params }         params in defaultParams()'s shape
//       { type:'view', jobId, bytes }            a dropped .mesh: the reader only
//       { type:'stacks', jobId }                 the open source's animation takes
//       { type:'export-anim', jobId, params }    defaultAnimParams()'s shape; skeleton 'self' | 'mesh' (the last export)
//       { type:'view-anim', jobId, bytes }       a dropped .anim: the engine's loader; posed on the last exported mesh
//       { type:'pose', jobId, time }             the held clip (export or file) at `time` seconds
//       { type:'cancel' }                        every export not yet finished
//   out { type:'opened', jobId, name, source }   source = the driver's info
//       { type:'exported', jobId, bytes, report, warnings, health, problem, file, elapsed }   bytes and arrays transferred
//       { type:'viewed', jobId, file, elapsed }
//       { type:'stacks', jobId, stacks }
//       { type:'exported-anim', jobId, bytes, report, lines, warnings, elapsed }   bytes transferred; the clip stays held for `pose`
//       { type:'viewed-anim', jobId, info, boneNames, elapsed }
//       { type:'posed', jobId, time, bones, dq }   dq = Float32Array(8 × bones), transferred; bones 0 = no pose
//       { type:'error', jobId, message }
import { createMesh, fileSummary } from './lib/mesh-job.js';
import { animationOf } from './lib/anim-job.js';

const fetchWasm = (file) => fetch(new URL(`./${file}`, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => new Uint8Array(buf));
const modPromise = fetchWasm('mesh.wasm').then(createMesh);
modPromise.catch(() => {}); // surfaces per job, as an error message

let held = null; // the open source
let heldAnim = null; // the last animation export, or the viewed clip, for `pose`
let heldMeshFile = null; // the last exported .mesh as a file, for posing a viewed clip
let lastMeshBytes = null; // the last export's bytes, to open as a skeleton
let queue = Promise.resolve();

function dropAnim() {
  if (heldAnim) { heldAnim.free(); heldAnim = null; }
}
function dropMeshFile() {
  if (heldMeshFile) { heldMeshFile.free(); heldMeshFile = null; }
}
const liveJobs = new Set(); // exports not yet finished: { cancelled }

function transfers(file) {
  return Object.values(file.arrays).filter(v => ArrayBuffer.isView(v)).map(v => v.buffer);
}

async function handle(msg, job) {
  const mod = await modPromise;
  const { jobId } = msg;
  if (msg.type === 'open') {
    const bytes = new Uint8Array(msg.bytes);
    const source = mod.open(msg.name, bytes);
    if (held) held.free();
    held = source;
    postMessage({ type: 'opened', jobId, name: source.name, source: source.info });
  } else if (msg.type === 'export') {
    if (!held) throw new Error('open a mesh first');
    if (job.cancelled) return;
    const t0 = performance.now();
    const exported = held.export(msg.params);
    if (job.cancelled) return;
    lastMeshBytes = exported.bytes.slice();
    dropMeshFile();
    const file = fileSummary(mod.openFile(exported.bytes));
    postMessage({ type: 'exported', jobId, ...exported, file, elapsed: (performance.now() - t0) / 1000 }, [exported.bytes.buffer, ...transfers(file)]);
  } else if (msg.type === 'view') {
    const t0 = performance.now();
    const file = fileSummary(mod.openFile(new Uint8Array(msg.bytes)));
    if (held) { held.free(); held = null; }
    postMessage({ type: 'viewed', jobId, file, elapsed: (performance.now() - t0) / 1000 }, transfers(file));
  } else if (msg.type === 'stacks') {
    if (!held) throw new Error('open a mesh first');
    postMessage({ type: 'stacks', jobId, stacks: animationOf(mod).stacks(held) });
  } else if (msg.type === 'export-anim') {
    if (!held) throw new Error('open a file first');
    if (job.cancelled) return;
    const t0 = performance.now();
    const anim = animationOf(mod);
    const params = { ...msg.params };
    let skeletonFile = null;
    if (params.skeleton === 'mesh') {
      if (!lastMeshBytes) throw new Error('export a mesh first, or pick the file\'s own skin');
      skeletonFile = mod.openFile(lastMeshBytes);
      params.skeleton = skeletonFile.handle;
    } else if (params.skeleton === 'self' || params.skeleton === undefined) params.skeleton = 0;
    let exported;
    try { exported = anim.export(held, params); } finally { if (skeletonFile) skeletonFile.free(); }
    if (job.cancelled) { exported.free(); return; }
    dropAnim();
    heldAnim = exported;
    const { bytes, report, lines, warnings } = exported;
    postMessage({ type: 'exported-anim', jobId, bytes, report, lines, warnings, elapsed: (performance.now() - t0) / 1000 }, [bytes.buffer]);
  } else if (msg.type === 'view-anim') {
    const t0 = performance.now();
    const file = animationOf(mod).openFile(new Uint8Array(msg.bytes));
    dropAnim();
    heldAnim = file;
    dropMeshFile();
    if (lastMeshBytes) heldMeshFile = mod.openFile(lastMeshBytes);
    postMessage({ type: 'viewed-anim', jobId, info: file.info, boneNames: file.boneNames(), elapsed: (performance.now() - t0) / 1000 });
  } else if (msg.type === 'pose') {
    if (!heldAnim) throw new Error('export or open a clip first');
    const dq = heldAnim.info ? (heldMeshFile ? heldAnim.pose(heldMeshFile, msg.time) : null) : heldAnim.pose(msg.time);
    postMessage({ type: 'posed', jobId, time: msg.time, bones: dq ? dq.length / 8 : 0, dq }, dq ? [dq.buffer] : []);
  } else throw new Error(`unknown message ${msg.type}`);
}

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'cancel') {
    for (const j of liveJobs) j.cancelled = true;
    return;
  }
  const job = { cancelled: false };
  if (msg.type === 'export' || msg.type === 'export-anim') {
    for (const j of liveJobs) j.cancelled = true; // a newer export supersedes
    liveJobs.add(job);
  }
  queue = queue.then(() => handle(msg, job)).catch(err => {
    postMessage({ type: 'error', jobId: msg.jobId, message: String(err && err.message || err).replace(/^mesh: /, '') });
  }).finally(() => { liveJobs.delete(job); });
};
