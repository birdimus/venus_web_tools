// Mip chain: 2x2 box filter, in linear light when the texture is sRGB colour.
import { clamp } from './util.js';

const srgbToLinear = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const s = i / 255;
  srgbToLinear[i] = s <= .04045 ? s / 12.92 : Math.pow((s + .055) / 1.055, 2.4);
}

function linearToSrgbByte(x) {
  const s = x <= .0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - .055;
  return Math.round(clamp(s, 0, 1) * 255);
}

export function downsample(src, w, h, srgb) {
  const nw = Math.max(1, Math.floor(w / 2)), nh = Math.max(1, Math.floor(h / 2)), out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    const sums = [0, 0, 0, 0];
    let count = 0;
    for (let oy = 0; oy < 2; oy++) for (let ox = 0; ox < 2; ox++) {
      const sx = Math.min(w - 1, x * 2 + ox), sy = Math.min(h - 1, y * 2 + oy), q = (sy * w + sx) * 4;
      for (let c = 0; c < 3; c++) sums[c] += srgb ? srgbToLinear[src[q + c]] : src[q + c] / 255;
      sums[3] += src[q + 3] / 255;
      count++;
    }
    const d = (y * nw + x) * 4;
    for (let c = 0; c < 3; c++) out[d + c] = srgb ? linearToSrgbByte(sums[c] / count) : Math.round(sums[c] / count * 255);
    out[d + 3] = Math.round(sums[3] / count * 255);
  }
  return { w: nw, h: nh, data: out };
}

// Level 0 is always a copy: its buffer gets transferred to the encoder worker.
export function buildMipLevels(packed, w, h, { mips, srgb }) {
  const levels = [{ w, h, data: new Uint8Array(packed) }];
  if (!mips) return levels;
  while (levels.at(-1).w > 1 || levels.at(-1).h > 1) {
    const p = levels.at(-1);
    levels.push(downsample(p.data, p.w, p.h, srgb));
  }
  return levels;
}
