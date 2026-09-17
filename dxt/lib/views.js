// Pixel math for the preview tabs and the PSNR readout.
import { clamp } from './util.js';

const CHANNEL_VIEWS = { r: 0, g: 1, b: 2, a: 3 };
export const DIFF_GAIN = 6;   // absolute error is amplified before the heat ramp

// RGBA to show for `view`, or null when the view needs a decoded image that
// does not exist (the caller falls back to 'packed').
export function renderView(view, data, decoded, w, h) {
  if (view === 'packed') return new Uint8ClampedArray(data);
  if (view in CHANNEL_VIEWS) {
    const ci = CHANNEL_VIEWS[view], shown = new Uint8ClampedArray(data.length);
    for (let p = 0; p < w * h; p++) {
      const v = data[p * 4 + ci];
      shown[p * 4] = shown[p * 4 + 1] = shown[p * 4 + 2] = v;
      shown[p * 4 + 3] = 255;
    }
    return shown;
  }
  if (view === 'decoded' && decoded) return new Uint8ClampedArray(decoded);
  if (view === 'diff' && decoded) {
    const shown = new Uint8ClampedArray(data.length);
    for (let p = 0; p < w * h; p++) {
      const q = p * 4, d = Math.max(Math.abs(data[q] - decoded[q]), Math.abs(data[q + 1] - decoded[q + 1]), Math.abs(data[q + 2] - decoded[q + 2]), Math.abs(data[q + 3] - decoded[q + 3]));
      const x = clamp(d * DIFF_GAIN, 0, 255), t = x / 255;
      shown[q] = Math.round(255 * t); shown[q + 1] = Math.round(188 * t * t); shown[q + 2] = Math.round(35 * t * t * t); shown[q + 3] = 255;
    }
    return shown;
  }
  return null;
}

// PSNR in dB over the channels the format actually stores; Infinity when lossless.
export function computePSNR(original, decoded, w, h, fmt) {
  const channels = fmt === 4 ? [0] : fmt === 5 ? [0, 1] : fmt === 1 ? [0, 1, 2] : [0, 1, 2, 3];
  let mse = 0, n = 0;
  for (let p = 0; p < w * h; p++) for (const c of channels) { const d = original[p * 4 + c] - decoded[p * 4 + c]; mse += d * d; n++; }
  mse /= Math.max(1, n);
  return mse === 0 ? Infinity : 10 * Math.log10(255 * 255 / mse);
}

export function formatPSNR(db) { return db === Infinity ? '∞' : db.toFixed(2) + ' dB'; }
