// The hemisphere pass of venus_engine core/bake (ambient occlusion,
// thickness, bent normal) on the GPU, for bake-gpu.js. One invocation per
// texel of a strip: its samples come from the wasm's G-buffer
// (bake::GSAMPLE = 16 f32 each: hit position, shading normal, geometric
// normal, the low frame's n and t, its sign; sign 0 is no hit), its rays
// traverse the BVH bake.wasm built (bake_high_nodes / bake_high_tris, as
// uploaded), and its values leave as 16-bit numbers for
// Job::put_hemisphere. Function for function the Rust: bake.rs
// hemisphere_rows, hemisphere, visibility, to_tangent, put3; bvh.rs
// closest, any, slab, hit_tri; math.rs onb, pcg, sobol2, unit,
// cos_sin_turns. The integers (Sobol points, hash keys) are exact; the
// floats are f32 on another processor (cos_sin_turns is f64 in the Rust),
// so the maps agree with the CPU's within sampling noise, not bit for bit.

struct Node { mn: vec3f, a: u32, mx: vec3f, b: u32 };

// Job::hemisphere_uniform's 64 bytes; `first` (the Rust's padding word) is
// set by bake-gpu.js when a strip is dispatched in pieces.
struct Hemi {
  width: u32, rows: u32, y0: u32, spp: u32,
  rays: u32, maps: u32, flags: u32, seed: u32,
  eps: f32, bias: f32, limit: f32, cos_max: f32,
  a0: f32, a1: f32, a2: f32, first: u32,
};

@group(0) @binding(0) var<storage, read> nodes: array<Node>;
@group(0) @binding(1) var<storage, read> tris: array<f32>;
@group(0) @binding(2) var<storage, read> gbuf: array<f32>;
@group(0) @binding(3) var<storage, read_write> outv: array<u32>;
@group(0) @binding(4) var<uniform> H: Hemi;

const MAP_AO = 4u;
const MAP_THICKNESS = 8u;
const MAP_BENT = 16u;
const UNIFORM = 1u;
const ALLOW_FULL = 2u;
const OBJECT_SPACE = 4u;
const DIRECTX = 8u;
const BIG = 3.0e38;      // "no hit" and "the whole scene": WGSL has no infinity
const SLACK = 1e-6;      // bvh.rs BARY_SLACK
const STACK = 64u;       // bvh.rs STACK

// ---------- math.rs ----------

fn pcg(v: u32) -> u32 {
  let state = v * 747796405u + 2891336453u;
  let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
  return (word >> 22u) ^ word;
}

fn sobol2(i: u32) -> vec2u {
  var v = 1u << 31u;
  var y = 0u;
  var k = i;
  loop {
    if (k == 0u) { break; }
    if ((k & 1u) != 0u) { y ^= v; }
    k >>= 1u;
    v ^= v >> 1u;
  }
  return vec2u(reverseBits(i), y);
}

fn unit(bits: u32) -> f32 { return f32(bits >> 8u) * (1.0 / 16777216.0); }

// (cos 2πt, sin 2πt): the Rust's octant reduction and polynomials, in f32.
fn cos_sin_turns(t0: f32) -> vec2f {
  let t = t0 - floor(t0);
  let o = floor(t * 8.0);
  let r = t * 8.0 - o;
  let oi = u32(o) & 7u;
  let x = select(r, 1.0 - r, (oi & 1u) == 1u) * 0.78539816339744831;
  let x2 = x * x;
  let s = x * (1.0 + x2 * (-1.0 / 6.0 + x2 * (1.0 / 120.0 + x2 * (-1.0 / 5040.0 + x2 * (1.0 / 362880.0)))));
  let c = 1.0 + x2 * (-0.5 + x2 * (1.0 / 24.0 + x2 * (-1.0 / 720.0 + x2 * (1.0 / 40320.0))));
  switch oi {
    case 0u: { return vec2f(c, s); }
    case 1u: { return vec2f(s, c); }
    case 2u: { return vec2f(-s, c); }
    case 3u: { return vec2f(-c, s); }
    case 4u: { return vec2f(-c, -s); }
    case 5u: { return vec2f(-s, -c); }
    case 6u: { return vec2f(s, -c); }
    default: { return vec2f(c, -s); }
  }
}

struct Basis { t: vec3f, b: vec3f };

// Duff et al., Building an Orthonormal Basis, Revisited (JCGT 2017).
fn onb(n: vec3f) -> Basis {
  let sg = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (sg + n.z);
  let b = n.x * n.y * a;
  return Basis(vec3f(1.0 + sg * n.x * n.x * a, sg * b, -sg * n.x), vec3f(b, sg + n.y * n.y * a, -n.y));
}

// V3::norm: unit length, or unchanged when the length is zero.
fn norm(v: vec3f) -> vec3f {
  let l = length(v);
  return select(v, v / l, l > 0.0);
}

fn to16(x: f32) -> u32 {
  let c = select(0.0, min(x, 1.0), x > 0.0);
  return u32(floor(c * 65535.0 + 0.5));
}

// ---------- bvh.rs ----------

// Finite reciprocals: WGSL may assume no infinities or NaNs, so a zero
// component becomes a tiny one of the same sign instead of the Rust's
// sanitised NaN (the same boxes are entered either way).
fn safe_inv(d: vec3f) -> vec3f {
  let s = select(vec3f(1.0), vec3f(-1.0), d < vec3f(0.0));
  return s / max(abs(d), vec3f(1e-20));
}

fn slab(n: Node, o: vec3f, inv: vec3f, tmin: f32, tmax: f32) -> f32 {
  let t1 = (n.mn - o) * inv;
  let t2 = (n.mx - o) * inv;
  let lo = min(t1, t2);
  let hi = max(t1, t2);
  let tn = max(tmin, max(lo.x, max(lo.y, lo.z)));
  let tf = min(tmax, min(hi.x, min(hi.y, hi.z)));
  return select(BIG, tn, tn <= tf);
}

// Möller–Trumbore, two-sided: t of a hit with tmin <= t < tmax, or BIG.
fn hit_tri(s: u32, o: vec3f, d: vec3f, tmin: f32, tmax: f32) -> f32 {
  let k = s * 9u;
  let v0 = vec3f(tris[k], tris[k + 1u], tris[k + 2u]);
  let e1 = vec3f(tris[k + 3u], tris[k + 4u], tris[k + 5u]);
  let e2 = vec3f(tris[k + 6u], tris[k + 7u], tris[k + 8u]);
  let p = cross(d, e2);
  let det = dot(e1, p);
  if (abs(det) < 1e-30) { return BIG; }
  let inv = 1.0 / det;
  let sv = o - v0;
  let u = dot(sv, p) * inv;
  if (!(u >= -SLACK && u <= 1.0 + SLACK)) { return BIG; }
  let q = cross(sv, e1);
  let v = dot(d, q) * inv;
  if (!(v >= -SLACK && u + v <= 1.0 + SLACK)) { return BIG; }
  let t = dot(e2, q) * inv;
  return select(BIG, t, t >= tmin && t < tmax);
}

// The nearest hit's t in [tmin, tmax), or BIG. `stop_at_first` is bvh.rs
// `any`: the first hit found, not the nearest.
fn trace(o: vec3f, d: vec3f, tmin: f32, tmax: f32, stop_at_first: bool) -> f32 {
  let inv = safe_inv(d);
  var best = tmax;
  var found = BIG;
  var stack: array<u32, STACK>;
  var sp = 0u;
  if (slab(nodes[0], o, inv, tmin, best) >= BIG) { return BIG; }
  var node = 0u;
  loop {
    let nd = nodes[node];
    var descend = false;
    if (nd.b > 0u) {
      for (var s = nd.a; s < nd.a + nd.b; s++) {
        let t = hit_tri(s, o, d, tmin, best);
        if (t < BIG) {
          if (stop_at_first) { return t; }
          best = t;
          found = t;
        }
      }
    } else {
      let l = nd.a;
      let r = nd.a + 1u;
      let tl = slab(nodes[l], o, inv, tmin, best);
      let tr = slab(nodes[r], o, inv, tmin, best);
      let left_first = tl <= tr;
      if (min(tl, tr) < BIG) {
        if (max(tl, tr) < BIG && sp < STACK) {
          stack[sp] = select(l, r, left_first);
          sp++;
        }
        node = select(r, l, left_first);
        descend = true;
      }
    }
    if (descend) { continue; }
    // Pop, skipping entries the best hit so far has made too far.
    var popped = false;
    loop {
      if (sp == 0u) { break; }
      sp--;
      node = stack[sp];
      if (slab(nodes[node], o, inv, tmin, best) < BIG) { popped = true; break; }
    }
    if (!popped) { break; }
  }
  return found;
}

// ---------- bake.rs ----------

fn sample_key(seed: u32, x: u32, y: u32, k: u32, kind: u32) -> u32 {
  return pcg(seed ^ pcg(x ^ pcg(y ^ pcg(k * 2u + kind))));
}

// The hemisphere around the hit's normal (or its reverse, inward): the
// unoccluded directions summed in xyz, the occluded share in w.
fn hemisphere(pos: vec3f, normal: vec3f, geo: vec3f, inward: bool, key: u32) -> vec4f {
  let n = select(normal, -normal, inward);
  let g = select(geo, -geo, inward);
  let origin = pos + g * H.eps + n * H.bias;
  let basis = onb(n);
  let sx = pcg(key);
  let sy = pcg(key ^ 0x9E3779B9u);
  let a0 = max(H.a0, 1.0);
  let weighted = H.a1 != 0.0 || H.a2 != 0.0;
  var occ = 0.0;
  var open = vec3f(0.0);
  for (var i = 0u; i < H.rays; i++) {
    let q = sobol2(i);
    let u1 = unit(q.x ^ sx);
    let u2 = unit(q.y ^ sy);
    var cos_t: f32;
    if ((H.flags & UNIFORM) != 0u) {
      cos_t = 1.0 - u1 * (1.0 - H.cos_max);
    } else {
      cos_t = sqrt(1.0 - u1 * (1.0 - H.cos_max * H.cos_max));
    }
    let sin_t = sqrt(max(1.0 - cos_t * cos_t, 0.0));
    let cs = cos_sin_turns(u2);
    let d = basis.t * (sin_t * cs.x) + basis.b * (sin_t * cs.y) + n * cos_t;
    var w = 0.0;
    if (weighted) {
      let t = trace(origin, d, 0.0, H.limit, false);
      if (t < BIG) { w = min(1.0 / (a0 + H.a1 * t + H.a2 * t * t), 1.0); }
    } else if (trace(origin, d, 0.0, H.limit, true) < BIG) {
      w = 1.0 / a0;
    }
    occ += w;
    open += d * (1.0 - w);
  }
  return vec4f(open, occ / f32(H.rays));
}

fn visibility(occluded: f32) -> f32 {
  let v = 1.0 - occluded;
  return select(max(v, 1.0 / f32(H.rays)), v, (H.flags & ALLOW_FULL) != 0u);
}

// v in the encoding frame: the exact inverse of normalize(x T + y B + z N)
// with B = sign · cross(N, T); flat (0, 0, 1) where the frame degenerates.
fn to_tangent(n: vec3f, t: vec3f, sg: f32, v: vec3f) -> vec3f {
  let b = cross(n, t) * sg;
  let row0 = cross(b, n);
  let row1 = cross(n, t);
  let row2 = cross(t, b);
  let f = select(1.0, -1.0, dot(t, row0) < 0.0);
  let r = vec3f(dot(v, row0), dot(v, row1), dot(v, row2)) * f;
  let l = length(r);
  return select(vec3f(0.0, 0.0, 1.0), r / l, l > 0.0);
}

fn at(base: u32) -> vec3f { return vec3f(gbuf[base], gbuf[base + 1u], gbuf[base + 2u]); }

// Five u32 per texel: AO, thickness and the bent normal's three channels.
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) nwg: vec3u) {
  let i = H.first + gid.x + gid.y * nwg.x * 64u;
  if (i >= H.width * H.rows) { return; }
  let x = i % H.width;
  let y = H.y0 + i / H.width;
  let want_ao = (H.maps & (MAP_AO | MAP_BENT)) != 0u;
  let want_thickness = (H.maps & MAP_THICKNESS) != 0u;
  let object_space = (H.flags & OBJECT_SPACE) != 0u;
  var ao = 0.0;
  var thick = 0.0;
  var bent = vec3f(0.0);
  var hits = 0u;
  for (var k = 0u; k < H.spp; k++) {
    let base = (i * H.spp + k) * 16u;
    let sg = gbuf[base + 15u];
    if (sg == 0.0) { continue; }
    hits++;
    let pos = at(base);
    let normal = at(base + 3u);
    let geo = at(base + 6u);
    if (want_ao) {
      let h = hemisphere(pos, normal, geo, false, sample_key(H.seed, x, y, k, 0u));
      ao += visibility(h.w);
      let dir = select(normal, norm(h.xyz), length(h.xyz) > 0.0);
      bent += select(to_tangent(at(base + 9u), at(base + 12u), sg, dir), dir, object_space);
    }
    if (want_thickness) {
      let h = hemisphere(pos, normal, geo, true, sample_key(H.seed, x, y, k, 1u));
      thick += visibility(h.w);
    }
  }
  let o = i * 5u;
  if (hits == 0u) {
    for (var c = 0u; c < 5u; c++) { outv[o + c] = 0u; }
    return;
  }
  let inv = 1.0 / f32(hits);
  var e = norm(bent);
  if ((H.flags & DIRECTX) != 0u && !object_space) { e.y = -e.y; }
  outv[o] = to16(ao * inv);
  outv[o + 1u] = to16(thick * inv);
  outv[o + 2u] = to16(e.x * 0.5 + 0.5);
  outv[o + 3u] = to16(e.y * 0.5 + 0.5);
  outv[o + 4u] = to16(e.z * 0.5 + 0.5);
}
