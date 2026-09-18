// The SDF generator as a wasm job: sdf/sdf.wasm is venus-sdf (venus_engine
// core/sdf) behind the C ABI of core/sdf_wasm. No fetch here: the caller
// supplies the module bytes, so the same code runs under jsc.
//
// A job runs in phases; the three-field texel loop takes STEP_ROWS output
// rows per step. runSdfJob() drives it, yielding between steps so the worker
// can receive a cancel.

export const STEP_ROWS = 32;
const PARAMS_SIZE = 48;
const defaultYield = () => new Promise(r => setTimeout(r, 0));

export async function createSdf(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const E = instance.exports;
  if (E.sdf_params_size() !== PARAMS_SIZE) throw new Error(`sdf.wasm params are ${E.sdf_params_size()} bytes, expected ${PARAMS_SIZE}`);

  // Looked up per use: growing the wasm memory detaches the old ArrayBuffer.
  function heap() { return new Uint8Array(E.memory.buffer); }
  function alloc(bytes) {
    const ptr = E.sdf_alloc(bytes);
    if (!ptr) throw new Error(`sdf: out of memory (${bytes} bytes)`);
    return ptr;
  }
  // Calls fn(ptr) with `bytes` of scratch, then frees it.
  function withScratch(bytes, fn) {
    const ptr = alloc(bytes);
    try { return fn(ptr); } finally { E.sdf_free(ptr, bytes); }
  }

  // msg: { chan, sign, spread, thr, pad, outSize, ww, wh, rgba: ArrayBuffer }.
  function newJob(msg) {
    const { chan, sign, spread, thr, pad, outSize, ww, wh } = msg;
    const rgba = new Uint8Array(msg.rgba);
    if (rgba.length !== ww * wh * 4) throw new Error(`rgba must be ${ww * wh * 4} bytes`);
    let handle = withScratch(PARAMS_SIZE, pptr => withScratch(rgba.length, rptr => {
      const v = new DataView(heap().buffer, pptr, PARAMS_SIZE);
      v.setFloat64(0, spread, true); v.setFloat64(8, pad, true); v.setFloat64(16, thr, true);
      v.setUint32(24, ww, true); v.setUint32(28, wh, true); v.setUint32(32, outSize, true);
      v.setUint32(36, chan, true); v.setInt32(40, sign, true); v.setUint32(44, 0, true);
      heap().set(rgba, rptr);
      return E.sdf_job_new(pptr, rptr);
    }));
    if (!handle) throw new Error('sdf: parameters rejected');

    function progress() {
      return withScratch(8, ptr => { E.sdf_job_progress(handle, ptr); const v = new Uint32Array(heap().buffer, ptr, 2); return [v[0], v[1]]; });
    }
    function step(rows = STEP_ROWS) {
      const r = E.sdf_job_step(handle, rows);
      if (!r) throw new Error('sdf: job failed');
      const [done, total] = progress();
      return { done, total, finished: r === 2 };
    }
    function channel(which, n) {
      const ptr = E.sdf_job_output(handle, which);
      return ptr ? new Float32Array(heap().buffer.slice(ptr, ptr + n * 4)) : null;
    }
    function result() {
      const ow = E.sdf_job_out_w(handle), oh = E.sdf_job_out_h(handle), n = ow * oh;
      const s = withScratch(24, ptr => { E.sdf_job_stats(handle, ptr); return Array.from(new Uint32Array(heap().buffer, ptr, 6)); });
      const [numEdges, numCorners, fixed, skipped, pruned, evaled] = s;
      return {
        o1: channel(0, n), o2: channel(1, n), o3: channel(2, n), ow, oh, numEdges, numCorners,
        stats: chan === 3 ? { fixed, skipped, pruned, evaled } : null,
      };
    }
    function free() { if (handle) { E.sdf_job_free(handle); handle = 0; } }
    return { step, progress, result, free };
  }

  return { newJob };
}

// The whole job: step, report, yield, check for cancellation; null once
// isCancelled(). Progress counts phases plus texel rows.
export async function runSdfJob(sdf, msg, { isCancelled = () => false, onProgress = null, yieldFn = defaultYield } = {}) {
  const job = sdf.newJob(msg);
  try {
    for (;;) {
      const s = job.step(STEP_ROWS);
      if (onProgress) onProgress(s.done, s.total);
      if (s.finished) break;
      await yieldFn();
      if (isCancelled()) return null;
    }
    return job.result();
  } finally { job.free(); }
}
