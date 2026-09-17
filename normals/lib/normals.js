// Height -> tangent-space normals (Sobel), plus the ordered dither used when
// quantizing to 8 bits.

const BAYER4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5
];
// Ordered 4x4 Bayer threshold in (-0.5, 0.5) byte units; 0 when dithering is off.
export function ditherThreshold(x, y, enabled) {
  return enabled ? ((BAYER4[(y & 3) * 4 + (x & 3)] + .5) / 16) - .5 : 0;
}
export function quantizeByte(v, threshold = 0) {
  return Math.max(0, Math.min(255, Math.round(Math.max(0, Math.min(1, v)) * 255 + threshold)));
}
// values: 0-255. Returns opaque grey RGBA bytes.
export function grayscaleRGBA(values, w, h, dither) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, p = i * 4;
    const v = quantizeByte(values[i] / 255, ditherThreshold(x, y, dither));
    d[p] = d[p + 1] = d[p + 2] = v; d[p + 3] = 255;
  }
  return d;
}

const SOBEL_NORM = 1020; // 4 x 255: the kernel's weight sum times the height range

// Full-resolution Sobel with clamp-to-edge sampling. ySign: +1 OpenGL, -1 DirectX.
// bands: null, or { imgs, gains, power } to take the gradient per EQ band.
// Returns { normalFloat (xyz per pixel), rgba (8-bit encoded) } or null once cancelled.
export async function sobelNormals(src, w, h, { ySign, dither, bands }, isCancelled) {
  const d = new Uint8ClampedArray(w * h * 4);
  const normalFloat = new Float32Array(w * h * 3);
  const at = (x, y) => src[(y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)];
  // Individual Sobel per EQ band: blend gradients before normalize.
  // Mathematically equivalent to Sobel(sum) by linearity, but differences
  // are taken on unamplified band values, avoiding catastrophic cancellation
  // when a band has large gain (e.g. 41.4x on near-zero residuals).
  const useBandSobel = !!(bands && bands.imgs && bands.imgs.length === 5);
  const bandAt = useBandSobel ? bands.imgs.map(band =>
    (x, y) => band[(y < 0 ? 0 : y >= h ? h - 1 : y) * w + (x < 0 ? 0 : x >= w ? w - 1 : x)]
  ) : null;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let gx, gy;
      if (useBandSobel) {
        gx = 0; gy = 0;
        for (let b = 0; b < 5; b++) {
          const bat = bandAt[b], g = bands.gains[b];
          const tl = bat(x-1,y-1), tc = bat(x,y-1), tr = bat(x+1,y-1);
          const ml = bat(x-1,y),                         mr = bat(x+1,y);
          const bl = bat(x-1,y+1), bc = bat(x,y+1), br = bat(x+1,y+1);
          gx += (((tr + mr * 2 + br) - (tl + ml * 2 + bl)) / SOBEL_NORM) * g;
          gy += (((bl + bc * 2 + br) - (tl + tc * 2 + tr)) / SOBEL_NORM) * g;
        }
        gx *= bands.power; gy *= bands.power;
      } else {
        const tl = at(x-1,y-1), tc = at(x,y-1), tr = at(x+1,y-1);
        const ml = at(x-1,y),                         mr = at(x+1,y);
        const bl = at(x-1,y+1), bc = at(x,y+1), br = at(x+1,y+1);
        gx = ((tr + mr * 2 + br) - (tl + ml * 2 + bl)) / SOBEL_NORM;
        gy = ((bl + bc * 2 + br) - (tl + tc * 2 + tr)) / SOBEL_NORM;
      }
      let nx = -gx;
      let ny = gy * ySign;
      const iz = 1 / Math.sqrt(nx*nx + ny*ny + 1);
      nx *= iz; ny *= iz;
      const pixel = y * w + x, i = pixel * 4, f = pixel * 3;
      normalFloat[f] = nx; normalFloat[f + 1] = ny; normalFloat[f + 2] = iz;
      const t = ditherThreshold(x, y, dither);
      d[i] = quantizeByte(nx * .5 + .5, t);
      d[i+1] = quantizeByte(ny * .5 + .5, t);
      d[i+2] = quantizeByte(iz * .5 + .5, t);
      d[i+3] = 255;
    }
    if ((y & 127) === 127) {
      if (isCancelled()) return null;
      await new Promise(r => setTimeout(r, 0));
    }
  }
  if (isCancelled()) return null;
  return { normalFloat, rgba: d };
}
