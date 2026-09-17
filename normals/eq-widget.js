// The five-band EQ control: a canvas with draggable band handles over an RMS
// spectrum. Presentation only; the band maths is in lib/eq.js.
// Drag a handle or use the arrow keys; double-tap or Enter resets a band to
// the reference gain.
import { readTokens } from '../shared/ui.js';
import { EQ_BAND_NAMES, EQ_REFERENCE_GAIN, gainToEQPosition, eqPositionToGain, formatGain, frequencyBandModel } from './lib/eq.js';

const PAD = { left: 34, right: 10, top: 16, bottom: 43 };
const HIT_RADIUS = 22;        // px around a handle that grabs it
const DOUBLE_TAP_MS = 340;
const KEY_STEP = .015;        // arrow-key step along the log gain axis

// Canvas 2D cannot use CSS variables, so the palette is read from the design
// tokens once. `alpha` entries are drawn through globalAlpha.
function readPalette() {
  const t = readTokens('--well', '--line-faint', '--line-strong', '--dim', '--muted', '--ink', '--accent', '--highlight', '--font-mono');
  return {
    background: t['--well'], grid: t['--line-faint'], zeroLine: t['--line-strong'], axisLabel: t['--dim'],
    bar: t['--muted'], barAlpha: .12, barActive: t['--accent'], barActiveAlpha: .22,
    reference: t['--highlight'], referenceAlpha: .65,
    curve: t['--accent'], glow: t['--accent'], glowAlpha: .17,
    handleFill: t['--well'], handle: t['--highlight'], handleActive: t['--ink'],
    bandLabel: t['--ink'], gainLabel: t['--accent'], caption: t['--muted'], referenceLabel: t['--highlight'],
    font: t['--font-mono'],
  };
}

// getSize() -> { w, h } of the loaded image (0 before one loads); the band
// radii adapt to it. onChange() fires whenever a gain changes.
export function createEQWidget(canvas, { getSize, onChange }) {
  const gains = [EQ_REFERENCE_GAIN, EQ_REFERENCE_GAIN, EQ_REFERENCE_GAIN, EQ_REFERENCE_GAIN, EQ_REFERENCE_GAIN];
  let bandEnergy = [0, 0, 0, 0, 0];
  const interaction = { active: -1, lastTapBand: -1, lastTapTime: 0 };
  const COLORS = readPalette();
  const font = (px) => `${px}px ${COLORS.font}`;

  function geometry() {
    const width = canvas.clientWidth || 260;
    const height = canvas.clientHeight || 210;
    const pad = PAD;
    const plotWidth = Math.max(1, width - pad.left - pad.right);
    const plotHeight = Math.max(1, height - pad.top - pad.bottom);
    const { w, h } = getSize();
    const model = frequencyBandModel(w, h);
    const logs = model.centers.map(Math.log);
    const logMin = logs[0], logSpan = Math.max(1e-6, logs[logs.length - 1] - logMin);
    const points = gains.map((gain, index) => ({
      x: pad.left + plotWidth * (logs[index] - logMin) / logSpan,
      y: pad.top + (1 - gainToEQPosition(gain)) * plotHeight
    }));
    return { width, height, pad, plotWidth, plotHeight, points, model };
  }

  function draw() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.max(1, Math.round(rect.width * dpr));
    const pixelHeight = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = geometry();
    const bottom = g.pad.top + g.plotHeight;
    ctx.clearRect(0, 0, g.width, g.height);
    ctx.fillStyle = COLORS.background;
    ctx.fillRect(0, 0, g.width, g.height);

    ctx.font = font(9);
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    [0, 1, 10, 100].forEach(gain => {
      const y = g.pad.top + (1 - gainToEQPosition(gain)) * g.plotHeight;
      ctx.strokeStyle = gain === 0 ? COLORS.zeroLine : COLORS.grid;
      ctx.beginPath(); ctx.moveTo(g.pad.left, y + .5); ctx.lineTo(g.width - g.pad.right, y + .5); ctx.stroke();
      ctx.fillStyle = COLORS.axisLabel;
      ctx.textAlign = 'right';
      ctx.fillText(gain === 0 ? '0' : `+${gain}`, g.pad.left - 6, y);
    });

    const zeroY = g.pad.top + g.plotHeight;
    const energyLogs = bandEnergy.map(value => Math.log1p(Math.max(0, value)));
    const strongest = Math.max(1e-8, ...energyLogs);
    for (let i = 0; i < 5; i++) {
      const left = i === 0 ? g.pad.left : (g.points[i - 1].x + g.points[i].x) * .5;
      const right = i === 4 ? g.width - g.pad.right : (g.points[i].x + g.points[i + 1].x) * .5;
      const barHeight = g.plotHeight * .92 * energyLogs[i] / strongest;
      ctx.fillStyle = i === interaction.active ? COLORS.barActive : COLORS.bar;
      ctx.globalAlpha = i === interaction.active ? COLORS.barActiveAlpha : COLORS.barAlpha;
      ctx.fillRect(left + 2, zeroY - barHeight, Math.max(1, right - left - 4), barHeight);
      ctx.globalAlpha = 1;
    }

    const referenceY = g.pad.top + (1 - gainToEQPosition(EQ_REFERENCE_GAIN)) * g.plotHeight;
    ctx.save();
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = COLORS.reference;
    ctx.globalAlpha = COLORS.referenceAlpha;
    ctx.beginPath(); ctx.moveTo(g.pad.left, referenceY + .5); ctx.lineTo(g.width - g.pad.right, referenceY + .5); ctx.stroke();
    ctx.restore();

    ctx.strokeStyle = COLORS.curve;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(g.points[0].x, g.points[0].y);
    for (let i = 0; i < g.points.length - 1; i++) {
      const p0 = g.points[Math.max(0, i - 1)], p1 = g.points[i];
      const p2 = g.points[i + 1], p3 = g.points[Math.min(g.points.length - 1, i + 2)];
      ctx.bezierCurveTo(
        p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6,
        p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6,
        p2.x, p2.y
      );
    }
    ctx.stroke();

    g.points.forEach((point, index) => {
      if (index === interaction.active) {
        ctx.fillStyle = COLORS.glow;
        ctx.globalAlpha = COLORS.glowAlpha;
        ctx.beginPath(); ctx.arc(point.x, point.y, HIT_RADIUS, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = COLORS.handleFill;
      ctx.strokeStyle = index === interaction.active ? COLORS.handleActive : COLORS.handle;
      ctx.lineWidth = index === interaction.active ? 3 : 2;
      ctx.beginPath(); ctx.arc(point.x, point.y, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = COLORS.bandLabel;
      ctx.textAlign = 'center';
      ctx.font = font(8);
      ctx.fillText(`${g.model.labels[index]}px`, point.x, bottom + 12);
      ctx.fillStyle = COLORS.gainLabel;
      ctx.font = font(9);
      ctx.fillText(formatGain(gains[index]), point.x, bottom + 27);
    });

    ctx.font = font(9);
    ctx.textAlign = 'left';
    ctx.fillStyle = COLORS.caption;
    const active = interaction.active;
    ctx.fillText(active >= 0 ? `${EQ_BAND_NAMES[active].toUpperCase()} · ${formatGain(gains[active])}` : 'RMS SPECTRUM', g.pad.left + 4, g.pad.top + 8);
    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.referenceLabel;
    ctx.fillText(`REF ×${EQ_REFERENCE_GAIN}`, g.width - g.pad.right - 4, referenceY - 8);
    canvas.setAttribute('aria-label', `Five-band height detail equalizer. Adaptive bands ${g.model.labels.join(', ')} pixels. Gains ${gains.map((v, i) => `${EQ_BAND_NAMES[i]} ${formatGain(v)}`).join(', ')}.`);
  }

  function pointOf(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function setBandFromY(index, y) {
    const g = geometry();
    const position = 1 - (y - g.pad.top) / g.plotHeight;
    gains[index] = eqPositionToGain(position);
    draw();
    onChange();
  }

  canvas.addEventListener('pointerdown', event => {
    const point = pointOf(event), g = geometry();
    let band = -1, best = Infinity;
    g.points.forEach((node, index) => {
      const distance = Math.hypot(point.x - node.x, point.y - node.y);
      if (distance <= HIT_RADIUS && distance < best) { best = distance; band = index; }
    });
    if (band < 0) return;
    event.preventDefault();
    const now = performance.now();
    if (interaction.lastTapBand === band && now - interaction.lastTapTime < DOUBLE_TAP_MS) {
      gains[band] = EQ_REFERENCE_GAIN;
      interaction.active = band;
      interaction.lastTapBand = -1;
      draw();
      onChange();
      return;
    }
    interaction.lastTapBand = band;
    interaction.lastTapTime = now;
    interaction.active = band;
    canvas.setPointerCapture(event.pointerId);
    draw();
  });
  canvas.addEventListener('pointermove', event => {
    if (interaction.active < 0 || !canvas.hasPointerCapture(event.pointerId)) return;
    event.preventDefault();
    setBandFromY(interaction.active, pointOf(event).y);
  });
  function releasePointer(event) {
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    interaction.active = -1;
    draw();
  }
  canvas.addEventListener('pointerup', releasePointer);
  canvas.addEventListener('pointercancel', releasePointer);
  canvas.addEventListener('keydown', event => {
    if (interaction.active < 0) interaction.active = 0;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      interaction.active = Math.max(0, Math.min(4, interaction.active + (event.key === 'ArrowRight' ? 1 : -1)));
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const position = gainToEQPosition(gains[interaction.active]) + (event.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP);
      gains[interaction.active] = eqPositionToGain(position);
      onChange();
    } else if (event.key === 'Enter' || event.key === ' ') {
      gains[interaction.active] = EQ_REFERENCE_GAIN;
      onChange();
    } else return;
    event.preventDefault();
    draw();
  });
  canvas.addEventListener('blur', () => { interaction.active = -1; draw(); });
  new ResizeObserver(draw).observe(canvas);
  draw();
  // The first draw can land before the mono web font has loaded.
  if (document.fonts) document.fonts.ready.then(draw);

  return {
    gains,
    setBandEnergy(energy) { bandEnergy = energy; draw(); },
    redraw: draw,
  };
}
