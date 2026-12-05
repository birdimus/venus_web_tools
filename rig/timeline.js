// The animator's timeline: a dope sheet (a row per keyed control, its
// channels under the selected one, pins as bars) and a curve view of the
// selected control's numeric channels. One canvas; the page owns the clip and
// turns what is dragged here into verbs.
//
//   const tl = createTimeline(canvas, {
//     onScrub(frame), onSelectControl(control), onSelect(keys),
//     onMoveKeys(keys, delta), onCurveKey({ track, frame, comp, value }),
//     onTangent({ track, frame, comp, slope }),
//   });
//   tl.set({ clip, ev, frame, control, mode: 'dope' | 'curves' });
//
// `keys` are { track, frame } pairs; a diamond on a control row stands for
// every track of that control keyed on its frame.
import { CONTROLS, channelOf } from './lib/controls.js';
import { keysOf } from './lib/clip.js';
import { readTokens } from '../shared/ui.js';

const LABEL_W = 112, RULER_H = 18, ROW_H = 16;
const COMP = ['x', 'y', 'z'];

export function createTimeline(canvas, cb) {
  const g = canvas.getContext('2d');
  const tok = readTokens('--accent', '--ink', '--muted', '--dim', '--line', '--line-faint', '--line-strong', '--panel-2', '--panel-3', '--well', '--warn', '--chan-r', '--chan-g', '--chan-b', '--ok');
  const compColor = [tok['--chan-r'], tok['--chan-g'], tok['--chan-b']];
  let s = { clip: null, ev: null, frame: 0, control: null, mode: 'dope' };
  let rows = [], scroll = 0, sel = new Set(), act = null, hoverKey = null;
  let curves = null; // the last curve layout: { series, vmin, vmax }

  const keyId = (t, f) => `${t}|${f}`;
  const W = () => canvas.clientWidth, H = () => canvas.clientHeight;
  const span = () => (s.clip ? [s.clip.range[0], Math.max(s.clip.range[1], s.clip.range[0] + 1)] : [0, 1]);
  const xOf = (f) => { const [a, b] = span(), w = W() - LABEL_W - 16; return LABEL_W + 8 + (f - a) / (b - a) * w; };
  const fOf = (x) => { const [a, b] = span(), w = W() - LABEL_W - 16; return a + (x - LABEL_W - 8) / w * (b - a); };

  // The rows: every control with keys or pins, the selected one opened up.
  function buildRows() {
    rows = [];
    if (!s.clip) return;
    const tracks = Object.keys(s.clip.tracks).filter(channelOf);
    const pins = [...(s.clip.contacts || []), ...(s.clip.constraints || [])];
    const controls = Object.keys(CONTROLS).filter(c => c === s.control || tracks.some(t => t.startsWith(c + '.')) || pins.some(p => p.control === c));
    rows.push({ kind: 'summary', label: 'All', tracks });
    for (const c of controls) {
      const own = tracks.filter(t => t.startsWith(c + '.'));
      rows.push({ kind: 'control', control: c, label: c, tracks: own, pins: pins.filter(p => p.control === c) });
      if (c === s.control) for (const t of own) rows.push({ kind: 'track', control: c, label: t.slice(c.length + 1), tracks: [t] });
    }
  }
  const framesOf = (row) => {
    const set = new Set();
    for (const t of row.tracks) for (const k of keysOf(s.clip.tracks[t])) set.add(k[0]);
    return [...set].sort((a, b) => a - b);
  };
  const keysAt = (row, f) => row.tracks.filter(t => keysOf(s.clip.tracks[t]).some(k => k[0] === f)).map(t => ({ track: t, frame: f }));

  function fit() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(W() * dpr)), h = Math.max(1, Math.round(H() * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function ruler() {
    const [a, b] = span();
    g.fillStyle = tok['--panel-2'];
    g.fillRect(0, 0, W(), RULER_H);
    const px = (W() - LABEL_W - 16) / (b - a);
    const step = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(n => n * px >= 34) || 1000;
    g.font = '9px "Azeret Mono", ui-monospace, monospace';
    g.textBaseline = 'middle';
    for (let f = Math.ceil(a / step) * step; f <= b; f += step) {
      const x = xOf(f);
      g.fillStyle = tok['--line-strong']; g.fillRect(Math.round(x), RULER_H - 5, 1, 5);
      g.fillStyle = tok['--dim']; g.fillText(String(f), x + 2, RULER_H / 2 - 1);
      g.fillStyle = tok['--line-faint']; g.fillRect(Math.round(x), RULER_H, 1, H() - RULER_H);
    }
  }
  function playhead() {
    const x = Math.round(xOf(s.frame)) + 0.5;
    g.strokeStyle = tok['--accent']; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H()); g.stroke();
    g.fillStyle = tok['--accent'];
    g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 5, 0); g.lineTo(x, 7); g.closePath(); g.fill();
  }
  function diamond(x, y, r, fill, stroke) {
    g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r, y); g.lineTo(x, y + r); g.lineTo(x - r, y); g.closePath();
    g.fillStyle = fill; g.fill();
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.stroke(); }
  }

  function drawDope() {
    buildRows();
    const maxScroll = Math.max(0, rows.length * ROW_H - (H() - RULER_H));
    scroll = Math.max(0, Math.min(maxScroll, scroll));
    g.save();
    g.beginPath(); g.rect(0, RULER_H, W(), H() - RULER_H); g.clip();
    g.font = '10px "Azeret Mono", ui-monospace, monospace';
    g.textBaseline = 'middle';
    rows.forEach((row, i) => {
      const y = RULER_H + i * ROW_H - scroll, cy = y + ROW_H / 2;
      if (y + ROW_H < RULER_H || y > H()) return;
      if (row.kind !== 'track' && row.control === s.control) { g.fillStyle = tok['--panel-3']; g.fillRect(0, y, W(), ROW_H); }
      else if (i % 2) { g.fillStyle = tok['--panel-2']; g.globalAlpha = 0.5; g.fillRect(0, y, W(), ROW_H); g.globalAlpha = 1; }
      g.fillStyle = row.kind === 'track' ? tok['--muted'] : row.control === s.control ? tok['--accent'] : tok['--ink'];
      g.fillText((row.kind === 'track' ? '  ' : '') + row.label, 6, cy, LABEL_W - 10);
      for (const p of row.pins || []) {
        const x0 = xOf(p.range[0] - 0.4), x1 = xOf(p.range[1] + 0.4);
        g.fillStyle = tok['--ok']; g.globalAlpha = 0.35; g.fillRect(x0, y + 3, x1 - x0, ROW_H - 6); g.globalAlpha = 1;
      }
      const drag = act && act.kind === 'keys' ? act.delta : 0;
      for (const f of framesOf(row)) {
        const ids = keysAt(row, f);
        const on = ids.length && ids.every(k => sel.has(keyId(k.track, k.frame)));
        const x = xOf(on ? f + drag : f);
        const r = row.kind === 'summary' ? 4 : row.kind === 'control' ? 4.5 : 3.5;
        diamond(x, cy, r, on ? tok['--accent'] : row.kind === 'track' ? tok['--muted'] : tok['--warn'], on ? null : tok['--well']);
      }
    });
    g.restore();
    g.fillStyle = tok['--line']; g.fillRect(LABEL_W, RULER_H, 1, H() - RULER_H);
  }

  // The curves: each numeric component of the selected control's keyed channels.
  function drawCurves() {
    curves = null;
    const tracks = s.control ? Object.keys(s.clip.tracks).filter(t => t.startsWith(s.control + '.')) : [];
    const series = [];
    for (const t of tracks) {
      const spec = channelOf(t);
      if (!spec || spec.kind === 'enum') continue;
      const n = spec.kind === 'number' ? 1 : 3;
      for (let c = 0; c < n; c++) series.push({ track: t, comp: n === 1 ? -1 : c, color: n === 1 ? tok['--warn'] : compColor[c], label: n === 1 ? t.slice(s.control.length + 1) : `${t.slice(s.control.length + 1)}.${COMP[c]}` });
    }
    g.font = '10px "Azeret Mono", ui-monospace, monospace';
    g.textBaseline = 'middle';
    if (!series.length) {
      g.fillStyle = tok['--dim'];
      g.fillText(s.control ? `${s.control} has no numeric keys yet` : 'Select a control to see its curves', LABEL_W + 16, RULER_H + 24);
      return;
    }
    const [a, b] = span();
    const val = (sr, f) => { const v = s.ev.value(sr.track, f); return sr.comp < 0 ? v : v[sr.comp]; };
    let vmin = Infinity, vmax = -Infinity;
    for (const sr of series) for (let f = a; f <= b; f += 0.5) { const v = val(sr, f); if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
    if (act && act.kind === 'curve') { vmin = act.vmin; vmax = act.vmax; }
    if (vmax - vmin < 1e-3) { vmin -= 1; vmax += 1; }
    const pad = (vmax - vmin) * 0.12; vmin -= pad; vmax += pad;
    const top = RULER_H + 6, bot = H() - 6;
    const yOf = (v) => bot - (v - vmin) / (vmax - vmin) * (bot - top);
    curves = { series, vmin, vmax, top, bot, yOf, vOf: (y) => vmin + (bot - y) / (bot - top) * (vmax - vmin), val };
    // Zero line and the value range.
    g.fillStyle = tok['--dim'];
    g.fillText(fmt(vmax - pad), 6, top + 6); g.fillText(fmt(vmin + pad), 6, bot - 6);
    if (vmin < 0 && vmax > 0) { g.fillStyle = tok['--line']; g.fillRect(LABEL_W, Math.round(yOf(0)), W() - LABEL_W, 1); }
    series.forEach((sr, i) => {
      g.fillStyle = sr.color; g.fillText(sr.label, 6, top + 22 + i * 13, LABEL_W - 10);
      g.strokeStyle = sr.color; g.lineWidth = 1.25;
      g.beginPath();
      for (let x = LABEL_W + 8; x <= W() - 8; x += 2) { const y = yOf(val(sr, fOf(x))); if (x === LABEL_W + 8) g.moveTo(x, y); else g.lineTo(x, y); }
      g.stroke();
      for (const k of keysOf(s.clip.tracks[sr.track])) {
        const on = sel.has(keyId(sr.track, k[0])) && (!act || act.comp === undefined || true);
        const x = xOf(k[0]), y = yOf(val(sr, k[0]));
        diamond(x, y, on ? 4.5 : 3.5, on ? tok['--accent'] : sr.color, tok['--well']);
        if (on && sel.size === 1) {
          for (const side of [-1, 1]) {
            const h = tangentHandle(sr, k[0], side);
            g.strokeStyle = tok['--muted']; g.lineWidth = 1;
            g.beginPath(); g.moveTo(x, y); g.lineTo(h[0], h[1]); g.stroke();
            g.fillStyle = tok['--ink']; g.beginPath(); g.arc(h[0], h[1], 3, 0, Math.PI * 2); g.fill();
          }
        }
      }
    });
    g.fillStyle = tok['--line']; g.fillRect(LABEL_W, RULER_H, 1, H() - RULER_H);
  }
  const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(2) : v.toFixed(3));
  // The slope a key leaves on its side (side −1 in, +1 out), in value per frame.
  function slopeAt(sr, f, side) {
    const e = 1e-3;
    return side > 0 ? (curves.val(sr, f + e) - curves.val(sr, f)) / e : (curves.val(sr, f) - curves.val(sr, f - e)) / e;
  }
  function tangentHandle(sr, f, side) {
    const m = slopeAt(sr, f, side);
    const x = xOf(f), y = curves.yOf(curves.val(sr, f));
    const dx = xOf(f + 1) - xOf(f), dy = curves.yOf(m) - curves.yOf(0);
    const l = Math.hypot(dx, dy) || 1;
    return [x + side * dx / l * 28, y + side * dy / l * 28];
  }

  function draw() {
    fit();
    g.clearRect(0, 0, W(), H());
    if (!s.clip) return;
    ruler();
    if (s.mode === 'curves') drawCurves(); else drawDope();
    playhead();
  }

  // ---- input ----
  const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const clampFrame = (f) => Math.max(s.clip.range[0], Math.min(s.clip.range[1], Math.round(f)));
  function hitDope(p) {
    const i = Math.floor((p[1] - RULER_H + scroll) / ROW_H);
    const row = rows[i];
    if (!row) return null;
    if (p[0] < LABEL_W) return { row };
    let best = null, bestD = 7;
    for (const f of framesOf(row)) { const d = Math.abs(xOf(f) - p[0]); if (d < bestD) { best = f; bestD = d; } }
    return { row, frame: best };
  }
  function hitCurves(p) {
    if (!curves) return null;
    for (const sr of curves.series) for (const k of keysOf(s.clip.tracks[sr.track])) {
      const x = xOf(k[0]), y = curves.yOf(curves.val(sr, k[0]));
      if (sel.has(keyId(sr.track, k[0])) && sel.size === 1) {
        for (const side of [-1, 1]) { const h = tangentHandle(sr, k[0], side); if (Math.hypot(h[0] - p[0], h[1] - p[1]) < 6) return { tangent: side, sr, frame: k[0] }; }
      }
      if (Math.hypot(x - p[0], y - p[1]) < 7) return { sr, frame: k[0] };
    }
    return null;
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!s.clip || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    canvas.focus({ preventScroll: true });
    const p = pos(e);
    if (p[1] < RULER_H) { act = { kind: 'scrub' }; cb.onScrub(clampFrame(fOf(p[0]))); return draw(); }
    if (s.mode === 'curves') {
      const h = hitCurves(p);
      if (!h) { act = { kind: 'scrub' }; if (p[0] > LABEL_W) cb.onScrub(clampFrame(fOf(p[0]))); return; }
      sel = new Set([keyId(h.sr.track, h.frame)]);
      cb.onSelect([{ track: h.sr.track, frame: h.frame }]);
      act = h.tangent ? { kind: 'tangent', ...h } : { kind: 'curve', ...h, y0: p[1], v0: curves.val(h.sr, h.frame), vmin: curves.vmin + (curves.vmax - curves.vmin) * 0.12 / 1.24, vmax: curves.vmax - (curves.vmax - curves.vmin) * 0.12 / 1.24 };
      return draw();
    }
    const h = hitDope(p);
    if (!h) return;
    if (h.frame === undefined) { if (h.row.control) cb.onSelectControl(h.row.control); return; }
    if (h.frame === null) { act = { kind: 'scrub' }; sel = new Set(); cb.onSelect([]); cb.onScrub(clampFrame(fOf(p[0]))); return draw(); }
    const ids = keysAt(h.row, h.frame);
    const all = ids.every(k => sel.has(keyId(k.track, k.frame)));
    if (e.shiftKey) { for (const k of ids) all ? sel.delete(keyId(k.track, k.frame)) : sel.add(keyId(k.track, k.frame)); }
    else if (!all) sel = new Set(ids.map(k => keyId(k.track, k.frame)));
    cb.onSelect(selection());
    if (h.row.control && h.row.control !== s.control) cb.onSelectControl(h.row.control);
    act = { kind: 'keys', x0: p[0], delta: 0 };
    draw();
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = pos(e);
    if (!act) {
      const over = p[1] < RULER_H ? 'scrub' : s.mode === 'dope' ? (hitDope(p) && hitDope(p).frame != null ? 'key' : null) : (hitCurves(p) ? 'key' : null);
      canvas.classList.toggle('is-scrub', over === 'scrub');
      canvas.classList.toggle('is-key', over === 'key');
      return;
    }
    if (act.kind === 'scrub') { if (p[0] > LABEL_W) cb.onScrub(clampFrame(fOf(p[0]))); return; }
    if (act.kind === 'keys') {
      const d = Math.round(fOf(p[0]) - fOf(act.x0));
      if (d !== act.delta) { act.delta = d; draw(); }
      return;
    }
    if (act.kind === 'curve') {
      const v = act.v0 + (curves.vOf(p[1]) - curves.vOf(act.y0));
      act.value = v;
      cb.onCurveKey({ track: act.sr.track, frame: act.frame, comp: act.sr.comp, value: v, live: true });
      return;
    }
    if (act.kind === 'tangent') {
      const x = xOf(act.frame), y = curves.yOf(curves.val(act.sr, act.frame));
      const df = (p[0] - x) / (xOf(act.frame + 1) - xOf(act.frame));
      if (Math.abs(df) < 0.05 || Math.sign(df) !== act.tangent) return;
      const dv = curves.vOf(p[1]) - curves.vOf(y);
      act.slope = dv / df;
      cb.onTangent({ track: act.sr.track, frame: act.frame, comp: act.sr.comp, slope: act.slope, live: true });
    }
  });
  const end = () => {
    const a = act;
    act = null;
    if (!a) return;
    if (a.kind === 'keys' && a.delta) {
      const list = selection();
      const moved = list.map(k => ({ track: k.track, frame: k.frame + a.delta }));
      cb.onMoveKeys(list, a.delta);
      sel = new Set(moved.map(k => keyId(k.track, k.frame)));
      cb.onSelect(moved);
    } else if (a.kind === 'curve' && a.value !== undefined) cb.onCurveKey({ track: a.sr.track, frame: a.frame, comp: a.sr.comp, value: a.value, live: false });
    else if (a.kind === 'tangent' && a.slope !== undefined) cb.onTangent({ track: a.sr.track, frame: a.frame, comp: a.sr.comp, slope: a.slope, live: false });
    draw();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('wheel', (e) => {
    if (s.mode !== 'dope') return;
    e.preventDefault();
    scroll += e.deltaY;
    draw();
  }, { passive: false });
  new ResizeObserver(() => draw()).observe(canvas);

  function selection() {
    return [...sel].map(id => { const i = id.lastIndexOf('|'); return { track: id.slice(0, i), frame: Number(id.slice(i + 1)) }; });
  }

  return {
    set(next) {
      s = { ...s, ...next };
      // Keys that no longer exist leave the selection.
      if (s.clip) for (const id of [...sel]) { const i = id.lastIndexOf('|'), t = s.clip.tracks[id.slice(0, i)]; if (!t || !keysOf(t).some(k => k[0] === Number(id.slice(i + 1)))) sel.delete(id); }
      draw();
    },
    selection,
    select(keys) { sel = new Set(keys.map(k => keyId(k.track, k.frame))); draw(); },
    busy: () => !!act,
    draw,
  };
}
