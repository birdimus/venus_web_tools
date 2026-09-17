// Euclidean distance transforms and the 1-channel SDF built on them.
// DOM-free: runs in the worker and under jsc (tests/).

// ---------- 1D squared distance transform (Felzenszwalb & Huttenlocher) ----------
export function dt1d(f, n, d, v, z, a) {
  v[0] = 0; z[0] = -1e20; z[1] = 1e20;
  let k = 0;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q*q) - (f[v[k]] + v[k]*v[k])) / (2*q - 2*v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q*q) - (f[v[k]] + v[k]*v[k])) / (2*q - 2*v[k]); }
    k++; v[k] = q; z[k] = s; z[k+1] = 1e20;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k+1] < q) k++;
    const dx = q - v[k];
    d[q] = dx*dx + f[v[k]];
    if (a) a[q] = v[k]; // §3.3: parabola index = argmin coordinate
  }
}

// 2D Euclidean distance transform. `src` is 0 at features, INF elsewhere.
// Returns Float64Array of squared distances.
export function distanceTransform(src, w, h) {
  const INF = 1e20;
  const tmp = new Float64Array(w*h);
  const col = new Float64Array(h), dcol = new Float64Array(h);
  const v = new Int32Array(Math.max(w,h)), z = new Float64Array(Math.max(w,h)+1);
  // columns
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) col[y] = src[y*w+x];
    dt1d(col, h, dcol, v, z);
    for (let y = 0; y < h; y++) tmp[y*w+x] = dcol[y];
  }
  // rows
  const out = new Float64Array(w*h);
  const row = new Float64Array(w), drow = new Float64Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) row[x] = tmp[y*w+x];
    dt1d(row, w, drow, v, z);
    for (let x = 0; x < w; x++) out[y*w+x] = drow[x];
  }
  return out;
}

// 2D Euclidean distance transform with argmin (§3.3 wedge clipping).
// `src` is 0 at features, INF elsewhere. Returns {d, ax, ay}: squared
// distances and the nearest-feature pixel coordinates.
export function distanceTransformArgmin(src, w, h) {
  const tmp = new Float64Array(w*h), tmpAy = new Int32Array(w*h);
  const col = new Float64Array(h), dcol = new Float64Array(h), acol = new Int32Array(h);
  const v = new Int32Array(Math.max(w,h)), z = new Float64Array(Math.max(w,h)+1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) col[y] = src[y*w+x];
    dt1d(col, h, dcol, v, z, acol);
    for (let y = 0; y < h; y++) { tmp[y*w+x] = dcol[y]; tmpAy[y*w+x] = acol[y]; }
  }
  const d = new Float64Array(w*h), ax = new Int32Array(w*h), ay = new Int32Array(w*h);
  const row = new Float64Array(w), drow = new Float64Array(w), arow = new Int32Array(w);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) row[x] = tmp[y*w+x];
    dt1d(row, w, drow, v, z, arow);
    for (let x = 0; x < w; x++) {
      const i = y*w+x, axv = arow[x];
      d[i] = drow[x]; ax[i] = axv; ay[i] = tmpAy[y*w+axv];
    }
  }
  return { d, ax, ay };
}

// ---------- SDF core ----------
// §5.6: area-average downscale of a binary mask, then threshold at 0.5.
// Thresholding then downscaling aliases; averaging first preserves coverage.
// Fast path for integer scale factors (the common case).
export function downscaleMask(mask, pw, ph, cw, ch) {
  const out = new Uint8Array(cw*ch);
  const kx = pw / cw, ky = ph / ch;
  if (Number.isInteger(kx) && Number.isInteger(ky)) {
    const thr = kx*ky/2;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        let sum = 0;
        for (let iy = 0; iy < ky; iy++) {
          const row = (y*ky+iy)*pw + x*kx;
          for (let ix = 0; ix < kx; ix++) sum += mask[row+ix];
        }
        out[y*cw+x] = (sum >= thr) ? 1 : 0;
      }
    }
    return out;
  }
  // Fractional fallback: exact area weights.
  const sx = kx, sy = ky;
  for (let y = 0; y < ch; y++) {
    const y0 = y*sy, y1 = (y+1)*sy;
    const iy0 = Math.max(0, Math.floor(y0)), iy1 = Math.min(ph, Math.ceil(y1));
    for (let x = 0; x < cw; x++) {
      const x0 = x*sx, x1 = (x+1)*sx;
      const ix0 = Math.max(0, Math.floor(x0)), ix1 = Math.min(pw, Math.ceil(x1));
      let sum = 0, area = 0;
      for (let iy = iy0; iy < iy1; iy++) {
        const wy = Math.min(iy+1, y1) - Math.max(iy, y0);
        for (let ix = ix0; ix < ix1; ix++) {
          const wx = Math.min(ix+1, x1) - Math.max(ix, x0);
          sum += mask[iy*pw+ix] * wx * wy;
          area += wx * wy;
        }
      }
      out[y*cw+x] = (sum >= area*0.5) ? 1 : 0;
    }
  }
  return out;
}
export function computeSDF(mask, w, h, sign) {
  // mask: Uint8Array, 1=inside, 0=outside. sign: +1 = positive inside, -1 = positive outside.
  const n = w*h, INF = 1e20;
  const fIn = new Float64Array(n), fOut = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    fIn[i] = mask[i] ? 0 : INF;   // distance to inside (for outside pixels)
    fOut[i] = mask[i] ? INF : 0;  // distance to outside (for inside pixels)
  }
  const dIn = distanceTransform(fIn, w, h);   // dist to nearest inside
  const dOut = distanceTransform(fOut, w, h); // dist to nearest outside
  const sdf = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const inside = mask[i] === 1;
    const d = Math.sqrt(inside ? dOut[i] : dIn[i]);
    sdf[i] = sign * (inside ? d : -d);
  }
  return sdf;
}

// Box-average the capped-resolution SDF down to output texels, mapped to [0,1].
export function downsampleCh1(ch1, cw, ch, ow, oh, spreadCapped) {
  const o = new Float32Array(ow*oh);
  const mapC = v=>Math.max(0,Math.min(1,0.5+v/(2*spreadCapped))); // capped-px units
  for(let y=0;y<oh;y++)for(let x=0;x<ow;x++){
    const sx0=Math.floor(x*cw/ow), sx1=Math.min(cw,Math.floor((x+1)*cw/ow)+1);
    const sy0=Math.floor(y*ch/oh), sy1=Math.min(ch,Math.floor((y+1)*ch/oh)+1);
    let a=0,c=0;
    for(let sy=sy0;sy<sy1;sy++)for(let sx=sx0;sx<sx1;sx++){a+=mapC(ch1[sy*cw+sx]);c++;}
    o[y*ow+x]=a/c;
  }
  return o;
}
