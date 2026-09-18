// BCn encode/decode over the WebAssembly codec: dxt/bcn.wasm and its SIMD twin
// dxt/bcn-simd.wasm are venus-bcn (venus_engine core/bcn, built by
// core/bcn_wasm/build.sh; see tests/bcn-provenance.txt) and produce the same
// bytes. No fetch here: the caller supplies the module bytes, so this also
// runs under jsc (tests/).
//
// Surfaces are tightly packed RGBA8 of any size. The codec clamps reads at the
// right and bottom edges, so partial blocks see their last row and column
// repeated, and decoding writes only the w x h region.

// Rows handed to the encoder per call. Blocks are independent, so a surface
// encoded in strips of whole blocks is byte-identical to one call; the strips
// exist so a slow tier can report progress inside a level.
export const STRIP_ROWS = 64;

export const QUALITY_FAST = 0, QUALITY_HIGH = 1;

// True where bcn-simd.wasm can run (Chrome 91, Firefox 89, Safari 16.4): the
// probe is a module whose one function body is i8x16.splat + i8x16.popcnt.
export function wasmSimdSupported() {
  return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
}

function blocksOf(w, h) { return Math.ceil(w / 4) * Math.ceil(h / 4); }

export async function createBCn(wasmBytes) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  const E = instance.exports;

  // Looked up per use: growing the wasm memory detaches the old ArrayBuffer.
  function heap() { return new Uint8Array(E.memory.buffer); }

  function alloc(bytes) {
    const ptr = E.bcn_alloc(bytes);
    if (!ptr) throw new Error(`BCn codec is out of memory (${bytes} bytes)`);
    return ptr;
  }

  // onProgress(blocksDone) after each strip; stripRows must be a multiple of 4.
  function encodeBCn(fmt, w, h, rgba, quality = QUALITY_HIGH, onProgress = null, stripRows = STRIP_ROWS) {
    if (!(rgba instanceof Uint8Array) || rgba.length !== w * h * 4)
      throw new Error(`rgba must be a Uint8Array of ${w * h * 4} bytes`);
    const outSize = E.bcn_encoded_size(fmt, w, h);
    if (!outSize) throw new Error(`unsupported format ${fmt} or bad dimensions`);
    const rowBytes = outSize / Math.ceil(h / 4); // one row of blocks
    const inPtr = alloc(rgba.length), outPtr = alloc(outSize);
    try {
      heap().set(rgba, inPtr);
      for (let y = 0; y < h; y += stripRows) {
        const rows = Math.min(stripRows, h - y);
        const written = E.bcn_encode(fmt, w, rows, inPtr + y * w * 4, outPtr + (y / 4) * rowBytes, quality);
        if (written !== Math.ceil(rows / 4) * rowBytes) throw new Error(`encode failed (wrote ${written})`);
        if (onProgress) onProgress(blocksOf(w, y + rows));
      }
      return heap().slice(outPtr, outPtr + outSize);
    } finally {
      E.bcn_free(inPtr, rgba.length);
      E.bcn_free(outPtr, outSize);
    }
  }

  function decodeBCn(fmt, w, h, enc) {
    if (!(enc instanceof Uint8Array)) throw new Error('enc must be a Uint8Array');
    if (enc.length !== E.bcn_encoded_size(fmt, w, h)) throw new Error(`enc must be ${E.bcn_encoded_size(fmt, w, h)} bytes for BC${fmt} ${w}x${h}`);
    const pxSize = w * h * 4;
    const encPtr = alloc(enc.length), outPtr = alloc(pxSize);
    try {
      heap().set(enc, encPtr);
      if (!E.bcn_decode(fmt, w, h, encPtr, outPtr)) throw new Error(`decode failed for BC${fmt}`);
      return heap().slice(outPtr, outPtr + pxSize);
    } finally {
      E.bcn_free(encPtr, enc.length);
      E.bcn_free(outPtr, pxSize);
    }
  }

  return { encodeBCn, decodeBCn, blockBytes: E.bcn_block_bytes };
}

// levels: [{w, h, buffer}] RGBA, largest first. Returns the encoded levels and,
// when decodeBase is set, level 0 decoded again for the BCn/Diff views and PSNR.
// onProgress(done, total) counts 4x4 blocks across the whole chain.
export function encodeLevels(codec, { fmt, quality, levels, decodeBase }, onProgress) {
  const total = levels.reduce((n, l) => n + blocksOf(l.w, l.h), 0);
  const encoded = [];
  let decoded = null, before = 0;
  for (let i = 0; i < levels.length; i++) {
    const level = levels[i];
    const bits = codec.encodeBCn(fmt, level.w, level.h, new Uint8Array(level.buffer), quality,
      done => onProgress(before + done, total));
    before += blocksOf(level.w, level.h);
    encoded.push({ w: level.w, h: level.h, buffer: bits.buffer });
    if (i === 0 && decodeBase) decoded = codec.decodeBCn(fmt, level.w, level.h, bits).buffer;
  }
  return { encoded, decoded };
}
