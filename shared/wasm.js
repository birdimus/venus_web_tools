// Helpers shared by the pages' wasm modules. DOM-free: loaded under jsc too.

// True where a +simd128 build can run (Chrome 91, Firefox 89, Safari 16.4):
// the probe is a module whose one function body is i8x16.splat + i8x16.popcnt.
export function wasmSimdSupported() {
  return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
}

// `base.wasm` or `base-simd.wasm`, whichever this engine can run.
export function wasmFileFor(base) {
  return `${base}${wasmSimdSupported() ? '-simd' : ''}.wasm`;
}

// Resolves after the event loop has turned, so a worker's queued messages
// (cancel) are delivered between two wasm calls. A message port beats
// setTimeout(0), which Chrome clamps to 4 ms once nested.
const port = typeof MessageChannel === 'function' ? new MessageChannel() : null;
let pending = [];
if (port) {
  port.port1.onmessage = () => { const p = pending; pending = []; for (const r of p) r(); };
}
export function yieldToEvents() {
  if (!port) return new Promise(r => setTimeout(r, 0));
  return new Promise(r => { pending.push(r); if (pending.length === 1) port.port2.postMessage(0); });
}
