// One cancel flag per job, so a late `cancel` never hits a newer job (NOTES.md §5.7).
// The generator is sdf.wasm (venus_engine core/sdf), fetched once here. One
// file: a +simd128 build measured no gain on this scalar code.
import { createSdf, runSdfJob } from './lib/sdf-job.js';
import { yieldToEvents } from '../shared/wasm.js';

const wasmFile = 'sdf.wasm';
const sdfPromise = fetch(new URL(`./${wasmFile}`, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${wasmFile}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => createSdf(new Uint8Array(buf)));
sdfPromise.catch(() => {}); // surfaces per job, as an error message

let current = null;

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'cancel') { if (current) current.cancelled = true; return; }
  if (msg.type !== 'generate') return;
  if (current) current.cancelled = true;
  const job = current = { cancelled: false };
  const { jobId } = msg;
  const t0 = Date.now();
  try {
    const sdf = await sdfPromise;
    const res = await runSdfJob(sdf, msg, {
      isCancelled: () => job.cancelled,
      onProgress: (done, total) => postMessage({ jobId, type: 'progress', done, total }),
      yieldFn: yieldToEvents,
    });
    if (!res || job.cancelled) return;
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const transfers = [res.o1.buffer];
    if (res.o2) transfers.push(res.o2.buffer);
    if (res.o3) transfers.push(res.o3.buffer);
    postMessage({ jobId, type: 'result', ...res, elapsed }, transfers);
  } catch (err) {
    postMessage({ jobId, type: 'error', message: String(err && err.message || err) });
  }
};
