// Height-field stages: levels/sharpen/smooth/invert, display and 16-bit
// conversions, cavity AO, and the AI depth tensor -> height resample.
// Heights are Float32Array in 0-255 units (they may leave that range after the EQ).
import { boxBlurFloatInto, gaussianLowpass } from './filters.js';

// source: depthFloat (Float32Array) when the input had more than 8 bits, else the
// 8-bit luma. p: { black, white (0-1), gamma, sharpen, smooth (sigma px), invert }.
export async function buildHeightPipeline(source, w, h, p, isCancelled) {
  const work = new Float32Array(source.length);
  for (let i = 0; i < work.length; i++) work[i] = source[i];

  const black = p.black, white = p.white, g = p.gamma;
  if (black !== 0 || white !== 1 || g !== 1) {
    const span = Math.max(1e-5, white - black), invGamma = 1 / g;
    for (let i = 0; i < work.length; i++) {
      const n = Math.max(0, Math.min(1, (work[i] / 255 - black) / span));
      work[i] = Math.pow(n, invGamma) * 255;
    }
  }
  if (isCancelled()) return null;

  // Unsharp mask against a 1 px box blur.
  const sharp = p.sharpen;
  if (sharp > 0) {
    const scratch = new Float32Array(work.length), soft = new Float32Array(work.length);
    boxBlurFloatInto(work, w, h, 1, scratch, soft);
    for (let i = 0; i < work.length; i++) work[i] += (work[i] - soft[i]) * sharp;
  }
  if (isCancelled()) return null;

  const sigma = p.smooth;
  let height = sigma > 0 ? gaussianLowpass(work, w, h, sigma) : work;
  if (isCancelled()) return null;
  if (p.invert) for (let i = 0; i < height.length; i++) height[i] = 255 - height[i];
  return height;
}

export function heightDisplayTransform(values) {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (values[i] < min) min = values[i];
    if (values[i] > max) max = values[i];
  }
  return min >= 0 && max <= 255
    ? { offset: 0, scale: 1 / 255 }
    : { offset: -min, scale: 1 / Math.max(1e-8, max - min) };
}

export function displayHeight(values) {
  const { offset, scale } = heightDisplayTransform(values);
  const out = new Uint8Array(values.length);
  for (let i = 0; i < values.length; i++) {
    out[i] = Math.max(0, Math.min(255, Math.round((values[i] + offset) * scale * 255)));
  }
  return out;
}

export function heightToUint16(values) {
  // Direct 0-255 -> 0-65535 mapping (inverse of decodePNG16's /257).
  // Do NOT use heightDisplayTransform here: it normalizes to min/max,
  // which breaks roundtrip for processed heights outside 0-255.
  const out = new Uint16Array(values.length);
  for (let i = 0; i < values.length; i++) {
    out[i] = Math.max(0, Math.min(65535, Math.round(values[i] * 257)));
  }
  return out;
}

const AO_SURROUND_RADIUS = 8; // px
const AO_STRENGTH = 6;

export function buildCavityAO(src, w, h, intensity) {
  const scratch = new Float32Array(src.length), surround = new Float32Array(src.length);
  boxBlurFloatInto(src, w, h, AO_SURROUND_RADIUS, scratch, surround);
  const ao = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const cavity = Math.max(0, (surround[i] - src[i]) / 255);
    ao[i] = Math.round(255 * (1 - Math.min(1, cavity * intensity * AO_STRENGTH)));
  }
  return ao;
}

// data: ow x oh depth prediction (any range, may hold non-finite values).
// Min/max-normalizes and bilinearly resamples it to w x h.
// Returns { depthFloat: Float32Array 0-255, luma: Uint8Array }.
export async function depthTensorToHeight(data, ow, oh, w, h) {
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const v = Number(data[i]);
    if (Number.isFinite(v)) { if (v < min) min = v; if (v > max) max = v; }
  }
  const range = Math.max(1e-8, max - min);
  const depthFloat = new Float32Array(w * h), luma = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const fy = h > 1 ? y * (oh - 1) / (h - 1) : 0, y0 = Math.floor(fy), y1 = Math.min(oh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = w > 1 ? x * (ow - 1) / (w - 1) : 0, x0 = Math.floor(fx), x1 = Math.min(ow - 1, x0 + 1), tx = fx - x0;
      const a = (Number(data[y0 * ow + x0]) - min) / range, b = (Number(data[y0 * ow + x1]) - min) / range;
      const d0 = (Number(data[y1 * ow + x0]) - min) / range, e = (Number(data[y1 * ow + x1]) - min) / range;
      const v = Math.max(0, Math.min(1, (a + (b - a) * tx) + ((d0 + (e - d0) * tx) - (a + (b - a) * tx)) * ty));
      const i = y * w + x;
      depthFloat[i] = v * 255; luma[i] = Math.round(v * 255);
    }
    if ((y & 127) === 127) await new Promise(r => setTimeout(r, 0));
  }
  return { depthFloat, luma };
}
