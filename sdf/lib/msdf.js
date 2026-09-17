import { buildFrontEnd } from './contours.js';
import { msdfErrorCorrect } from './msdf-ec.js';

// ---------- three-field MSDF output (§4: based on msdfgen 1.13) ----------
// Edge colors are the secondary colors; adjacent splines share exactly one channel.
const MSDF_C = 6, MSDF_M = 5, MSDF_Y = 3, MSDF_W = 7;

export function msdfSymmetricalTrichotomy(position, n) {
  return Math.floor(3 + 2.875*position/(n-1) - 1.4375 + 0.5) - 3;
}
export function msdfSeedExtract2(seed) { return [Number(seed & 1n), seed >> 1n]; }
export function msdfSeedExtract3(seed) { return [Number(seed % 3n), seed / 3n]; }
export function msdfSwitchColor(color, seed, banned) {
  if (banned) {
    const combined = color & banned;
    if (combined === 1 || combined === 2 || combined === 4)
      return [combined ^ MSDF_W, seed];
  }
  const ex = msdfSeedExtract2(seed);
  const shifted = color << (1 + ex[0]);
  return [((shifted | (shifted >> 3)) & MSDF_W), ex[1]];
}
// Color one contour's n edges given the corner edge-indices (edge starting at
// each corner vertex). Port of edgeColoringSimple fed with explicit corners.
export function msdfColorContour(n, cornerIdx, seed) {
  const colors = new Array(n).fill(0);
  const corners = [...cornerIdx].sort((a,b) => a-b);
  let ex = msdfSeedExtract3(seed);
  let color = [MSDF_C, MSDF_M, MSDF_Y][ex[0]]; seed = ex[1];
  if (corners.length === 0) {
    const sw = msdfSwitchColor(color, seed, 0); color = sw[0]; seed = sw[1];
    colors.fill(color);
  } else if (corners.length === 1) {
    const cols = [0, MSDF_W, 0];
    let sw = msdfSwitchColor(color, seed, 0); cols[0] = sw[0]; seed = sw[1];
    sw = msdfSwitchColor(cols[0], seed, 0); cols[2] = sw[0]; seed = sw[1];
    const corner = corners[0];
    // n>=3 here (msdfBuildShape splits shorter contours into thirds first).
    for (let i = 0; i < n; i++)
      colors[(corner+i) % n] = cols[1 + msdfSymmetricalTrichotomy(i, n)];
  } else {
    const cc = corners.length, start = corners[0];
    let sw = msdfSwitchColor(color, seed, 0); color = sw[0]; seed = sw[1];
    const initialColor = color;
    let spline = 0;
    for (let i = 0; i < n; i++) {
      const idx = (start + i) % n;
      if (spline + 1 < cc && corners[spline+1] === idx) {
        spline++;
        sw = msdfSwitchColor(color, seed, spline === cc-1 ? initialColor : 0);
        color = sw[0]; seed = sw[1];
      }
      colors[idx] = color;
    }
  }
  return { colors, seed };
}
// Build the MSDF edge list from the front end. Each contour's n simplified
// points become n LinearSegments with colors; prev/next linked per contour.
// Corner vertices are snapped to the fitted apexes so edges meet exactly at
// the explicit corners (required for the perpendicular-distance logic).
// Upstream Shape::normalize + edgeColoringSimple teardrop for contours with
// fewer than three edges: each edge is split into thirds; a 2-edge contour is
// re-rooted to start at the corner vertex. Returns {pts, cornerIdx} with the
// corner remapped to vertex 0. Feeding the result through the n>=3 teardrop
// path (symmetricalTrichotomy) then yields exactly upstream's colors:
// [c0,c0,c1,c1,c2,c2] for 2 edges, [c0,c1,c2] for 1.
export function msdfSplitThirds(pts, cornerIdx) {
  const n = pts.length;
  const lerp = (a, b, t) => [a[0]+(b[0]-a[0])*t, a[1]+(b[1]-a[1])*t];
  if (n === 1) {
    // Degenerate closed loop (p0->p0); three coincident sub-edges.
    const p = pts[0];
    return { pts: [[...p], [...p], [...p]], cornerIdx: [] };
  }
  // n === 2: edges are p0->p1, p1->p0. Order starting at the corner vertex.
  const corner = cornerIdx.length ? cornerIdx[0] : 0;
  const o = corner === 1 ? [pts[1], pts[0]] : [pts[0], pts[1]];
  const out = [];
  for (const [a, b] of [[o[0], o[1]], [o[1], o[0]]])
    out.push([...a], lerp(a, b, 1/3), lerp(a, b, 2/3));
  return { pts: out, cornerIdx: cornerIdx.length ? [0] : [] };
}

export function msdfBuildShape(fe, seed) {
  const edges = [];
  let sd = BigInt(seed || 0);
  for (const c of fe) {
    let pts = c.points.map(p => [p[0], p[1]]); // copy
    let n = pts.length;
    if (n < 2) continue;
    // Snap corner vertices to the fitted apexes.
    for (const k of c.corners) {
      const vi = ((k._vi % n) + n) % n;
      pts[vi] = [k.x, k.y];
    }
    let cornerIdx = c.corners.map(k => ((k._vi % n) + n) % n);
    // Skip degenerate edges (upstream import-font.cpp adds an edge only when its
    // endpoint differs from the current position). A corner flag moves to the
    // vertex that is kept.
    {
      const isCorner = new Uint8Array(n);
      for (const i of cornerIdx) isCorner[i] = 1;
      const same = (p, q) => Math.abs(p[0]-q[0]) < 1e-6 && Math.abs(p[1]-q[1]) < 1e-6;
      const kept = [], keptCorner = [];
      for (let i = 0; i < n; i++) {
        if (kept.length && same(pts[i], kept[kept.length-1])) {
          if (isCorner[i]) keptCorner[keptCorner.length-1] = 1;
          continue;
        }
        kept.push(pts[i]); keptCorner.push(isCorner[i]);
      }
      if (kept.length > 1 && same(kept[0], kept[kept.length-1])) {
        if (keptCorner.pop()) keptCorner[0] = 1;
        kept.pop();
      }
      if (kept.length < n) {
        pts = kept; n = pts.length;
        cornerIdx = [];
        for (let i = 0; i < n; i++) if (keptCorner[i]) cornerIdx.push(i);
        if (n < 2) continue;
      }
    }
    // Contours with fewer than three edges are split into thirds first
    // (NOTES.md §4.1). The front end guarantees n>=3 (buildFrontEnd drops
    // shorter), so this is defensive.
    if (n < 3 && (n === 1 || cornerIdx.length === 1)) {
      const sp = msdfSplitThirds(pts, cornerIdx);
      pts = sp.pts; cornerIdx = sp.cornerIdx; n = pts.length;
    }
    const res = msdfColorContour(n, cornerIdx, sd); sd = res.seed;
    const base = edges.length;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i+1) % n];
      const abx = b[0]-a[0], aby = b[1]-a[1];
      const abl = Math.sqrt(abx*abx + aby*aby) || 1e-12;
      edges.push({ ax: a[0], ay: a[1], bx: b[0], by: b[1],
                   dx: abx/abl, dy: aby/abl, abl, ab2: abx*abx+aby*aby,
                   color: res.colors[i], prev: null, next: null });
    }
    for (let i = 0; i < n; i++) {
      edges[base+i].prev = edges[base + (i-1+n) % n];
      edges[base+i].next = edges[base + (i+1) % n];
    }
  }
  return edges;
}

// SignedDistance: {d, dot}. Port of LinearSegment::signedDistance.
// Per-edge precomputed: dx,dy unit direction; abl length; ab2 squared length.
export function msdfSegDist(px, py, e) {
  const aqx = px - e.ax, aqy = py - e.ay;
  const param = (aqx*e.dx + aqy*e.dy) / e.abl;
  // eq = p[param > .5] - origin
  const ex = (param > 0.5 ? e.bx : e.ax) - px;
  const ey = (param > 0.5 ? e.by : e.ay) - py;
  const endDist = Math.sqrt(ex*ex + ey*ey);
  if (param > 0 && param < 1) {
    const ortho = e.dy*aqx - e.dx*aqy; // dot(ab.getOrthonormal(false), aq)
    if (Math.abs(ortho) < endDist) return { d: ortho, dot: 0, param };
  }
  const cross = aqx*e.dy - aqy*e.dx; // sign matches cross(aq, ab)
  const sgn = cross > 0 ? 1 : cross < 0 ? -1 : 1;
  const eql = endDist || 1e-12;
  const dt = Math.abs((e.dx*ex + e.dy*ey) / eql);
  return { d: sgn * endDist, dot: dt, param };
}
// SignedDistance::operator< : |d| first, smaller dot wins ties.
export function msdfSDLess(a, b) {
  const aa = Math.abs(a.d), bb = Math.abs(b.d);
  if (aa !== bb) return aa < bb;
  return a.dot < b.dot;
}
// getOrthonormal(false): (-y, x)/len. crossProduct(ep, edgeDir) with normalized dir.
export function msdfPerpDist(pd, epx, epy, dx, dy) {
  const ts = epx*dx + epy*dy;
  if (ts > 0) {
    const perp = epx*dy - epy*dx;
    if (Math.abs(perp) < Math.abs(pd)) return { ok: true, d: perp };
  }
  return { ok: false, d: pd };
}
// One channel's PerpendicularDistanceSelectorBase state.
export function msdfNewChan() {
  return { minD: -1e300, minDot: 0, negPerp: -1e300, posPerp: 1e300, near: null, nearParam: 0 };
}
export function msdfChanClear(ch) {
  ch.minD = -1e300; ch.minDot = 0; ch.negPerp = -1e300; ch.posPerp = 1e300;
  ch.near = null; ch.nearParam = 0;
}
export function msdfChanReset(ch, delta) {
  // nonZeroSign(n) = 2*(n > 0)-1: note 0 maps to -1, not 0 (upstream arithmetics.hpp).
  ch.minD += (ch.minD > 0 ? 1 : -1) * delta;
  const a = Math.abs(ch.minD);
  ch.negPerp = -a; ch.posPerp = a; ch.near = null; ch.nearParam = 0;
}
// ---------- §5.4 EdgeCache (port of upstream EdgeSegment::EdgeCache) ----------
// Exact pruning: an edge is skipped only if it cannot beat the current minimum,
// given the query moved at most delta since the edge was last evaluated. Output
// is bit-identical to the no-cache path. One cache per edge, shared across the
// three channel selectors (as in upstream MultiDistanceSelector).
export function msdfNewEdgeCache() {
  return { px: 0, py: 0, absD: 0, add: 0, bdd: 0, aPerp: 0, bPerp: 0, init: false };
}
// Port of PerpendicularDistanceSelectorBase::isEdgeRelevant.
export function msdfIsEdgeRelevant(cache, ch, px, py) {
  if (!cache.init) return true;
  const dx = px - cache.px, dy = py - cache.py;
  const delta = 1.001 * Math.sqrt(dx*dx + dy*dy); // DISTANCE_DELTA_FACTOR
  if (cache.absD - delta <= Math.abs(ch.minD)) return true;
  if (Math.abs(cache.add) < delta) return true;
  if (Math.abs(cache.bdd) < delta) return true;
  if (cache.add > 0 &&
      (cache.aPerp < 0 ? cache.aPerp + delta >= ch.negPerp
                       : cache.aPerp - delta <= ch.posPerp)) return true;
  if (cache.bdd > 0 &&
      (cache.bPerp < 0 ? cache.bPerp + delta >= ch.negPerp
                       : cache.bPerp - delta <= ch.posPerp)) return true;
  return false;
}
// Port of MultiDistanceSelector::addEdge: single distance computation shared
// across channels, per-channel relevance test, shared cache refresh.
export function msdfMultiAddEdge(chR, chG, chB, cache, e, px, py) {
  const c = e.color;
  const relR = (c & 1) && msdfIsEdgeRelevant(cache, chR, px, py);
  const relG = (c & 2) && msdfIsEdgeRelevant(cache, chG, px, py);
  const relB = (c & 4) && msdfIsEdgeRelevant(cache, chB, px, py);
  if (!relR && !relG && !relB) return false;
  const sd = msdfSegDist(px, py, e);
  if (c & 1 && msdfSDLess(sd, { d: chR.minD, dot: chR.minDot })) {
    chR.minD = sd.d; chR.minDot = sd.dot; chR.near = e; chR.nearParam = sd.param;
  }
  if (c & 2 && msdfSDLess(sd, { d: chG.minD, dot: chG.minDot })) {
    chG.minD = sd.d; chG.minDot = sd.dot; chG.near = e; chG.nearParam = sd.param;
  }
  if (c & 4 && msdfSDLess(sd, { d: chB.minD, dot: chB.minDot })) {
    chB.minD = sd.d; chB.minDot = sd.dot; chB.near = e; chB.nearParam = sd.param;
  }
  cache.px = px; cache.py = py; cache.absD = Math.abs(sd.d); cache.init = true;
  const apx = px - e.ax, apy = py - e.ay;
  const bpx = px - e.bx, bpy = py - e.by;
  const adx = e.dx, ady = e.dy;
  let sx = e.prev.dx+adx, sy = e.prev.dy+ady;
  let sl = Math.sqrt(sx*sx + sy*sy); if (sl > 0) { sx/=sl; sy/=sl; } else { sx=0; sy=0; }
  const add = apx*sx + apy*sy;
  let tx = adx+e.next.dx, ty = ady+e.next.dy;
  let tl = Math.sqrt(tx*tx + ty*ty); if (tl > 0) { tx/=tl; ty/=tl; } else { tx=0; ty=0; }
  const bdd = -(bpx*tx + bpy*ty);
  if (add > 0) {
    let pd = sd.d;
    const r = msdfPerpDist(pd, apx, apy, -adx, -ady);
    if (r.ok) {
      pd = -r.d;
      if (c & 1) { if (pd <= 0 && pd > chR.negPerp) chR.negPerp = pd; if (pd >= 0 && pd < chR.posPerp) chR.posPerp = pd; }
      if (c & 2) { if (pd <= 0 && pd > chG.negPerp) chG.negPerp = pd; if (pd >= 0 && pd < chG.posPerp) chG.posPerp = pd; }
      if (c & 4) { if (pd <= 0 && pd > chB.negPerp) chB.negPerp = pd; if (pd >= 0 && pd < chB.posPerp) chB.posPerp = pd; }
    }
    cache.aPerp = pd;
  }
  if (bdd > 0) {
    let pd = sd.d;
    const r = msdfPerpDist(pd, bpx, bpy, adx, ady);
    if (r.ok) {
      pd = r.d;
      if (c & 1) { if (pd <= 0 && pd > chR.negPerp) chR.negPerp = pd; if (pd >= 0 && pd < chR.posPerp) chR.posPerp = pd; }
      if (c & 2) { if (pd <= 0 && pd > chG.negPerp) chG.negPerp = pd; if (pd >= 0 && pd < chG.posPerp) chG.posPerp = pd; }
      if (c & 4) { if (pd <= 0 && pd > chB.negPerp) chB.negPerp = pd; if (pd >= 0 && pd < chB.posPerp) chB.posPerp = pd; }
    }
    cache.bPerp = pd;
  }
  cache.add = add; cache.bdd = bdd;
  return true;
}
// Port of PerpendicularDistanceSelector::addEdge (per channel).
export function msdfChanAddEdge(ch, e, px, py) {
  const sd = msdfSegDist(px, py, e);
  if (msdfSDLess(sd, { d: ch.minD, dot: ch.minDot })) {
    ch.minD = sd.d; ch.minDot = sd.dot; ch.near = e; ch.nearParam = sd.param;
  }
  const apx = px - e.ax, apy = py - e.ay;
  const bpx = px - e.bx, bpy = py - e.by;
  const adx = e.dx, ady = e.dy; // unit dir (== bDir for linear)
  const pdx = e.prev.dx, pdy = e.prev.dy;
  const ndx = e.next.dx, ndy = e.next.dy;
  // (prevDir + aDir).normalize(true) — normalize(true) returns zero vector if zero
  let sx = pdx+adx, sy = pdy+ady;
  let sl = Math.sqrt(sx*sx + sy*sy); if (sl > 0) { sx/=sl; sy/=sl; } else { sx=0; sy=0; }
  const add = apx*sx + apy*sy;
  let tx = adx+ndx, ty = ady+ndy;
  let tl = Math.sqrt(tx*tx + ty*ty); if (tl > 0) { tx/=tl; ty/=tl; } else { tx=0; ty=0; }
  const bdd = -(bpx*tx + bpy*ty);
  if (add > 0) {
    let pd = sd.d;
    const r = msdfPerpDist(pd, apx, apy, -adx, -ady);
    if (r.ok) {
      pd = -r.d;
      if (pd <= 0 && pd > ch.negPerp) ch.negPerp = pd;
      if (pd >= 0 && pd < ch.posPerp) ch.posPerp = pd;
    }
  }
  if (bdd > 0) {
    let pd = sd.d;
    const r = msdfPerpDist(pd, bpx, bpy, adx, ady);
    if (r.ok) {
      pd = r.d;
      if (pd <= 0 && pd > ch.negPerp) ch.negPerp = pd;
      if (pd >= 0 && pd < ch.posPerp) ch.posPerp = pd;
    }
  }
}
// Port of EdgeSegment::distanceToPerpendicularDistance (base version, used by
// LinearSegment): only converts when the query is beyond the endpoint along the
// edge direction (ts test) and the perpendicular distance is no larger.
export function msdfDistToPerp(e, d, param, px, py) {
  if (param < 0) {
    const aqx = px-e.ax, aqy = py-e.ay;
    if (aqx*e.dx + aqy*e.dy < 0) {
      const pd = aqx*e.dy - aqy*e.dx; // cross(aq, dir)
      if (Math.abs(pd) <= Math.abs(d)) return pd;
    }
  } else if (param > 1) {
    const bqx = px-e.bx, bqy = py-e.by;
    if (bqx*e.dx + bqy*e.dy > 0) {
      const pd = bqx*e.dy - bqy*e.dx; // cross(bq, dir)
      if (Math.abs(pd) <= Math.abs(d)) return pd;
    }
  }
  return d;
}
// Port of PerpendicularDistanceSelectorBase::computeDistance.
export function msdfChanDist(ch, px, py) {
  let md = ch.minD < 0 ? ch.negPerp : ch.posPerp;
  if (ch.near) {
    const pd = msdfDistToPerp(ch.near, ch.minD, ch.nearParam, px, py);
    if (Math.abs(pd) < Math.abs(md)) md = pd;
  }
  return md;
}
// Evaluate one output texel: query point in working px, returns {r,g,b} signed px.
// Channel states are caller-allocated and cleared per texel (§5.8).
export function msdfEvalTexel(edges, px, py, chR, chG, chB) {
  msdfChanClear(chR); msdfChanClear(chG); msdfChanClear(chB);
  for (const e of edges) {
    const c = e.color;
    if (c & 1) msdfChanAddEdge(chR, e, px, py);
    if (c & 2) msdfChanAddEdge(chG, e, px, py);
    if (c & 4) msdfChanAddEdge(chB, e, px, py);
  }
  return { r: msdfChanDist(chR, px, py), g: msdfChanDist(chG, px, py), b: msdfChanDist(chB, px, py) };
}
// Cached texel evaluation (§5.4). `last` tracks the previous evaluated query
// point {px,py,init}; minima are inflated by 1.001× the move distance (upstream
// reset), then edges that cannot beat them are skipped via isEdgeRelevant.
// Bit-identical to msdfEvalTexel. Returns {r,g,b,skipped} where skipped counts
// pruned edges.
export function msdfEvalTexelCached(edges, caches, px, py, chR, chG, chB, last) {
  let delta = 0;
  if (last.init) {
    const dx = px - last.px, dy = py - last.py;
    delta = 1.001 * Math.sqrt(dx*dx + dy*dy);
  }
  msdfChanReset(chR, delta); msdfChanReset(chG, delta); msdfChanReset(chB, delta);
  last.px = px; last.py = py; last.init = true;
  let skipped = 0;
  for (let i = 0; i < edges.length; i++) {
    if (!msdfMultiAddEdge(chR, chG, chB, caches[i], edges[i], px, py)) skipped++;
  }
  return { r: msdfChanDist(chR, px, py), g: msdfChanDist(chG, px, py),
           b: msdfChanDist(chB, px, py), skipped };
}
// Build the 3-field MSDF at output resolution. Returns {o1,o2,o3} mapped [0,1].
// Sign: front-end contours are outer=CW / holes=CCW in y-down, so msdf raw d
// is negative inside; negate then apply `sign` to match the 1-ch convention.
// ch1: raw 1-channel SDF at working res (user convention, working px) for the
// §5.3 band test. Yields every 64 rows; returns null if superseded (§5.7).
// ch1 is the §5.6 capped-res 1-channel SDF (cw×ch, distances in capped-px);
// wScale converts full working px to capped-px.
export async function buildThreeField(pmask, pw, ph, f, spreadW, ow, oh, { seed = 0, ch1, cw, ch, wScale, sign, pxRange, isCancelled }) {
  const fe = buildFrontEnd(pmask, pw, ph, f);
  const edges = msdfBuildShape(fe, seed);
  edges._pw = pw; edges._ph = ph;
  const caches = edges.map(() => msdfNewEdgeCache()); // §5.4 EdgeCache
  const o1 = new Float32Array(ow*oh), o2 = new Float32Array(ow*oh), o3 = new Float32Array(ow*oh);
  const sgn = -sign; // raw is neg-inside; sign flips to user convention
  const band = spreadW + f;
  const bandC = band / wScale; // band threshold in capped-px (§5.6)
  const invW = 1 / wScale; // full working px -> capped-px
  const chR = msdfNewChan(), chG = msdfNewChan(), chB = msdfNewChan();
  const last = { px: 0, py: 0, init: false };
  let skipped = 0, pruned = 0, evaled = 0;
  for (let y = 0; y < oh; y++) {
    // Serpentine row order (§5.4): the query moves one texel per step, so the
    // EdgeCache prunes maximally. Output index i is still y*ow+x.
    const xs = (y & 1) ? ow-1 : 0, xe = (y & 1) ? -1 : ow, xd = (y & 1) ? -1 : 1;
    for (let x = xs; x !== xe; x += xd) {
      const px = (x+0.5)*pw/ow, py = (y+0.5)*ph/oh;
      const i = y*ow+x;
      // §5.3 band test on the capped-res ch1: texels whose 1-channel distance
      // exceeds spread_w + f decode to 0/1 regardless of channel content.
      const pxi = Math.min(cw-1, Math.max(0, Math.round(px*invW-0.5)));
      const pyi = Math.min(ch-1, Math.max(0, Math.round(py*invW-0.5)));
      const sd = ch1[pyi*cw+pxi];
      if (sd >= bandC) { o1[i]=o2[i]=o3[i]=1; skipped++; continue; }
      if (sd <= -bandC) { o1[i]=o2[i]=o3[i]=0; skipped++; continue; }
      const v = msdfEvalTexelCached(edges, caches, px, py, chR, chG, chB, last);
      pruned += v.skipped; evaled++;
      o1[i] = Math.max(0, Math.min(1, 0.5 + sgn*v.r/(2*spreadW)));
      o2[i] = Math.max(0, Math.min(1, 0.5 + sgn*v.g/(2*spreadW)));
      o3[i] = Math.max(0, Math.min(1, 0.5 + sgn*v.b/(2*spreadW)));
    }
    if ((y & 63) === 63) {
      await new Promise(r=>setTimeout(r,0));
      if (isCancelled()) return null;
    }
  }
  // Error correction (§4.4): pxRange in output texels (2 x spread).
  const fixed = msdfErrorCorrect(o1, o2, o3, ow, oh, edges, pxRange);
  // stats: texels fixed by error correction, texels skipped by the band test,
  // edge evaluations pruned by the EdgeCache out of evaled*numEdges.
  return { o1, o2, o3, numEdges: edges.length, stats: { fixed, skipped, pruned, evaled } };
}
