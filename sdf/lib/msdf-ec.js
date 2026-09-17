// ---------- three-field MSDF error correction (§4.4) ----------
export function msdfMedian3(a, b, c) { return Math.max(Math.min(a,b), Math.min(Math.max(a,b), c)); }
export function msdfMix(a, b, t) { return a + (b-a)*t; }

export function msdfErrorCorrect(o1, o2, o3, ow, oh, edges, pxRangeOut) {
  // Port of upstream MSDFErrorCorrection (msdfgen 1.13), EDGE_PRIORITY mode,
  // shape-free: protectCorners + protectEdges + findErrors with the base
  // artifact classifier (no shape-distance re-check). Upstream constants:
  // ARTIFACT_T_EPSILON=.01, PROTECTION_RADIUS_TOLERANCE=1.001,
  // defaultMinDeviationRatio=1.11111111111111111.
  const n = ow*oh;
  const stencil = new Uint8Array(n); // bit 1 = ERROR, bit 2 = PROTECTED (upstream Flags)
  const ERROR = 1, PROTECTED = 2;
  const ARTIFACT_T_EPSILON = 0.01;
  const PROTECTION_RADIUS_TOLERANCE = 1.001;
  const minDeviationRatio = 1.11111111111111111;
  // Spans: expected median delta per texel = minDeviationRatio * (SDF units
  // per output texel). pxRangeOut is in output texels, so 1 texel step maps
  // to 1/pxRangeOut; diagonal steps scale by sqrt(2).
  const hSpan = minDeviationRatio / pxRangeOut;
  const vSpan = minDeviationRatio / pxRangeOut;
  const dSpan = minDeviationRatio * Math.SQRT2 / pxRangeOut;

  // BaseArtifactClassifier: span + protectedFlag, rangeTest + evaluate.
  function baseClassifier(span, protectedFlag) {
    return {
      rangeTest(at, bt, xt, am, bm, xm) {
        if ((am > 0.5 && bm > 0.5 && xm <= 0.5) || (am < 0.5 && bm < 0.5 && xm >= 0.5) ||
            (!protectedFlag && msdfMedian3(am, bm, xm) !== xm)) {
          const axSpan = (xt-at)*span, bxSpan = (bt-xt)*span;
          if (!(xm >= am-axSpan && xm <= am+axSpan && xm >= bm-bxSpan && xm <= bm+bxSpan))
            return 3; // CLASSIFIER_FLAG_CANDIDATE|CLASSIFIER_FLAG_ARTIFACT
          return 1; // CLASSIFIER_FLAG_CANDIDATE
        }
        return 0;
      },
      evaluate(t, m, flags) { return (flags & 2) !== 0; }
    };
  }
  // interpolatedMedian, linear and quadratic (bilinear) forms.
  function interpMedian(a, b, t) {
    return msdfMedian3(msdfMix(a[0],b[0],t), msdfMix(a[1],b[1],t), msdfMix(a[2],b[2],t));
  }
  function interpMedianQ(a, l, q, t) {
    return msdfMedian3(t*(t*q[0]+l[0])+a[0], t*(t*q[1]+l[1])+a[1], t*(t*q[2]+l[2])+a[2]);
  }
  // Port of upstream solveQuadratic. Returns solution array ([] = none).
  function solveQuadratic(a, b, c) {
    if (a === 0 || Math.abs(b) > 1e12*Math.abs(a)) {
      if (b === 0) return []; // c==0 (-1, "0==0") also yields no usable t
      return [-c/b];
    }
    const dscr = b*b - 4*a*c;
    if (dscr > 0) {
      const s = Math.sqrt(dscr);
      return [(-b+s)/(2*a), (-b-s)/(2*a)];
    } else if (dscr === 0) {
      return [-b/(2*a)];
    }
    return [];
  }
  function hasLinearArtifactInner(cls, am, bm, a, b, dA, dB) {
    const t = dA/(dA-dB);
    if (t > ARTIFACT_T_EPSILON && t < 1-ARTIFACT_T_EPSILON) {
      const xm = interpMedian(a, b, t);
      return cls.evaluate(t, xm, cls.rangeTest(0, 1, t, am, bm, xm));
    }
    return false;
  }
  function hasLinearArtifact(cls, am, a, b) {
    const bm = msdfMedian3(b[0], b[1], b[2]);
    return Math.abs(am-0.5) >= Math.abs(bm-0.5) && (
      hasLinearArtifactInner(cls, am, bm, a, b, a[1]-a[0], b[1]-b[0]) ||
      hasLinearArtifactInner(cls, am, bm, a, b, a[2]-a[1], b[2]-b[1]) ||
      hasLinearArtifactInner(cls, am, bm, a, b, a[0]-a[2], b[0]-b[2])
    );
  }
  function hasDiagonalArtifactInner(cls, am, dm, a, l, q, dA, dBC, dD, tEx0, tEx1) {
    const ts = solveQuadratic(dD-dBC+dA, dBC-dA-dA, dA);
    for (const t of ts) {
      if (t > ARTIFACT_T_EPSILON && t < 1-ARTIFACT_T_EPSILON) {
        const xm = interpMedianQ(a, l, q, t);
        let rangeFlags = cls.rangeTest(0, 1, t, am, dm, xm);
        if (tEx0 > 0 && tEx0 < 1) {
          let tEnd0 = 0, tEnd1 = 1, em0 = am, em1 = dm;
          const emx = interpMedianQ(a, l, q, tEx0);
          if (tEx0 > t) { tEnd1 = tEx0; em1 = emx; } else { tEnd0 = tEx0; em0 = emx; }
          rangeFlags |= cls.rangeTest(tEnd0, tEnd1, t, em0, em1, xm);
        }
        if (tEx1 > 0 && tEx1 < 1) {
          let tEnd0 = 0, tEnd1 = 1, em0 = am, em1 = dm;
          const emx = interpMedianQ(a, l, q, tEx1);
          if (tEx1 > t) { tEnd1 = tEx1; em1 = emx; } else { tEnd0 = tEx1; em0 = emx; }
          rangeFlags |= cls.rangeTest(tEnd0, tEnd1, t, em0, em1, xm);
        }
        if (cls.evaluate(t, xm, rangeFlags)) return true;
      }
    }
    return false;
  }
  function hasDiagonalArtifact(cls, am, a, b, c, d) {
    const dm = msdfMedian3(d[0], d[1], d[2]);
    if (Math.abs(am-0.5) >= Math.abs(dm-0.5)) {
      const abc = [a[0]-b[0]-c[0], a[1]-b[1]-c[1], a[2]-b[2]-c[2]];
      const l = [-a[0]-abc[0], -a[1]-abc[1], -a[2]-abc[2]];
      const q = [d[0]+abc[0], d[1]+abc[1], d[2]+abc[2]];
      const tEx = [-0.5*l[0]/q[0], -0.5*l[1]/q[1], -0.5*l[2]/q[2]];
      return (
        hasDiagonalArtifactInner(cls, am, dm, a, l, q, a[1]-a[0], b[1]-b[0]+c[1]-c[0], d[1]-d[0], tEx[0], tEx[1]) ||
        hasDiagonalArtifactInner(cls, am, dm, a, l, q, a[2]-a[1], b[2]-b[1]+c[2]-c[1], d[2]-d[1], tEx[1], tEx[2]) ||
        hasDiagonalArtifactInner(cls, am, dm, a, l, q, a[0]-a[2], b[0]-b[2]+c[0]-c[2], d[0]-d[2], tEx[2], tEx[0])
      );
    }
    return false;
  }
  // edgeBetweenTexelsChannel / edgeBetweenTexels (RED=1, GREEN=2, BLUE=4).
  function edgeBetweenTexelsChannel(a, b, ch) {
    const t = (a[ch]-0.5)/(a[ch]-b[ch]);
    if (t > 0 && t < 1) {
      const c0 = msdfMix(a[0],b[0],t), c1 = msdfMix(a[1],b[1],t), c2 = msdfMix(a[2],b[2],t);
      const chv = ch === 0 ? c0 : ch === 1 ? c1 : c2;
      return msdfMedian3(c0, c1, c2) === chv;
    }
    return false;
  }
  function edgeBetweenTexels(a, b) {
    return (edgeBetweenTexelsChannel(a, b, 0) ? 1 : 0) |
           (edgeBetweenTexelsChannel(a, b, 1) ? 2 : 0) |
           (edgeBetweenTexelsChannel(a, b, 2) ? 4 : 0);
  }
  function protectExtremeChannels(idx, msd, m, mask) {
    if (((mask&1) && msd[0] !== m) || ((mask&2) && msd[1] !== m) || ((mask&4) && msd[2] !== m))
      stencil[idx] |= PROTECTED;
  }
  const get = (x, y) => { const i = y*ow+x; return [o1[i], o2[i], o3[i]]; };

  // 1. protectCorners: upstream condition !(commonColor&(commonColor-1)).
  const pw = edges._pw || 1, ph = edges._ph || 1;
  const sx = ow / pw, sy = oh / ph;
  for (const e of edges) {
    const commonColor = e.prev.color & e.color;
    if (!(commonColor & (commonColor-1))) {
      const cx = e.ax * sx, cy = e.ay * sy;
      const l = Math.floor(cx - 0.5), b = Math.floor(cy - 0.5);
      const r = l+1, t = b+1;
      if (l < ow && b < oh && r >= 0 && t >= 0) {
        if (l >= 0 && b >= 0) stencil[b*ow+l] |= PROTECTED;
        if (r < ow && b >= 0) stencil[b*ow+r] |= PROTECTED;
        if (l >= 0 && t < oh) stencil[t*ow+l] |= PROTECTED;
        if (r < ow && t < oh) stencil[t*ow+r] |= PROTECTED;
      }
    }
  }
  // 2. protectEdges: horizontal, vertical, and both diagonal texel pairs.
  const radiusH = PROTECTION_RADIUS_TOLERANCE / pxRangeOut;
  const radiusV = PROTECTION_RADIUS_TOLERANCE / pxRangeOut;
  const radiusD = PROTECTION_RADIUS_TOLERANCE * Math.SQRT2 / pxRangeOut;
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow-1; x++) {
      const left = get(x, y), right = get(x+1, y);
      const lm = msdfMedian3(left[0], left[1], left[2]);
      const rm = msdfMedian3(right[0], right[1], right[2]);
      if (Math.abs(lm-0.5) + Math.abs(rm-0.5) < radiusH) {
        const mask = edgeBetweenTexels(left, right);
        protectExtremeChannels(y*ow+x, left, lm, mask);
        protectExtremeChannels(y*ow+x+1, right, rm, mask);
      }
    }
  }
  for (let y = 0; y < oh-1; y++) {
    for (let x = 0; x < ow; x++) {
      const bottom = get(x, y), top = get(x, y+1);
      const bm = msdfMedian3(bottom[0], bottom[1], bottom[2]);
      const tm = msdfMedian3(top[0], top[1], top[2]);
      if (Math.abs(bm-0.5) + Math.abs(tm-0.5) < radiusV) {
        const mask = edgeBetweenTexels(bottom, top);
        protectExtremeChannels(y*ow+x, bottom, bm, mask);
        protectExtremeChannels((y+1)*ow+x, top, tm, mask);
      }
    }
  }
  for (let y = 0; y < oh-1; y++) {
    for (let x = 0; x < ow-1; x++) {
      const lb = get(x, y), rb = get(x+1, y), lt = get(x, y+1), rt = get(x+1, y+1);
      const mlb = msdfMedian3(lb[0], lb[1], lb[2]);
      const mrb = msdfMedian3(rb[0], rb[1], rb[2]);
      const mlt = msdfMedian3(lt[0], lt[1], lt[2]);
      const mrt = msdfMedian3(rt[0], rt[1], rt[2]);
      if (Math.abs(mlb-0.5) + Math.abs(mrt-0.5) < radiusD) {
        const mask = edgeBetweenTexels(lb, rt);
        protectExtremeChannels(y*ow+x, lb, mlb, mask);
        protectExtremeChannels((y+1)*ow+x+1, rt, mrt, mask);
      }
      if (Math.abs(mrb-0.5) + Math.abs(mlt-0.5) < radiusD) {
        const mask = edgeBetweenTexels(rb, lt);
        protectExtremeChannels(y*ow+x+1, rb, mrb, mask);
        protectExtremeChannels((y+1)*ow+x, lt, mlt, mask);
      }
    }
  }
  // 3. findErrors: linear artifacts on 4 axial neighbors, diagonal artifacts
  // on 4 diagonal neighbors, with the base classifier.
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const idx = y*ow+x;
      const c = get(x, y);
      const cm = msdfMedian3(c[0], c[1], c[2]);
      const protectedFlag = (stencil[idx] & PROTECTED) !== 0;
      const hCls = baseClassifier(hSpan, protectedFlag);
      const vCls = baseClassifier(vSpan, protectedFlag);
      const dCls = baseClassifier(dSpan, protectedFlag);
      let l = null, b = null, r = null, t = null;
      const err = (
        (x > 0 && ((l = get(x-1, y)), hasLinearArtifact(hCls, cm, c, l))) ||
        (y > 0 && ((b = get(x, y-1)), hasLinearArtifact(vCls, cm, c, b))) ||
        (x < ow-1 && ((r = get(x+1, y)), hasLinearArtifact(hCls, cm, c, r))) ||
        (y < oh-1 && ((t = get(x, y+1)), hasLinearArtifact(vCls, cm, c, t))) ||
        (x > 0 && y > 0 && hasDiagonalArtifact(dCls, cm, c, l, b, get(x-1, y-1))) ||
        (x < ow-1 && y > 0 && hasDiagonalArtifact(dCls, cm, c, r, b, get(x+1, y-1))) ||
        (x > 0 && y < oh-1 && hasDiagonalArtifact(dCls, cm, c, l, t, get(x-1, y+1))) ||
        (x < ow-1 && y < oh-1 && hasDiagonalArtifact(dCls, cm, c, r, t, get(x+1, y+1)))
      );
      if (err) stencil[idx] |= ERROR;
    }
  }
  // 4. apply: flagged texels get all three channels set to median.
  let fixed = 0;
  for (let i = 0; i < n; i++) {
    if (stencil[i] & ERROR) {
      const m = msdfMedian3(o1[i], o2[i], o3[i]);
      o1[i] = o2[i] = o3[i] = m;
      fixed++;
    }
  }
  return fixed;
}
