// Box and Gaussian blurs on Float32Array images with clamp-to-edge sampling.

export function boxBlurFloatInto(src, w, h, radius, tmp, out) {
  const size = radius * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += src[row + Math.max(0, Math.min(w - 1, k))];
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / size;
      sum += src[row + Math.min(w - 1, x + radius + 1)] - src[row + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / size;
      sum += tmp[Math.min(h - 1, y + radius + 1) * w + x] - tmp[Math.max(0, y - radius) * w + x];
    }
  }
}

export function gaussianKernel1D(sigma) {
  const s = Math.max(1e-4, Number(sigma) || 0);
  const radius = Math.max(1, Math.ceil(3 * s));
  const kernel = new Float32Array(radius * 2 + 1);
  const invTwoSigma2 = .5 / (s * s);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) {
    const weight = Math.exp(-(i * i) * invTwoSigma2);
    kernel[i + radius] = weight;
    sum += weight;
  }
  const invSum = 1 / sum;
  for (let i = 0; i < kernel.length; i++) kernel[i] *= invSum;
  return kernel;
}

export function separableGaussianInto(src, w, h, sigma, tmp, out) {
  const kernel = gaussianKernel1D(sigma);
  const radius = (kernel.length - 1) >> 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += src[row + Math.max(0, Math.min(w - 1, x + k))] * kernel[k + radius];
      }
      tmp[row + x] = sum;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let k = -radius; k <= radius; k++) {
        sum += tmp[Math.max(0, Math.min(h - 1, y + k)) * w + x] * kernel[k + radius];
      }
      out[y * w + x] = sum;
    }
  }
}

export function gaussianLowpass(src, w, h, sigma) {
  // Full-res direct separable Gaussian — no multirate approximation.
  // Slow for large sigma; validate correctness first, optimize later.
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  separableGaussianInto(src, w, h, sigma, tmp, out);
  return out;
}

export function asFloat(src) {
  if (src instanceof Float32Array) return src;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i];
  return out;
}
