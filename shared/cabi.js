// The scaffolding every C-ABI wasm module on the site shares (venus_engine's
// core/*_wasm crates: bake_ / mesh_ prefixed exports over one linear memory).
// A driver instantiates its module here and adds its own wrappers on top.
// DOM-free: loaded under jsc by the tests and the CLI.

// jsc has no TextEncoder or TextDecoder.
export function utf8Encode(str) {
  const out = [];
  for (const ch of str) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return new Uint8Array(out);
}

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

// Memory, allocation, the last error and handle ownership over a module's
// exports `E`, whose C ABI is `<prefix>_alloc`, `<prefix>_free` and
// `<prefix>_error` (bake_ or mesh_). Error messages carry the prefix.
export function bindCABI(E, prefix) {
  const allocFn = E[`${prefix}_alloc`], freeFn = E[`${prefix}_free`], errorFn = E[`${prefix}_error`];
  // Looked up per use: growing the wasm memory detaches the old ArrayBuffer.
  const heap = () => new Uint8Array(E.memory.buffer);
  function alloc(bytes) {
    const ptr = allocFn(bytes);
    if (!ptr) throw new Error(`${prefix}: out of memory (${bytes} bytes)`);
    return ptr;
  }
  function withScratch(bytes, fn) {
    const n = Math.max(1, bytes);
    const ptr = alloc(n);
    try { return fn(ptr); } finally { freeFn(ptr, n); }
  }
  function lastError() {
    const len = errorFn(0, 0);
    if (!len) return '';
    return withScratch(len, p => { errorFn(p, len); return utf8Decode(heap().slice(p, p + len)); });
  }
  const f32 = (ptr, n) => new Float32Array(heap().buffer.slice(ptr, ptr + n * 4));
  const f64s = (fn, n) => withScratch(n * 8, p => { if (!fn(p)) return null; return Array.from(new Float64Array(heap().buffer, p, n)); });

  // A handle is a pointer into this module's memory: objects carry `owner`
  // so another module refuses them instead of reading garbage.
  const owner = {};
  function own(obj) {
    if (!obj || obj.owner !== owner) throw new Error(`${prefix}: that object belongs to another wasm module`);
    return obj.handle;
  }

  return { E, heap, alloc, withScratch, lastError, f32, f64s, owner, own };
}

// The module from its bytes (no imports), bound as above.
export async function instantiateCABI(wasmBytes, prefix) {
  const { instance } = await WebAssembly.instantiate(wasmBytes, {});
  return bindCABI(instance.exports, prefix);
}
