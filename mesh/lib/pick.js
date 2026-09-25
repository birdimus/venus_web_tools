// Picking over a .mesh's decoded arrays, for the vertex inspector: the
// triangle under a ray, the corner of it nearest the hit, every vertex the
// file keeps at that position (one point split for another normal, tangent,
// uv, colour or weight), and which attributes tell them apart. Pure functions
// over the arrays `mesh_file_arrays` decodes, so the goldens pin them; the
// ray comes from the orbit camera (shared/orbit.js `ray`).

// Möller–Trumbore over every triangle: the nearest hit in front of the origin,
// { tri, t, point }, or null.
export function pickTriangle(positions, indices, origin, dir) {
  const [ox, oy, oz] = origin, [dx, dy, dz] = dir;
  let best = null;
  for (let tri = 0; tri < indices.length / 3; tri++) {
    const a = indices[tri * 3] * 3, b = indices[tri * 3 + 1] * 3, c = indices[tri * 3 + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const e1x = positions[b] - ax, e1y = positions[b + 1] - ay, e1z = positions[b + 2] - az;
    const e2x = positions[c] - ax, e2y = positions[c + 1] - ay, e2z = positions[c + 2] - az;
    const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (det > -1e-12 && det < 1e-12) continue;
    const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az;
    const u = (tx * px + ty * py + tz * pz) * inv;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
    const v = (dx * qx + dy * qy + dz * qz) * inv;
    if (v < 0 || u + v > 1) continue;
    const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
    if (t > 1e-9 && (!best || t < best.t)) best = { tri, t };
  }
  if (!best) return null;
  return { ...best, point: [ox + dx * best.t, oy + dy * best.t, oz + dz * best.t] };
}

// Of a triangle's three corners, the vertex nearest a point.
export function nearestVertex(positions, indices, tri, point) {
  let best = -1, bestD = Infinity;
  for (let k = 0; k < 3; k++) {
    const v = indices[tri * 3 + k];
    const d = (positions[v * 3] - point[0]) ** 2 + (positions[v * 3 + 1] - point[1]) ** 2 + (positions[v * 3 + 2] - point[2]) ** 2;
    if (d < bestD) { bestD = d; best = v; }
  }
  return best;
}

// Every vertex within `eps` of vertex v's position, v included, ascending.
// The default is exact: a .mesh keeps one welded position's bits on every
// vertex split from it.
export function coincident(positions, v, eps = 0) {
  const x = positions[v * 3], y = positions[v * 3 + 1], z = positions[v * 3 + 2], e2 = eps * eps;
  const out = [];
  for (let i = 0; i < positions.length / 3; i++) {
    const d = (positions[i * 3] - x) ** 2 + (positions[i * 3 + 1] - y) ** 2 + (positions[i * 3 + 2] - z) ** 2;
    if (d <= e2) out.push(i);
  }
  return out;
}

const LANES = [['normal', 'normals', 3], ['tangent', 'tangents', 4], ['uv', 'uvs', 2], ['uv1', 'uvs1', 2], ['colour', 'colors', 4], ['bones', 'boneIndices', 4], ['weights', 'boneWeights', 4]];

// The attributes on which vertex b differs from vertex a, in LANES order.
export function differs(arrays, a, b, eps = 1e-6) {
  const out = [];
  for (const [name, key, n] of LANES) {
    const lane = arrays[key];
    if (!lane) continue;
    for (let k = 0; k < n; k++) if (Math.abs(lane[a * n + k] - lane[b * n + k]) > eps) { out.push(name); break; }
  }
  return out;
}

// One vertex as the file stores it (uv v down): { index, position, normal,
// tangent, uv, and uv1, colour, bones, weights when the file has them }.
export function vertexRecord(arrays, v) {
  const take = (lane, n) => Array.from(lane.subarray(v * n, v * n + n));
  const out = { index: v, position: take(arrays.positions, 3) };
  for (const [name, key, n] of LANES) if (arrays[key]) out[name] = take(arrays[key], n);
  return out;
}

// The whole pick, or null when the ray misses: the hit, the corner nearest
// it, and a record per vertex the file keeps at that point, each with the
// attributes on which it differs from the corner's.
export function pick(arrays, origin, dir, { eps = 0 } = {}) {
  const hit = pickTriangle(arrays.positions, arrays.indices, origin, dir);
  if (!hit) return null;
  const vertex = nearestVertex(arrays.positions, arrays.indices, hit.tri, hit.point);
  const vertices = coincident(arrays.positions, vertex, eps);
  const records = vertices.map(v => ({ ...vertexRecord(arrays, v), differs: differs(arrays, vertex, v) }));
  return { ...hit, vertex, position: records.find(r => r.index === vertex).position, vertices, records };
}
