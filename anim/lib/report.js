// What the Animation Importer's report pane and status line say, as
// functions of the worker's plain data (the export's report, rate, lines
// and warnings, the take's suggested loop, the clip's params): DOM-free so
// the goldens pin them. The sentences venus words (the loop, the
// suggestion, the warnings) are venus's lines, passed through.
export { formatBytes } from '../../mesh/lib/report.js';
import { formatBytes } from '../../mesh/lib/report.js';
import { ROOT_LANES } from './clips.js';

const count = (n) => Math.round(n).toLocaleString('en-US');
const secs = (t) => `${Number(t).toFixed(3)} s`;

// "30 fps (the file's) · lerp within 1.44°", "60 fps (set; the file's 30) · lerp within 0.36°":
// the rate written and the most the engine's lerp misses between its frames.
export function rateLine(rate) {
  if (!rate) return '—';
  const parts = [rate.file ? `${rate.fps} fps (the file's)` : `${rate.fps} fps (set; the file's ${rate.baseFps})`];
  if (rate.gapDeg != null) parts.push(`lerp within ${rate.gapDeg.toFixed(2)}°`);
  return parts.join(' · ');
}

// "the last frame is the loop frame", "one file frame short · 1 eased · plays at 0.971×", "off".
export function loopLine(loop) {
  if (!loop || loop.close === 'none') return 'off';
  const parts = [loop.close === 'present' ? 'the last frame is the loop frame' : 'one file frame short'];
  if (loop.easedFrames) parts.push(`${count(loop.easedFrames)} eased`);
  if (Math.abs(loop.speed - 1) > 1e-6) parts.push(`plays at ${(1 / loop.speed).toFixed(3)}×`);
  return parts.join(' · ');
}

// The summary grid: [label, value] pairs; `name` is the clip's as written.
export function summaryRows({ report, rate, params = {}, name, stack, fileName, bytes, elapsed }) {
  const rows = [];
  rows.push(['Clip', name || params.name || '—']);
  if (fileName || stack) rows.push(['Source', [fileName, stack && stack.name].filter(Boolean).join(' · ')]);
  rows.push(['Frames', `${count(report.keyframes)} · ${report.fps} fps · ${secs(report.duration)}`]);
  rows.push(['Rate', rateLine(rate)]);
  const bones = [`${count(report.bones)}`];
  if (report.restFilled) bones.push(`${count(report.restFilled)} rest-filled`);
  if (report.unmatchedModels) bones.push(`${count(report.unmatchedModels)} models ignored`);
  rows.push(['Bones', bones.join(' · ')]);
  rows.push(['Range', params.range ? `${secs(params.range[0])} – ${secs(params.range[1])}` : 'the whole take']);
  const blend = report.loop && report.loop.close !== 'none' && report.loopBlend && report.loopBlend.seconds > 0;
  rows.push(['Loop', blend ? `closed by a ${secs(report.loopBlend.seconds)} crossfade${report.loopBlend.cut ? ' (cut to half the take)' : ''}` : loopLine(report.loop)]);
  const ops = [];
  if (params.mirror) ops.push('mirror');
  if (params.additive && params.additive !== 'off') ops.push(`additive over the ${params.additive === 'bind' ? 'bind pose' : 'first frame'}`);
  if (params.rootMotion) ops.push(`root motion ${ROOT_LANES.filter(k => params.rootMotion[k]).join(', ')}${params.rootBone ? ` from ${params.rootBone}` : ''}`);
  rows.push(['Ops', ops.length ? ops.join(' · ') : 'none']);
  rows.push(['Events', params.events && params.events.length ? count(params.events.length) : 'none']);
  rows.push(['Tracks', `${count(report.variableRotation)} rotation · ${count(report.variablePosition)} position vary`]);
  rows.push(['Verified', `${report.verifiedDeg.toFixed(4)}° · ${report.verifiedPos.toExponential(1)} units`]);
  if (bytes !== undefined) rows.push(['File', formatBytes(bytes)]);
  if (elapsed !== undefined) rows.push(['Export', `${elapsed.toFixed(2)} s`]);
  return rows;
}

// The health list: { level: 'info' | 'warn' | 'error', text }, worst first.
// venus's own warnings (rest-filled bones, ignored models, a wrap that
// jumps, truncated names, unpaired bones off the mirror plane) come as
// `warnings`, its loop line among `lines`, and the take's suggested loop
// as `suggestion.line`; the figures below are what the report holds and
// venus does not word.
export function healthItems({ report, warnings = [], lines = [], suggestion = null }) {
  const items = [];
  const add = (level, text) => items.push({ level, text });
  for (const w of warnings) add('warn', w);
  const loop = lines.find(l => l.startsWith('Loop:'));
  if (loop) add('info', loop);
  if (suggestion && suggestion.line) add('info', suggestion.line);
  const constant = report.bones - report.variableRotation;
  if (constant > 0) add('info', `${count(constant)} of ${count(report.bones)} bones keep a constant rotation.`);
  if (report.rotationStep > 0) add('info', `Quantisation: ${report.rotationStep.toExponential(1)} per rotation lane, ${report.positionStep.toExponential(1)} units per position lane.`);
  if (!items.length) add('info', 'No problems found.');
  return items;
}

// "DONE IN 0.4 S · 61 FRAMES · 30 FPS · 3 BONES · 1.1 KB"
export function statusLine(report, elapsed) {
  return [`Done in ${elapsed.toFixed(1)} s`, `${count(report.keyframes)} frames`, `${report.fps} fps`, `${count(report.bones)} bones`, formatBytes(report.bytes)].join(' · ');
}
