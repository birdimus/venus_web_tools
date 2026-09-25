// The extracted root motion put back for the preview. A clip written with
// its root motion extracted keeps the root pinned at frame 0 on the taken
// lanes and carries, per keyframe, `[x, y, z, yaw]`: the displacement since
// frame 0 in the rig's space and the yaw about +Y (`anim/NOTES.md` §2). The
// consumer's semantic is `T(d) · R_y(yaw)` over the flattened track, which
// for a posed vertex is one more dual quaternion on the left of every
// bone's: the engine's `root_motion.rs` differences the samples into a
// per-frame step for a character's mover; the preview, which has no
// character, applies the absolute sample and lets the rig walk off. DOM-free.

// The sample at `time` seconds of the clip, lerped between the keyframes
// around it as the sampler lerps the pose (`root_motion_at` in venus).
export function rootMotionAt(samples, fps, time) {
  const n = samples.length >> 2;
  if (!n) return [0, 0, 0, 0];
  const raw = fps * time;
  let kf = Math.floor(raw), blend = raw - kf;
  if (kf >= n - 1) { kf = n - 1; blend = 0; }
  if (kf < 0) { kf = 0; blend = 0; }
  const a = 4 * kf, b = 4 * Math.min(kf + 1, n - 1), out = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) out[i] = samples[a + i] + (samples[b + i] - samples[a + i]) * blend;
  return out;
}

// q1 · q2, xyzw.
function qmul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

// The dual quaternion of `T(d) · R_y(yaw)`: real = the yaw, dual = ½ · d · real.
export function rootDQ(sample) {
  const h = sample[3] / 2;
  const real = [0, Math.sin(h), 0, Math.cos(h)];
  const d = qmul([sample[0], sample[1], sample[2], 0], real);
  return [real, [d[0] / 2, d[1] / 2, d[2] / 2, d[3] / 2]];
}

// The pose (`8 × bones` floats: real xyzw, dual xyzw per bone, the engine's
// `apply_to_buffer` layout the preview uploads) with the root motion's dual
// quaternion applied after every bone's: `(r, d) ← (R·r, R·d + D·r)`.
export function applyRootMotion(dq, sample) {
  const [R, D] = rootDQ(sample);
  const out = new Float32Array(dq.length);
  for (let i = 0; i + 8 <= dq.length; i += 8) {
    const r = [dq[i], dq[i + 1], dq[i + 2], dq[i + 3]], d = [dq[i + 4], dq[i + 5], dq[i + 6], dq[i + 7]];
    const rr = qmul(R, r), rd = qmul(R, d), dr = qmul(D, r);
    for (let k = 0; k < 4; k++) { out[i + k] = rr[k]; out[i + 4 + k] = rd[k] + dr[k]; }
  }
  return out;
}

// A point through a dual quaternion, as the preview's vertex shader does it
// (`transformDQ`): for checking what `applyRootMotion` does to a pose.
export function transformPoint(real, dual, p) {
  const [x, y, z, w] = real, v = p;
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const c1 = cross([x, y, z], [v[0], v[1], v[2]]);
  const inner = [c1[0] + w * v[0], c1[1] + w * v[1], c1[2] + w * v[2]];
  const c2 = cross([x, y, z], inner);
  const rotated = [v[0] + 2 * c2[0], v[1] + 2 * c2[1], v[2] + 2 * c2[2]];
  const c3 = cross([x, y, z], [dual[0], dual[1], dual[2]]);
  return [
    rotated[0] + 2 * (w * dual[0] - dual[3] * x + c3[0]),
    rotated[1] + 2 * (w * dual[1] - dual[3] * y + c3[1]),
    rotated[2] + 2 * (w * dual[2] - dual[3] * z + c3[2]),
  ];
}
