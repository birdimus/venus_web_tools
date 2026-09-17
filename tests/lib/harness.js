// Shared helpers for the jsc golden tests. No DOM, no Node: runs under
// `jsc -m` (see tests/README.md). jsc has print()/read()/writeFile() but no console.

export function fnv1a(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function utf8(str) {
  // jsc has no TextEncoder; test strings are ASCII plus a few BMP symbols.
  const out = [];
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

// Stable one-line fingerprint of a scenario result value.
export function digest(value) {
  if (value === null || value === undefined) return String(value);
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return `${value.constructor.name}[${value.length}]:${fnv1a(bytes)}`;
  }
  if (typeof value === 'string') return `string[${value.length}]:${fnv1a(utf8(value))}`;
  if (typeof value === 'number' || typeof value === 'boolean') return `${typeof value}:${value}`;
  const json = JSON.stringify(value, (k, v) => ArrayBuffer.isView(v) ? digest(v) : v);
  return `json[${json.length}]:${fnv1a(utf8(json))}`;
}

// Deterministic byte stream (numerical recipes LCG), independent of Math.random.
export function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 24;
  };
}

export function randomBytes(n, seed) {
  const next = lcg(seed), out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = next();
  return out;
}

// Smooth-ish deterministic height field in 0..255 (sum of a few sines + noise)
// so blur/Sobel/EQ stages see real gradients, not white noise.
export function heightField(w, h, seed) {
  const next = lcg(seed), out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = 128
      + 60 * Math.sin(x * 0.11) * Math.cos(y * 0.07)
      + 40 * Math.sin((x + y) * 0.031 + 1.3)
      + (next() - 128) * 0.12;
    out[y * w + x] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
  }
  return out;
}

// Binary test shape for the SDF front end: a notched square (convex and
// concave corners), a disc (no corners), a ring (hole), and two pixels
// touching diagonally (the saddle case in contour tracing).
export function shapeMask(w, h) {
  const m = new Uint8Array(w * h);
  const set = (x, y) => { if (x >= 0 && y >= 0 && x < w && y < h) m[y * w + x] = 1; };
  const s = Math.min(w, h);
  const x0 = Math.round(s * 0.08), x1 = Math.round(s * 0.48);
  for (let y = x0; y < x1; y++) for (let x = x0; x < x1; x++) {
    const notch = x > x0 + (x1 - x0) * 0.55 && y < x0 + (x1 - x0) * 0.4;
    if (!notch) set(x, y);
  }
  const cx = w * 0.72, cy = h * 0.3, r = s * 0.17;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
    if (d < r) set(x, y);
  }
  const rx = w * 0.5, ry = h * 0.74, ro = s * 0.2, ri = s * 0.1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x + 0.5 - rx, y + 0.5 - ry);
    if (d < ro && d > ri) set(x, y);
  }
  const sx = Math.round(w * 0.9), sy = Math.round(h * 0.85);
  for (let k = 0; k < 4; k++) for (let j = 0; j < 4; j++) { set(sx + j, sy + k); set(sx + 4 + j, sy + 4 + k); }
  return m;
}

// RGBA image of shapeMask: `alpha` puts the shape in the alpha channel,
// otherwise it is opaque white-on-black (exercises the luminance path).
export function shapeRGBA(w, h, alpha) {
  const m = shapeMask(w, h), out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = m[i] ? 255 : 0;
    if (alpha) { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 255; out[i * 4 + 3] = v; }
    else { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255; }
  }
  return out;
}

// Inflate for zlib streams made only of stored blocks (what the PNG writer
// emits when CompressionStream is missing, as it is under jsc).
export function inflateStored(zlib) {
  let p = 2;
  const chunks = [];
  for (;;) {
    const header = zlib[p++];
    if ((header & 6) !== 0) throw new Error('inflateStored: not a stored block');
    const len = zlib[p] | (zlib[p + 1] << 8);
    p += 4;
    chunks.push(zlib.subarray(p, p + len));
    p += len;
    if (header & 1) break;
  }
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// zlib stream of stored (uncompressed) blocks. The Adler-32 is left zero: the
// PNG reader under test does not check it.
export function zlibStored(data) {
  const blocks = Math.max(1, Math.ceil(data.length / 65535));
  const out = new Uint8Array(2 + data.length + blocks * 5 + 4);
  let o = 0, p = 0;
  out[o++] = 0x78; out[o++] = 0x01;
  do {
    const len = Math.min(65535, data.length - p), final = p + len === data.length;
    out[o++] = final ? 1 : 0;
    out[o++] = len & 255; out[o++] = len >>> 8;
    out[o++] = (~len) & 255; out[o++] = ((~len) >>> 8) & 255;
    out.set(data.subarray(p, p + len), o);
    o += len; p += len;
  } while (p < data.length);
  return out;
}

// Minimal 16-bit PNG around caller-supplied scanlines (each row: filter byte +
// filtered bytes). CRCs are zero: the reader under test does not check them.
export function png16(w, h, colorType, scanlines) {
  const u32 = (v) => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const chunk = (type, data) => [...u32(data.length), ...[...type].map(c => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
  const idat = zlibStored(scanlines);
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10,
    ...chunk('IHDR', [...u32(w), ...u32(h), 16, colorType, 0, 0, 0]),
    ...chunk('IDAT', idat.subarray(0, 7)), ...chunk('IDAT', idat.subarray(7)), // split: reader must join IDATs
    ...chunk('IEND', [])]);
}
