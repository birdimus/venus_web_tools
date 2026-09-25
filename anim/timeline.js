// The clip timeline: a ruler, the clip's body with the range handles (the
// trim, and the loop region when the clip cycles), the suggested loop as a
// dashed bracket (drawn only: the page applies it), a row of event diamonds
// and the playhead, on one canvas. The arithmetic and the hit testing are
// lib/timeline-model.js (golden-tested); this is the drawing and the
// pointer handling, in the EQ widget's shape. Colours are tokens read once.
//
//   const tl = createTimeline(canvas, { onScrub, onRange, onEvent });
//   tl.set({ duration, fps, range, loop, ghost, events, time, disabled });   ghost: null | [in, out]
//
// onScrub(t, phase), onRange(range | null, phase) and onEvent(index, t, phase)
// fire with phase 'move' while a drag goes on and 'end' when it lets go; a
// double-click on a handle resets the range to null (the whole take).
import { readTokens } from '../shared/ui.js';
import { LANES, PAD, timeToX, xToTime, tickStep, ticks, snapFrame, clampRange, hitTest } from './lib/timeline-model.js';

function readPalette() {
  const t = readTokens('--well', '--panel-3', '--line-faint', '--line-strong', '--dim', '--accent', '--highlight', '--ink', '--warn', '--font-mono');
  return {
    background: t['--well'], body: t['--panel-3'], grid: t['--line-faint'], edge: t['--line-strong'], label: t['--dim'],
    loop: t['--accent'], loopAlpha: .14, handle: t['--highlight'], handleActive: t['--ink'],
    event: t['--warn'], eventActive: t['--ink'], playhead: t['--accent'], font: t['--font-mono'],
  };
}

export function createTimeline(canvas, { onScrub = () => {}, onRange = () => {}, onEvent = () => {} } = {}) {
  const state = { duration: 0, fps: 30, range: null, loop: false, ghost: null, events: [], time: 0, disabled: true };
  const drag = { kind: null, index: -1, pointerId: null };
  const COLORS = readPalette();

  function size() {
    return { width: canvas.clientWidth || 300, height: canvas.clientHeight || 84 };
  }
  function scene() {
    const { width, height } = size();
    return { width, height, duration: state.duration, range: state.range, events: state.events };
  }

  function draw() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.max(1, Math.round(rect.width * dpr)), ph = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { width, height } = size();
    const d = state.duration;
    const x = (t) => timeToX(t, d, width);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = COLORS.background;
    ctx.fillRect(0, 0, width, height);
    ctx.font = `9px ${COLORS.font}`;
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;

    // The body, and the loop region over the range when the clip cycles.
    const [b0, b1] = LANES.body;
    ctx.fillStyle = COLORS.body;
    ctx.fillRect(PAD.left, b0, Math.max(0, width - PAD.left - PAD.right), b1 - b0);
    const [a, b] = state.range || [0, d];
    if (state.loop && d > 0) {
      ctx.fillStyle = COLORS.loop;
      ctx.globalAlpha = COLORS.loopAlpha;
      ctx.fillRect(x(a), b0, Math.max(0, x(b) - x(a)), b1 - b0);
      ctx.globalAlpha = 1;
    }
    if (!(d > 0)) {
      ctx.fillStyle = COLORS.label;
      ctx.textAlign = 'left';
      ctx.fillText(state.disabled ? 'NO CLIP' : '—', PAD.left + 4, (b0 + b1) / 2);
      canvas.setAttribute('aria-label', 'Timeline: no clip');
      return;
    }

    // Ticks: a grid line through the body, a label in the ruler.
    const step = tickStep(d, width);
    ctx.strokeStyle = COLORS.grid;
    ctx.fillStyle = COLORS.label;
    ctx.textAlign = 'left';
    for (const tick of ticks(d, step)) {
      const tx = Math.round(x(tick.t)) + .5;
      ctx.beginPath(); ctx.moveTo(tx, LANES.ruler[1]); ctx.lineTo(tx, b1); ctx.stroke();
      if (tick.t < d - 1e-9 || tick.t === 0) ctx.fillText(tick.label, tx + 3, (LANES.ruler[0] + LANES.ruler[1]) / 2);
    }
    ctx.strokeStyle = COLORS.edge;
    ctx.beginPath(); ctx.moveTo(PAD.left, b1 + .5); ctx.lineTo(width - PAD.right, b1 + .5); ctx.stroke();

    // The suggested loop: a bracket over the body, its legs through it.
    if (state.ghost) {
      const [g0, g1] = state.ghost.map(t => Math.round(x(t)) + .5);
      ctx.save();
      ctx.strokeStyle = COLORS.loop;
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(g0, b1); ctx.lineTo(g0, b0 - 2); ctx.lineTo(g1, b0 - 2); ctx.lineTo(g1, b1); ctx.stroke();
      ctx.restore();
    }

    // The range handles, the event diamonds, the playhead.
    for (const [t, kind] of [[a, 'in'], [b, 'out']]) {
      ctx.fillStyle = drag.kind === kind ? COLORS.handleActive : COLORS.handle;
      ctx.fillRect(Math.round(x(t)) - 3, b0 - 3, 6, b1 - b0 + 6);
    }
    const ey = (LANES.events[0] + LANES.events[1]) / 2, er = 6;
    state.events.forEach((e, i) => {
      const ex = x(e.time);
      ctx.fillStyle = drag.kind === 'event' && drag.index === i ? COLORS.eventActive : COLORS.event;
      ctx.beginPath(); ctx.moveTo(ex, ey - er); ctx.lineTo(ex + er, ey); ctx.lineTo(ex, ey + er); ctx.lineTo(ex - er, ey); ctx.closePath(); ctx.fill();
    });
    const px = Math.round(x(state.time));
    ctx.fillStyle = COLORS.playhead;
    ctx.fillRect(px - 1, 0, 2, height);
    ctx.beginPath(); ctx.moveTo(px - 6, 0); ctx.lineTo(px + 6, 0); ctx.lineTo(px, 8); ctx.closePath(); ctx.fill();
    canvas.setAttribute('aria-label', `Timeline: ${d.toFixed(2)} seconds, range ${a.toFixed(2)} to ${b.toFixed(2)}${state.loop ? ', looping' : ''}${state.ghost ? `, suggested loop ${state.ghost[0].toFixed(2)} to ${state.ghost[1].toFixed(2)}` : ''}, ${state.events.length} event${state.events.length === 1 ? '' : 's'}, playhead at ${state.time.toFixed(2)}`);
  }

  function pointOf(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function apply(t, phase) {
    if (drag.kind === 'scrub') {
      state.time = t;
      onScrub(t, phase);
    } else if (drag.kind === 'in' || drag.kind === 'out') {
      const [a, b] = state.range || [0, state.duration];
      const snapped = snapFrame(t, state.fps);
      state.range = clampRange(drag.kind === 'in' ? [Math.min(snapped, b), b] : [a, Math.max(snapped, a)], state.duration, state.fps);
      onRange(state.range, phase);
    } else if (drag.kind === 'event') {
      const e = state.events[drag.index];
      if (e) { e.time = snapFrame(t, state.fps); onEvent(drag.index, e.time, phase); }
    }
    draw();
  }

  canvas.addEventListener('pointerdown', event => {
    if (state.disabled || !(state.duration > 0)) return;
    const hit = hitTest(pointOf(event), scene());
    if (!hit) return;
    event.preventDefault();
    drag.kind = hit.kind; drag.index = hit.index ?? -1; drag.pointerId = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    canvas.focus({ preventScroll: true });
    apply(hit.t, 'move');
  });
  canvas.addEventListener('pointermove', event => {
    if (!drag.kind || event.pointerId !== drag.pointerId) return;
    event.preventDefault();
    apply(xToTime(pointOf(event).x, state.duration, size().width), 'move');
  });
  function release(event) {
    if (!drag.kind || event.pointerId !== drag.pointerId) return;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    const kind = drag.kind, index = drag.index;
    drag.kind = null; drag.index = -1; drag.pointerId = null;
    if (kind === 'scrub') onScrub(state.time, 'end');
    else if (kind === 'in' || kind === 'out') onRange(state.range, 'end');
    else if (kind === 'event' && state.events[index]) onEvent(index, state.events[index].time, 'end');
    draw();
  }
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('dblclick', event => {
    if (state.disabled || !(state.duration > 0)) return;
    const hit = hitTest(pointOf(event), scene());
    if (!hit || (hit.kind !== 'in' && hit.kind !== 'out')) return;
    event.preventDefault();
    state.range = null;
    draw();
    onRange(null, 'end');
  });
  new ResizeObserver(draw).observe(canvas);
  draw();
  if (document.fonts) document.fonts.ready.then(draw);

  return {
    // { duration, fps, range, loop, ghost, events, time, disabled }: what changed.
    set(next) { Object.assign(state, next); draw(); },
    redraw: draw,
  };
}
