import { computeSDF, distanceTransformArgmin, downscaleMask } from './edt.js';
import { buildFrontEnd } from './contours.js';

// ---------- two-field output (§3: wedge masks + 2x distance transform) ----------
// Per NOTES.md section 3.2 (Green 2007 §4.3). For each corner, build two wedge
// triangles from the fitted tangents; add them (convex, wedges outside) or cut
// them (concave, wedges inside). The SDF of each modified mask then measures
// perpendicular distance to the continued edge lines. Merge: R=fieldA, G=fieldB,
// except near concave apexes where R=G=max(fieldA,fieldB) (union of half-planes).

// Scanline triangle fill on a binary mask (pixel centers, half-plane test).
export function rasterizeTriangle(mask, w, h, ax, ay, bx, by, cx, cy, value) {
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const maxX = Math.min(w-1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const maxY = Math.min(h-1, Math.ceil(Math.max(ay, by, cy)));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x+0.5, py = y+0.5;
      const w0 = (bx-ax)*(py-ay) - (by-ay)*(px-ax);
      const w1 = (cx-bx)*(py-by) - (cy-by)*(px-bx);
      const w2 = (ax-cx)*(py-cy) - (ay-cy)*(px-cx);
      if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) {
        mask[y*w+x] = value;
      }
    }
  }
}

// Triangle fill clipped to the corner's territory (§3.3): a pixel is only
// filled if its nearest boundary pixel of the BASE mask (argmin of the
// distance transform) lies on this corner's two edge runs (owner map).
// Prevents a wedge from crossing a neighbouring stroke and filling a gap.
export function rasterizeTriangleClipped(mask, w, h, ax, ay, bx, by, cx, cy, value, clip) {
  const { base, tIn, tOut, owner, cornerIdx } = clip;
  const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
  const maxX = Math.min(w-1, Math.ceil(Math.max(ax, bx, cx)));
  const minY = Math.max(0, Math.floor(Math.min(ay, by, cy)));
  const maxY = Math.min(h-1, Math.ceil(Math.max(ay, by, cy)));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const px = x+0.5, py = y+0.5;
      const w0 = (bx-ax)*(py-ay) - (by-ay)*(px-ax);
      const w1 = (cx-bx)*(py-by) - (cy-by)*(px-bx);
      const w2 = (ax-cx)*(py-cy) - (ay-cy)*(px-cx);
      if (!((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)))
        continue;
      const p = y*w+x;
      // Nearest boundary pixel of the base mask: nearest outside pixel for
      // inside p, nearest inside pixel for outside p (always a boundary px).
      const t = base[p] ? tOut : tIn;
      if (owner[t.ay[p]*w + t.ax[p]] !== cornerIdx) continue;
      mask[p] = value;
    }
  }
}

// Stamp each corner's territory: pixels within R of the two incident edge
// rays (incoming: apex - t*tIn; outgoing: apex + t*tOut). owner[p] = corner
// index or -1. First stamp wins; tight zigzags are genuinely ambiguous.
export function stampCornerOwners(owner, w, h, corners) {
  const R = 2.0, R2 = R*R;
  corners.forEach((k, ki) => {
    const rays = [[-k.tIn[0], -k.tIn[1]], [k.tOut[0], k.tOut[1]]];
    const rayLen = Math.max(k.Lx, k.Ly) + 4;
    for (const [dx, dy] of rays) {
      const steps = Math.ceil(rayLen);
      for (let s = 0; s <= steps; s++) {
        const px = k.cx + dx*s, py = k.cy + dy*s;
        const x0 = Math.max(0, Math.floor(px-R)), x1 = Math.min(w-1, Math.ceil(px+R));
        const y0 = Math.max(0, Math.floor(py-R)), y1 = Math.min(h-1, Math.ceil(py+R));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
          const ddx = (x+0.5)-px, ddy = (y+0.5)-py;
          if (ddx*ddx + ddy*ddy <= R2) {
            const i = y*w+x;
            if (owner[i] === -1) owner[i] = ki;
          }
        }
      }
    }
  });
}

export function buildTwoField(pmask, pw, ph, f, spreadW, ow, oh, { sign, capRes = true, clipWedges = true }) {
  const fe = buildFrontEnd(pmask, pw, ph, f);
  // Collect corners with wedge length L = clamp(spreadW/sin(turn), 2*spreadW, 8*spreadW),
  // capped at 0.4× the distance to the nearest other corner to prevent
  // wedge overlap (which would corrupt the SDF with double-cuts).
  const allCorners = [];
  for (const c of fe) for (const k of c.corners) {
    const L0 = Math.max(2*spreadW, Math.min(8*spreadW,
      spreadW / Math.sin(Math.max(k.turnAngle, 1e-3))));
    allCorners.push({ x: k.x, y: k.y, tIn: k.tIn, tOut: k.tOut,
                      convex: k.convex, L: L0 });
  }
  // Cap L by nearest-corner distance.
  for (let i = 0; i < allCorners.length; i++) {
    let minD2 = Infinity;
    for (let j = 0; j < allCorners.length; j++) {
      if (i === j) continue;
      const dx = allCorners[i].x - allCorners[j].x;
      const dy = allCorners[i].y - allCorners[j].y;
      const d2 = dx*dx + dy*dy;
      if (d2 < minD2) minD2 = d2;
    }
    if (isFinite(minD2)) {
      allCorners[i].L = Math.min(allCorners[i].L, 0.4*Math.sqrt(minD2));
    }
  }
  // §5.6 working-resolution cap: trace/find corners at full input res (vector
  // geometry is exact), but rasterize the wedge masks and run the two distance
  // transforms at min(input, 4*output). Corner positions and wedge lengths are
  // scaled by (sx, sy); tangents are unit directions, unaffected. capRes=false
  // keeps the old full-resolution path for A/B comparison.
  let ww2 = pw, wh2 = ph, sx = 1, sy = 1, base = pmask, spread2 = spreadW;
  if (capRes) {
    ww2 = Math.min(pw, 4*ow); wh2 = Math.min(ph, 4*oh);
    sx = ww2/pw; sy = wh2/ph;
    base = (ww2 === pw && wh2 === ph) ? pmask : downscaleMask(pmask, pw, ph, ww2, wh2);
    spread2 = spreadW*sx;
  }
  for (const k of allCorners) {
    k.cx = k.x*sx; k.cy = k.y*sy; k.Lx = k.L*sx; k.Ly = k.L*sy;
  }
  const map2 = v => Math.max(0, Math.min(1, 0.5 + v/(2*spread2)));
  // §3.3: clip wedges to the corner's territory. Argmin of the base-mask
  // distance transform gives each pixel's nearest boundary pixel; the owner
  // map marks which corner's edge runs each boundary pixel belongs to.
  const n2 = ww2*wh2, INF2 = 1e20;
  const fIn = new Float64Array(n2), fOut = new Float64Array(n2);
  for (let i = 0; i < n2; i++) { fIn[i] = base[i] ? 0 : INF2; fOut[i] = base[i] ? INF2 : 0; }
  const argIn = clipWedges ? distanceTransformArgmin(fIn, ww2, wh2) : null;
  const argOut = clipWedges ? distanceTransformArgmin(fOut, ww2, wh2) : null;
  const owner = new Int32Array(n2).fill(-1);
  if (clipWedges) stampCornerOwners(owner, ww2, wh2, allCorners);
  // Two masks: add wedges (convex) or cut them (concave).
  const maskA = new Uint8Array(base), maskB = new Uint8Array(base);
  allCorners.forEach((k, ki) => {
    const v = k.convex ? 1 : 0;
    const clip = clipWedges ? { base, tIn: argIn, tOut: argOut, owner, cornerIdx: ki } : null;
    const rast = clipWedges ? rasterizeTriangleClipped : rasterizeTriangle;
    const cargs = clipWedges ? [v, clip] : [v];
    rast(maskA, ww2, wh2,
      k.cx, k.cy,
      k.cx + k.Lx*k.tIn[0], k.cy + k.Ly*k.tIn[1],
      k.cx + k.Lx*k.tOut[0], k.cy + k.Ly*k.tOut[1], ...cargs);
    rast(maskB, ww2, wh2,
      k.cx, k.cy,
      k.cx - k.Lx*k.tIn[0], k.cy - k.Ly*k.tIn[1],
      k.cx - k.Lx*k.tOut[0], k.cy - k.Ly*k.tOut[1], ...cargs);
  });
  // Two signed fields (capped working px).
  const fieldA = computeSDF(maskA, ww2, wh2, sign);
  const fieldB = computeSDF(maskB, ww2, wh2, sign);
  // Merge at working res: default R=fieldA, G=fieldB; near a concave apex
  // (within L+spreadW, and the concave is the nearest apex) use max instead.
  const Rw = new Float32Array(fieldA), Gw = new Float32Array(fieldB);
  const concave = allCorners.filter(k => !k.convex);
  for (const kc of concave) {
    const Rc = Math.max(kc.Lx, kc.Ly) + spread2, Rc2 = Rc*Rc;
    const x0 = Math.max(0, Math.floor(kc.cx - Rc)), x1 = Math.min(ww2-1, Math.ceil(kc.cx + Rc));
    const y0 = Math.max(0, Math.floor(kc.cy - Rc)), y1 = Math.min(wh2-1, Math.ceil(kc.cy + Rc));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const dx = (x+0.5)-kc.cx, dy = (y+0.5)-kc.cy;
      if (dx*dx + dy*dy > Rc2) continue;
      // Nearer apex wins: only max if a concave is the nearest apex.
      let bestD2 = Infinity, bestConcave = false;
      for (const ka of allCorners) {
        const ax = (x+0.5)-ka.cx, ay = (y+0.5)-ka.cy;
        const d2 = ax*ax + ay*ay;
        if (d2 < bestD2) { bestD2 = d2; bestConcave = !ka.convex; }
      }
      if (bestConcave) {
        const i = y*ww2+x;
        const m = Math.max(fieldA[i], fieldB[i]);
        Rw[i] = m; Gw[i] = m;
      }
    }
  }
  // Downsample per channel (box filter on mapped values, like the 1-ch path).
  const o1 = new Float32Array(ow*oh), o2 = new Float32Array(ow*oh);
  for (let y = 0; y < oh; y++) for (let x = 0; x < ow; x++) {
    const bx0 = Math.floor(x*ww2/ow), bx1 = Math.min(ww2, Math.floor((x+1)*ww2/ow)+1);
    const by0 = Math.floor(y*wh2/oh), by1 = Math.min(wh2, Math.floor((y+1)*wh2/oh)+1);
    let aR = 0, aG = 0, c = 0;
    for (let by = by0; by < by1; by++) for (let bx = bx0; bx < bx1; bx++) {
      const i = by*ww2+bx;
      aR += map2(Rw[i]); aG += map2(Gw[i]); c++;
    }
    o1[y*ow+x] = aR/c; o2[y*ow+x] = aG/c;
  }
  return { o1, o2, numCorners: allCorners.length };
}
