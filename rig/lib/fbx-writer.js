// A binary FBX 7.4 encoder: the node tree, the Properties70 helpers and the
// standard header and footer, as fbxcel writes a file. DOM-free and
// network-free like every lib/. It is the site's one FBX writer: the bake
// (fbx-take.js) writes its takes with it, and the test fixtures
// (tests/lib/harness.js tinyFBX) build their meshes with it, so the files
// venus's reader is tested against and the files the bake hands it are
// encoded by the same code.
//
//   const f = fbxWriter();
//   f.node('Objects', [], [() => f.node('Model', [['L', 1], ['S', 'hips\0\x01Model'], ['S', 'LimbNode']])]);
//   const bytes = f.finish();
//
// A node is (name, attrs, children): attrs are [type, value] with the FBX
// type codes (L i64, I i32, D f64, S string, d/i/l/f arrays, written
// uncompressed); children are functions that write their own nodes, so a
// tree is written depth first with each node's end offset patched in after.
// A node with children, or with no attributes, ends in the 13-byte null
// record. Nothing here reads a clock or a random source: the same calls give
// the same bytes.

const FOOTER_ID = [0xf0, 0xb1, 0xa2, 0x03, 0xd4, 0xc5, 0xd6, 0x67, 0xb8, 0x79, 0xfa, 0x8b, 0x1c, 0xfd, 0x2e, 0x7f];
const FOOTER_MAGIC = [0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b];

// Little-endian bytes into a buffer that doubles as it fills.
class Bytes {
  constructor() { this.buf = new Uint8Array(1 << 12); this.view = new DataView(this.buf.buffer); this.n = 0; }
  room(k) {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.n));
    this.buf = next; this.view = new DataView(next.buffer);
  }
  u8(v) { this.room(1); this.buf[this.n++] = v & 255; return this; }
  u32(v) { this.room(4); this.view.setUint32(this.n, v >>> 0, true); this.n += 4; return this; }
  i32(v) { return this.u32(v >>> 0); }
  i64(v) { this.u32(v >>> 0); return this.u32(v < 0 ? 0xffffffff : Math.floor(v / 4294967296)); }
  f32(v) { this.room(4); this.view.setFloat32(this.n, v, true); this.n += 4; return this; }
  f64(v) { this.room(8); this.view.setFloat64(this.n, v, true); this.n += 8; return this; }
  // ASCII and the \0\x01 name separators: one byte per UTF-16 unit, as FBX
  // stores the names this writer is given (bone names are checked upstream).
  str(s) { this.room(s.length); for (let i = 0; i < s.length; i++) this.buf[this.n++] = s.charCodeAt(i) & 255; return this; }
  bytes(u) { this.room(u.length); for (let i = 0; i < u.length; i++) this.buf[this.n++] = u[i] & 255; return this; }
  at(offset, v) { this.view.setUint32(offset, v >>> 0, true); }
  get length() { return this.n; }
  done() { return this.buf.slice(0, this.n); }
}

export function fbxWriter(version = 7400) {
  const w = new Bytes();
  w.str('Kaydara FBX Binary  ').u8(0).u8(0x1a).u8(0).u32(version);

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
      else throw new Error(`fbx: unknown attribute type ${t}`);
    }
    w.at(start + 8, w.length - a0);
    for (const c of children) c();
    if (children.length || !attrs.length) for (let k = 0; k < 13; k++) w.u8(0);
    w.at(start, w.length);
  };

  // A Properties70 P node: name, type, label, flags, then values (a number
  // is written as f64; give ['I', v] or ['L', v] for an integer).
  const P = (name, type, label, flags, ...values) => () => node('P', [['S', name], ['S', type], ['S', label], ['S', flags], ...values.map(v => Array.isArray(v) ? v : ['D', v])]);
  const props = (ps) => () => node('Properties70', [], ps);
  const model = (id, name, subclass, ps = []) => () => node('Model', [['L', id], ['S', `${name}\0\x01Model`], ['S', subclass]], [
    () => node('Version', [['I', 232]]),
    ...(ps.length ? [props(ps)] : []),
  ]);

  // The implicit root's end record and the standard footer.
  function finish() {
    for (let k = 0; k < 13; k++) w.u8(0);
    w.bytes(FOOTER_ID);
    while (w.length % 16) w.u8(0);
    w.u32(0).u32(version);
    for (let k = 0; k < 120; k++) w.u8(0);
    w.bytes(FOOTER_MAGIC);
    return w.done();
  }

  return { node, P, props, model, finish, get length() { return w.length; } };
}

// KTime ticks per second.
export const KTIME_SECOND = 46186158000;
