// Deterministic math for the rig: the same bits on every JavaScript engine.
//
// The bake's output is pinned byte for byte (tests/golden.json), and the
// tests run under JavaScriptCore on macOS while browsers run V8, SpiderMonkey
// and JSC. Math.sin, cos, atan2, exp and friends are not required to be
// correctly rounded, and the engines differ in the last bit, which is
// enough to move a float32 key. So the solver uses these instead: fdlibm's
// kernels (the coefficients of FreeBSD msun's k_sin.c, k_cos.c, s_atan.c and
// e_exp.c), written with + - * / and Math.sqrt only, which IEEE 754 and
// ECMAScript define exactly. They agree with the platform functions to an
// ulp or two (tests/scenarios/rig.js checks), and with themselves always.
//
// Vectors are [x, y, z]; quaternions [x, y, z, w]; angles in radians unless
// a name says deg. Nothing here allocates more than its result.

export const PI = 3.141592653589793;
export const DEG = PI / 180;
export const RAD = 180 / PI;

const PIO2_1 = 1.57079632673412561417e+00;   // first 33 bits of pi/2
const PIO2_1T = 6.07710050650619224932e-11;  // pi/2 - PIO2_1
const INVPIO2 = 6.36619772367581382433e-01;

function kSin(x) {
  const z = x * x, v = z * x;
  const r = 8.33333333332248946124e-03 + z * (-1.98412698298579493134e-04 + z * (2.75573137070700676789e-06 + z * (-2.50507602534068634195e-08 + z * 1.58969099521155010221e-10)));
  return x + v * (-1.66666666666666324348e-01 + z * r);
}
function kCos(x) {
  const z = x * x;
  const r = z * (4.16666666666666019037e-02 + z * (-1.38888888888741095749e-03 + z * (2.48015872894767294178e-05 + z * (-2.75573143513906633035e-07 + z * (2.08757232129817482790e-09 + z * -1.13596475577881948265e-11)))));
  const hz = 0.5 * z, w = 1 - hz;
  return w + (((1 - w) - hz) + z * r);
}
// x = k·π/2 + r with |r| <= π/4 (Cody–Waite; exact enough for |x| < 1e6).
function reduce(x) {
  const k = Math.round(x * INVPIO2);
  return [k, (x - k * PIO2_1) - k * PIO2_1T];
}
export function sin(x) {
  if (!Number.isFinite(x)) return NaN;
  const [k, r] = reduce(x);
  switch (((k % 4) + 4) % 4) { case 0: return kSin(r); case 1: return kCos(r); case 2: return -kSin(r); default: return -kCos(r); }
}
export function cos(x) {
  if (!Number.isFinite(x)) return NaN;
  const [k, r] = reduce(x);
  switch (((k % 4) + 4) % 4) { case 0: return kCos(r); case 1: return -kSin(r); case 2: return -kCos(r); default: return kSin(r); }
}

const ATANHI = [4.63647609000806093515e-01, 7.85398163397448278999e-01, 9.82793723247329054082e-01, 1.57079632679489655800e+00];
const ATANLO = [2.26987774529616870924e-17, 3.06161699786838301793e-17, 1.39033110312309984516e-17, 6.12323399573676603587e-17];
const AT = [3.33333333333329318027e-01, -1.99999999998764832476e-01, 1.42857142725034663711e-01, -1.11111104054623557880e-01, 9.09088713343650656196e-02, -7.69187620504482999495e-02, 6.66107313738753120669e-02, -5.83357013379057348645e-02, 4.97687799461593236017e-02, -3.65315727442169155270e-02, 1.62858201153657823623e-02];
export function atan(x) {
  if (Number.isNaN(x)) return NaN;
  const neg = x < 0;
  let a = neg ? -x : x, id;
  if (a > 1e17) return neg ? -ATANHI[3] - ATANLO[3] : ATANHI[3] + ATANLO[3];
  if (a < 0.4375) id = -1;
  else if (a < 1.1875) { if (a < 0.6875) { id = 0; a = (2 * a - 1) / (2 + a); } else { id = 1; a = (a - 1) / (a + 1); } }
  else if (a < 2.4375) { id = 2; a = (a - 1.5) / (1 + 1.5 * a); }
  else { id = 3; a = -1 / a; }
  const z = a * a, w = z * z;
  const s1 = z * (AT[0] + w * (AT[2] + w * (AT[4] + w * (AT[6] + w * (AT[8] + w * AT[10])))));
  const s2 = w * (AT[1] + w * (AT[3] + w * (AT[5] + w * (AT[7] + w * AT[9]))));
  const r = id < 0 ? a - a * (s1 + s2) : ATANHI[id] - ((a * (s1 + s2) - ATANLO[id]) - a);
  return neg ? -r : r;
}
export function atan2(y, x) {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (x === 0 && y === 0) return 0;
  if (x === 0) return y > 0 ? PI / 2 : -PI / 2;
  if (y === 0) return x > 0 ? 0 : PI;
  const t = atan((y < 0 ? -y : y) / (x < 0 ? -x : x));
  const r = x > 0 ? t : PI - t;
  return y < 0 ? -r : r;
}
const clamp1 = (v) => (v > 1 ? 1 : v < -1 ? -1 : v);
export function asin(v) { v = clamp1(v); return atan2(v, Math.sqrt((1 - v) * (1 + v))); }
export function acos(v) { v = clamp1(v); return atan2(Math.sqrt((1 - v) * (1 + v)), v); }

const LN2HI = 6.93147180369123816490e-01, LN2LO = 1.90821492927058770002e-10, INVLN2 = 1.44269504088896338700e+00;
export function exp(x) {
  if (Number.isNaN(x)) return NaN;
  if (x > 709) return Infinity;
  if (x < -745) return 0;
  const k = Math.round(x * INVLN2);
  const hi = x - k * LN2HI, lo = k * LN2LO, r = hi - lo;
  const t = r * r;
  const c = r - t * (1.66666666666666019037e-01 + t * (-2.77777777770155933842e-03 + t * (6.61375632143793436117e-05 + t * (-1.65339022054652515390e-06 + t * 4.13813679705723846039e-08))));
  let y = 1 - ((lo - (r * c) / (2 - c)) - hi);
  // × 2^k by exact doublings, in steps that cannot overflow early.
  let n = k;
  while (n > 0) { y *= 2; n--; }
  while (n < 0) { y *= 0.5; n++; }
  return y;
}

// ---- vectors ----
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a) => Math.sqrt(dot(a, a));
export const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export function norm(a, fallback = [0, 0, 1]) {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : fallback.slice();
}

// ---- quaternions ----
export const QI = [0, 0, 0, 1];
export function qmul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}
export const qconj = (q) => [-q[0], -q[1], -q[2], q[3]];
export function qnorm(q) {
  const l = Math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
  return l > 0 ? [q[0] / l, q[1] / l, q[2] / l, q[3] / l] : QI.slice();
}
// The rotated vector: q v q*.
export function qrot(q, v) {
  const [x, y, z, w] = q;
  const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}
export function qaxis(axis, angle) {
  const a = norm(axis), s = sin(angle / 2);
  return [a[0] * s, a[1] * s, a[2] * s, cos(angle / 2)];
}
// FBX's XYZ order (the default eEulerXYZ): x applied first, so R = Rz·Ry·Rx.
export function qEulerDeg(e) {
  const qx = qaxis([1, 0, 0], e[0] * DEG), qy = qaxis([0, 1, 0], e[1] * DEG), qz = qaxis([0, 0, 1], e[2] * DEG);
  return qmul(qz, qmul(qy, qx));
}
export function eulerDegOf(q) {
  const [x, y, z, w] = qnorm(q);
  const m20 = 2 * (x * z - w * y), m21 = 2 * (y * z + w * x), m22 = 1 - 2 * (x * x + y * y);
  const m10 = 2 * (x * y + w * z), m00 = 1 - 2 * (y * y + z * z);
  if (m20 > 1 - 1e-12 || m20 < -1 + 1e-12) {
    // Gimbal lock: y is ±90°, and only x - z (or x + z) is determined; put it all in z.
    const m01 = 2 * (x * y - w * z), m11 = 1 - 2 * (x * x + z * z);
    return [0, (m20 > 0 ? -90 : 90), atan2(-m01, m11) * RAD];
  }
  return [atan2(m21, m22) * RAD, asin(-m20) * RAD, atan2(m10, m00) * RAD];
}
// The Euler triple for the same rotation nearest `prev`: the two solutions
// (a, b, c) and (a + 180, 180 - b, c + 180), each component moved by whole
// turns, so a curve never jumps 360°.
export function unwrapEuler(e, prev) {
  if (!prev) return e;
  const near = (v, p) => { let d = v - p; d -= 360 * Math.round(d / 360); return p + d; };
  const a = [near(e[0], prev[0]), near(e[1], prev[1]), near(e[2], prev[2])];
  const b = [near(e[0] + 180, prev[0]), near(180 - e[1], prev[1]), near(e[2] + 180, prev[2])];
  const dist = (v) => Math.abs(v[0] - prev[0]) + Math.abs(v[1] - prev[1]) + Math.abs(v[2] - prev[2]);
  return dist(b) < dist(a) - 1e-9 ? b : a;
}
// The same hemisphere as `ref`, so a slerp takes the short way.
export const qalign = (q, ref) => (q[0] * ref[0] + q[1] * ref[1] + q[2] * ref[2] + q[3] * ref[3] < 0 ? [-q[0], -q[1], -q[2], -q[3]] : q);
export function qslerp(a, b, t) {
  if (t <= 0) return a.slice();
  if (t >= 1) return b.slice();
  b = qalign(b, a);
  const d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  if (d > 0.9995) return qnorm([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t]);
  const th = acos(d), s = sin(th);
  const wa = sin((1 - t) * th) / s, wb = sin(t * th) / s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb, a[3] * wa + b[3] * wb];
}
// The shortest rotation taking unit u onto unit v.
export function qFromTo(u, v) {
  const d = dot(u, v);
  if (d > 1 - 1e-12) return QI.slice();
  if (d < -1 + 1e-12) {
    const axis = norm(Math.abs(u[0]) < 0.9 ? cross(u, [1, 0, 0]) : cross(u, [0, 1, 0]));
    return [axis[0], axis[1], axis[2], 0];
  }
  const c = cross(u, v);
  return qnorm([c[0], c[1], c[2], 1 + d]);
}
// The rotation taking the frame (a0, b0) onto (a1, b1): a onto a exactly, b
// onto b as nearly as the two allow (each pair orthonormalised first).
export function qFrame(a0, b0, a1, b1) {
  const basis = (a, b) => { const x = norm(a); const z = norm(cross(x, b), norm(cross(x, Math.abs(x[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]))); return [x, cross(z, x), z]; };
  const [x0, y0, z0] = basis(a0, b0), [x1, y1, z1] = basis(a1, b1);
  // M = B1 · B0ᵀ as a matrix, then to a quaternion.
  const m = (r, c) => x1[r] * x0[c] + y1[r] * y0[c] + z1[r] * z0[c];
  return qFromMatrix([[m(0, 0), m(0, 1), m(0, 2)], [m(1, 0), m(1, 1), m(1, 2)], [m(2, 0), m(2, 1), m(2, 2)]]);
}
export function qFromMatrix(m) {
  const tr = m[0][0] + m[1][1] + m[2][2];
  let q;
  if (tr > 0) { const s = Math.sqrt(tr + 1) * 2; q = [(m[2][1] - m[1][2]) / s, (m[0][2] - m[2][0]) / s, (m[1][0] - m[0][1]) / s, 0.25 * s]; }
  else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) { const s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2; q = [0.25 * s, (m[0][1] + m[1][0]) / s, (m[0][2] + m[2][0]) / s, (m[2][1] - m[1][2]) / s]; }
  else if (m[1][1] > m[2][2]) { const s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2; q = [(m[0][1] + m[1][0]) / s, 0.25 * s, (m[1][2] + m[2][1]) / s, (m[0][2] - m[2][0]) / s]; }
  else { const s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2; q = [(m[0][2] + m[2][0]) / s, (m[1][2] + m[2][1]) / s, 0.25 * s, (m[1][0] - m[0][1]) / s]; }
  return qnorm(q);
}
// The angle of q (0..π) and of its twist about a unit axis (swing·twist).
export const qangle = (q) => 2 * acos(Math.abs(qnorm(q)[3]));
export function qtwist(q, axis) {
  const p = dot([q[0], q[1], q[2]], axis);
  const t = qnorm([axis[0] * p, axis[1] * p, axis[2] * p, q[3]]);
  return t;
}
// Signed angle from unit u to unit v about unit axis n.
export function signedAngle(u, v, n) { return atan2(dot(cross(u, v), n), dot(u, v)); }
