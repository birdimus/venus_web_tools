// The timeline's arithmetic, DOM-free so the goldens pin it and the canvas
// widget (anim/timeline.js) stays a thin drawing: time <-> pixel maps, the
// tick step, frame snapping, the range clamp, playback wrap, the time
// readout, and hit testing of the range handles, the event diamonds and
// the scrub area. Coordinates are CSS pixels of the canvas.
export const PAD = { left: 10, right: 10 };
// Vertical lanes, in pixels from the top: the ruler, the clip body with the
// range handles, the events row.
export const LANES = { ruler: [0, 14], body: [18, 46], events: [52, 68] };
export const HANDLE_HIT = 8;
export const EVENT_HIT = 7;
export const TICK_STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];

export function plotWidth(width) {
  return Math.max(1, width - PAD.left - PAD.right);
}

export function timeToX(t, duration, width) {
  return PAD.left + (duration > 0 ? t / duration : 0) * plotWidth(width);
}

export function xToTime(x, duration, width) {
  if (!(duration > 0)) return 0;
  return Math.min(duration, Math.max(0, (x - PAD.left) / plotWidth(width) * duration));
}

// The coarsest step that keeps ticks at least `minPx` apart.
export function tickStep(duration, width, minPx = 56) {
  if (!(duration > 0)) return TICK_STEPS[0];
  const pw = plotWidth(width);
  for (const s of TICK_STEPS) if (pw * s / duration >= minPx) return s;
  return TICK_STEPS[TICK_STEPS.length - 1];
}

// The ticks of a step, labelled with as many decimals as the step has.
export function ticks(duration, step) {
  const decimals = (String(step).split('.')[1] || '').length;
  const out = [];
  for (let k = 0; k * step <= duration + 1e-9; k++) out.push({ t: Math.min(k * step, duration), label: `${(k * step).toFixed(decimals)} s` });
  return out;
}

export function snapFrame(t, fps) {
  return fps > 0 ? Math.round(t * fps) / fps : t;
}

// A range inside the take, at least one frame long.
export function clampRange(range, duration, fps) {
  const min = fps > 0 ? 1 / fps : 0;
  let a = Math.min(duration, Math.max(0, range[0])), b = Math.min(duration, Math.max(0, range[1]));
  if (b - a < min) {
    if (a + min <= duration) b = a + min;
    else { a = Math.max(0, duration - min); b = duration; }
  }
  return [a, b];
}

// Playback time within [a, b]: wrapped when looping, held at the ends otherwise.
export function wrapTime(t, range, loop) {
  const [a, b] = range;
  const span = b - a;
  if (!(span > 0)) return a;
  if (loop) return a + (((t - a) % span) + span) % span;
  return Math.min(b, Math.max(a, t));
}

export function formatTime(t, fps) {
  const s = `${t.toFixed(3)} s`;
  return fps > 0 ? `${s} · f${Math.round(t * fps)}` : s;
}

// What a point of the canvas is over: a range handle ('in' | 'out'), an
// event diamond ({ index }), or the scrub area; null outside the canvas.
// Handles win over events, the nearer handle over the farther.
export function hitTest({ x, y }, { width, height, duration, range, events = [] }) {
  if (x < 0 || y < 0 || x > width || y > height) return null;
  const t = xToTime(x, duration, width);
  const [a, b] = range || [0, duration];
  if (y < LANES.events[0]) {
    const da = Math.abs(timeToX(a, duration, width) - x), db = Math.abs(timeToX(b, duration, width) - x);
    if (da <= HANDLE_HIT && da <= db) return { kind: 'in', t };
    if (db <= HANDLE_HIT) return { kind: 'out', t };
  }
  if (y >= LANES.events[0] - EVENT_HIT && y <= LANES.events[1] + EVENT_HIT) {
    let best = -1, bestD = EVENT_HIT + 1;
    events.forEach((e, i) => { const d = Math.abs(timeToX(e.time, duration, width) - x); if (d < bestD) { bestD = d; best = i; } });
    if (best >= 0) return { kind: 'event', index: best, t };
  }
  return { kind: 'scrub', t };
}
