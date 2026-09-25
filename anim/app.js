import { defaultParams, isMeshFile } from '../mesh/lib/mesh-job.js';
import { defaultAnimParams } from '../mesh/lib/anim-job.js';
import { PRESETS, parseAxes, formatAxes, presetFor, axesToWords } from '../mesh/lib/axes.js';
import { formatBytes } from '../mesh/lib/report.js';
import { isAnimFile, validateEvents, ROOT_LANES } from './lib/clips.js';
import { snapFrame, clampRange, wrapTime, formatTime } from './lib/timeline-model.js';
import { summaryRows, healthItems, statusLine, rateLine } from './lib/report.js';
import { rootMotionAt, applyRootMotion } from './lib/root-pose.js';
import { createTimeline } from './timeline.js';
import { createMeshPreview } from '../shared/mesh-preview.js';
import { downloadBlob, setupDrop, initRanges, syncRange } from '../shared/ui.js';

// ---------- state ----------
const $ = (id) => document.getElementById(id);
const radio = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
const THROTTLE_MS = 300;
const state = {
  worker: null, pending: new Map(), seq: 0, workerBytes: 0,
  rig: null,        // { kind: 'mesh' | 'source', file: File, name, params, bones, names, parents, counts }
  clips: new Map(), // id -> { id, kind: 'take' | 'file', file: File, fileName, stacks, params, export, view, stale, busy, broken (the file), error (the last export), token, timer, autoName (venus's default), suggestion, suggestionKey }
  selected: null,
  transport: { playing: false, time: 0, speed: 1, raf: 0, last: 0, inflight: false, again: false },
  nextId: 1, rigTimer: 0, rigToken: 0,
};
let preview = null;
try { preview = createMeshPreview($('previewCanvas')); } catch (e) { preview = null; console.error(e); }
const timeline = createTimeline($('timeline'), { onScrub, onRange, onEvent });

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('is-error', kind === 'error');
  s.classList.toggle('is-busy', kind === 'busy');
}
const count = (n) => Math.round(n).toLocaleString('en-US');
const selected = () => (state.selected === null ? null : state.clips.get(state.selected) || null);

// ---------- worker ----------
function ensureWorker() {
  if (state.worker) return state.worker;
  const w = new Worker(new URL('./anim-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (e) => {
    const msg = e.data, p = state.pending.get(msg.jobId);
    if (!p) return; // a stale or cancelled job
    state.pending.delete(msg.jobId);
    if (msg.type === 'error') p.reject(new Error(msg.message)); else p.resolve(msg);
  };
  w.onerror = (e) => {
    setStatus(`Worker error: ${e.message || 'could not start; a current browser is required'}`, 'error');
    for (const p of state.pending.values()) p.reject(new Error(e.message || 'worker error'));
    state.pending.clear();
  };
  return (state.worker = w);
}
function request(msg, transfers = []) {
  const worker = ensureWorker();
  const jobId = `${msg.type}-${++state.seq}`;
  return new Promise((resolve, reject) => {
    state.pending.set(jobId, { resolve, reject, clip: msg.id });
    worker.postMessage({ ...msg, jobId }, transfers);
  });
}
function cancelClip(id) {
  if (state.worker) state.worker.postMessage({ type: 'cancel', id });
  for (const [jobId, p] of state.pending) {
    if (jobId.startsWith('export-') && p.clip === id) { state.pending.delete(jobId); p.reject(new Error('cancelled')); }
  }
}
// wasm memory never shrinks: a much smaller file gets a fresh worker, refilled.
async function freshWorker() {
  if (state.worker) state.worker.terminate();
  state.worker = null;
  for (const p of state.pending.values()) p.reject(new Error('restarted'));
  state.pending.clear();
  state.workerBytes = 0;
}
async function refill() {
  // The clips first: the rig's arrival schedules the selected clip's export.
  for (const c of state.clips.values()) {
    const buf = await c.file.arrayBuffer();
    state.workerBytes = Math.max(state.workerBytes, buf.byteLength);
    if (c.kind === 'file') {
      const r = await request({ type: 'view-anim', id: c.id, name: c.fileName, bytes: buf }, [buf]);
      c.view = r;
    } else {
      await request({ type: 'clip', id: c.id, name: c.fileName, bytes: buf }, [buf]);
      c.export = null; c.stale = true;
    }
    renderRow(c);
  }
  if (state.rig) await sendRig(state.rig.file, state.rig.kind);
  else if (selected()) scheduleExport(state.selected, true);
}
async function sizeCheck(bytes) {
  if (state.worker && state.workerBytes >= 4 * bytes) { await freshWorker(); await refill(); }
  state.workerBytes = Math.max(state.workerBytes, bytes);
}

// ---------- the rig ----------
function readRigParams() {
  const p = defaultParams();
  const scale = parseFloat($('scale').value);
  if (!(Number.isFinite(scale) && scale > 0)) throw new Error(`scale must be positive and finite, got ${$('scale').value || 'nothing'}`);
  p.scale = scale;
  p.axes = formatAxes(parseAxes($('axes').value)); // throws the options.rs message
  p.flipWinding = $('flipWinding').checked;
  p.flipV = $('flipV').checked;
  p.generateNormals = $('generateNormals').checked;
  p.bakeTransform = $('bakeTransform').checked;
  return p;
}

async function loadRig(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  await sizeCheck(bytes.length);
  const kind = isMeshFile(file.name, bytes) ? 'mesh' : 'source';
  $('rigName').textContent = file.name;
  $('rigDrop').classList.add('has-file');
  $('rigDrop').classList.remove('is-error');
  await sendRig(file, kind, buf);
}

async function sendRig(file, kind, buf = null) {
  const token = ++state.rigToken;
  let params;
  try {
    params = readRigParams();
    $('axesField').classList.remove('is-error');
  } catch (e) {
    if (/^axes/.test(e.message)) $('axesField').classList.add('is-error');
    setStatus(e.message, 'error');
    return;
  }
  setStatus(`Reading ${file.name}…`, 'busy');
  $('progress').removeAttribute('value');
  try {
    if (!buf) buf = await file.arrayBuffer();
    const r = await request({ type: 'rig', kind, name: file.name, bytes: buf, params }, [buf]);
    if (token !== state.rigToken) return;
    state.rig = { kind, file, name: file.name, params, bones: r.bones, names: r.names, parents: r.parents, counts: r.counts };
    $('metaBones').textContent = count(r.bones);
    $('metaRigSource').textContent = kind === 'mesh' ? 'venus .mesh V2' : `${file.name.replace(/^.*\./, '').toUpperCase()} · exported`;
    $('metaRigVerts').textContent = count(r.counts.vertices);
    $('sourceOnly').disabled = kind === 'mesh';
    $('rigNote').textContent = r.bones ? `${count(r.bones)} bones: ${r.names.slice(0, 6).join(', ')}${r.names.length > 6 ? ', …' : ''}` : 'This rig has no bones; a clip needs a skeleton.';
    $('rigNote').classList.toggle('is-error', !r.bones);
    const sel = $('rootBone');
    sel.replaceChildren(new Option('first root', ''));
    for (const n of r.names) sel.append(new Option(n, n));
    if (preview && preview.available) {
      preview.setMesh(r.arrays, { zUp: $('upAxis').value === 'z', vDown: true });
      preview.setPose(null);
      applyView();
      $('previewStage').classList.add('is-ready');
    }
    document.querySelector('input[name="viewMode"][value="weights"]').disabled = !r.bones;
    $('progress').value = 0;
    setStatus(`${file.name}: ${count(r.bones)} bones${r.warnings.length ? ` · ${r.warnings.length} warning${r.warnings.length === 1 ? '' : 's'}` : ''}`);
    for (const c of state.clips.values()) { c.stale = true; c.export = null; c.suggestion = null; c.suggestionKey = null; renderRow(c); }
    const sel2 = selected();
    if (sel2) { syncClipControls(sel2); if (sel2.kind === 'take') scheduleExport(sel2.id, true); else showResult(sel2); }
  } catch (e) {
    if (e.message === 'restarted') return;
    $('rigDrop').classList.add('is-error');
    $('rigName').textContent = `${file.name} · ${e.message}`;
    $('progress').value = 0;
    setStatus(e.message, 'error');
  }
}
function scheduleRig() {
  if (!state.rig) return;
  clearTimeout(state.rigTimer);
  state.rigTimer = setTimeout(() => sendRig(state.rig.file, state.rig.kind), THROTTLE_MS);
}

// ---------- the clips ----------
async function loadClips(files) {
  let first = null;
  for (const file of files) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    await sizeCheck(bytes.length);
    const id = state.nextId++;
    const c = { id, kind: isAnimFile(file.name, bytes) ? 'file' : 'take', file, fileName: file.name, stacks: [], params: null, export: null, view: null, stale: true, busy: true, broken: null, error: null, token: 0, timer: 0, autoName: null, suggestion: null, suggestionKey: null };
    state.clips.set(id, c);
    addRow(c);
    try {
      if (c.kind === 'file') {
        c.view = await request({ type: 'view-anim', id, name: file.name, bytes: buf }, [buf]);
        c.busy = false; c.stale = false;
      } else {
        const r = await request({ type: 'clip', id, name: file.name, bytes: buf }, [buf]);
        c.stacks = r.stacks;
        c.busy = false;
        if (!r.stacks.length) c.broken = 'no animation takes in this file';
        const rp = state.rig ? state.rig.params : readRigParams();
        c.params = { ...defaultAnimParams(), stack: 0, axes: rp.axes, scale: rp.scale, events: [] };
      }
    } catch (e) {
      if (e.message === 'restarted') return;
      c.busy = false; c.broken = e.message;
    }
    renderRow(c);
    if (!first && !c.broken) first = c;
  }
  if (first && (state.selected === null || !state.clips.has(state.selected))) selectClip(first.id);
  else if (first && files.length === 1) selectClip(first.id);
}

function addRow(c) {
  const li = $('clipRow').content.cloneNode(true).querySelector('li');
  li.dataset.id = c.id;
  li.querySelector('input').value = c.id;
  li.querySelector('input').setAttribute('aria-label', c.fileName);
  $('clipList').append(li);
  renderRow(c);
}
function renderRow(c) {
  const li = $('clipList').querySelector(`li[data-id="${c.id}"]`);
  if (!li) return;
  const stack = c.stacks[c.params ? c.params.stack : 0];
  li.querySelector('strong').textContent = c.kind === 'file' ? (c.view && c.view.name ? c.view.name : c.fileName.replace(/\.[^.]+$/, '')) : (c.params && c.params.name) || c.autoName || c.fileName;
  const trouble = c.broken || c.error;
  const small = c.kind === 'file' ? (c.view ? `${c.fileName} · ${c.view.info.duration.toFixed(2)} s · viewer` : c.fileName)
    : trouble ? `${c.fileName} · ${trouble}` : stack ? `${c.fileName} · ${stack.name} · ${(stack.stop - stack.start).toFixed(2)} s` : c.fileName;
  li.querySelector('small').textContent = small;
  const dot = li.querySelector('.status-dot');
  dot.className = `status-dot ${trouble ? 'is-error' : c.busy ? 'is-busy' : c.stale ? 'is-stale' : 'is-ready'}`;
}
function removeClip(id) {
  const c = state.clips.get(id);
  if (!c) return;
  cancelClip(id);
  request({ type: 'remove', id }).catch(() => {});
  state.clips.delete(id);
  const li = $('clipList').querySelector(`li[data-id="${id}"]`);
  if (li) li.remove();
  if (state.selected === id) {
    const next = state.clips.keys().next();
    if (next.done) clearSelection(); else selectClip(next.value);
  }
}
function clearSelection() {
  state.selected = null;
  pause();
  $('clipControls').disabled = true;
  $('dlAnim').disabled = true;
  $('addEvent').disabled = true;
  for (const id of ['playPause', 'frameBack', 'frameForward']) $(id).disabled = true;
  $('timeReadout').value = '—';
  timeline.set({ duration: 0, range: null, events: [], time: 0, disabled: true });
  if (preview && preview.available) preview.setPose(null);
  $('previewStage').classList.remove('is-stale');
}

function selectClip(id) {
  const c = state.clips.get(id);
  if (!c) return;
  state.selected = id;
  const r = $('clipList').querySelector(`li[data-id="${id}"] input`);
  if (r) r.checked = true;
  pause();
  state.transport.time = c.params && c.params.range ? c.params.range[0] : 0;
  syncClipControls(c);
  if (c.kind === 'file') showResult(c);
  else if (c.export && !c.stale) showResult(c);
  else if (!c.broken) scheduleExport(id, true);
  else setStatus(c.broken, 'error');
}

// The controls from the clip's params (a viewer row disables them).
function syncClipControls(c) {
  const viewer = c.kind === 'file' || !!c.broken;
  $('clipControls').disabled = viewer || !state.rig;
  const p = c.params || defaultAnimParams();
  const stack = c.stacks[p.stack];
  // Empty is venus's default (the file's stem, and the take's name when there
  // are several): shown greyed once an export has named it.
  $('clipName').value = p.name || '';
  $('clipName').placeholder = c.autoName || "the file's stem";
  const sel = $('stack');
  sel.replaceChildren();
  for (const s of c.stacks) sel.append(new Option(`${s.name} · ${(s.stop - s.start).toFixed(2)} s`, s.name));
  sel.selectedIndex = Math.min(p.stack, Math.max(0, c.stacks.length - 1));
  sel.disabled = c.stacks.length < 2;
  const mode = p.fps === 'file' ? 'file' : 'custom';
  document.querySelector(`input[name="fpsMode"][value="${mode}"]`).checked = true;
  if (mode === 'custom') $('fps').value = p.fps;
  $('rateNote').textContent = c.export ? rateLine(c.export.rate) : "The rate written, and what the engine's lerp misses between its frames.";
  $('loop').checked = p.loop;
  $('loopFrame').value = p.loopFrame;
  const len = stack ? stack.stop - stack.start : 0;
  $('rangeStart').value = p.range ? fix(p.range[0]) : '';
  $('rangeStop').value = p.range ? fix(p.range[1]) : '';
  $('rangeNote').textContent = stack ? `${p.range ? 'Trimmed from' : 'The whole take:'} ${stack.name}, ${len.toFixed(3)} s${stack.start ? ` (starting at ${stack.start.toFixed(3)} s of the file)` : ''} · drag the handles on the timeline to trim.` : 'No take.';
  $('loopBlend').value = p.loopBlend;
  syncRange($('loopBlend'));
  $('mirror').checked = p.mirror;
  document.querySelector(`input[name="additive"][value="${p.additive}"]`).checked = true;
  for (const box of document.querySelectorAll('input[name="rootMotion"]')) box.checked = !!(p.rootMotion && p.rootMotion[box.value]);
  $('rootBone').value = p.rootBone || '';
  if ($('rootBone').value !== (p.rootBone || '')) $('rootBone').value = '';
  syncSuggestion(c);
}
const fix = (v) => String(+v.toFixed(3));

// The params from the controls; throws venus's own messages.
function readClipParams(c) {
  const p = { ...c.params };
  p.stack = Math.max(0, $('stack').selectedIndex);
  const mode = radio('fpsMode');
  if (mode === 'custom') {
    const n = Number($('fps').value);
    if (!(Number.isInteger(n) && n > 0)) throw new Error(`fps must be a whole number of frames per second, got ${$('fps').value || 'nothing'}`);
    p.fps = n;
  } else p.fps = 'file';
  p.loop = $('loop').checked;
  p.loopFrame = $('loopFrame').value;
  const a = $('rangeStart').value.trim(), b = $('rangeStop').value.trim();
  const stack = c.stacks[p.stack];
  const len = stack ? stack.stop - stack.start : 0;
  if (a === '' && b === '') p.range = null;
  else {
    const start = a === '' ? 0 : Number(a), stop = b === '' ? len : Number(b);
    if (!Number.isFinite(start) || !Number.isFinite(stop)) throw new Error('range wants seconds');
    if (!(stop > start) || start < 0) throw new Error(`range: the end must come after the start, got ${start}:${stop}`);
    p.range = [Math.min(start, len), Math.min(stop, len)];
    if (p.range[0] === 0 && p.range[1] >= len) p.range = null;
  }
  p.loopBlend = Number($('loopBlend').value);
  p.mirror = $('mirror').checked;
  p.additive = radio('additive');
  const rm = {};
  for (const box of document.querySelectorAll('input[name="rootMotion"]')) rm[box.value] = box.checked;
  p.rootMotion = ROOT_LANES.some(k => rm[k]) ? rm : null;
  p.rootBone = $('rootBone').value || null;
  // The typed name, else venus's default: the file's name, its def entry and
  // its download come back from the export, one spelling.
  p.name = $('clipName').value.trim() || null;
  const rp = state.rig ? state.rig.params : readRigParams();
  p.axes = rp.axes;
  p.scale = rp.scale;
  return p;
}

// The take's time base: the page works in seconds from the take's start;
// venus wants the file's seconds.
const takeStart = (c) => { const s = c.stacks[c.params ? c.params.stack : 0]; return s ? s.start : 0; };
const takeLength = (c) => { const s = c.stacks[c.params ? c.params.stack : 0]; return s ? s.stop - s.start : 0; };
const clipStart = (c) => (c.params && c.params.range ? c.params.range[0] : 0);
const clipLength = (c) => (c.params && c.params.range ? c.params.range[1] - c.params.range[0] : takeLength(c));
function driverParams(c) {
  const p = { ...c.params };
  if (p.range) p.range = [p.range[0] + takeStart(c), p.range[1] + takeStart(c)];
  return p;
}

// ---------- export ----------
function invalidate(c) {
  c.stale = true;
  renderRow(c);
  if (state.selected === c.id) {
    $('dlAnim').disabled = true;
    if (c.export) $('previewStage').classList.add('is-stale');
    setStatus('Changed: exporting…', 'busy');
  }
}
// Every control bumps the clip's token at once and runs one export per THROTTLE_MS.
function scheduleExport(id, now = false) {
  const c = state.clips.get(id);
  if (!c || c.kind !== 'take' || c.broken || !state.rig) return;
  c.token++;
  invalidate(c);
  clearTimeout(c.timer);
  c.timer = setTimeout(() => exportNow(id), now ? 0 : THROTTLE_MS);
}
async function exportNow(id) {
  const c = state.clips.get(id);
  if (!c || !state.rig) return;
  if (state.selected === id) {
    try { c.params = readClipParams(c); } catch (e) { setStatus(e.message, 'error'); return; }
    renderRow(c);
  }
  const token = ++c.token;
  cancelClip(id);
  c.busy = true; c.error = null;
  renderRow(c);
  if (state.selected === id) $('progress').removeAttribute('value');
  try {
    const r = await request({ type: 'export', id, params: driverParams(c) });
    if (token !== c.token) return;
    c.export = r;
    c.busy = false; c.stale = false; c.error = null;
    if (!c.params.name) c.autoName = r.name;
    renderRow(c);
    if (state.selected === id) { $('clipName').placeholder = c.autoName || "the file's stem"; showResult(c); }
    suggest(c);
  } catch (e) {
    if (token !== c.token || e.message === 'cancelled' || e.message === 'restarted') return;
    c.busy = false; c.error = e.message;
    renderRow(c);
    if (state.selected === id) { $('progress').value = 0; setStatus(e.message, 'error'); }
  }
}

// ---------- the report and the transport ----------
function showResult(c) {
  const r = c.export;
  const v = c.view;
  $('progress').value = 100;
  setTimeout(() => { if (!c.busy) $('progress').value = 0; }, 500);
  const dl = $('summary');
  dl.replaceChildren();
  const rows = r ? summaryRows({ report: r.report, rate: r.rate, params: c.params, name: r.name, stack: c.stacks[c.params.stack], fileName: c.fileName, bytes: r.bytes.length, elapsed: r.elapsed })
    : v ? [['Clip', v.name || '—'], ['Source', c.fileName], ['Frames', `${count(v.info.keyframes)} · ${v.info.fps} fps · ${v.info.duration.toFixed(3)} s`], ['Bones', `${count(v.info.bones)}${v.boneNames.length ? ` · named` : ''}`], ['Loop', v.info.loop ? 'a cycle' : 'off'], ['Additive', v.info.additive ? 'yes' : 'no'], ['Root motion', v.info.rootMotion ? 'carried' : 'none'], ['Events', v.info.events ? count(v.info.events) : 'none'], ['File', formatBytes(c.file.size)]] : [];
  for (const [label, value] of rows) {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label; dd.textContent = value;
    dl.append(dt, dd);
  }
  $('clipsYaml').textContent = r ? r.def : v ? v.def : '';
  if (r) $('rateNote').textContent = rateLine(r.rate);
  $('fileInfo').textContent = r ? formatBytes(r.bytes.length) : v ? formatBytes(c.file.size) : '—';
  renderEvents(c);
  renderHealth(c);
  $('headerText').textContent = r ? r.header : v ? v.header || 'A V1 clip: no YAML header.' : '';
  $('dlAnim').disabled = !r;
  $('addEvent').disabled = !r;
  $('applyRoot').disabled = !((r && r.rootMotion) || (v && v.rootMotion));
  const canPose = (r || (v && state.rig && v.info.bones === state.rig.bones)) && preview && preview.available;
  for (const id of ['playPause', 'frameBack', 'frameForward']) $(id).disabled = !canPose;
  $('previewStage').classList.remove('is-stale');
  syncTimeline(c);
  if (r) setStatus(statusLine(r.report, r.elapsed), r.warnings.length ? '' : '');
  else if (v) setStatus(`${c.fileName}: ${count(v.info.bones)} bones, ${count(v.info.keyframes)} frames` + (state.rig && v.info.bones !== state.rig.bones ? ` · written for ${v.info.bones} bones, the rig has ${state.rig.bones}` : ''), state.rig && v.info.bones !== state.rig.bones ? 'error' : '');
  postPose();
}

function renderHealth(c) {
  const r = c.export;
  const ul = $('healthList');
  ul.replaceChildren();
  const items = r ? healthItems({ report: r.report, warnings: r.warnings, lines: r.lines, suggestion: c.suggestion }) : [{ level: 'info', text: 'A venus .anim as the engine loads it. Health is reported for a fresh export: drop the FBX it came from.' }];
  for (const item of items) {
    const li = $('healthItem').content.cloneNode(true);
    li.querySelector('li').classList.add(`is-${item.level}`);
    li.querySelector('.health-text').textContent = item.text;
    ul.append(li);
  }
}

function fpsOf(c) { return c.export ? c.export.report.fps : c.view ? c.view.info.fps : 30; }
function syncTimeline(c) {
  const events = c.kind === 'file' ? (c.view ? c.view.events.map(e => ({ time: e.time })) : []) : c.params.events.map(e => ({ time: clipStart(c) + e.time }));
  const s = c.kind === 'take' ? c.suggestion : null;
  const ghost = s && s.in !== null ? [s.in - takeStart(c), s.out - takeStart(c)] : null;
  timeline.set({ duration: c.kind === 'file' ? (c.view ? c.view.info.duration : 0) : takeLength(c), fps: fpsOf(c), range: c.kind === 'file' ? null : c.params.range, loop: c.kind === 'file' ? !!(c.view && c.view.info.loop) : c.params.loop, ghost, events, time: state.transport.time, disabled: c.kind === 'file' });
  $('timeReadout').value = formatTime(state.transport.time, fpsOf(c));
}
function onScrub(t) { pause(); state.transport.time = t; const c = selected(); if (c) { $('timeReadout').value = formatTime(t, fpsOf(c)); postPose(); } }
function onRange(range, phase) {
  const c = selected();
  if (!c || c.kind !== 'take') return;
  c.params.range = range;
  $('rangeStart').value = range ? fix(range[0]) : '';
  $('rangeStop').value = range ? fix(range[1]) : '';
  if (phase === 'end') scheduleExport(c.id, true);
}
function onEvent(i, t, phase) {
  const c = selected();
  if (!c || c.kind !== 'take' || !c.params.events[i]) return;
  c.params.events[i].time = Math.max(0, Math.min(clipLength(c), t - clipStart(c)));
  if (phase === 'end') { c.params.events = validateEvents(c.params.events, clipLength(c)); renderEvents(c); scheduleExport(c.id, true); }
}

// The playback loop: the take's seconds, wrapped over the range when the clip loops.
function tick(now) {
  const t = state.transport, c = selected();
  if (!t.playing || !c) return;
  const dt = Math.min(0.1, (now - t.last) / 1000 || 0);
  t.last = now;
  const range = c.kind === 'file' ? [0, c.view ? c.view.info.duration : 0] : (c.params.range || [0, takeLength(c)]);
  const loop = c.kind === 'file' ? !!(c.view && c.view.info.loop) : c.params.loop;
  let time = t.time + dt * t.speed;
  if (!loop && time >= range[1]) { time = range[1]; pause(); }
  t.time = wrapTime(time, range, loop);
  timeline.set({ time: t.time });
  $('timeReadout').value = formatTime(t.time, fpsOf(c));
  postPose();
  if (t.playing) t.raf = requestAnimationFrame(tick);
}
function play() {
  const c = selected();
  if (!c || $('playPause').disabled) return;
  const t = state.transport;
  const range = c.kind === 'file' ? [0, c.view.info.duration] : (c.params.range || [0, takeLength(c)]);
  if (t.time >= range[1] - 1e-9) t.time = range[0];
  t.playing = true; t.last = performance.now();
  $('playPause').textContent = 'Pause'; $('playPause').setAttribute('aria-pressed', 'true');
  t.raf = requestAnimationFrame(tick);
}
function pause() {
  const t = state.transport;
  t.playing = false;
  cancelAnimationFrame(t.raf);
  $('playPause').textContent = 'Play'; $('playPause').setAttribute('aria-pressed', 'false');
}
function stepFrame(n) {
  const c = selected();
  if (!c) return;
  pause();
  const fps = fpsOf(c);
  const range = c.kind === 'file' ? [0, c.view ? c.view.info.duration : 0] : (c.params.range || [0, takeLength(c)]);
  state.transport.time = Math.max(range[0], Math.min(range[1], snapFrame(state.transport.time + n / fps, fps)));
  timeline.set({ time: state.transport.time });
  $('timeReadout').value = formatTime(state.transport.time, fps);
  postPose();
}
// One pose in flight; the latest time wins.
async function postPose() {
  const c = selected(), t = state.transport;
  if (!c || !preview || !preview.available || (!c.export && !(c.view && state.rig))) return;
  if (t.inflight) { t.again = true; return; }
  t.inflight = true;
  const time = c.kind === 'file' ? t.time : Math.max(0, Math.min(clipLength(c), t.time - clipStart(c)));
  try {
    const r = await request({ type: 'pose', id: c.id, time });
    if (!r.skipped && selected() === c) {
      let dq = r.bones ? r.dq : null;
      // The extracted root motion put back: the rig walks off as a character would.
      const rm = c.export ? c.export.rootMotion : c.view ? c.view.rootMotion : null;
      if (dq && rm && $('applyRoot').checked) dq = applyRootMotion(dq, rootMotionAt(rm, fpsOf(c), time));
      preview.setPose(dq);
    }
  } catch (e) { /* a removed clip, or a restart */ }
  t.inflight = false;
  if (t.again) { t.again = false; postPose(); }
}

// ---------- events ----------
function renderEvents(c) {
  const tbody = $('eventTable').querySelector('tbody');
  tbody.replaceChildren();
  const list = c.kind === 'file' ? (c.view ? c.view.events : []) : c.params.events;
  const readback = c.export ? c.export.events : [];
  list.forEach((e, i) => {
    const row = $('eventRow').content.cloneNode(true);
    const tr = row.querySelector('tr');
    tr.dataset.index = i;
    tr.querySelector('[data-field="time"]').value = fix(e.time);
    tr.querySelector('[data-field="name"]').value = e.name;
    // A typed id is the value; the one venus derived from the name is the placeholder.
    const idField = tr.querySelector('[data-field="id"]');
    idField.value = e.id !== undefined ? e.id : '';
    idField.placeholder = readback[i] && readback[i].name === e.name ? String(readback[i].id) : 'auto';
    if (c.kind === 'file') for (const input of tr.querySelectorAll('input, button')) input.disabled = true;
    tbody.append(row);
  });
  $('eventsNote').hidden = list.length > 0;
}
function addEvent() {
  const c = selected();
  if (!c || c.kind !== 'take' || !c.export) return;
  const time = snapFrame(Math.max(0, Math.min(clipLength(c), state.transport.time - clipStart(c))), fpsOf(c));
  c.params.events.push({ time, name: 'event' });
  try { c.params.events = validateEvents(c.params.events, clipLength(c)); } catch (e) { setStatus(e.message, 'error'); c.params.events.pop(); return; }
  renderEvents(c);
  document.querySelector('input[name="report"][value="events"]').checked = true;
  const rows = $('eventTable').querySelectorAll('tbody tr');
  const mine = [...rows].find(tr => Number(tr.querySelector('[data-field="time"]').value) === time && tr.querySelector('[data-field="name"]').value === 'event');
  if (mine) mine.querySelector('[data-field="name"]').focus();
  syncTimeline(c);
  scheduleExport(c.id, true);
}
function eventEdited(tr, commit) {
  const c = selected();
  if (!c || c.kind !== 'take') return;
  const i = Number(tr.dataset.index);
  const e = c.params.events[i];
  if (!e) return;
  e.time = Number(tr.querySelector('[data-field="time"]').value);
  e.name = tr.querySelector('[data-field="name"]').value;
  const id = tr.querySelector('[data-field="id"]').value.trim();
  if (id === '') delete e.id; else e.id = Number(id);
  try {
    validateEvents(c.params.events, clipLength(c));
    tr.classList.remove('is-error');
  } catch (err) {
    tr.classList.add('is-error');
    setStatus(err.message, 'error');
    return;
  }
  if (commit) { c.params.events = validateEvents(c.params.events, clipLength(c)); renderEvents(c); }
  syncTimeline(c);
  scheduleExport(c.id, commit);
}

// ---------- downloads, views, axes ----------
function download() {
  const c = selected();
  if (!c || !c.export) return;
  const name = c.export.fileName;
  downloadBlob(new Blob([c.export.bytes], { type: 'application/octet-stream' }), name);
  setStatus(`${name} saved · ${formatBytes(c.export.bytes.length)}`);
}
function applyView() {
  if (preview && preview.available) preview.setView({ mode: radio('viewMode'), wireframe: $('wireframe').checked, cull: $('cull').checked });
}
function syncAxesField() {
  const preset = $('axesPreset').value;
  const p = PRESETS.find(p => p.id === preset);
  const input = $('axes');
  input.readOnly = !!p;
  if (p) input.value = p.axes;
  try {
    $('axesNote').textContent = axesToWords(parseAxes(input.value));
    $('axesField').classList.remove('is-error');
  } catch (e) {
    $('axesNote').textContent = e.message;
    $('axesField').classList.add('is-error');
  }
}
// ---------- the suggested loop ----------
// Where the whole take cycles, asked once per take and rig: venus's line
// under the loop controls, a dashed bracket on the timeline, and the
// button that takes it as the range with loop on (the loop frame read off
// the ends, as the suggestion judged them).
const suggestionKey = (c) => `${c.params.stack}|${state.rigToken}|${c.params.axes}|${c.params.scale}`;
async function suggest(c) {
  if (!c || c.kind !== 'take' || c.broken || !state.rig || !c.params) return;
  const key = suggestionKey(c);
  if (c.suggestionKey === key) return;
  c.suggestionKey = key;
  c.suggestion = null;
  if (selected() === c) syncSuggestion(c);
  try {
    const r = await request({ type: 'suggestLoop', id: c.id, params: driverParams(c), minLoop: 0.5 });
    if (c.suggestionKey !== key) return;
    c.suggestion = r;
  } catch (e) {
    if (e.message === 'restarted') { if (c.suggestionKey === key) c.suggestionKey = null; return; }
    if (c.suggestionKey !== key) return;
    c.suggestion = { verdict: 'none', in: null, out: null, line: e.message };
  }
  if (selected() === c) { syncSuggestion(c); syncTimeline(c); if (c.export) renderHealth(c); }
}
function syncSuggestion(c) {
  const s = c && c.kind === 'take' ? c.suggestion : null;
  $('loopNote').textContent = s ? s.line : c && c.kind === 'take' && state.rig ? 'Looking for where the take cycles…' : 'Where the take cycles appears here, dashed on the timeline.';
  $('applySuggestion').disabled = !(s && s.in !== null && s.out !== null);
}
function applySuggestion() {
  const c = selected();
  const s = c && c.kind === 'take' ? c.suggestion : null;
  if (!s || s.in === null) return;
  const range = clampRange([s.in - takeStart(c), s.out - takeStart(c)], takeLength(c), fpsOf(c));
  c.params.range = range;
  c.params.loop = true;
  c.params.loopFrame = 'auto';
  $('rangeStart').value = fix(range[0]); $('rangeStop').value = fix(range[1]);
  $('loop').checked = true;
  $('loopFrame').value = 'auto';
  state.transport.time = range[0];
  scheduleExport(c.id, true);
}

// ---------- wiring ----------
ensureWorker(); // mesh.wasm starts downloading now
initRanges(document);
$('rigFile').addEventListener('change', (e) => { loadRig(e.target.files[0]); e.target.value = ''; });
setupDrop($('rigDrop'), loadRig);
$('clipFile').addEventListener('change', (e) => { loadClips(Array.from(e.target.files)); e.target.value = ''; });
setupDrop($('clipDrop'), loadClips, 'is-drag', { multiple: true });
for (const id of ['scale', 'axes']) $(id).addEventListener('input', () => { if (id === 'axes') { $('axesPreset').value = presetFor($('axes').value); syncAxesField(); } scheduleRig(); });
$('axesPreset').addEventListener('change', () => { syncAxesField(); scheduleRig(); });
for (const id of ['flipWinding', 'flipV', 'generateNormals', 'bakeTransform']) $(id).addEventListener('change', scheduleRig);
$('clipList').addEventListener('change', (e) => { if (e.target.name === 'clip') selectClip(Number(e.target.value)); });
$('clipList').addEventListener('click', (e) => { const b = e.target.closest('[data-action="remove"]'); if (b) removeClip(Number(b.closest('li').dataset.id)); });
for (const id of ['clipName', 'fps', 'rangeStart', 'rangeStop', 'loopBlend']) $(id).addEventListener('input', () => { if (state.selected !== null) scheduleExport(state.selected); });
for (const id of ['stack', 'loop', 'loopFrame', 'mirror', 'rootBone']) $(id).addEventListener('change', () => { if (state.selected !== null) scheduleExport(state.selected); });
for (const r of document.querySelectorAll('input[name="fpsMode"], input[name="additive"], input[name="rootMotion"]')) r.addEventListener('change', () => { if (state.selected !== null) scheduleExport(state.selected); });
$('stack').addEventListener('change', () => { const c = selected(); if (c) { c.params.stack = $('stack').selectedIndex; c.suggestion = null; c.suggestionKey = null; syncSuggestion(c); state.transport.time = 0; renderRow(c); } });
$('applySuggestion').addEventListener('click', applySuggestion);
$('dlAnim').addEventListener('click', download);
$('addEvent').addEventListener('click', addEvent);
$('eventTable').addEventListener('input', (e) => { const tr = e.target.closest('tr'); if (tr) eventEdited(tr, false); });
$('eventTable').addEventListener('change', (e) => { const tr = e.target.closest('tr'); if (tr) eventEdited(tr, true); });
$('eventTable').addEventListener('click', (e) => {
  const b = e.target.closest('[data-action="remove"]');
  const c = selected();
  if (!b || !c || c.kind !== 'take') return;
  c.params.events.splice(Number(b.closest('tr').dataset.index), 1);
  renderEvents(c); syncTimeline(c); scheduleExport(c.id, true);
});
$('playPause').addEventListener('click', () => (state.transport.playing ? pause() : play()));
$('frameBack').addEventListener('click', () => stepFrame(-1));
$('frameForward').addEventListener('click', () => stepFrame(1));
for (const r of document.querySelectorAll('input[name="speed"]')) r.addEventListener('change', () => { state.transport.speed = Number(radio('speed')); });
for (const r of document.querySelectorAll('input[name="viewMode"]')) r.addEventListener('change', applyView);
$('wireframe').addEventListener('change', applyView);
$('applyRoot').addEventListener('change', () => postPose());
$('cull').addEventListener('change', applyView);
$('upAxis').addEventListener('change', () => { if (preview && preview.available) preview.setZUp($('upAxis').value === 'z'); });
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea, button')) return;
  const c = selected();
  if (!c) return;
  if (e.code === 'Space') { state.transport.playing ? pause() : play(); }
  else if (e.key === 'ArrowLeft') stepFrame(e.shiftKey ? -10 : -1);
  else if (e.key === 'ArrowRight') stepFrame(e.shiftKey ? 10 : 1);
  else if (e.key === 'Home' || e.key === 'End') { pause(); const range = c.params && c.params.range ? c.params.range : [0, c.kind === 'file' ? (c.view ? c.view.info.duration : 0) : takeLength(c)]; state.transport.time = e.key === 'Home' ? range[0] : range[1]; timeline.set({ time: state.transport.time }); $('timeReadout').value = formatTime(state.transport.time, fpsOf(c)); postPose(); }
  else if (e.key === 'm' || e.key === 'M') addEvent();
  else return;
  e.preventDefault();
});
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
if (preview && preview.available) {
  new ResizeObserver(() => preview.render()).observe($('previewStage'));
} else {
  $('previewStage').classList.add('is-unsupported');
  $('previewTitle').textContent = 'No WebGL2';
  $('previewNote').textContent = 'This browser cannot draw the preview; exporting, the report and the download still work.';
}
syncAxesField();
