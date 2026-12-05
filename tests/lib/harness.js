// Helpers for the jsc golden tests. jsc has print()/read()/writeFile() but no console.
import { fbxWriter } from '../../rig/lib/fbx-writer.js';
import { qmul, qconj, qrot, qnorm, qaxis, qFromTo, eulerDegOf, sub, norm } from '../../rig/lib/math.js';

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

// extra: [[nameId, string]], ids above 2 in increasing order (an axis name).
function tinyName(family, style, extra = []) {
  const recs = [[1, family], [2, style], ...extra];
  const n = new BE().u16(0).u16(recs.length).u16(6 + recs.length * 12);
  let off = 0;
  for (const [id, str] of recs) { n.u16(3).u16(1).u16(0x0409).u16(id).u16(str.length * 2).u16(off); off += str.length * 2; }
  for (const [, str] of recs) n.utf16(str);
  return n.done();
}

// The variable build's one axis: wght 100..900 from 400, named by name id 256.
// gvar gives each outline two regions: at 900 it widens by a fifth of its own
// width from its left edge, the advance with it (phantom point 1); at 100 it
// narrows by half that. No HVAR, avar or MVAR, so the advances come from the
// phantom points and the metrics do not vary.
const TINY_WGHT = { min: 100, default: 400, max: 900, nameId: 256 };
const fixed = (v) => Math.round(v * 65536) | 0;
function tinyFvar() {
  const a = TINY_WGHT;
  return new BE().u16(1).u16(0).u16(16).u16(2).u16(1).u16(20).u16(0).u16(8)
    .tag('wght').u32(fixed(a.min)).u32(fixed(a.default)).u32(fixed(a.max)).u16(0).u16(a.nameId).done();
}
// gvar's packed deltas: runs of at most 64, zeros, bytes or words.
function packDeltas(b, ds) {
  for (let i = 0; i < ds.length;) {
    let j = i;
    if (ds[i] === 0) {
      while (j < ds.length && j - i < 64 && ds[j] === 0) j++;
      b.u8(0x80 | (j - i - 1));
    } else {
      const words = ds[i] < -128 || ds[i] > 127;
      while (j < ds.length && j - i < 64 && ds[j] !== 0 && (ds[j] < -128 || ds[j] > 127) === words) j++;
      b.u8((words ? 0x40 : 0) | (j - i - 1));
      for (let k = i; k < j; k++) words ? b.i16(ds[k]) : b.u8(ds[k]);
    }
    i = j;
  }
}
function tinyGvar() {
  const datas = TINY_GLYPHS.map(g => {
    if (!g.contours) return new Uint8Array(0);
    const pts = g.contours.flat(), xs = pts.map(p => p[0]);
    const x0 = Math.min(...xs), w = Math.max(...xs) - x0;
    // The outline's points, then the four phantom points (origin, advance, top, bottom).
    const heavy = [...pts.map(p => Math.round((p[0] - x0) / 5)), 0, Math.round(w / 5), 0, 0];
    const light = heavy.map(d => -Math.round(d / 2));
    const zeros = heavy.map(() => 0);
    const tuples = [[0x4000, heavy], [0xc000, light]].map(([peak, xd]) => {
      const t = new BE().u8(0); // private point numbers: 0 = every point, phantoms included
      packDeltas(t, xd); packDeltas(t, zeros);
      return [peak, t.done()];
    });
    const v = new BE().u16(tuples.length).u16(4 + 6 * tuples.length);
    for (const [peak, t] of tuples) v.u16(t.length).u16(0x8000 | 0x2000).u16(peak); // embedded peak, private points
    for (const [, t] of tuples) v.bytes(t);
    if (v.length % 2) v.u8(0);
    return v.done();
  });
  const n = TINY_GLYPHS.length, start = 20 + 4 * (n + 1);
  const h = new BE().u16(1).u16(0).u16(1).u16(0).u32(start).u16(n).u16(1).u32(start);
  let off = 0;
  for (const d of datas) { h.u32(off); off += d.length; }
  h.u32(off);
  for (const d of datas) h.bytes(d);
  return h.done();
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
    .i16(0).bytes(new Array(10).fill(0)).u32(0).u32(0).u32(0).u32(0).tag('ICOG').u16(0x40).u16(0x20).u16(0x44)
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

// { variable: true } adds fvar and gvar (TINY_WGHT) and the axis's name; the
// default instance is the static font's outlines.
export function tinyTTF({ variable = false } = {}) {
  if (!variable) return tinySfnt([tinyTables('Regular')]);
  const t = tinyTables('Regular').map(([tag, b]) => [tag, tag === 'name' ? tinyName('Tiny', 'Regular', [[TINY_WGHT.nameId, 'Weight']]) : b]);
  t.push(['fvar', tinyFvar()], ['gvar', tinyGvar()]);
  t.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return tinySfnt([t]);
}

// n faces sharing every table but `name` (styles Regular, Bold, Italic, ...).
export function tinyTTC(n = 2) {
  const styles = ['Regular', 'Bold', 'Italic', 'BoldItalic'];
  const shared = tinyTables(styles[0]);
  const faces = [shared];
  for (let i = 1; i < n; i++) faces.push(shared.map(([tag, b]) => [tag, tag === 'name' ? tinyName('Tiny', styles[i % styles.length]) : b]));
  return tinySfnt(faces);
}

// ---- Mesh fixtures for the baker: one unit cube as FBX, GLB and OBJ. ----

// The cube's six outward quads over corners index = x + 2y + 4z (coordinates
// ±1), each with uv (0,0) (1,0) (1,1) (0,1) and its face normal.
const CUBE_FACES = [
  [[1, 3, 7, 5], [1, 0, 0]], [[0, 4, 6, 2], [-1, 0, 0]],
  [[2, 6, 7, 3], [0, 1, 0]], [[0, 1, 5, 4], [0, -1, 0]],
  [[4, 5, 7, 6], [0, 0, 1]], [[0, 2, 3, 1], [0, 0, -1]],
];
const CUBE_CORNERS = Array.from({ length: 8 }, (_, i) => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
const QUAD_UV = [[0, 0], [1, 0], [1, 1], [0, 1]];

class LE {
  constructor() { this.b = []; }
  u8(v) { this.b.push(v & 255); return this; }
  u32(v) { for (let k = 0; k < 4; k++) this.b.push((v >>> (8 * k)) & 255); return this; }
  i32(v) { return this.u32(v >>> 0); }
  i64(v) { this.u32(v >>> 0); return this.u32(v < 0 ? 0xffffffff : Math.floor(v / 4294967296)); }
  f32(v) { const d = new DataView(new ArrayBuffer(4)); d.setFloat32(0, v, true); for (let k = 0; k < 4; k++) this.b.push(d.getUint8(k)); return this; }
  f64(v) { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v, true); for (let k = 0; k < 8; k++) this.b.push(d.getUint8(k)); return this; }
  str(s) { for (let i = 0; i < s.length; i++) this.b.push(s.charCodeAt(i)); return this; }
  bytes(u) { for (const x of u) this.b.push(x); return this; }
  at(offset, v) { for (let k = 0; k < 4; k++) this.b[offset + k] = (v >>> (8 * k)) & 255; }
  get length() { return this.b.length; }
  done() { return new Uint8Array(this.b); }
}

// A binary FBX 7.4 of the cube (8 control points, 6 quads), as fbxcel writes
// one: magic, nodes with u32 end offsets, 13-byte end markers where a node has
// children or no attributes, the implicit root's end, the standard footer.
// Normals are per polygon vertex (Direct), UVs per polygon vertex through
// UVIndex (IndexToDirect). The options grow the file around the same cube, so
// every variant is the same 24 corners and their digests read across:
//   normals: false      no normal layer (the importer makes flat ones)
//   uvSets: 2           a second UV set, map2, the first's scaled by half
//   colors: true        one colour set, a colour per face
//   skinned: true       a two-bone skin (root, tip under it) whose weights do
//                       not sum to 1, and a rotated, translated TransformLink
//   hierarchy: true     the mesh's Model with a translation, pre-rotation and
//                       pivot under a rotated, scaled parent, plus GlobalSettings
// `geometries: 2` adds a second cube, moved +3 in x, with its own Model and,
// when skinned, its own Skin and two clusters (root2, tip2): the picker's
// fixture, and the proof that a geometry takes only its own skin's clusters.
// `oddities` gives the mesh's Model a RotationOrder the bake does not apply
// and adds two Null models that are each other's parent: the reader's
// warnings, on a geometry that stays the plain cube.
// `cycle: true` is the Animation Importer's fixture: the cube skinned to a
// symmetric rig (root at the origin; arm_L at (1, 1, 0) and arm_R at
// (-1, 1, 0), each other's reflection) and a two-second take `cycle` at
// 30 fps in which the root travels +Z (0 -> 2) and yaws 0 -> 90 degrees
// about Y while bobbing in Y with a one-second period, and the arms swing
// about X in antiphase with the same period (-30, 30, -30, 30, -30 and the
// reverse, linear keys every half second). So it has a one-second cycle
// once the root's travel and yaw are extracted, one L/R pair for mirror,
// and a travelling, yawing root for root motion. Exclusive of `skinned`
// and `animated`.
export function tinyFBX({ normals = true, uvSets = 1, colors = false, skinned = false, hierarchy = false, geometries = 1, oddities = false, animated = false, cycle = false } = {}) {
  if (cycle && (skinned || animated)) throw new Error('tinyFBX: cycle is its own rig and take');
  const w = new LE();
  w.str('Kaydara FBX Binary  ').u8(0).u8(0x1a).u8(0).u32(7400);
  // node(name, attrs, children): attrs are [type, value]; children functions.
  const node = (name, attrs, children = []) => {
    const start = w.length;
    w.u32(0).u32(attrs.length).u32(0).u8(name.length).str(name);
    const a0 = w.length;
    for (const [t, v] of attrs) {
      w.u8(t.charCodeAt(0));
      if (t === 'L') w.i64(v);
      else if (t === 'I') w.i32(v);
      else if (t === 'D') w.f64(v);
      else if (t === 'S') { w.u32(v.length); w.str(v); }
      else if (t === 'd') { w.u32(v.length).u32(0).u32(v.length * 8); for (const x of v) w.f64(x); }
      else if (t === 'i') { w.u32(v.length).u32(0).u32(v.length * 4); for (const x of v) w.i32(x); }
      else if (t === 'l') { w.u32(v.length).u32(0).u32(v.length * 8); for (const x of v) w.i64(x); }
      else if (t === 'f') { w.u32(v.length).u32(0).u32(v.length * 4); for (const x of v) w.f32(x); }
    }
    w.at(start + 8, w.length - a0);
    for (const c of children) c();
    if (children.length || !attrs.length) for (let k = 0; k < 13; k++) w.u8(0);
    w.at(start, w.length);
  };
  // A layer element: its data per polygon vertex, through an index array when given.
  const layer = (kind, index, name, reference, dataName, data, indexName = null, indices = null) => () => node(kind, [['I', index]], [
    () => node('Version', [['I', 101]]),
    ...(name ? [() => node('Name', [['S', name]])] : []),
    () => node('MappingInformationType', [['S', 'ByPolygonVertex']]),
    () => node('ReferenceInformationType', [['S', reference]]),
    () => node(dataName, [['d', data]]),
    ...(indices ? [() => node(indexName, [['i', indices]])] : []),
  ]);
  // A Properties70 block of P nodes: name, type, label, flags, then f64 values (an
  // integer value is written as ['I', v]).
  const P = (name, type, label, flags, ...values) => () => node('P', [['S', name], ['S', type], ['S', label], ['S', flags], ...values.map(v => Array.isArray(v) ? v : ['D', v])]);
  const props = (ps) => () => node('Properties70', [], ps);
  const model = (id, name, subclass, ps = []) => () => node('Model', [['L', id], ['S', `${name}\0\x01Model`], ['S', subclass]], [
    () => node('Version', [['I', 232]]),
    ...(ps.length ? [props(ps)] : []),
  ]);

  const positions = CUBE_CORNERS.flat();
  const pvi = [], faceNormals = [], uvIndex = [], faceColors = [];
  CUBE_FACES.forEach(([q, n], f) => {
    q.forEach((c, k) => { pvi.push(k === 3 ? ~c : c); faceNormals.push(...n); uvIndex.push(k); faceColors.push(f / 5, 1 - f / 5, 0.5, 1); });
  });
  const geometry = [
    () => node('Vertices', [['d', positions]]),
    () => node('PolygonVertexIndex', [['i', pvi]]),
  ];
  if (normals) geometry.push(layer('LayerElementNormal', 0, null, 'Direct', 'Normals', faceNormals));
  geometry.push(layer('LayerElementUV', 0, 'map1', 'IndexToDirect', 'UV', QUAD_UV.flat(), 'UVIndex', uvIndex));
  if (uvSets > 1) geometry.push(layer('LayerElementUV', 1, 'map2', 'IndexToDirect', 'UV', QUAD_UV.flat().map(v => v * 0.5), 'UVIndex', uvIndex));
  if (colors) geometry.push(layer('LayerElementColor', 0, 'colorSet1', 'Direct', 'Colors', faceColors));

  const objects = [() => node('Geometry', [['L', 1000], ['S', 'cube\0\x01Geometry'], ['S', 'Mesh']], geometry)];
  const conns = [];
  const C = (child, parent) => conns.push(() => node('C', [['S', 'OO'], ['L', child], ['L', parent]]));
  const CP = (child, parent, prop) => conns.push(() => node('C', [['S', 'OP'], ['L', child], ['L', parent], ['S', prop]]));
  if (geometries > 1) {
    const geometry2 = geometry.map((g, i) => (i === 0 ? () => node('Vertices', [['d', positions.map((v, k) => (k % 3 === 0 ? v + 3 : v))]]) : g));
    objects.push(() => node('Geometry', [['L', 1001], ['S', 'cube2\0\x01Geometry'], ['S', 'Mesh']], geometry2));
    objects.push(model(2002, 'cube2', 'Mesh'));
    C(1001, 2002);
    C(2002, 0);
  }
  if (skinned || hierarchy || oddities || cycle) {
    // The mesh's own Model; with a hierarchy it carries a transform and sits under a parent.
    objects.push(model(2000, 'cube', 'Mesh', hierarchy ? [
      P('Lcl Translation', 'Lcl Translation', '', 'A', 1, 2, 3),
      P('PreRotation', 'Vector3D', 'Vector', '', 90, 0, 0),
      P('RotationPivot', 'Vector3D', 'Vector', '', 0, 0.5, 0),
    ] : oddities ? [P('RotationOrder', 'enum', '', '', ['I', 3])] : []));
    C(1000, 2000);
    C(2000, hierarchy ? 2001 : 0);
  }
  if (oddities) {
    objects.push(model(2005, 'loopA', 'Null'), model(2006, 'loopB', 'Null'));
    C(2005, 2006);
    C(2006, 2005);
  }
  if (hierarchy) {
    objects.push(model(2001, 'rig', 'Null', [
      P('Lcl Rotation', 'Lcl Rotation', '', 'A', 0, 0, 30),
      P('Lcl Scaling', 'Lcl Scaling', '', 'A', 2, 2, 2),
    ]));
    C(2001, 0);
  }
  if (skinned) {
    // Column-major, as FBX stores a matrix: the tip is turned 90° about X and moved up 1.
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const tipLink = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 1];
    const cluster = (id, name, indexes, weights, link) => () => node('Deformer', [['L', id], ['S', `${name}\0\x01SubDeformer`], ['S', 'Cluster']], [
      () => node('Version', [['I', 100]]),
      () => node('Indexes', [['i', indexes]]),
      () => node('Weights', [['d', weights]]),
      () => node('Transform', [['d', identity]]),
      () => node('TransformLink', [['d', link]]),
    ]);
    objects.push(model(3001, 'root', 'LimbNode'), model(3002, 'tip', 'LimbNode'));
    objects.push(() => node('Deformer', [['L', 4000], ['S', 'skin\0\x01Deformer'], ['S', 'Skin']], [() => node('Version', [['I', 101]])]));
    // Weights that do not sum to 1 (0.8 alone; 0.3 + 0.9): the importer normalises.
    objects.push(cluster(4001, 'root', [0, 1, 2, 3, 4, 5, 6, 7], [0.8, 0.8, 0.8, 0.8, 0.3, 0.3, 0.3, 0.3], identity));
    objects.push(cluster(4002, 'tip', [4, 5, 6, 7], [0.9, 0.9, 0.9, 0.9], tipLink));
    C(4000, 1000); C(4001, 4000); C(4002, 4000);
    C(3001, 4001); C(3002, 4002);
    C(3002, 3001); C(3001, 0);
    if (geometries > 1) {
      objects.push(model(3011, 'root2', 'LimbNode'), model(3012, 'tip2', 'LimbNode'));
      objects.push(() => node('Deformer', [['L', 4010], ['S', 'skin2\0\x01Deformer'], ['S', 'Skin']], [() => node('Version', [['I', 101]])]));
      objects.push(cluster(4011, 'root2', [0, 1, 2, 3, 4, 5, 6, 7], [1, 1, 1, 1, 0.5, 0.5, 0.5, 0.5], identity));
      objects.push(cluster(4012, 'tip2', [4, 5, 6, 7], [0.5, 0.5, 0.5, 0.5], tipLink));
      C(4010, 1001); C(4011, 4010); C(4012, 4010);
      C(3011, 4011); C(3012, 4012);
      C(3012, 3011); C(3011, 0);
    }
  }

  if (cycle) {
    const SECOND = 46186158000;
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const link = (x) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1, 0, 1];
    const cluster = (id, name, indexes, weights, link) => () => node('Deformer', [['L', id], ['S', `${name}\0\x01SubDeformer`], ['S', 'Cluster']], [
      () => node('Version', [['I', 100]]),
      () => node('Indexes', [['i', indexes]]),
      () => node('Weights', [['d', weights]]),
      () => node('Transform', [['d', identity]]),
      () => node('TransformLink', [['d', link]]),
    ]);
    // The arms take half of the top corners on their side; the root the rest.
    const cornersL = CUBE_CORNERS.map((c, i) => (c[0] > 0 && c[1] > 0 ? i : -1)).filter(i => i >= 0);
    const cornersR = CUBE_CORNERS.map((c, i) => (c[0] < 0 && c[1] > 0 ? i : -1)).filter(i => i >= 0);
    const rootWeights = CUBE_CORNERS.map((c, i) => (cornersL.includes(i) || cornersR.includes(i) ? 0.5 : 1));
    objects.push(model(3001, 'root', 'LimbNode'));
    objects.push(model(3002, 'arm_L', 'LimbNode', [P('Lcl Translation', 'Lcl Translation', '', 'A', 1, 1, 0)]));
    objects.push(model(3003, 'arm_R', 'LimbNode', [P('Lcl Translation', 'Lcl Translation', '', 'A', -1, 1, 0)]));
    objects.push(() => node('Deformer', [['L', 4000], ['S', 'skin\0\x01Deformer'], ['S', 'Skin']], [() => node('Version', [['I', 101]])]));
    objects.push(cluster(4001, 'root', [0, 1, 2, 3, 4, 5, 6, 7], rootWeights, identity));
    objects.push(cluster(4002, 'arm_L', cornersL, cornersL.map(() => 0.5), link(1)));
    objects.push(cluster(4003, 'arm_R', cornersR, cornersR.map(() => 0.5), link(-1)));
    C(4000, 1000); C(4001, 4000); C(4002, 4000); C(4003, 4000);
    C(3001, 4001); C(3002, 4002); C(3003, 4003);
    C(3002, 3001); C(3003, 3001); C(3001, 0);
    // The take: linear keys, every curve node's defaults zero.
    objects.push(() => node('AnimationStack', [['L', 5000], ['S', 'cycle\0\x01AnimStack'], ['S', '']], [
      props([P('LocalStart', 'KTime', 'Time', '', ['L', 0]), P('LocalStop', 'KTime', 'Time', '', ['L', 2 * SECOND]), P('ReferenceStart', 'KTime', 'Time', '', ['L', 0]), P('ReferenceStop', 'KTime', 'Time', '', ['L', 2 * SECOND])]),
    ]));
    objects.push(() => node('AnimationLayer', [['L', 5001], ['S', 'BaseLayer\0\x01AnimLayer'], ['S', '']]));
    const curveNode = (id, name) => objects.push(() => node('AnimationCurveNode', [['L', id], ['S', `${name}\0\x01AnimCurveNode`], ['S', '']], [
      props([P('d|X', 'Number', '', 'A', 0), P('d|Y', 'Number', '', 'A', 0), P('d|Z', 'Number', '', 'A', 0)]),
    ]));
    const curve = (id, times, values) => objects.push(() => node('AnimationCurve', [['L', id], ['S', '\0\x01AnimCurve'], ['S', '']], [
      () => node('Default', [['D', 0]]),
      () => node('KeyVer', [['I', 4009]]),
      () => node('KeyTime', [['l', times.map(t => Math.round(t * SECOND))]]),
      () => node('KeyValueFloat', [['f', values]]),
      () => node('KeyAttrFlags', [['i', [4]]]),
      () => node('KeyAttrDataFloat', [['f', [0, 0, 0, 0]]]),
      () => node('KeyAttrRefCount', [['i', [times.length]]]),
    ]));
    const halves = [0, 0.5, 1, 1.5, 2];
    curveNode(5002, 'T'); curve(5003, halves, [0, 0.1, 0, 0.1, 0]); curve(5004, [0, 2], [0, 2]);
    CP(5002, 3001, 'Lcl Translation'); CP(5003, 5002, 'd|Y'); CP(5004, 5002, 'd|Z'); C(5002, 5001);
    curveNode(5005, 'R'); curve(5006, [0, 2], [0, 90]);
    CP(5005, 3001, 'Lcl Rotation'); CP(5006, 5005, 'd|Y'); C(5005, 5001);
    curveNode(5007, 'R'); curve(5008, halves, [-30, 30, -30, 30, -30]);
    CP(5007, 3002, 'Lcl Rotation'); CP(5008, 5007, 'd|X'); C(5007, 5001);
    curveNode(5009, 'R'); curve(5010, halves, [30, -30, 30, -30, 30]);
    CP(5009, 3003, 'Lcl Rotation'); CP(5010, 5009, 'd|X'); C(5009, 5001);
    C(5001, 5000);
  }
  if (animated) {
    // One take, one second at 30 fps: the tip (a LimbNode of the skinned
    // rig, or a bone of its own) turns 0 -> 90 degrees about Z, two linear
    // keys. KTime is 46 186 158 000 per second.
    const SECOND = 46186158000;
    if (!skinned) objects.push(model(3002, 'tip', 'LimbNode'), model(3001, 'root', 'LimbNode')), C(3002, 3001), C(3001, 0);
    objects.push(() => node('AnimationStack', [['L', 5000], ['S', 'Take 001\0\x01AnimStack'], ['S', '']], [
      props([P('LocalStart', 'KTime', 'Time', '', ['L', 0]), P('LocalStop', 'KTime', 'Time', '', ['L', SECOND]), P('ReferenceStart', 'KTime', 'Time', '', ['L', 0]), P('ReferenceStop', 'KTime', 'Time', '', ['L', SECOND])]),
    ]));
    objects.push(() => node('AnimationLayer', [['L', 5001], ['S', 'BaseLayer\0\x01AnimLayer'], ['S', '']]));
    objects.push(() => node('AnimationCurveNode', [['L', 5002], ['S', 'R\0\x01AnimCurveNode'], ['S', '']], [
      props([P('d|X', 'Number', '', 'A', 0), P('d|Y', 'Number', '', 'A', 0), P('d|Z', 'Number', '', 'A', 0)]),
    ]));
    objects.push(() => node('AnimationCurve', [['L', 5003], ['S', '\0\x01AnimCurve'], ['S', '']], [
      () => node('Default', [['D', 0]]),
      () => node('KeyVer', [['I', 4009]]),
      () => node('KeyTime', [['l', [0, SECOND]]]),
      () => node('KeyValueFloat', [['f', [0, 90]]]),
      () => node('KeyAttrFlags', [['i', [4]]]),
      () => node('KeyAttrDataFloat', [['f', [0, 0, 0, 0]]]),
      () => node('KeyAttrRefCount', [['i', [2]]]),
    ]));
    C(5001, 5000); C(5002, 5001);
    CP(5003, 5002, 'd|Z'); CP(5002, 3002, 'Lcl Rotation');
  }
  node('Documents', [], [() => node('Document', [['L', 999], ['S', 'Scene\0\x01Document'], ['S', 'Scene']])]);
  if (hierarchy) node('GlobalSettings', [], [props([P('UnitScaleFactor', 'double', 'Number', '', 1)])]);
  else if (animated || cycle) node('GlobalSettings', [], [props([P('TimeMode', 'enum', '', '', ['I', 6])])]);
  node('Objects', [], objects);
  node('Connections', [], conns);
  for (let k = 0; k < 13; k++) w.u8(0);
  w.bytes([0xf0, 0xb1, 0xa2, 0x03, 0xd4, 0xc5, 0xd6, 0x67, 0xb8, 0x79, 0xfa, 0x8b, 0x1c, 0xfd, 0x2e, 0x7f]);
  while (w.length % 16) w.u8(0);
  w.u32(0).u32(7400);
  for (let k = 0; k < 120; k++) w.u8(0);
  w.bytes([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b]);
  return w.done();
}

// ---- The rig's fixture: a small humanoid. ----

// The T-pose of a 1.7-unit character in venus space (Y up, facing +Z, its
// left side on +X): [vrm role, mixamo name, parent role, position].
const HUMANOID = [
  ['root', null, null, [0, 0, 0]],
  ['hips', 'Hips', 'root', [0, 1, 0]],
  ['spine', 'Spine', 'hips', [0, 1.1, 0]],
  ['chest', 'Spine1', 'spine', [0, 1.25, 0]],
  ['upperChest', 'Spine2', 'chest', [0, 1.38, 0]],
  ['neck', 'Neck', 'upperChest', [0, 1.5, 0]],
  ['head', 'Head', 'neck', [0, 1.6, 0]],
  ['jaw', null, 'head', [0, 1.58, 0.04]],
  ...['left', 'right'].flatMap((side) => {
    const s = side === 'left' ? 1 : -1, M = side === 'left' ? 'Left' : 'Right';
    return [
      [`${side}Eye`, `${M}Eye`, 'head', [0.03 * s, 1.66, 0.08]],
      [`${side}Shoulder`, `${M}Shoulder`, 'upperChest', [0.04 * s, 1.45, 0]],
      [`${side}UpperArm`, `${M}Arm`, `${side}Shoulder`, [0.17 * s, 1.45, 0]],
      [`${side}LowerArm`, `${M}ForeArm`, `${side}UpperArm`, [0.45 * s, 1.45, 0]],
      [`${side}Hand`, `${M}Hand`, `${side}LowerArm`, [0.71 * s, 1.45, 0]],
      [`${side}ThumbMetacarpal`, `${M}HandThumb1`, `${side}Hand`, [0.73 * s, 1.43, 0.03]],
      [`${side}ThumbProximal`, `${M}HandThumb2`, `${side}ThumbMetacarpal`, [0.76 * s, 1.42, 0.05]],
      [`${side}ThumbDistal`, `${M}HandThumb3`, `${side}ThumbProximal`, [0.785 * s, 1.41, 0.065]],
      [`${side}IndexProximal`, `${M}HandIndex1`, `${side}Hand`, [0.79 * s, 1.45, 0.02]],
      [`${side}IndexIntermediate`, `${M}HandIndex2`, `${side}IndexProximal`, [0.83 * s, 1.45, 0.02]],
      [`${side}IndexDistal`, `${M}HandIndex3`, `${side}IndexIntermediate`, [0.855 * s, 1.45, 0.02]],
      [`${side}MiddleProximal`, `${M}HandMiddle1`, `${side}Hand`, [0.795 * s, 1.45, -0.005]],
      [`${side}MiddleIntermediate`, `${M}HandMiddle2`, `${side}MiddleProximal`, [0.84 * s, 1.45, -0.005]],
      [`${side}MiddleDistal`, `${M}HandMiddle3`, `${side}MiddleIntermediate`, [0.865 * s, 1.45, -0.005]],
      [`${side}UpperLeg`, `${M}UpLeg`, 'hips', [0.09 * s, 0.95, 0]],
      [`${side}LowerLeg`, `${M}Leg`, `${side}UpperLeg`, [0.09 * s, 0.52, 0]],
      [`${side}Foot`, `${M}Foot`, `${side}LowerLeg`, [0.09 * s, 0.08, 0]],
      [`${side}Toes`, `${M}ToeBase`, `${side}Foot`, [0.09 * s, 0.02, 0.13]],
    ];
  }),
];

// The humanoid as a skinned binary FBX: one small cube per bone, weighted 1
// to it. `names: 'vrm'` (the default) names the bones by their VRM roles
// under a `root` bone; `names: 'mixamo'` uses "mixamorig:" names and no root
// bone. `roll: true` gives every bone a bind rotation (its +Y along the bone
// to its first child, then turned 15 degrees about that axis), the way
// Blender and Mixamo rigs come, which the rig has to see past; otherwise
// every bind rotation is the identity. Returns { bytes, bones } where bones
// are [{ name, role, parent, t, q }] in file order, world bind.
export function tinyHumanoid({ names = 'vrm', roll = false } = {}) {
  const rows = HUMANOID.filter(r => names === 'vrm' || r[1]);
  const index = new Map(rows.map((r, i) => [r[0], i]));
  const bones = rows.map(([role, mixamo, parent, t]) => ({ role, name: names === 'vrm' ? role : `mixamorig:${mixamo}`, parent: index.has(parent) ? index.get(parent) : -1, t, q: [0, 0, 0, 1] }));
  if (roll) {
    bones.forEach((b, i) => {
      const child = bones.findIndex(c => c.parent === i);
      const dir = child >= 0 ? norm(sub(bones[child].t, b.t)) : b.parent >= 0 ? norm(sub(b.t, bones[b.parent].t), [0, 1, 0]) : [0, 1, 0];
      b.q = qnorm(qmul(qaxis(dir, 15 * Math.PI / 180), qFromTo([0, 1, 0], dir)));
    });
  }
  const { node, P, props, model, finish } = fbxWriter();
  const S = 0.015, positions = [], pvi = [], normals = [], uvIndex = [];
  bones.forEach((b, i) => {
    CUBE_CORNERS.forEach(c => positions.push(b.t[0] + c[0] * S, b.t[1] + c[1] * S, b.t[2] + c[2] * S));
    CUBE_FACES.forEach(([q, n]) => q.forEach((c, k) => { pvi.push(k === 3 ? ~(c + 8 * i) : c + 8 * i); normals.push(...n); uvIndex.push(k); }));
  });
  const geometry = [
    () => node('Vertices', [['d', positions]]),
    () => node('PolygonVertexIndex', [['i', pvi]]),
    () => node('LayerElementNormal', [['I', 0]], [() => node('Version', [['I', 101]]), () => node('MappingInformationType', [['S', 'ByPolygonVertex']]), () => node('ReferenceInformationType', [['S', 'Direct']]), () => node('Normals', [['d', normals]])]),
    () => node('LayerElementUV', [['I', 0]], [() => node('Version', [['I', 101]]), () => node('Name', [['S', 'map1']]), () => node('MappingInformationType', [['S', 'ByPolygonVertex']]), () => node('ReferenceInformationType', [['S', 'IndexToDirect']]), () => node('UV', [['d', QUAD_UV.flat()]]), () => node('UVIndex', [['i', uvIndex]])]),
  ];
  const objects = [() => node('Geometry', [['L', 1000], ['S', 'body\0\x01Geometry'], ['S', 'Mesh']], geometry), model(2000, 'body', 'Mesh')];
  const conns = [];
  const C = (child, parent) => conns.push(() => node('C', [['S', 'OO'], ['L', child], ['L', parent]]));
  C(1000, 2000); C(2000, 0);
  objects.push(() => node('Deformer', [['L', 4000], ['S', 'skin\0\x01Deformer'], ['S', 'Skin']], [() => node('Version', [['I', 101]])]));
  C(4000, 1000);
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  // Column-major world matrix of a rotation and translation.
  const matrix = (q, t) => { const x = qrot(q, [1, 0, 0]), y = qrot(q, [0, 1, 0]), z = qrot(q, [0, 0, 1]); return [...x, 0, ...y, 0, ...z, 0, ...t, 1]; };
  bones.forEach((b, i) => {
    const pq = b.parent >= 0 ? bones[b.parent].q : [0, 0, 0, 1], pt = b.parent >= 0 ? bones[b.parent].t : [0, 0, 0];
    const lt = qrot(qconj(pq), sub(b.t, pt)), lr = eulerDegOf(qmul(qconj(pq), b.q));
    objects.push(model(3000 + i, b.name, 'LimbNode', [P('Lcl Translation', 'Lcl Translation', '', 'A', ...lt), P('Lcl Rotation', 'Lcl Rotation', '', 'A', ...lr)]));
    objects.push(() => node('Deformer', [['L', 5000 + i], ['S', `${b.name}\0\x01SubDeformer`], ['S', 'Cluster']], [
      () => node('Version', [['I', 100]]),
      () => node('Indexes', [['i', Array.from({ length: 8 }, (_, k) => 8 * i + k)]]),
      () => node('Weights', [['d', Array(8).fill(1)]]),
      () => node('Transform', [['d', identity]]),
      () => node('TransformLink', [['d', matrix(b.q, b.t)]]),
    ]));
    C(5000 + i, 4000); C(3000 + i, 5000 + i);
    C(3000 + i, b.parent >= 0 ? 3000 + b.parent : 0);
  });
  node('Documents', [], [() => node('Document', [['L', 999], ['S', 'Scene\0\x01Document'], ['S', 'Scene']])]);
  node('Objects', [], objects);
  node('Connections', [], conns);
  return { bytes: finish(), bones: bones.map(b => ({ name: b.name, role: b.role, parent: b.parent, t: b.t.slice(), q: b.q.slice() })) };
}

// tinyFBX()'s default cube as ASCII FBX 7.4, the way the SDK writes text: the
// same arrays, `*N { a: ... }` for each, object names spelled "Class::Name".
export function tinyFBXAscii() {
  const positions = CUBE_CORNERS.flat();
  const pvi = [], faceNormals = [], uvIndex = [];
  CUBE_FACES.forEach(([q, n]) => q.forEach((c, k) => { pvi.push(k === 3 ? ~c : c); faceNormals.push(...n); uvIndex.push(k); }));
  const arr = (name, values, depth) => `${'\t'.repeat(depth)}${name}: *${values.length} {\n${'\t'.repeat(depth + 1)}a: ${values.join(',')}\n${'\t'.repeat(depth)}}\n`;
  return '; FBX 7.4.0 project file\n; a cube, as tests/lib/harness.js tinyFBX() writes it in binary\n\n'
    + 'Documents:  {\n\tDocument: 999, "Document::Scene", "Scene"\n}\n'
    + 'Objects:  {\n\tGeometry: 1000, "Geometry::cube", "Mesh" {\n'
    + arr('Vertices', positions, 2) + arr('PolygonVertexIndex', pvi, 2)
    + '\t\tLayerElementNormal: 0 {\n\t\t\tVersion: 101\n\t\t\tMappingInformationType: "ByPolygonVertex"\n\t\t\tReferenceInformationType: "Direct"\n'
    + arr('Normals', faceNormals, 3) + '\t\t}\n'
    + '\t\tLayerElementUV: 0 {\n\t\t\tVersion: 101\n\t\t\tName: "map1"\n\t\t\tMappingInformationType: "ByPolygonVertex"\n\t\t\tReferenceInformationType: "IndexToDirect"\n'
    + arr('UV', QUAD_UV.flat(), 3) + arr('UVIndex', uvIndex, 3) + '\t\t}\n'
    + '\t}\n}\nConnections:  {\n}\n';
}

// The cube as a GLB: 24 vertices (4 per face) with normals and UVs (glTF's v
// runs down: stored as 1 - v), 36 u16 indices, under a node scaled by 2 and
// moved +1 in x.
export function tinyGLB() {
  const pos = [], nrm = [], uv = [], idx = [];
  for (const [q, n] of CUBE_FACES) {
    const base = pos.length / 3;
    q.forEach((c, k) => { pos.push(...CUBE_CORNERS[c]); nrm.push(...n); uv.push(QUAD_UV[k][0], 1 - QUAD_UV[k][1]); });
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const bin = new LE();
  const views = [];
  const view = (fill) => { while (bin.length % 4) bin.u8(0); const o = bin.length; fill(); views.push(`{"buffer":0,"byteOffset":${o},"byteLength":${bin.length - o}}`); };
  view(() => pos.forEach(x => bin.f32(x)));
  view(() => nrm.forEach(x => bin.f32(x)));
  view(() => uv.forEach(x => bin.f32(x)));
  view(() => idx.forEach(x => { bin.u8(x & 255); bin.u8(x >> 8); }));
  while (bin.length % 4) bin.u8(0);
  const json = `{"asset":{"version":"2.0"},"scene":0,"scenes":[{"nodes":[0]}],` +
    `"nodes":[{"mesh":0,"scale":[2,2,2],"translation":[1,0,0]}],` +
    `"meshes":[{"primitives":[{"attributes":{"POSITION":0,"NORMAL":1,"TEXCOORD_0":2},"indices":3}]}],` +
    `"buffers":[{"byteLength":${bin.length}}],"bufferViews":[${views.join(',')}],` +
    `"accessors":[{"bufferView":0,"componentType":5126,"count":24,"type":"VEC3"},` +
    `{"bufferView":1,"componentType":5126,"count":24,"type":"VEC3"},` +
    `{"bufferView":2,"componentType":5126,"count":24,"type":"VEC2"},` +
    `{"bufferView":3,"componentType":5123,"count":36,"type":"SCALAR"}]}`;
  const j = new LE().str(json);
  while (j.length % 4) j.u8(0x20);
  const out = new LE();
  out.str('glTF').u32(2).u32(12 + 8 + j.length + 8 + bin.length);
  out.u32(j.length).u32(0x4e4f534a).bytes(j.b);
  out.u32(bin.length).u32(0x004e4942).bytes(bin.b);
  return out.done();
}

// The cube as OBJ text: shared corners, one vt per quad corner, one vn per
// face; `normals` false leaves the vn out (the importer makes flat ones).
export function tinyOBJ({ normals = true } = {}) {
  const lines = ['# cube'];
  for (const c of CUBE_CORNERS) lines.push(`v ${c.join(' ')}`);
  for (const t of QUAD_UV) lines.push(`vt ${t.join(' ')}`);
  if (normals) for (const [, n] of CUBE_FACES) lines.push(`vn ${n.join(' ')}`);
  CUBE_FACES.forEach(([q], f) => lines.push('f ' + q.map((c, k) => normals ? `${c + 1}/${k + 1}/${f + 1}` : `${c + 1}/${k + 1}`).join(' ')));
  return lines.join('\n') + '\n';
}
