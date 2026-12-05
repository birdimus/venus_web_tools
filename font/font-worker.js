// The Font Atlas Generator off the main thread. One face (a copy of the font
// file) lives in wasm memory here; messages run one at a time, a generate
// yielding between steps so a `cancel` can land. The generator is font.wasm
// (venus_engine core/font), fetched once here. Protocol:
//   in  { type:'open', jobId, bytes: ArrayBuffer|null, faceIndex }   (bytes null: the retained font at another face)
//       { type:'coverage', jobId, cps: ArrayBuffer }                  (u32 codepoints)
//       { type:'generate', jobId, params, cps: ArrayBuffer }          (params: font-job.js defaultParams())
//       { type:'cancel' }                                             (every generate not yet finished)
//   out { type:'opened', jobId, faceCount, faceIndex, metrics, names, weight }    (weight: the wght axis { min, default, max } or null)
//       { type:'coverage', jobId, count, missing, present }
//       { type:'progress', jobId, done, total, glyphsDone, glyphCount }
//       { type:'result', jobId, atlas, w, h, channels, glyphs, glyphCount, kerning, kerningCount, venus, fallbacks, metrics, elapsed }
//       { type:'error', jobId, message }
import { createFont, runFontJob } from './lib/font-job.js';
import { yieldToEvents } from '../shared/wasm.js';

const wasmFile = 'font.wasm';
const modulePromise = fetch(new URL(`./${wasmFile}`, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${wasmFile}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => createFont(new Uint8Array(buf)));
modulePromise.catch(() => {}); // surfaces per job, as an error message

let fontBytes = null; // the last file, kept for reopening at another face index
let face = null;
let queue = Promise.resolve();
const liveJobs = new Set(); // generate jobs not yet finished: { cancelled }

async function handle(msg, job) {
  const fonts = await modulePromise;
  const { jobId } = msg;
  if (msg.type === 'open') {
    if (msg.bytes) fontBytes = msg.bytes;
    if (!fontBytes) throw new Error('no font loaded');
    if (face) { face.close(); face = null; }
    face = fonts.open(fontBytes, msg.faceIndex || 0);
    if (!face) throw new Error('not a TrueType or OpenType font (TTF, OTF or TTC)');
    postMessage({ type: 'opened', jobId, faceCount: face.faceCount, faceIndex: face.faceIndex, metrics: face.metrics, names: face.names, weight: face.weight });
  } else if (msg.type === 'coverage') {
    if (!face) throw new Error('no font loaded');
    const cps = new Uint32Array(msg.cps);
    const present = face.coverage(cps);
    let missing = 0;
    for (let i = 0; i < present.length; i++) if (!present[i]) missing++;
    postMessage({ type: 'coverage', jobId, count: cps.length, missing, present }, [present.buffer]);
  } else if (msg.type === 'generate') {
    if (!face) throw new Error('no font loaded');
    if (job.cancelled) return;
    const t0 = Date.now();
    const res = await runFontJob(face, msg.params, new Uint32Array(msg.cps), {
      isCancelled: () => job.cancelled,
      yieldFn: yieldToEvents,
      onProgress: (done, total, glyphsDone, glyphCount) => postMessage({ type: 'progress', jobId, done, total, glyphsDone, glyphCount }),
    });
    if (!res || job.cancelled) return;
    const transfers = [res.atlas.buffer, res.glyphs.buffer, res.kerning.buffer];
    if (res.venus) transfers.push(res.venus.buffer);
    postMessage({ type: 'result', jobId, ...res, elapsed: ((Date.now() - t0) / 1000).toFixed(1) }, transfers);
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
