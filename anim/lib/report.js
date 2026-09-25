// What the Animation Importer's report pane and status line say, as
// functions of the worker's plain data (the export's report, rate and
// warnings, the clip's params): DOM-free so `nyx anim`'s summary and the
// goldens share them.
export { formatBytes } from '../../mesh/lib/report.js';
import { formatBytes } from '../../mesh/lib/report.js';
import { ROOT_LANES } from './clips.js';

const count = (n) => Math.round(n).toLocaleString('en-US');
const secs = (t) => `${Number(t).toFixed(3)} s`;

// "auto → 30 fps (1× the file's 30) · gap 0.12°", "file → 24 fps", "60 fps".
export function rateLine(rate, mode = 'auto') {
  if (!rate) return '—';
  const chosen = `${rate.fps} fps`;
  if (mode === 'file') return `file → ${chosen}`;
  if (mode !== 'auto') return `${chosen} (set)`;
  const parts = [`auto → ${chosen} (${rate.multiple}× the file's ${rate.baseFps})`];
  if (rate.gapDeg != null) parts.push(`gap ${rate.gapDeg.toFixed(2)}°`);
  if (rate.capped) parts.push('capped');
  return parts.join(' · ');
}

// The summary grid: [label, value] pairs.
export function summaryRows({ report, rate, params = {}, stack, fileName, bytes, elapsed }) {
  const rows = [];
  rows.push(['Clip', params.name || (stack && stack.name) || '—']);
  if (fileName || stack) rows.push(['Source', [fileName, stack && stack.name].filter(Boolean).join(' · ')]);
  rows.push(['Frames', `${count(report.keyframes)} · ${report.fps} fps · ${secs(report.duration)}`]);
  rows.push(['Rate', rateLine(rate, params.fps)]);
  const bones = [`${count(report.bones)}`];
  if (report.restFilled) bones.push(`${count(report.restFilled)} rest-filled`);
  if (report.unmatchedModels) bones.push(`${count(report.unmatchedModels)} models ignored`);
  rows.push(['Bones', bones.join(' · ')]);
  rows.push(['Range', params.range ? `${secs(params.range[0])} – ${secs(params.range[1])}` : 'the whole take']);
  const loop = [];
  if (params.loop) {
    loop.push('on');
    loop.push(report.hasLoopFrame ? (report.loopFrameAppended ? 'frame appended' : 'the last frame repeats the first') : 'no loop frame');
  } else loop.push('off');
  if (params.loopBlend) loop.push(`blend ${secs(params.loopBlend)}`);
  rows.push(['Loop', loop.join(' · ')]);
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
// venus's own warnings (rest-filled bones, ignored models, an open loop,
// truncated names, mirror pairs that are not mirror images) come as
// `warnings`; the figures below are what the report holds and venus does
// not word.
export function healthItems(report, warnings = [], params = {}) {
  const items = [];
  const add = (level, text) => items.push({ level, text });
  for (const w of warnings) add('warn', w);
  if (!params.loop && report.loopDeltaDeg !== undefined) {
    const closed = report.loopDeltaDeg <= 0.01 && report.loopDeltaPos <= 1e-4;
    add('info', closed ? 'The last frame repeats the first: the take cycles.' : `The last frame is ${report.loopDeltaDeg.toFixed(2)}° / ${report.loopDeltaPos.toExponential(1)} units from the first (loop off).`);
  }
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
