// The Mesh Importer off the main thread. mesh.wasm (venus-mesh-import,
// venus-mesh-export and venus-mesh's reader) is fetched once, here; the open
// source lives in its memory, an FBX with its parsed tree, so a knob change
// re-imports without re-parsing the file. Messages run one at a time;
// `open` and `export` are single wasm calls (a 100 MB FBX parses in about
// a second), so there is no resumable phase machinery: a newer export
// supersedes an older one's result, which is dropped on the way back. The
// module's animation half is the Animation Importer's worker's
// (anim/anim-worker.js), not this one's.
// Protocol:
//   in  { type:'open', jobId, name, bytes }      bytes transferred; replaces the held source
//       { type:'export', jobId, params }         params in defaultParams()'s shape
//       { type:'view', jobId, bytes }            a dropped .mesh: the reader only
//       { type:'cancel' }                        every export not yet finished
//   out { type:'opened', jobId, name, source }   source = the driver's info
//       { type:'exported', jobId, bytes, report, warnings, health, problem, file, elapsed }   bytes and arrays transferred
//       { type:'viewed', jobId, file, elapsed }
//       { type:'error', jobId, message }
import { createMesh, fileSummary } from './lib/mesh-job.js';

const fetchWasm = (file) => fetch(new URL(`./${file}`, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => new Uint8Array(buf));
const modPromise = fetchWasm('mesh.wasm').then(createMesh);
modPromise.catch(() => {}); // surfaces per job, as an error message

let held = null; // the open source
let queue = Promise.resolve();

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
    const file = fileSummary(mod.openFile(exported.bytes));
    postMessage({ type: 'exported', jobId, ...exported, file, elapsed: (performance.now() - t0) / 1000 }, [exported.bytes.buffer, ...transfers(file)]);
  } else if (msg.type === 'view') {
    const t0 = performance.now();
    const file = fileSummary(mod.openFile(new Uint8Array(msg.bytes)));
    if (held) { held.free(); held = null; }
    postMessage({ type: 'viewed', jobId, file, elapsed: (performance.now() - t0) / 1000 }, transfers(file));
  } else throw new Error(`unknown message ${msg.type}`);
}

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'cancel') {
    for (const j of liveJobs) j.cancelled = true;
    return;
  }
  const job = { cancelled: false };
  if (msg.type === 'export') {
    for (const j of liveJobs) j.cancelled = true; // a newer export supersedes
    liveJobs.add(job);
  }
  queue = queue.then(() => handle(msg, job)).catch(err => {
    postMessage({ type: 'error', jobId: msg.jobId, message: String(err && err.message || err).replace(/^mesh: /, '') });
  }).finally(() => { liveJobs.delete(job); });
};
