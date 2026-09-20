// Resampling for the BCn tool's output size. The page hands this to the
// browser (drawImage into a smaller canvas with imageSmoothingQuality high),
// which is not a filter anyone can reproduce exactly, so a CLI run that
// changes the size will not match the page's pixels byte for byte. Everything
// else does.
//
// This is a separable triangle filter with a scale-aware radius: bilinear when
// magnifying, an area average when minifying, in the encoded (sRGB) byte space
// the canvas resize also works in.

function axisWeights(srcLen, dstLen) {
  const scale = srcLen / dstLen, support = Math.max(1, scale);
  const rows = [];
  for (let i = 0; i < dstLen; i++) {
    const center = (i + 0.5) * scale - 0.5;
    const from = Math.max(0, Math.ceil(center - support)), to = Math.min(srcLen - 1, Math.floor(center + support));
    const idx = [], w = [];
    let sum = 0;
    for (let s = from; s <= to; s++) {
      const t = Math.abs(s - center) / support, weight = t >= 1 ? 0 : 1 - t;
      if (weight <= 0) continue;
      idx.push(s); w.push(weight); sum += weight;
    }
    if (!idx.length) { idx.push(Math.min(srcLen - 1, Math.max(0, Math.round(center)))); w.push(1); sum = 1; }
    for (let k = 0; k < w.length; k++) w[k] /= sum;
    rows.push({ idx, w });
  }
  return rows;
}

// src: RGBA bytes, sw x sh. Returns RGBA bytes, dw x dh.
export function resampleRGBA(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return src instanceof Uint8Array ? src : new Uint8Array(src);
  const cols = axisWeights(sw, dw), rows = axisWeights(sh, dh);
  const horizontal = new Float32Array(dw * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < dw; x++) {
      const { idx, w } = cols[x];
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < idx.length; k++) {
        const q = (y * sw + idx[k]) * 4, weight = w[k];
        r += src[q] * weight; g += src[q + 1] * weight; b += src[q + 2] * weight; a += src[q + 3] * weight;
      }
      const d = (y * dw + x) * 4;
      horizontal[d] = r; horizontal[d + 1] = g; horizontal[d + 2] = b; horizontal[d + 3] = a;
    }
  }
  const out = new Uint8Array(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const { idx, w } = rows[y];
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let k = 0; k < idx.length; k++) {
        const q = (idx[k] * dw + x) * 4, weight = w[k];
        r += horizontal[q] * weight; g += horizontal[q + 1] * weight; b += horizontal[q + 2] * weight; a += horizontal[q + 3] * weight;
      }
      const d = (y * dw + x) * 4;
      out[d] = Math.max(0, Math.min(255, Math.round(r)));
      out[d + 1] = Math.max(0, Math.min(255, Math.round(g)));
      out[d + 2] = Math.max(0, Math.min(255, Math.round(b)));
      out[d + 3] = Math.max(0, Math.min(255, Math.round(a)));
    }
  }
  return out;
}

export function formatBytes(n) {
  if (!Number.isFinite(n)) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0, v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i ? (v < 10 ? 1 : 0) : 0)} ${units[i]}`;
}
