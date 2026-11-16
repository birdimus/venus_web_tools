// The heightfield pipeline (normal, height and AO maps) as a wasm session:
// normals/heightfield.wasm is venus-heightfield (venus_engine core/heightfield)
// behind the C ABI of core/heightfield_wasm. No fetch here: the caller
// supplies the module bytes, so the same code runs under jsc.
//
// A session holds one source image and the EQ blur cache; generate() runs the
// pipeline in sub-steps, yielding between them so the caller can cancel.

export const STAGE = {
  LEVELS: 1, SHARPEN: 2, SMOOTH: 3, BLUR0: 4, BLUR1: 5, BLUR2: 6, BLUR3: 7,
  COMBINE: 8, NORMALS: 9, AO: 10, HEIGHT: 11,
};
const FLAG_INVERT = 1, FLAG_DITHER = 2, FLAG_DX = 4, FLAG_PACK_HALF = 8;
const OUT_RGBA = 0, OUT_HALVES = 1, OUT_ENERGY = 2, OUT_EXPORTED = 3, OUT_LUMA8 = 4, OUT_SOURCE = 5, OUT_WEIGHTED = 6;
const PARAMS_SIZE = 128;

import { powerGain } from './eq.js';

// Raw control values -> the params object a run uses. radii: the four EQ blur
// sigmas from adaptiveEQRadii(w, h) (the widget labels use the same values).
// preview: [pw, ph] to also pack RGBA16F normals at that size, or null.
export function controlParams(c, radii, preview = null) {
  return {
    black: c.blackPoint / 100, white: c.whitePoint / 100, gamma: c.gamma,
    sharpen: c.sharpen, smooth: c.smooth, invert: c.invert,
    gains: c.eqGains.slice(), power: powerGain(c.power),
    ySign: c.convention === 'gl' ? 1 : -1, dither: c.dithering, aoIntensity: c.aoIntensity,
    radii: radii.slice(), preview: preview ? [preview[0], preview[1]] : null,
  };
}

function writeParams(view, p) {
  const reals = [p.black, p.white, p.gamma, p.sharpen, p.smooth, ...p.gains, p.power, p.aoIntensity];
  for (let i = 0; i < reals.length; i++) view.setFloat64(i * 8, reals[i], true);
  for (let i = 0; i < 4; i++) view.setUint32(96 + i * 4, p.radii[i], true);
  const flags = (p.invert ? FLAG_INVERT : 0) | (p.dither ? FLAG_DITHER : 0) | (p.ySign < 0 ? FLAG_DX : 0) | (p.preview ? FLAG_PACK_HALF : 0);
  view.setUint32(112, flags, true);
  view.setUint32(116, p.preview ? p.preview[0] : 0, true);
  view.setUint32(120, p.preview ? p.preview[1] : 0, true);
  view.setUint32(124, 0, true);
}

const defaultYield = () => new Promise(r => setTimeout(r, 0));

export async function createHeightfield(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const E = instance.exports;
  if (E.hf_params_size() !== PARAMS_SIZE) throw new Error(`heightfield.wasm params are ${E.hf_params_size()} bytes, expected ${PARAMS_SIZE}`);

  // Looked up per use: growing the wasm memory detaches the old ArrayBuffer.
  function heap() { return new Uint8Array(E.memory.buffer); }
  // The module's pointers are u32; JS reads a wasm i32 result past 2 GiB as
  // negative, so every pointer it returns is taken `>>> 0`.
  function alloc(bytes) {
    const ptr = E.hf_alloc(bytes) >>> 0;
    if (!ptr) throw new Error(`heightfield: out of memory (${bytes} bytes)`);
    return ptr;
  }
  // Copies output `kind` out of wasm memory as a fresh typed array.
  function output(handle, kind, Ctor) {
    const ptr = E.hf_output_ptr(handle, kind) >>> 0, len = E.hf_output_len(handle, kind);
    if (!ptr) return null;
    return new Ctor(heap().buffer.slice(ptr, ptr + len));
  }

  function createSession(w, h) {
    let handle = E.hf_session_new(w, h) >>> 0;
    if (!handle) throw new Error(`heightfield: cannot create a ${w}x${h} session (out of memory?)`);
    const n = w * h;

    // Copies `bytes` into wasm memory, calls fn(ptr), frees.
    function withInput(bytes, fn) {
      const ptr = alloc(bytes.length);
      try { heap().set(bytes, ptr); return fn(ptr); } finally { E.hf_free(ptr, bytes.length); }
    }
    function setSourceU8(luma) {
      if (!(luma instanceof Uint8Array) || luma.length !== n) throw new Error(`source must be a Uint8Array of ${n}`);
      if (!withInput(luma, ptr => E.hf_source_u8(handle, ptr))) throw new Error('heightfield: source rejected');
    }
    function setSourceF32(height) {
      if (!(height instanceof Float32Array) || height.length !== n) throw new Error(`source must be a Float32Array of ${n}`);
      if (!withInput(new Uint8Array(height.buffer, height.byteOffset, n * 4), ptr => E.hf_source_f32(handle, ptr))) throw new Error('heightfield: source rejected');
    }
    // data: ow x oh depth prediction. Returns { depthFloat, luma } like depthTensorToHeight did.
    function setSourceTensor(data, ow, oh) {
      if (!(data instanceof Float32Array) || data.length !== ow * oh) throw new Error(`tensor must be a Float32Array of ${ow * oh}`);
      const ok = withInput(new Uint8Array(data.buffer, data.byteOffset, data.length * 4), ptr => E.hf_source_tensor(handle, ptr, ow, oh));
      if (!ok) throw new Error('heightfield: tensor rejected');
      return { depthFloat: output(handle, OUT_SOURCE, Float32Array), luma: output(handle, OUT_LUMA8, Uint8Array) };
    }

    // Runs the pipeline; null once isCancelled(). onBandEnergy(rms[5]) fires
    // when the EQ stage completes, onProgress(done, total) after every sub-step,
    // onStage(stage) when a stage completes.
    async function generate(params, { isCancelled = () => false, onBandEnergy = null, onProgress = null, onStage = null, yieldFn = defaultYield } = {}) {
      const pptr = alloc(PARAMS_SIZE);
      let total;
      try {
        writeParams(new DataView(heap().buffer, pptr, PARAMS_SIZE), params);
        total = E.hf_generate_begin(handle, pptr);
      } finally { E.hf_free(pptr, PARAMS_SIZE); }
      if (!total) throw new Error('heightfield: parameters rejected');
      const out = { normalRGBA: null, heightRGBA: null, aoRGBA: null, halfNormals: null, pw: 0, ph: 0, bandEnergy: null };
      let done = 0;
      for (;;) {
        const r = E.hf_generate_step(handle);
        if (!r) break;
        done++;
        const stage = r >> 1, completed = r & 1;
        if (completed) {
          if (stage === STAGE.COMBINE) {
            out.bandEnergy = Array.from(output(handle, OUT_ENERGY, Float64Array));
            if (onBandEnergy) onBandEnergy(out.bandEnergy);
          } else if (stage === STAGE.NORMALS) {
            out.normalRGBA = new Uint8ClampedArray(output(handle, OUT_RGBA, Uint8Array).buffer);
            if (params.preview) { out.halfNormals = output(handle, OUT_HALVES, Uint16Array); out.pw = params.preview[0]; out.ph = params.preview[1]; }
          } else if (stage === STAGE.AO) {
            out.aoRGBA = new Uint8ClampedArray(output(handle, OUT_RGBA, Uint8Array).buffer);
          } else if (stage === STAGE.HEIGHT) {
            out.heightRGBA = new Uint8ClampedArray(output(handle, OUT_RGBA, Uint8Array).buffer);
          }
          if (onStage) onStage(stage);
        }
        if (onProgress) onProgress(done, total);
        if (done < total) {
          await yieldFn();
          if (isCancelled()) return null;
        }
      }
      if (!out.heightRGBA) throw new Error('heightfield: run failed');
      return out;
    }

    // Full-resolution float normals (xyz per pixel) of the last completed run.
    function exportNormals() {
      if (!E.hf_export_normals(handle)) throw new Error('heightfield: nothing to export');
      try { return output(handle, OUT_EXPORTED, Float32Array); } finally { E.hf_export_release(handle); }
    }
    // The EQ'd height of the last run (tests).
    function weighted() { return output(handle, OUT_WEIGHTED, Float32Array); }
    function free() { if (handle) { E.hf_session_free(handle); handle = 0; } }

    return { w, h, setSourceU8, setSourceF32, setSourceTensor, generate, exportNormals, weighted, free };
  }

  return { createSession };
}

// Direct 0-255 -> 0-65535 (inverse of decodePNG16's /257) for the 16-bit height
// export. Not a min/max normalization: that would break the round trip for
// heights outside 0-255.
export function heightToUint16(values) {
  const out = new Uint16Array(values.length);
  for (let i = 0; i < values.length; i++) {
    out[i] = Math.max(0, Math.min(65535, Math.round(values[i] * 257)));
  }
  return out;
}
