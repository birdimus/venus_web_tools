// BCn encoder worker. The codec starts loading as soon as the worker does, so
// the fetch overlaps with the user picking images.
import { createBCn, encodeLevels, wasmSimdSupported } from './lib/bcn-codec.js';

const wasmFile = wasmSimdSupported() ? 'bcn-simd.wasm' : 'bcn.wasm';
const codecPromise = fetch(new URL(`./${wasmFile}`, import.meta.url))
  .then(r => { if (!r.ok) throw new Error(`${wasmFile}: HTTP ${r.status}`); return r.arrayBuffer(); })
  .then(buf => createBCn(new Uint8Array(buf)));
codecPromise.catch(() => {}); // surfaces per job, as an error message

self.onmessage = async event => {
  const { jobId, fmt, quality, levels, decodeBase } = event.data;
  try {
    const codec = await codecPromise;
    const { encoded, decoded } = encodeLevels(codec, { fmt, quality, levels, decodeBase },
      (done, total) => self.postMessage({ type: 'progress', jobId, done, total }));
    const transfers = encoded.map(l => l.buffer);
    if (decoded) transfers.push(decoded);
    self.postMessage({ type: 'result', jobId, encoded, decoded }, transfers);
  } catch (error) {
    self.postMessage({ type: 'error', jobId, message: error?.message || String(error) });
  }
};
