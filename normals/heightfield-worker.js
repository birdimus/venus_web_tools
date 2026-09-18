// The heightfield pipeline off the main thread. One session (the source and
// the EQ blur cache) lives in wasm memory here; jobs run one at a time,
// yielding between sub-steps so a `cancel` can land. Protocol:
//   in  { type:'source', jobId, w, h, kind:'u8'|'f32'|'tensor', buffer, ow?, oh? }
//       { type:'generate', jobId, params }   (params from controlParams())
//       { type:'export', jobId }             (full-resolution float normals)
//       { type:'cancel' }                    (every generate not yet finished)
//   out { type:'sourceReady', jobId, depthFloat?, luma? }   (tensor only)
//       { type:'progress', jobId, done, total }
//       { type:'bandEnergy', jobId, energy }
//       { type:'result', jobId, normalRGBA, heightRGBA, aoRGBA, halfNormals, pw, ph, elapsed }
//       { type:'exported', jobId, normalFloat }
//       { type:'error', jobId, message }
import { createHeightfield } from './lib/heightfield.js';
import { wasmFileFor, yieldToEvents } from '../shared/wasm.js';

const wasmFile = wasmFileFor('heightfield');
const modulePromise = fetch(new URL(`./${wasmFile}`, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${wasmFile}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => createHeightfield(new Uint8Array(buf)));
modulePromise.catch(() => {}); // surfaces per job, as an error message

let session = null;
let queue = Promise.resolve();
const liveJobs = new Set(); // generate jobs not yet finished: { cancelled }

function ensureSession(hf, w, h) {
  if (session && (session.w !== w || session.h !== h)) { session.free(); session = null; }
  if (!session) session = hf.createSession(w, h);
  return session;
}

async function handle(msg, job) {
  const hf = await modulePromise;
  const { jobId } = msg;
  if (msg.type === 'source') {
    const s = ensureSession(hf, msg.w, msg.h);
    if (msg.kind === 'u8') { s.setSourceU8(new Uint8Array(msg.buffer)); postMessage({ type: 'sourceReady', jobId }); }
    else if (msg.kind === 'f32') { s.setSourceF32(new Float32Array(msg.buffer)); postMessage({ type: 'sourceReady', jobId }); }
    else {
      const { depthFloat, luma } = s.setSourceTensor(new Float32Array(msg.buffer), msg.ow, msg.oh);
      postMessage({ type: 'sourceReady', jobId, depthFloat, luma }, [depthFloat.buffer, luma.buffer]);
    }
  } else if (msg.type === 'generate') {
    if (!session) throw new Error('no source loaded');
    if (job.cancelled) return;
    const t0 = Date.now();
    const res = await session.generate(msg.params, {
      isCancelled: () => job.cancelled,
      yieldFn: yieldToEvents,
      onProgress: (done, total) => postMessage({ type: 'progress', jobId, done, total }),
      onBandEnergy: (energy) => postMessage({ type: 'bandEnergy', jobId, energy }),
    });
    if (!res || job.cancelled) return;
    const transfers = [res.normalRGBA.buffer, res.heightRGBA.buffer, res.aoRGBA.buffer];
    if (res.halfNormals) transfers.push(res.halfNormals.buffer);
    postMessage({ type: 'result', jobId, ...res, elapsed: Date.now() - t0 }, transfers);
  } else if (msg.type === 'export') {
    if (!session) throw new Error('no source loaded');
    const normalFloat = session.exportNormals();
    postMessage({ type: 'exported', jobId, normalFloat }, [normalFloat.buffer]);
  }
}

self.onmessage = (e) => {
  const msg = e.data;
  if (msg.type === 'cancel') { for (const j of liveJobs) j.cancelled = true; return; }
  const job = { cancelled: false };
  if (msg.type === 'generate') {
    for (const j of liveJobs) j.cancelled = true; // a newer generate supersedes
    liveJobs.add(job);
  }
  queue = queue.then(() => handle(msg, job)).catch(err => {
    postMessage({ type: 'error', jobId: msg.jobId, message: String(err && err.message || err) });
  }).finally(() => { liveJobs.delete(job); });
};
