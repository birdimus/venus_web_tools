// Helpers for the jsc golden tests. jsc has print()/read()/writeFile() but no console.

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

// Smooth deterministic height field (sines + noise) so blur/Sobel/EQ stages see real gradients.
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

// Notched square (convex and concave corners), disc, ring (hole), and two pixels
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

// alpha: shape in the alpha channel; otherwise opaque white-on-black (the luminance path).
export function shapeRGBA(w, h, alpha) {
  const m = shapeMask(w, h), out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = m[i] ? 255 : 0;
    if (alpha) { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 255; out[i * 4 + 3] = v; }
    else { out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = v; out[i * 4 + 3] = 255; }
  }
  return out;
}

// Inflate for stored-block zlib streams: what the PNG writer emits without CompressionStream, as under jsc.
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

// ---- Tiny TrueType fixture ---------------------------------------------------
// A deterministic minimal TTF for the font tests (no binary font is checked in):
// upem 1000, six glyphs, a kern table. Glyphs: .notdef and space (no contours),
// a square U+0041 (lines), a triangle U+0042, a ring U+0043 (quadratic arcs, the
// hole reversed and made of off-curve points only, so implied on-curve points
// are exercised) and two overlapping same-winding rectangles U+0044. Outer
// contours run clockwise in y-up, as TrueType expects. ttf-parser ignores the
// checksums, but they are computed so the file is a valid font for any reader.
// tests/tiny-ttf.js writes it to disk for the venus crate's fixtures.

class BE {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); return this; }
  u16(v) { this.b.push((v >>> 8) & 255, v & 255); return this; }
  i16(v) { return this.u16(v & 0xffff); }
  u32(v) { this.b.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); return this; }
  tag(s) { for (let i = 0; i < 4; i++) this.b.push(s.charCodeAt(i)); return this; }
  bytes(a) { for (const v of a) this.b.push(v); return this; }
  utf16(s) { for (let i = 0; i < s.length; i++) this.u16(s.charCodeAt(i)); return this; }
  pad4() { while (this.b.length % 4) this.b.push(0); return this; }
  get length() { return this.b.length; }
  done() { return new Uint8Array(this.b); }
}

// [x, y, onCurve] per point; contours in order. overlap sets OVERLAP_SIMPLE on point 0.
const TINY_GLYPHS = [
  { adv: 500, lsb: 0, contours: null },
  { adv: 250, lsb: 0, contours: null },
  { adv: 700, lsb: 100, contours: [[[100, 0, 1], [100, 700, 1], [600, 700, 1], [600, 0, 1]]] },
  { adv: 700, lsb: 50, contours: [[[50, 0, 1], [350, 700, 1], [650, 0, 1]]] },
  { adv: 700, lsb: 50, contours: [
    [[350, 650, 1], [650, 650, 0], [650, 350, 1], [650, 50, 0], [350, 50, 1], [50, 50, 0], [50, 350, 1], [50, 650, 0]],
    [[200, 200, 0], [500, 200, 0], [500, 500, 0], [200, 500, 0]]] },
  { adv: 750, lsb: 100, overlap: true, contours: [
    [[100, 100, 1], [100, 600, 1], [450, 600, 1], [450, 100, 1]],
    [[300, 0, 1], [300, 500, 1], [650, 500, 1], [650, 0, 1]]] },
];
const TINY_CMAP = [[0x20, 1], [0x41, 2], [0x42, 3], [0x43, 4], [0x44, 5]]; // [codepoint, glyph]
const TINY_KERN = [[2, 3, -50], [3, 4, 30]];                                // [left, right, value]

function tinyGlyf(contours, overlap) {
  const pts = contours.flat();
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const g = new BE().i16(contours.length).i16(Math.min(...xs)).i16(Math.min(...ys)).i16(Math.max(...xs)).i16(Math.max(...ys));
  let end = -1;
  for (const c of contours) { end += c.length; g.u16(end); }
  g.u16(0); // no instructions
  pts.forEach((p, i) => g.u8((p[2] ? 1 : 0) | (i === 0 && overlap ? 0x40 : 0)));
  let px = 0, py = 0;
  for (const p of pts) { g.i16(p[0] - px); px = p[0]; }
  for (const p of pts) { g.i16(p[1] - py); py = p[1]; }
  return g.pad4().done();
}

function tinyName(family, style) {
  const n = new BE().u16(0).u16(2).u16(6 + 2 * 12);
  n.u16(3).u16(1).u16(0x0409).u16(1).u16(family.length * 2).u16(0);
  n.u16(3).u16(1).u16(0x0409).u16(2).u16(style.length * 2).u16(family.length * 2);
  return n.utf16(family).utf16(style).done();
}

function tinyTables(style) {
  const glyf = new BE(), loca = new BE();
  for (const g of TINY_GLYPHS) { loca.u16(glyf.length / 2); if (g.contours) glyf.bytes(tinyGlyf(g.contours, g.overlap)); }
  loca.u16(glyf.length / 2);
  const n = TINY_GLYPHS.length;
  const head = new BE().u32(0x00010000).u32(0x00010000).u32(0).u32(0x5f0f3cf5).u16(0x000b).u16(1000)
    .u32(0).u32(0).u32(0).u32(0).i16(50).i16(0).i16(650).i16(700).u16(0).u16(8).i16(2).i16(0).i16(0);
  const hhea = new BE().u32(0x00010000).i16(800).i16(-200).i16(100).u16(750).i16(0).i16(0).i16(650)
    .i16(1).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0).i16(0).u16(n);
  const maxp = new BE().u32(0x00010000).u16(n).u16(12).u16(2).u16(0).u16(0).u16(1).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0).u16(0);
  const os2 = new BE().u16(4).i16(600).u16(400).u16(5).u16(0)
    .i16(650).i16(600).i16(0).i16(75).i16(650).i16(600).i16(0).i16(350).i16(50).i16(300)
    .i16(0).bytes(new Array(10).fill(0)).u32(0).u32(0).u32(0).u32(0).tag('NYXG').u16(0x40).u16(0x20).u16(0x44)
    .i16(800).i16(-200).i16(100).u16(800).u16(200).u32(0).u32(0).i16(500).i16(700).u16(0).u16(32).u16(2);
  const hmtx = new BE();
  for (const g of TINY_GLYPHS) hmtx.u16(g.adv).i16(g.lsb);
  // cmap format 4: one segment per codepoint run, plus the 0xFFFF terminator.
  const segs = [];
  for (const [cp, gid] of TINY_CMAP) {
    const last = segs[segs.length - 1];
    if (last && last.end === cp - 1 && last.delta === ((gid - cp) & 0xffff)) last.end = cp;
    else segs.push({ start: cp, end: cp, delta: (gid - cp) & 0xffff });
  }
  segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
  const segCount = segs.length, sel = Math.floor(Math.log2(segCount)), sr = 2 << sel;
  const sub = new BE().u16(4).u16(16 + 8 * segCount).u16(0).u16(segCount * 2).u16(sr).u16(sel).u16(segCount * 2 - sr);
  for (const s of segs) sub.u16(s.end);
  sub.u16(0);
  for (const s of segs) sub.u16(s.start);
  for (const s of segs) sub.u16(s.delta);
  for (const s of segs) sub.u16(0);
  const cmap = new BE().u16(0).u16(1).u16(3).u16(1).u32(12).bytes(sub.done());
  const post = new BE().u32(0x00030000).u32(0).i16(-100).i16(50).u32(0).u32(0).u32(0).u32(0).u32(0);
  const kp = TINY_KERN.length, ksel = Math.floor(Math.log2(kp)), ksr = 6 << ksel;
  const kern = new BE().u16(0).u16(1).u16(0).u16(14 + 6 * kp).u16(0x0001).u16(kp).u16(ksr).u16(ksel).u16(kp * 6 - ksr);
  for (const [l, r, v] of TINY_KERN) kern.u16(l).u16(r).i16(v);
  const t = [['OS/2', os2], ['cmap', cmap], ['glyf', glyf], ['head', head], ['hhea', hhea], ['hmtx', hmtx],
    ['kern', kern], ['loca', loca], ['maxp', maxp], ['name', null], ['post', post]];
  return t.map(([tag, b]) => [tag, tag === 'name' ? tinyName('Tiny', style) : b.done()]);
}

function sfntChecksum(bytes) {
  let s = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    s = (s + ((((bytes[i] << 24) | ((bytes[i + 1] || 0) << 16) | ((bytes[i + 2] || 0) << 8) | (bytes[i + 3] || 0)) >>> 0))) >>> 0;
  }
  return s;
}

// faces: one table list per face. One face gives a plain TTF; more give a TTC
// whose faces share every table object they have in common.
function tinySfnt(faces) {
  const ttc = faces.length > 1;
  const headerSize = f => 12 + 16 * f.length;
  let dataStart = ttc ? 12 + 4 * faces.length : 0;
  for (const f of faces) dataStart += headerSize(f);
  const slots = new Map();
  let off = dataStart;
  for (const f of faces) for (const [, b] of f) if (!slots.has(b)) { slots.set(b, off); off += (b.length + 3) & ~3; }
  const file = new Uint8Array(off);
  for (const [b, o] of slots) file.set(b, o);
  let hp = ttc ? 12 + 4 * faces.length : 0;
  const faceOffsets = [];
  let headOffset = 0;
  for (const f of faces) {
    faceOffsets.push(hp);
    const sel = Math.floor(Math.log2(f.length)), sr = 16 << sel;
    const h = new BE().u32(0x00010000).u16(f.length).u16(sr).u16(sel).u16(f.length * 16 - sr);
    for (const [tag, b] of f) {
      h.tag(tag).u32(sfntChecksum(b)).u32(slots.get(b)).u32(b.length);
      if (tag === 'head') headOffset = slots.get(b);
    }
    file.set(h.done(), hp);
    hp += headerSize(f);
  }
  if (ttc) {
    const h = new BE().tag('ttcf').u32(0x00010000).u32(faces.length);
    for (const o of faceOffsets) h.u32(o);
    file.set(h.done(), 0);
  }
  const adjust = (0xb1b0afba - sfntChecksum(file)) >>> 0;
  file[headOffset + 8] = adjust >>> 24; file[headOffset + 9] = adjust >>> 16; file[headOffset + 10] = adjust >>> 8; file[headOffset + 11] = adjust;
  return file;
}

export function tinyTTF() {
  return tinySfnt([tinyTables('Regular')]);
}

// n faces sharing every table but `name` (styles Regular, Bold, Italic, ...).
export function tinyTTC(n = 2) {
  const styles = ['Regular', 'Bold', 'Italic', 'BoldItalic'];
  const shared = tinyTables(styles[0]);
  const faces = [shared];
  for (let i = 1; i < n; i++) faces.push(shared.map(([tag, b]) => [tag, tag === 'name' ? tinyName('Tiny', styles[i % styles.length]) : b]));
  return tinySfnt(faces);
}
