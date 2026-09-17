// ---------- front end (§2: bitmap -> oriented polylines with real corners) ----------
// Per NOTES.md section 2. Shared by the two-field (§3) and three-field (§4)
// constructions. This is the only genuinely hard part: a corner is exactly
// the information a raster distance field throws away.
//
// Output of buildFrontEnd(mask, w, h, f):
//   [{ points: [[x,y],...]  // simplified, closed (not duplicated), consistently oriented
//    , area: number         // signed area (working px^2)
//    , isOuter: bool        // true = outer contour, false = hole
//    , corners: [{x, y, tIn:[dx,dy], tOut:[dx,dy], convex:bool, turnAngle}] }]
// f = working px per output texel (inputWidth / outSize).


// Signed polygon area (shoelace), working pixel coords (x right, y down).
// Sign gives loop orientation: >0 = screen-clockwise = loop interior on the
// right of travel; <0 = loop interior on the left of travel.
export function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i+1)%pts.length];
    a += p[0]*q[1] - q[0]*p[1];
  }
  return a/2;
}

// §2.1: trace with directed edges, potrace turn policy, drop sub-texel contours.
// Every boundary edge is directed so the inside pixel is on its right (y-down):
// top edge E, right edge S, bottom edge W, left edge N. A vertex then has one
// outgoing edge, or two at a saddle (two inside pixels touching diagonally),
// where the choices are a right and a left turn and never straight on: going
// straight swaps the inside to the other side of the path (potrace decompose.c
// findpath, "ambiguous turn" -> right or left turn). Policy: always turn right,
// i.e. stay on the same inside pixel, so diagonal neighbours trace as separate
// contours (potrace's `white` policy: connect the background). Orientation
// follows from the construction: outer contours have area > 0, holes area < 0.
export function traceContoursFE(mask, w, h, f) {
  const vw = w+1, vh = h+1;
  // out[v]: bit d set = a boundary edge leaves vertex v in direction d.
  // Directions 0=E(+x) 1=S(+y) 2=W(-x) 3=N(-y); (d+1)&3 is a right turn.
  const out = new Uint8Array(vw*vh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y*w+x]) continue;
    if (y === 0   || !mask[(y-1)*w+x]) out[y*vw+x]       |= 1; // top edge, E
    if (x === w-1 || !mask[y*w+x+1])   out[y*vw+x+1]     |= 2; // right edge, S
    if (y === h-1 || !mask[(y+1)*w+x]) out[(y+1)*vw+x+1] |= 4; // bottom edge, W
    if (x === 0   || !mask[y*w+x-1])   out[(y+1)*vw+x]   |= 8; // left edge, N
  }
  const STEP = [1, vw, -1, -vw];
  const used = new Uint8Array(vw*vh);
  const res = [];
  const minArea = f*f; // ~one texel
  for (let v0 = 0; v0 < vw*vh; v0++) {
    let pending = out[v0] & ~used[v0];
    while (pending) {
      const d0 = (pending & 1) ? 0 : (pending & 2) ? 1 : (pending & 4) ? 2 : 3;
      // The policy maps every edge to exactly one successor, so following it
      // from (v0,d0) returns to (v0,d0) and visits one whole contour.
      const contour = [];
      let v = v0, d = d0;
      do {
        used[v] |= 1 << d;
        const x = v % vw;
        contour.push([x, (v-x)/vw]);
        v += STEP[d];
        const o = out[v], r = (d+1)&3, l = (d+3)&3;
        if ((o >> r) & 1) d = r;        // right turn (the only choice made at a saddle)
        else if (!((o >> d) & 1)) {     // not straight on
          if (!((o >> l) & 1)) break;   // open boundary: cannot happen on a pixel mask
          d = l;                        // left turn
        }
      } while (v !== v0 || d !== d0);
      pending = out[v0] & ~used[v0];
      const area = signedArea(contour);
      if (Math.abs(area) < minArea) continue; // sub-texel: cannot be represented
      res.push({ points: contour, area, isOuter: area > 0 });
    }
  }
  return res;
}

// §2.2: Douglas-Peucker on an open polyline.
export function simplifyOpen(points, tol) {
  const n = points.length;
  if (n <= 2) return points.map(p => [...p]);
  const keep = new Uint8Array(n);
  keep[0] = 1; keep[n-1] = 1;
  const stack = [[0, n-1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    const x1 = points[s][0], y1 = points[s][1];
    const dx = points[e][0]-x1, dy = points[e][1]-y1;
    const len2 = dx*dx + dy*dy;
    let maxD = 0, maxI = -1;
    for (let i = s+1; i < e; i++) {
      const px = points[i][0], py = points[i][1];
      let d;
      if (len2 === 0) d = Math.hypot(px-x1, py-y1);
      else {
        const t = ((px-x1)*dx + (py-y1)*dy) / len2;
        d = Math.hypot(px-(x1+t*dx), py-(y1+t*dy));
      }
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > tol) { keep[maxI] = 1; stack.push([s, maxI], [maxI, e]); }
  }
  const res = [];
  for (let i = 0; i < n; i++) if (keep[i]) res.push([...points[i]]);
  return res;
}

// §2.2: DP on a closed contour — split at the vertex farthest from vertex 0.
export function simplifyClosed(points, tol) {
  const n = points.length;
  if (n < 3) return points.map(p => [...p]);
  let farI = 0, farD2 = 0;
  for (let i = 1; i < n; i++) {
    const dx = points[i][0]-points[0][0], dy = points[i][1]-points[0][1];
    const d2 = dx*dx + dy*dy;
    if (d2 > farD2) { farD2 = d2; farI = i; }
  }
  const half1 = points.slice(0, farI+1);
  const half2 = points.slice(farI).concat([points[0]]);
  const s1 = simplifyOpen(half1, tol);
  const s2 = simplifyOpen(half2, tol);
  return s1.slice(0, -1).concat(s2.slice(0, -1));
}

// §2.3: corner detection on the dense traced contour. IPAN99 (Chetverikov &
// Szabó 1999): a point is a candidate if a triangle (p-, p, p+) can be inscribed
// with both arms in [dMin, dMax] and opening angle <= alphaMax. The arms grow
// from dMin outwards and the search stops at the first violated condition; the
// sharpest admissible triangle is the point's sharpness. Candidates then
// compete within dMin, the paper's alternative neighbourhood for close corners.
// Paper defaults dMin = 7 px, dMax = dMin + 2, alphaMax = 150 deg (turn >= 30).
// dMin is raised to one texel so sub-texel wiggles are not corners.
// Three departures from the paper, all for corners closer than 2*dMin (stem
// ends) on a crack-following contour:
// - each point is averaged with its two neighbours first: the paper assumes an
//   8-connected chain, and pixel-corner steps zigzag by an extra half pixel;
// - an arm is admissible only if the contour under it bows less than FE_BOW px
//   from the chord, so a triangle cannot wrap round a neighbouring corner;
// - suppression is greedy (sharpest first, against accepted corners only), so
//   a discarded point between two corners cannot take one of them with it.
// Corners closer than dMin working px are not resolved; both stay rounded.
// Returns dense-contour indices, ascending.
const FE_SKIP = 2;  // dense steps on each side of a corner that belong to the corner
const FE_BOW = 1.5; // staircase amplitude is 0.71 px
export function feCornerScale(f) {
  const dMin = Math.max(7, f);
  return { dMin, dMax: dMin + 2 };
}
export function findCornersIPAN(dense, f, angleDeg = 30) {
  const n = dense.length;
  const { dMin, dMax } = feCornerScale(f);
  const minTurn = angleDeg * Math.PI/180; // alphaMax = pi - minTurn
  const dMax2 = dMax*dMax;
  const maxSteps = Math.min((n-1) >> 1, Math.ceil(dMax*Math.SQRT2) + 2);
  const X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = dense[(i-1+n) % n], b = dense[i], c = dense[(i+1) % n];
    X[i] = (a[0]+b[0]+c[0])/3; Y[i] = (a[1]+b[1]+c[1])/3;
  }
  // Largest distance from the chord i -> i+dir*k of the points under it.
  function bow(i, dir, k, ax, ay, a2) {
    const inv = 1/Math.sqrt(a2);
    let worst = 0;
    for (let s = 1; s < k; s++) {
      const j = (i + dir*s + n*2) % n;
      const dv = Math.abs((X[j]-X[i])*ay - (Y[j]-Y[i])*ax) * inv;
      if (dv > worst) worst = dv;
    }
    return worst;
  }
  const turn = new Float64Array(n); // sharpness pi - alpha; 0 = not a candidate
  for (let i = 0; i < n; i++) {
    let kf = 1, kb = 1, best = 0;
    for (let d = dMin; d <= dMax; d++) {
      // Each arm ends at the first contour point at distance >= d.
      const d2 = d*d;
      let ax = 0, ay = 0, bx = 0, by = 0, a2 = 0, b2 = 0;
      for (; kf <= maxSteps; kf++) {
        const j = (i+kf) % n; ax = X[j]-X[i]; ay = Y[j]-Y[i]; a2 = ax*ax + ay*ay;
        if (a2 >= d2) break;
      }
      for (; kb <= maxSteps; kb++) {
        const j = (i-kb+n) % n; bx = X[j]-X[i]; by = Y[j]-Y[i]; b2 = bx*bx + by*by;
        if (b2 >= d2) break;
      }
      if (kf > maxSteps || kb > maxSteps || a2 > dMax2 || b2 > dMax2) break;
      if (bow(i, 1, kf, ax, ay, a2) > FE_BOW || bow(i, -1, kb, bx, by, b2) > FE_BOW) break;
      const c = Math.max(-1, Math.min(1, (ax*bx + ay*by) / Math.sqrt(a2*b2)));
      const t = Math.PI - Math.acos(c);
      if (t < minTurn) break; // alpha > alphaMax
      if (t > best) best = t;
    }
    turn[i] = best;
  }
  const cand = [];
  for (let i = 0; i < n; i++) if (turn[i]) cand.push(i);
  cand.sort((a, b) => turn[b]-turn[a] || a-b);
  // Accepted corners are bucketed in dMin cells, so each test reads 3x3 cells.
  const dMin2 = dMin*dMin, corners = [], cells = new Map();
  for (const i of cand) {
    const gx = Math.floor(X[i]/dMin), gy = Math.floor(Y[i]/dMin);
    let keep = true;
    for (let cy = gy-1; cy <= gy+1 && keep; cy++) for (let cx = gx-1; cx <= gx+1 && keep; cx++) {
      const cell = cells.get(cy*65536 + cx);
      if (!cell) continue;
      for (const j of cell) {
        const dx = X[j]-X[i], dy = Y[j]-Y[i];
        if (dx*dx + dy*dy < dMin2) { keep = false; break; }
      }
    }
    if (!keep) continue;
    corners.push(i);
    const key = gy*65536 + gx, cell = cells.get(key);
    if (cell) cell.push(i); else cells.set(key, [i]);
  }
  return corners.sort((a, b) => a-b);
}

// Edge lines and apex for each detected corner. Each side is a total-least-
// squares line through the dense contour points of that side, starting FE_SKIP
// steps from the corner and ending FE_SKIP steps before the neighbouring corner
// or after W steps. The apex is the intersection of the two lines (potrace
// trace.c adjust_vertices: "calculate the intersection of the two optimal line
// segments"). W covers three texels and at least 16 px: on a staircase at an
// arbitrary slope a shorter fit misplaced a 35-degree apex by up to 1.4 px.
export function fitCornersFE(pts, cornerIdx, f) {
  const n = pts.length, m = cornerIdx.length;
  const W = Math.max(16, Math.round(3*f));
  function fitLine(run) {
    let cx = 0, cy = 0;
    for (const p of run) { cx += p[0]; cy += p[1]; }
    cx /= run.length; cy /= run.length;
    let Sxx = 0, Syy = 0, Sxy = 0;
    for (const p of run) {
      const dx = p[0]-cx, dy = p[1]-cy;
      Sxx += dx*dx; Syy += dy*dy; Sxy += dx*dy;
    }
    const th = 0.5*Math.atan2(2*Sxy, Sxx-Syy);
    return { px: cx, py: cy, dx: Math.cos(th), dy: Math.sin(th) };
  }
  // Line for one side of corner ci. dir +1 = outgoing, -1 = incoming; gap =
  // dense steps to the neighbouring corner on that side. The direction is
  // oriented along travel.
  function sideLine(ci, dir, gap) {
    const last = Math.min(W, gap - FE_SKIP - 1, (n-1) >> 1);
    const run = [];
    for (let s = FE_SKIP + 1; s <= last; s++) run.push(pts[(ci + dir*s + n*2) % n]);
    const c = pts[ci];
    let line;
    if (run.length >= 5) line = fitLine(run);
    else {
      // Too short to fit: chord to the neighbouring corner, or to the window end.
      const q = pts[(ci + dir*Math.min(gap, W, (n-1) >> 1) + n*2) % n];
      const dx = q[0]-c[0], dy = q[1]-c[1], l = Math.hypot(dx, dy) || 1;
      line = { px: (c[0]+q[0])/2, py: (c[1]+q[1])/2, dx: dx/l, dy: dy/l };
    }
    // Away from the corner along this side is +travel for the outgoing side
    // and -travel for the incoming side.
    const away = (line.px-c[0])*line.dx + (line.py-c[1])*line.dy;
    if ((away < 0) === (dir > 0)) { line.dx = -line.dx; line.dy = -line.dy; }
    return line;
  }
  const corners = [];
  for (let j = 0; j < m; j++) {
    const ci = cornerIdx[j], c = pts[ci];
    const gapF = m > 1 ? (cornerIdx[(j+1) % m] - ci + n) % n : n;
    const gapB = m > 1 ? (ci - cornerIdx[(j-1+m) % m] + n) % n : n;
    const lIn = sideLine(ci, -1, gapB), lOut = sideLine(ci, +1, gapF);
    let x = c[0], y = c[1];
    const denom = lIn.dx*lOut.dy - lIn.dy*lOut.dx;
    if (Math.abs(denom) > 1e-9) {
      const s = ((lOut.px-lIn.px)*lOut.dy - (lOut.py-lIn.py)*lOut.dx) / denom;
      const ix = lIn.px + s*lIn.dx, iy = lIn.py + s*lIn.dy;
      // Keep the traced point if the lines meet implausibly far from it.
      if ((ix-x)*(ix-x) + (iy-y)*(iy-y) <= W*W) { x = ix; y = iy; }
    }
    const dot = Math.max(-1, Math.min(1, lIn.dx*lOut.dx + lIn.dy*lOut.dy));
    corners.push({ x, y, tIn: [lIn.dx, lIn.dy], tOut: [lOut.dx, lOut.dy],
                   // The shape interior is on the right of travel (y-down), so a
                   // right turn (cross > 0) is convex for outer contours and holes alike.
                   convex: denom > 0, turnAngle: Math.acos(dot), _vi: -1 });
  }
  return corners;
}

// §2 orchestrator: trace -> corners on the dense contour -> simplify each run
// between corners, so a corner is exactly one vertex, placed at its apex.
export function buildFrontEnd(mask, w, h, f, dpTol = 1.0, angleDeg = 30) {
  const contours = [];
  for (const c of traceContoursFE(mask, w, h, f)) {
    const dense = c.points, n = dense.length;
    const cornerIdx = findCornersIPAN(dense, f, angleDeg);
    const corners = fitCornersFE(dense, cornerIdx, f);
    const m = corners.length;
    let simp;
    if (m === 0) simp = simplifyClosed(dense, dpTol);
    else {
      simp = [];
      for (let j = 0; j < m; j++) {
        const a = corners[j], b = corners[(j+1) % m], i0 = cornerIdx[j];
        const gap = m > 1 ? (cornerIdx[(j+1) % m] - i0 + n) % n : n;
        const run = [[a.x, a.y]];
        for (let s = FE_SKIP + 1; s <= gap - FE_SKIP - 1; s++) run.push(dense[(i0+s) % n]);
        run.push([b.x, b.y]);
        const sr = simplifyOpen(run, dpTol);
        a._vi = simp.length;
        for (let q = 0; q < sr.length-1; q++) simp.push(sr[q]);
      }
    }
    if (simp.length < 3) continue;
    const area = signedArea(simp);
    if (Math.abs(area) < 1e-9) continue;
    contours.push({ points: simp, area, isOuter: c.isOuter, corners });
  }
  return contours;
}
