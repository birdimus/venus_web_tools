// Five-band EQ controls: gain mapping, the adaptive band radii and the widget's
// band model. The EQ itself (differences of successive Gaussian blurs, the
// fifth band the residual, recombined with per-band gains) runs in
// heightfield.wasm; adaptiveEQRadii() is passed to it, so the widget labels
// and the blurs agree by construction.

export const EQ_LOG_MAX = Math.log(101);
export const EQ_BAND_NAMES = ['finest', 'fine', 'medium', 'coarse', 'low'];
export const EQ_REFERENCE_GAIN = 2; // the dashed line; reset target

// Gains are log-mapped onto the 0..1 vertical axis of the EQ.
export function gainToEQPosition(gain) {
  return Math.log1p(Math.min(100, Math.max(0, gain))) / EQ_LOG_MAX;
}
export function eqPositionToGain(position) {
  const p = Math.max(0, Math.min(1, position));
  const gain = Math.expm1(EQ_LOG_MAX * p);
  if (Math.abs(gain - 2) < .025) return 2;
  return gain < .001 ? 0 : gain;
}
export function formatGain(gain) {
  const value = Math.abs(gain) < .05 ? 0 : gain;
  return `×${value.toFixed(1)}`;
}
// Overall-height slider (0-100, log-mapped) to a gain, snapping to 1 nearby.
export function powerGain(sliderValue) {
  const gain = Math.expm1(EQ_LOG_MAX * (sliderValue / 100));
  return Math.abs(gain - 1) < .01 ? 1 : gain;
}

export function adaptiveEQRadii(w, h) {
  if (!w || !h) return [4, 8, 16, 32];
  // Four integer radii from 4 px to one eighth of the short edge; the smallest
  // layout with four distinct cutoffs is 4,5,6,7.
  const last = Math.max(7, Math.round(Math.min(w, h) / 8));
  const radii = [4];
  for (let i = 1; i < 3; i++) {
    const ideal = Math.round(Math.exp(Math.log(4) + (Math.log(last) - Math.log(4)) * i / 3));
    const minimum = radii[i - 1] + 1;
    const maximum = last - (3 - i);
    radii.push(Math.max(minimum, Math.min(maximum, ideal)));
  }
  radii.push(last);
  return radii;
}

export function frequencyBandModel(w, h) {
  const radii = adaptiveEQRadii(w, h);
  const ratio0 = Math.max(1.0001, radii[1] / radii[0]);
  const ratio3 = Math.max(1.0001, radii[3] / radii[2]);
  const centers = [
    radii[0] / Math.sqrt(ratio0),
    Math.sqrt(radii[0] * radii[1]),
    Math.sqrt(radii[1] * radii[2]),
    Math.sqrt(radii[2] * radii[3]),
    radii[3] * Math.sqrt(ratio3)
  ];
  const labels = [`<${radii[0]}`, `${radii[0]}–${radii[1]}`, `${radii[1]}–${radii[2]}`, `${radii[2]}–${radii[3]}`, `>${radii[3]}`];
  return { radii, centers, labels };
}
