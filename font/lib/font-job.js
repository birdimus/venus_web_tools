// The Font Atlas Generator as a wasm job: font/font.wasm is venus-font
// (venus_engine core/font) behind the C ABI of core/font_wasm. No fetch here:
// the caller supplies the module bytes, so the same code runs under jsc.
//
// A face is a font handle (the wasm keeps its own copy of the file). A job
// plans the atlas, then generates one glyph at a time: through the sdf
// pipeline on a raster of the outline (params.upscale), or, with
// params.curves, straight from the outline's lines and Béziers. Progress
// units are the inner job's (a phase or an output row), so STEP_UNITS per
// step keeps a cancel within a few glyphs.

export const PARAMS_SIZE = 64;
export const GLYPH_STRIDE = 11;   // cp, glyphId, advance, plane l b r t, atlas l b r t
export const KERN_STRIDE = 3;     // cp1, cp2, advance
export const METRICS_FLOATS = 12; // see metricsObject()
export const STEP_UNITS = 256;
export const MODE = { SDF: 1, MSDF: 3, MTSDF: 4 };
// params.curves picks the exact outline path; params.upscale the raster
// factor (raster path, and the curve path's per-glyph fallback); the result's
// `fallbacks` counts glyphs the curve path handed to the raster path.
// params.weight bakes a variable face at that `wght` value, clamped to the
// axis (face.weight is the axis, or null); 0 is the font's default instance,
// as is any weight on a face without the axis.
export const WGHT = 0x77676874; // 'wght', big-endian
export const ERRORS = {
  1: 'the glyphs do not fit the atlas: lower the em size or the atlas padding, raise the atlas size, or trim the charset',
  2: 'a glyph could not be rasterized',
  3: 'out of memory',
  4: 'parameters rejected: an em size this large needs a lower trace factor',
  5: 'not a font',
  6: 'no such face',
  7: 'job not running',
};
const defaultYield = () => new Promise(r => setTimeout(r, 0));

export function defaultParams() {
  return { mode: MODE.MSDF, pxPerEm: 48, pxRange: 8, glyphPadding: 1, atlasMax: 2048, pot: false, upscale: 0, yOrigin: 0, curves: false, weight: 0 };
}

// The wasm's 12 metric floats by name (em-relative except unitsPerEm and glyphCount).
export function metricsObject(m) {
  return {
    unitsPerEm: m[0], ascender: m[1], descender: m[2], lineGap: m[3], lineHeight: m[4],
    capHeight: m[5], xHeight: m[6], underlineY: m[7], underlineThickness: m[8],
    glyphCount: m[9], hasKern: m[10] !== 0,
  };
}

// jsc has no TextDecoder.
export function utf8Decode(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    let cp, n;
    if (b < 0x80) { cp = b; n = 1; }
    else if ((b & 0xe0) === 0xc0) { cp = b & 0x1f; n = 2; }
    else if ((b & 0xf0) === 0xe0) { cp = b & 0x0f; n = 3; }
    else if ((b & 0xf8) === 0xf0) { cp = b & 0x07; n = 4; }
    else { i++; continue; }
    for (let k = 1; k < n; k++) cp = (cp << 6) | (bytes[i + k] & 0x3f);
    out += String.fromCodePoint(cp);
    i += n;
  }
  return out;
}

export async function createFont(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const E = instance.exports;
  if (E.font_params_size() !== PARAMS_SIZE) throw new Error(`font.wasm params are ${E.font_params_size()} bytes, expected ${PARAMS_SIZE}`);
  if (E.font_glyph_stride() !== GLYPH_STRIDE) throw new Error(`font.wasm glyph stride is ${E.font_glyph_stride()}, expected ${GLYPH_STRIDE}`);
  if (E.font_metrics_count() !== METRICS_FLOATS) throw new Error(`font.wasm metrics are ${E.font_metrics_count()} floats, expected ${METRICS_FLOATS}`);
  // A cached font.wasm from before the weight (an older build behind newer scripts).
  if (typeof E.font_axis !== 'function' || typeof E.font_job_metrics !== 'function') throw new Error('font.wasm is older than this page: reload it without the cache');

  // Looked up per use: growing the wasm memory detaches the old ArrayBuffer.
  function heap() { return new Uint8Array(E.memory.buffer); }
  function alloc(bytes) {
    const ptr = E.font_alloc(bytes);
    if (!ptr) throw new Error(`font: out of memory (${bytes} bytes)`);
    return ptr;
  }
  // Calls fn(ptr) with `bytes` of scratch (16-aligned), then frees it.
  function withScratch(bytes, fn) {
    const ptr = alloc(Math.max(1, bytes));
    try { return fn(ptr); } finally { E.font_free(ptr, Math.max(1, bytes)); }
  }
  const asBytes = (b) => b instanceof Uint8Array ? b : new Uint8Array(b);

  // Faces in a file: the collection's count, 1 for a plain font, 0 otherwise.
  function faceCount(bytes) {
    const u = asBytes(bytes);
    if (!u.length) return 0;
    return withScratch(u.length, p => { heap().set(u, p); return E.font_face_count(p, u.length); });
  }

  // A face over a copy of the bytes, or null when they are not a font or the index is out of range.
  function open(bytes, faceIndex = 0) {
    const u = asBytes(bytes);
    if (!u.length) return null;
    const [handle, faces] = withScratch(u.length, p => {
      heap().set(u, p);
      return [E.font_open(p, u.length, faceIndex), E.font_face_count(p, u.length)];
    });
    if (!handle) return null;
    return makeFace(handle, faceIndex, faces);
  }

  function makeFace(handle, faceIndex, faces) {
    const metrics = withScratch(METRICS_FLOATS * 4, p => {
      E.font_metrics(handle, p);
      return Array.from(new Float32Array(heap().buffer, p, METRICS_FLOATS));
    });
    // { min, default, max } in the axis's units, or null.
    const weight = withScratch(12, p => {
      if (!E.font_axis(handle, WGHT, p)) return null;
      const [min, def, max] = new Float32Array(heap().buffer, p, 3);
      return { min, default: def, max };
    });
    const name = (which) => {
      const len = E.font_name(handle, which, 0, 0);
      if (!len) return '';
      return withScratch(len, p => { E.font_name(handle, which, p, len); return utf8Decode(heap().slice(p, p + len)); });
    };
    const names = { family: name(0), style: name(1), full: name(2), postscript: name(3) };

    // Uint8Array, 1 where the codepoint has a glyph other than .notdef.
    function coverage(cps) {
      const n = cps.length;
      if (!n) return new Uint8Array(0);
      return withScratch(n * 4, cp => withScratch(n, op => {
        new Uint32Array(heap().buffer, cp, n).set(cps);
        E.font_coverage(handle, cp, n, op);
        return heap().slice(op, op + n);
      }));
    }

    // params: see defaultParams(); cps: Uint32Array of codepoints.
    function newJob(params, cps) {
      const p = { ...defaultParams(), ...params };
      const n = cps.length;
      let job = withScratch(PARAMS_SIZE, pp => withScratch(n * 4, cp => {
        const v = new DataView(heap().buffer, pp, PARAMS_SIZE);
        v.setFloat64(0, p.pxPerEm, true); v.setFloat64(8, p.pxRange, true); v.setFloat64(16, p.weight || 0, true);
        v.setUint32(24, 0, true); v.setUint32(28, 0, true); // seed, unused
        v.setUint32(32, p.mode, true); v.setUint32(36, p.glyphPadding, true);
        v.setUint32(40, p.atlasMax, true); v.setUint32(44, p.pot ? 1 : 0, true);
        v.setUint32(48, p.upscale, true); v.setUint32(52, p.yOrigin, true);
        v.setUint32(56, p.curves ? 1 : 0, true); v.setUint32(60, 0, true);
        if (n) new Uint32Array(heap().buffer, cp, n).set(cps);
        return E.font_job_new(handle, pp, cp, n);
      }));
      if (!job) throw new Error('font: parameters rejected');

      function progress() {
        return withScratch(16, ptr => { E.font_job_progress(job, ptr); return Array.from(new Uint32Array(heap().buffer, ptr, 4)); });
      }
      function error() { return E.font_job_error(job); }
      function step(units = STEP_UNITS) {
        const r = E.font_job_step(job, units);
        if (!r) throw new Error(`font: ${ERRORS[error()] || 'job failed'}`);
        const [done, total, glyphsDone, glyphCount] = progress();
        return { done, total, glyphsDone, glyphCount, finished: r === 2 };
      }
      function floats(ptr, n) { return ptr && n ? new Float32Array(heap().buffer.slice(ptr, ptr + n * 4)) : new Float32Array(0); }
      function result() {
        const w = E.font_job_atlas_w(job), h = E.font_job_atlas_h(job), channels = E.font_job_atlas_channels(job);
        const ap = E.font_job_atlas(job);
        if (!ap) throw new Error('font: no atlas');
        const atlas = new Uint8Array(heap().buffer.slice(ap, ap + w * h * channels));
        const glyphCount = E.font_job_glyph_count(job);
        const glyphs = floats(E.font_job_glyphs(job), glyphCount * GLYPH_STRIDE);
        const kerningCount = E.font_job_kerning_count(job);
        const kerning = floats(E.font_job_kerning(job), kerningCount * KERN_STRIDE);
        const venus = withScratch(4, lp => {
          const vp = E.font_job_venus(job, lp);
          if (!vp) return null;
          const len = new Uint32Array(heap().buffer, lp, 1)[0];
          return new Uint8Array(heap().buffer.slice(vp, vp + len));
        });
        const fallbacks = E.font_job_fallbacks(job);
        // The instance's own (a weight moves what the font's MVAR varies).
        const metrics = withScratch(METRICS_FLOATS * 4, p => {
          E.font_job_metrics(job, p);
          return Array.from(new Float32Array(heap().buffer, p, METRICS_FLOATS));
        });
        return { atlas, w, h, channels, glyphs, glyphCount, kerning, kerningCount, venus, fallbacks, metrics };
      }
      function free() { if (job) { E.font_job_free(job); job = 0; } }
      return { step, progress, error, result, free };
    }

    function close() { if (handle) { E.font_close(handle); handle = 0; } }
    return { faceIndex, faceCount: faces, metrics, names, weight, coverage, newJob, close };
  }

  return { faceCount, open };
}

// The whole job: step, report, yield, check for cancellation; null once
// isCancelled(). Progress counts the inner sdf job's units over every glyph.
export async function runFontJob(face, params, cps, { isCancelled = () => false, onProgress = null, yieldFn = defaultYield, stepUnits = STEP_UNITS } = {}) {
  const job = face.newJob(params, cps);
  try {
    for (;;) {
      const s = job.step(stepUnits);
      if (onProgress) onProgress(s.done, s.total, s.glyphsDone, s.glyphCount);
      if (s.finished) break;
      await yieldFn();
      if (isCancelled()) return null;
    }
    return job.result();
  } finally { job.free(); }
}
