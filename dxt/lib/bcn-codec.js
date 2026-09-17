// BCn encode/decode over the WebAssembly codec (dxt/bcn.wasm; an Emscripten
// build whose source is not in this repo). No fetch here: the caller supplies
// the module bytes, so this also runs under jsc (tests/).

export async function createBCn(wasmBytes) {
  let memory;
  const assertFail = () => { throw new Error('BCn codec assertion failed'); };
  const resizeHeap = requestedSize => {
    if (!memory) return 0;
    const oldSize = memory.buffer.byteLength;
    const maxSize = 2147483648;
    if (requestedSize > maxSize) return 0;
    const grown = Math.min(maxSize, Math.ceil(Math.max(requestedSize, oldSize * 1.2) / 65536) * 65536);
    try { memory.grow(Math.max(0, (grown - oldSize) / 65536)); return 1; }
    catch { return 0; }
  };
  const env = { __assert_fail: assertFail, emscripten_resize_heap: resizeHeap };
  const { instance } = await WebAssembly.instantiate(wasmBytes, { env, wasi_snapshot_preview1: env });
  const E = instance.exports;
  memory = E.memory;
  E.__wasm_call_ctors();
  E.bcn_init();

  function heap() { return new Uint8Array(memory.buffer); }

  function encodeBCn(fmt, w, h, rgba, quality = 1) {
    if (!(rgba instanceof Uint8Array) || rgba.length !== w * h * 4)
      throw new Error(`rgba must be a Uint8Array of ${w * h * 4} bytes`);
    const outSize = E.bcn_encoded_size(fmt, w, h);
    if (!outSize) throw new Error(`unsupported format ${fmt} or bad dimensions`);
    const inPtr = E.malloc(rgba.length);
    const outPtr = E.malloc(outSize);
    try {
      heap().set(rgba, inPtr);
      const written = E.bcn_encode(fmt, w, h, inPtr, outPtr, quality);
      if (written !== outSize) throw new Error(`encode failed (wrote ${written})`);
      return heap().slice(outPtr, outPtr + outSize);
    } finally {
      E.free(inPtr);
      E.free(outPtr);
    }
  }

  function decodeBCn(fmt, w, h, enc) {
    if (!(enc instanceof Uint8Array)) throw new Error('enc must be a Uint8Array');
    const pxSize = w * h * 4;
    const encPtr = E.malloc(enc.length);
    const outPtr = E.malloc(pxSize);
    try {
      heap().set(enc, encPtr);
      const ok = E.bcn_decode(fmt, w, h, encPtr, outPtr);
      if (!ok) throw new Error(`decode failed for BC${fmt}`);
      return heap().slice(outPtr, outPtr + pxSize);
    } finally {
      E.free(encPtr);
      E.free(outPtr);
    }
  }

  return { encodeBCn, decodeBCn, blockBytes: E.bcn_block_bytes };
}

// Pad to a multiple of the 4x4 block by repeating edge pixels.
export function padToBlock(rgba, w, h) {
  const pw = Math.max(4, Math.ceil(w / 4) * 4);
  const ph = Math.max(4, Math.ceil(h / 4) * 4);
  if (pw === w && ph === h) return { rgba, pw, ph };
  const out = new Uint8Array(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    const sy = Math.min(y, h - 1);
    for (let x = 0; x < pw; x++) {
      const sx = Math.min(x, w - 1);
      const si = (sy * w + sx) * 4;
      const di = (y * pw + x) * 4;
      out[di] = rgba[si];
      out[di + 1] = rgba[si + 1];
      out[di + 2] = rgba[si + 2];
      out[di + 3] = rgba[si + 3];
    }
  }
  return { rgba: out, pw, ph };
}

export function cropRGBA(rgba, pw, w, h) {
  if (pw === w) return rgba.slice(0, w * h * 4);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    out.set(rgba.subarray(y * pw * 4, y * pw * 4 + w * 4), y * w * 4);
  }
  return out;
}

// levels: [{w, h, buffer}] RGBA, largest first. Returns the encoded levels and,
// when decodeBase is set, level 0 decoded again for the BCn/Diff views and PSNR.
export function encodeLevels(codec, { fmt, quality, levels, decodeBase }, onProgress) {
  const encoded = [];
  let decoded = null;
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i];
    const original = new Uint8Array(level.buffer);
    const padded = padToBlock(original, level.w, level.h);
    const bits = codec.encodeBCn(fmt, padded.pw, padded.ph, padded.rgba, quality);
    encoded.push({ w: level.w, h: level.h, buffer: bits.buffer });
    if (i === 0 && decodeBase) {
      const raw = codec.decodeBCn(fmt, padded.pw, padded.ph, bits);
      decoded = cropRGBA(raw, padded.pw, level.w, level.h);
    }
    onProgress(i + 1, levels.length);
  }
  return { encoded, decoded: decoded ? decoded.buffer : null };
}
