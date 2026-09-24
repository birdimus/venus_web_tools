// The cage editor's model, DOM-free. A cage has the low mesh's vertices and
// triangles and its own positions. The low mesh repeats a position wherever
// a UV or normal seam splits a vertex, so the model edits weld groups (every
// vertex within 1e-6 of the diagonal of another, found as venus core/bake's
// `weld_positions` finds them) and moves a group as one: an edit cannot tear
// the cage. Push-pull moves along the low mesh's smooth projection normal (the
// direction bake_cage_generate extrudes along), a slide in the plane across
// it, and undo restores whole snapshots.

const UNDO_DEPTH = 64;

// For every vertex, the representative it welds to: the earliest earlier
// representative within `eps` on all three axes, else itself.
export function weldPositions(positions, eps) {
  const n = positions.length / 3;
  const e = eps > 0 && Number.isFinite(eps) ? eps : Number.MIN_VALUE;
  const cell = (x) => Math.floor(x / e);
  const grid = new Map(), out = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const px = positions[i * 3], py = positions[i * 3 + 1], pz = positions[i * 3 + 2];
    const cx = cell(px), cy = cell(py), cz = cell(pz);
    let found = -1;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const list = grid.get(`${cx + dx},${cy + dy},${cz + dz}`);
      if (!list) continue;
      for (const j of list) {
        const near = Math.abs(px - positions[j * 3]) <= e && Math.abs(py - positions[j * 3 + 1]) <= e && Math.abs(pz - positions[j * 3 + 2]) <= e;
        if (near && (found < 0 || j < found)) found = j;
      }
    }
    if (found >= 0) out[i] = out[found];
    else {
      const key = `${cx},${cy},${cz}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(i);
      out[i] = i;
    }
  }
  return out;
}

// Two unit vectors completing the unit vector (nx, ny, nz) to a right-handed
// frame (Duff et al., JCGT 2017), as core/bake's `onb`.
export function onb(nx, ny, nz) {
  const sign = nz >= 0 ? 1 : -1, a = -1 / (sign + nz), b = nx * ny * a;
  return [[1 + sign * nx * nx * a, sign * b, -sign * nx], [b, sign + ny * ny * a, -ny]];
}

// low: { positions, smoothNormals, diagonal }; cage: positions, copied.
export function createCageModel(low, cage) {
  const n = low.positions.length / 3;
  if (cage.length !== n * 3) throw new Error(`cage: ${cage.length / 3} positions for ${n} vertices`);
  const positions = Float32Array.from(cage);
  const rep = weldPositions(low.positions, low.diagonal * 1e-6);
  const groups = new Map(); // representative -> its vertices
  for (let i = 0; i < n; i++) {
    if (!groups.has(rep[i])) groups.set(rep[i], []);
    groups.get(rep[i]).push(i);
  }
  const reps = Uint32Array.from(groups.keys());
  // Per representative: the frame edits move in (t, b, n).
  const frames = new Float32Array(n * 9);
  for (const r of reps) {
    let nx = low.smoothNormals[r * 3], ny = low.smoothNormals[r * 3 + 1], nz = low.smoothNormals[r * 3 + 2];
    const l = Math.hypot(nx, ny, nz);
    if (l > 0) { nx /= l; ny /= l; nz /= l; } else { nx = 0; ny = 0; nz = 1; }
    const [t, b] = onb(nx, ny, nz);
    frames.set([...t, ...b, nx, ny, nz], r * 9);
  }
  const undoStack = [];
  const selection = new Set();

  // Move group `r` by d (already in object space).
  function moveGroup(r, dx, dy, dz) {
    for (const v of groups.get(r)) {
      positions[v * 3] += dx; positions[v * 3 + 1] += dy; positions[v * 3 + 2] += dz;
    }
  }
  function targets(list) { return list ? list : Array.from(selection.size ? selection : reps); }

  return {
    positions, rep, reps, groups, selection,
    get canUndo() { return undoStack.length > 0; },
    // Call before an edit that should be one undo step.
    snapshot() {
      undoStack.push(positions.slice());
      if (undoStack.length > UNDO_DEPTH) undoStack.shift();
    },
    undo() {
      const s = undoStack.pop();
      if (!s) return false;
      positions.set(s);
      return true;
    },
    // Replace every position (an import, a generate); the undo stack keeps the old ones.
    replace(next) {
      if (next.length !== positions.length) throw new Error('cage: wrong length');
      this.snapshot();
      positions.set(next);
    },
    // Along the normal, `d` mesh units; `list` of representatives (default: the selection, else all).
    push(d, list = null) {
      for (const r of targets(list)) moveGroup(r, frames[r * 9 + 6] * d, frames[r * 9 + 7] * d, frames[r * 9 + 8] * d);
    },
    // Across the normal: the object-space move `d`, each group taking the
    // part of it in its own tangent plane (a drag on screen, slid along).
    slide(d, list = null) {
      for (const r of targets(list)) {
        const o = r * 9, along = d[0] * frames[o + 6] + d[1] * frames[o + 7] + d[2] * frames[o + 8];
        moveGroup(r, d[0] - frames[o + 6] * along, d[1] - frames[o + 7] * along, d[2] - frames[o + 8] * along);
      }
    },
    // From `base` (a snapshot), every target `d` along its normal: a spring-loaded slider's preview.
    inflateFrom(base, d, list = null) {
      positions.set(base);
      this.push(d, list);
    },
    frame(r) { return frames.subarray(r * 9, r * 9 + 9); },
    // The worst status (CAGE_STATUS order: ok 0 < tangential 2 < inside 1, behind 3) of each group.
    groupStatus(status) {
      const rank = [0, 2, 1, 3], out = new Map();
      for (const r of reps) {
        let worst = 0;
        for (const v of groups.get(r)) if (rank[status[v]] > rank[worst]) worst = status[v];
        out.set(r, worst);
      }
      return out;
    },
  };
}
