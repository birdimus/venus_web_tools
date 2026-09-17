// SDF generation worker (NOTES.md §5.7). Receives rasterized RGBA + settings,
// posts progress at phase boundaries and transfers the Float32 channels back.
// Each job owns its cancel flag, so a late `cancel` can never hit a newer job.
import { runSdfJob } from './lib/pipeline.js';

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
    const res = await runSdfJob(msg, {
      isCancelled: () => job.cancelled,
      onProgress: (done, total) => postMessage({ jobId, type: 'progress', done, total }),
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
