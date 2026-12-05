// Rig Animator: pose and key a character on the control rig, then bake the
// clip to a venus .anim. The page edits the same ico-clip document `ico rig`
// and ico.rig() read and write, and every edit is one of their verbs
// (rig/lib/verbs.js), so an edit here, an agent's op list and a hand-written
// key are the same thing. The solve runs here, on the main thread, per frame
// (rig/lib/rig-job.js createPoser); the character's conversion and the bake
// run in rig-worker.js through mesh.wasm, so the .anim is ico rig's.
import { createPoser } from './lib/rig-job.js';
import { emptyClip, readClip, writeClip, evaluator, keysOf } from './lib/clip.js';
import { applyOps } from './lib/verbs.js';
import { CONTROLS, LIMBS, channelOf } from './lib/controls.js';
import { skinPose, poleAt } from './lib/handles.js';
import { qconj, qrot, sub } from './lib/math.js';
import { createViewport } from './viewport.js';
import { createTimeline } from './timeline.js';
import { createMeshPreview } from '../shared/mesh-preview.js';
import { downloadBlob, setupDrop, initRanges, syncRange } from '../shared/ui.js';

const $ = (id) => document.getElementById(id);
const radio = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
const MESH_NAME = /\.mesh$/i;

const state = {
  worker: null, pending: new Map(), seq: 0,
  poser: null, charName: null, parents: [], loading: false,
  clip: emptyClip({ name: 'clip', fps: 30, frames: 30 }),
  dragClip: null,           // the clip a drag in progress shows
  undo: [], redo: [],
  frame: 0, playing: false, speed: 1, last: 0,
  control: null, handle: null,
  session: null,            // { clip, s } for the clip on show
  baked: null, bakedFor: null, bakedDq: null, bakedBusy: false, bakedAgain: false,
  diagnostics: [], checkTimer: 0,
  selectedKeys: [],
};

let preview = null;
try { preview = createMeshPreview($('previewCanvas')); } catch (e) { console.error(e); }
const hasGL = !!(preview && preview.available);
if (!hasGL) $('stage').classList.add('is-unsupported');

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('is-error', kind === 'error');
  s.classList.toggle('is-busy', kind === 'busy');
}
const count = (n) => Math.round(n).toLocaleString('en-US');
const shown = () => state.dragClip || state.clip;
const whole = (f) => Math.round(f);

// ---------- worker ----------
function ensureWorker() {
  if (state.worker) return state.worker;
  const w = new Worker(new URL('./rig-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (e) => {
    const msg = e.data, p = state.pending.get(msg.jobId);
    if (!p) return;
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
    state.pending.set(jobId, { resolve, reject });
    worker.postMessage({ ...msg, jobId }, transfers);
  });
}

// ---------- the character ----------
async function loadCharacter(kind, file = null) {
  if (state.loading) return;
  state.loading = true;
  const label = file ? file.name : 'the sample mannequin';
  setStatus(`Reading ${label}…`, 'busy');
  if (hasGL) $('stageTitle').textContent = `Loading ${file ? file.name : 'the mannequin'}`;
  try {
    const scale = $('charScale').value;
    let msg = { type: 'character', kind, scale }, transfers = [];
    if (file) {
      const buf = await file.arrayBuffer();
      const isMesh = MESH_NAME.test(file.name);
      msg = { type: 'character', kind: isMesh ? 'mesh' : 'source', name: file.name, bytes: buf, scale };
      transfers = [buf];
    }
    const r = await request(msg, transfers);
    const poser = createPoser(r.meshBytes, { name: r.name, arrays: r.arrays });
    state.poser = poser;
    state.charName = r.name;
    state.charSource = { kind, file };
    state.parents = poser.skeleton.parents;
    state.baked = null; state.bakedFor = null;
    $('charName').textContent = file ? file.name : 'The sample mannequin (44 bones)';
    $('charDrop').classList.add('has-file');
    $('charDrop').classList.remove('is-error');
    $('metaBones').textContent = count(poser.skeleton.names.length);
    $('metaRoles').textContent = count(Object.keys(poser.roles).length);
    $('metaVerts').textContent = r.counts ? `${count(r.counts.vertices)} · ${count(r.counts.triangles)} tris` : '—';
    const sized = `${r.size < 10 ? r.size.toFixed(2) : count(r.size)} units across`;
    $('metaScale').textContent = r.scale === null ? `as stored · ${sized}` : `×${r.scale}${scale === 'auto' ? ' (auto)' : ''} · ${sized} before`;
    // A .mesh is already in the engine's units: rescaling it would make a skeleton the .anim no longer fits.
    $('charScale').disabled = r.scale === null;
    renderCharHealth(poser, r.scale === null && r.size > 20
      ? `This .mesh is ${count(r.size)} units across and the rig works in metres. Drop its FBX or glTF with Scale set to ×0.01 (or re-import it with ico mesh --scale 0.01).`
      : null);
    if (hasGL) {
      preview.setMesh(r.arrays, { vDown: true });
      preview.setView({ mode: 'lit', wireframe: $('wireframe').checked, cull: false });
    }
    if (!state.clip.skeleton || state.clip.skeleton !== r.name) state.clip = { ...state.clip, skeleton: r.name };
    if (!poser.solver) {
      setStatus(`${r.name}: the skeleton cannot be rigged; see the notes under the drop`, 'error');
      $('stage').classList.remove('is-ready');
      if (hasGL) $('stageTitle').textContent = 'This skeleton cannot be rigged';
      return;
    }
    $('stage').classList.add('is-ready');
    $('bake').disabled = false;
    if (!state.control) selectControl('armL');
    clipChanged({ keepBake: false });
    setStatus(`${r.name}: ${count(poser.skeleton.names.length)} bones, ${count(Object.keys(poser.roles).length)} roles${r.elapsed ? ` · ${r.elapsed.toFixed(2)} s` : ''}`);
  } catch (e) {
    setStatus(e.message, 'error');
    $('charDrop').classList.add('is-error');
    if (file) $('charName').textContent = `${file.name}: ${e.message}`;
  } finally { state.loading = false; }
}
function renderCharHealth(poser, unitWarning = null) {
  const list = $('charHealth');
  list.replaceChildren();
  const extra = unitWarning ? [{ severity: 'warning', message: unitWarning }] : [];
  for (const d of [...extra, ...poser.diagnostics, ...poser.notes.map(n => ({ severity: 'info', message: typeof n === 'string' ? n : n.message || JSON.stringify(n) }))]) {
    const li = $('healthItem').content.firstElementChild.cloneNode(true);
    li.classList.add(d.severity === 'error' ? 'is-error' : d.severity === 'warning' ? 'is-warn' : 'is-info');
    li.querySelector('.health-text').textContent = d.message;
    list.append(li);
  }
}

// ---------- the clip ----------
function sessionFor(clip) {
  if (!state.poser || !state.poser.solver) return null;
  if (!state.session || state.session.clip !== clip) state.session = { clip, s: state.poser.session(clip) };
  return state.session.s;
}
function poseAt(frame, clip = shown()) {
  const s = sessionFor(clip);
  return s ? { pose: s.pose(frame), ev: s.ev } : null;
}

// Every edit: a list of verbs on the committed clip. Undo keeps the clip before.
function commit(ops, { quiet = false } = {}) {
  if (!ops || !ops.length) return false;
  const r = applyOps(state.clip, ops, state.poser);
  const err = r.diagnostics.find(d => d.severity === 'error');
  state.dragClip = null;
  if (err) { setStatus(err.message, 'error'); render(); return false; }
  state.undo.push(state.clip);
  if (state.undo.length > 200) state.undo.shift();
  state.redo = [];
  state.clip = r.clip;
  clipChanged();
  const info = r.diagnostics.find(d => d.severity !== 'error');
  if (info) setStatus(info.message);
  else if (!quiet) setStatus(describe(ops));
  return r;
}
const POSE_NAMES = { tpose: 'the T-pose', apose: 'the A-pose', idle: 'the idle pose', crouch: 'the crouch', sit: 'the sitting pose' };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const handName = h => (h === 'handL' ? 'the left hand' : 'the right hand');
// The status line after an edit, in words: every op the page commits.
function describe(ops) {
  const o = ops[0], n = ops.length, more = n > 1 ? ` and ${n - 1} more` : '';
  switch (o.op) {
    case 'key': return `Keyed ${o.track} on frame ${o.frame}${more}`;
    case 'setPose': return `Keyed ${POSE_NAMES[o.pose] || o.pose} on frame ${o.frame}`;
    case 'handPose': return `Keyed the ${o.preset} hand on ${n > 1 ? 'both hands' : handName(o.hand)}, frame ${o.frame}`;
    case 'deleteKey': return n > 1 ? `Deleted ${plural(n, 'key')}` : `Deleted the ${o.control || o.track} key on frame ${o.frame}`;
    case 'moveKey': return `Moved ${plural(n, 'key')} by ${o.to - o.frame > 0 ? '+' : ''}${o.to - o.frame} frame${Math.abs(o.to - o.frame) === 1 ? '' : 's'}`;
    case 'setInterp': return n > 1 ? `Set ${plural(n, 'key')} to ${o.interp}` : `Set the ${o.track} key on frame ${o.frame} to ${o.interp}`;
    case 'matchIkFk': return `Matched ${o.limb}'s ${o.direction === 'ikToFk' ? 'IK to its FK' : 'FK to its IK'} on frame ${o.frame}`;
    case 'rename': return `Renamed the clip ${o.name}`;
    case 'setRange': return `Frames ${o.range[0]}–${o.range[1]} at ${o.fps} fps`;
    case 'setExport': return 'Export settings changed';
    default: return `${o.op}${more}`;
  }
}
function undo() {
  if (!state.undo.length) return;
  state.redo.push(state.clip);
  state.clip = state.undo.pop();
  clipChanged();
  setStatus('Undone');
}
function redo() {
  if (!state.redo.length) return;
  state.undo.push(state.clip);
  state.clip = state.redo.pop();
  clipChanged();
  setStatus('Redone');
}

function clipChanged({ keepBake = false } = {}) {
  state.dragClip = null;
  if (!keepBake && state.baked) markBakeStale();
  $('undo').disabled = !state.undo.length;
  $('redo').disabled = !state.redo.length;
  const c = state.clip;
  if (document.activeElement !== $('clipName')) $('clipName').value = c.name;
  if (document.activeElement !== $('clipFps')) $('clipFps').value = c.fps;
  if (document.activeElement !== $('clipFirst')) $('clipFirst').value = c.range[0];
  if (document.activeElement !== $('clipLast')) $('clipLast').value = c.range[1];
  $('exLoop').checked = !!(c.export && c.export.loop);
  const rm = (c.export && c.export.rootMotion) || null;
  for (const box of document.querySelectorAll('input[name="rootMotion"]')) box.checked = !!(rm && rm[box.value]);
  state.frame = Math.max(c.range[0], Math.min(c.range[1], state.frame));
  renderHistory();
  scheduleCheck();
  render();
}

function scheduleCheck() {
  clearTimeout(state.checkTimer);
  state.checkTimer = setTimeout(() => {
    if (!state.poser || !state.poser.solver) return;
    try { state.diagnostics = state.poser.check(state.clip).diagnostics; } catch (e) { state.diagnostics = [{ severity: 'error', code: 'SOLVE', message: e.message }]; }
    renderDiagnostics();
  }, 300);
}

// ---------- drawing ----------
let renderQueued = 0;
function render() { if (!renderQueued) renderQueued = requestAnimationFrame(renderNow); }
function renderNow() {
  renderQueued = 0;
  const clip = shown();
  const at = poseAt(state.frame, clip);
  if (at && hasGL && !($('showBaked').checked && state.baked)) preview.setPose(skinPose(at.pose, state.poser.solver.rest));
  if ($('showBaked').checked && state.baked) requestBakedPose();
  viewport.update();
  timeline.set({ clip, ev: at ? at.ev : evaluator(clip), frame: state.frame, control: state.control, mode: radio('timelineView') });
  const f = state.frame, fps = clip.fps;
  $('timeReadout').value = `${state.playing ? f.toFixed(1) : f} / ${clip.range[0]}–${clip.range[1]} · ${((f - clip.range[0]) / fps).toFixed(3)} s`;
  renderPicker();
  if (!viewport.dragging()) renderPanel(at);
  else renderPanelValues(at);
}

// ---------- the viewport ----------
const viewport = !hasGL ? { update() {}, dragging: () => false } : createViewport({
  canvas: $('previewCanvas'), overlay: $('overlay'), orbit: preview.orbit,
  host: {
    ctx() {
      if (!state.poser || !state.poser.solver) return null;
      const at = poseAt(state.frame);
      return at ? { poser: state.poser, pose: at.pose, ev: at.ev, frame: state.frame } : null;
    },
    selected: () => state.handle,
    tool: () => radio('tool'),
    space: () => $('gizmoSpace').value,
    parents: () => state.parents,
    extras() {
      if (!$('onion').checked || !state.poser || !state.poser.solver) return {};
      const s = sessionFor(shown()), r = shown().range, out = [];
      for (const d of [-2, -1, 1, 2]) { const f = whole(state.frame) + d; if (f >= r[0] && f <= r[1]) out.push(s.pose(f)); }
      return { onion: out };
    },
    select(h) { state.handle = h.id; state.control = h.control; render(); },
    drag(ops) {
      if (state.playing) stop();
      if (!ops || !ops.length) { state.dragClip = null; render(); return; }
      const r = applyOps(state.clip, ops, state.poser);
      state.dragClip = r.diagnostics.some(d => d.severity === 'error') ? null : r.clip;
      render();
    },
    commit(ops) { commit(ops); },
  },
});
if (!hasGL) {
  $('stageTitle').textContent = 'No WebGL2';
  $('stageNote').textContent = 'This browser cannot draw the viewport. Posing from the panel, the timeline, saving and baking still work.';
}

// ---------- the timeline ----------
const timeline = createTimeline($('timeline'), {
  onScrub(f) { if (state.playing) stop(); state.frame = f; render(); },
  onSelectControl(c) { selectControl(c); },
  onSelect(keys) {
    state.selectedKeys = keys;
    $('deleteKeys').disabled = !keys.length;
    const one = keys.length === 1 ? keys[0] : null;
    const sel = $('keyInterp');
    sel.disabled = !keys.length;
    if (one) {
      const k = keysOf(state.clip.tracks[one.track]).find(x => x[0] === one.frame);
      sel.value = (k && k[2]) || 'auto';
    }
  },
  onMoveKeys(keys, delta) {
    // Each key moves by itself; the later ones first, so none lands on one still to move.
    const ordered = [...keys].sort((a, b) => (delta > 0 ? b.frame - a.frame : a.frame - b.frame));
    commit(ordered.map(k => ({ op: 'moveKey', track: k.track, frame: k.frame, to: k.frame + delta })));
  },
  onCurveKey({ track, frame, comp, value, live }) {
    const k = keysOf(state.clip.tracks[track]).find(x => x[0] === frame);
    if (!k) return;
    const v = comp < 0 ? value : k[1].map((x, i) => (i === comp ? value : x));
    const ops = [{ op: 'key', track, frame, value: v, ...(k[2] ? { interp: k[2] } : {}) }];
    if (k[2] === 'bezier' && k[3]) ops.push({ op: 'setInterp', track, frame, interp: 'bezier', tangents: k[3] });
    if (live) { const r = applyOps(state.clip, ops, state.poser); state.dragClip = r.diagnostics.some(d => d.severity === 'error') ? null : r.clip; render(); }
    else commit(ops);
  },
  onTangent({ track, frame, comp, slope, live }) {
    const spec = channelOf(track);
    const k = keysOf(state.clip.tracks[track]).find(x => x[0] === frame);
    if (!k) return;
    const ev = evaluator(state.clip);
    const e = 1e-3;
    const cur = (side) => {
      if (k[3]) return k[3][side];
      const a = ev.value(track, frame - e), b = ev.value(track, frame), c = ev.value(track, frame + e);
      return spec.kind === 'number' ? (side ? (c - b) / e : (b - a) / e) : b.map((_, i) => (side ? (c[i] - b[i]) / e : (b[i] - a[i]) / e));
    };
    const r6 = (x) => Math.round(x * 1e4) / 1e4;
    const set = (t) => (spec.kind === 'number' ? r6(slope) : t.map((x, i) => (i === comp ? r6(slope) : r6(x))));
    const tangents = [set(cur(0)), set(cur(1))];
    const ops = [{ op: 'setInterp', track, frame, interp: 'bezier', tangents }];
    if (live) { const r = applyOps(state.clip, ops, state.poser); state.dragClip = r.diagnostics.some(d => d.severity === 'error') ? null : r.clip; render(); }
    else commit(ops);
  },
});
$('keyInterp').addEventListener('change', () => {
  const keys = state.selectedKeys;
  if (!keys.length) return;
  const interp = $('keyInterp').value;
  const ops = keys.filter(k => {
    const spec = channelOf(k.track);
    return !(spec.kind === 'enum' || spec.step) || interp === 'step';
  }).map(k => ({ op: 'setInterp', track: k.track, frame: k.frame, interp }));
  if (!ops.length) { setStatus('Those channels only step'); return; }
  commit(ops);
});
function deleteSelectedKeys() {
  const keys = state.selectedKeys;
  if (keys.length) {
    if (commit(keys.map(k => ({ op: 'deleteKey', track: k.track, frame: k.frame })))) { state.selectedKeys = []; timeline.select([]); $('deleteKeys').disabled = true; }
    return;
  }
  const c = state.control, f = whole(state.frame);
  if (!c) return;
  const keyed = Object.keys(state.clip.tracks).some(t => t.startsWith(c + '.') && keysOf(state.clip.tracks[t]).some(k => k[0] === f));
  if (keyed) commit([{ op: 'deleteKey', control: c, frame: f }]);
  else setStatus(`${c} has no key on frame ${f}`);
}
$('deleteKeys').addEventListener('click', deleteSelectedKeys);
for (const r of document.querySelectorAll('input[name="timelineView"]')) r.addEventListener('change', render);

// ---------- selection ----------
function defaultHandle(c) {
  if (LIMBS.includes(c)) {
    const at = poseAt(state.frame);
    const k = at && at.pose.limbs[c] ? at.pose.limbs[c].k : 0;
    return k >= 0.5 ? `${c}.target` : `${c}.fkUpper`;
  }
  return c;
}
function selectControl(c) {
  state.control = c;
  state.handle = defaultHandle(c);
  state.selectedKeys = [];
  render();
}
const MIRROR = (c) => (c.endsWith('L') ? c.slice(0, -1) + 'R' : c.endsWith('R') ? c.slice(0, -1) + 'L' : c);
$('selectMirror').addEventListener('click', () => { if (state.control) selectControl(MIRROR(state.control)); });
$('selectLimb').addEventListener('click', () => {
  const c = state.control;
  const map = { armL: 'handL', armR: 'handR', legL: 'footL', legR: 'footR', handL: 'armL', handR: 'armR', footL: 'legL', footR: 'legR' };
  if (map[c]) selectControl(map[c]);
});
$('picker').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-control]');
  if (b && !b.disabled) selectControl(b.dataset.control);
});
function renderPicker() {
  const roles = state.poser ? state.poser.roles : {};
  const limbs = state.poser && state.poser.solver ? state.poser.solver.limbs : {};
  const need = { jaw: () => roles.jaw !== undefined, eyes: () => roles.leftEye !== undefined || roles.rightEye !== undefined, neck: () => roles.neck !== undefined, chest: () => roles.chest !== undefined || roles.upperChest !== undefined, shoulderL: () => roles.leftShoulder !== undefined, shoulderR: () => roles.rightShoulder !== undefined };
  for (const b of $('picker').querySelectorAll('button[data-control]')) {
    const c = b.dataset.control;
    b.setAttribute('aria-pressed', String(c === state.control));
    b.disabled = !state.poser || (need[c] ? !need[c]() : LIMBS.includes(c) ? !limbs[c] : false);
    b.classList.toggle('is-keyed', Object.keys(state.clip.tracks).some(t => t.startsWith(c + '.')));
  }
}

// ---------- the control panel ----------
const GROUPS = {
  limb: [['IK', ['target', 'targetRotate', 'pole', 'poleFollow', 'twist', 'softDistance', 'stretch', 'stretchMax', 'space']], ['FK', ['fkUpper', 'fkLower', 'fkEnd', 'fkToes']]],
  spine: [['Spine', ['bend', 'side', 'twist', 'falloff']], ['FK offsets', ['fkSpine', 'fkChest', 'fkUpperChest']]],
};
const stepOf = (spec) => (spec.unit === 'deg' ? 1 : spec.unit === 'm' ? 0.01 : spec.max === 1 ? 0.05 : 0.1);
let panelFor = null;

// The value a channel shows: keyed, at rest, or measured off the pose.
function currentValue(track, at) {
  const v = at.ev.value(track, state.frame);
  if (v !== null && v !== 'auto') return v;
  const [c, ch] = track.split('.');
  const rootQ = at.ev.rot('root.rotate', state.frame), rootT = at.ev.value('root.translate', state.frame);
  const toRoot = (p) => qrot(qconj(rootQ), sub(p, rootT));
  if (ch === 'target' && LIMBS.includes(c)) return state.poser.restTarget(c);
  if (ch === 'pole') { const p = poleAt({ poser: state.poser, pose: at.pose, ev: at.ev, frame: state.frame }, c); return p ? toRoot(p) : [0, 0, 0]; }
  if (track === 'lookAt.target') {
    const R = state.poser.roles, P0 = state.poser.solver.rest.P0;
    const eyes = ['leftEye', 'rightEye'].filter(r => R[r] !== undefined).map(r => P0[R[r]]);
    const base = eyes.length ? eyes.reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]).map(x => x / eyes.length) : P0[R.head];
    return [base[0], base[1], base[2] + 1];
  }
  return Array.isArray(v) ? v : 0;
}
const fmt = (x) => String(Math.round(x * 1e4) / 1e4);

function renderPanel(at) {
  const c = state.control;
  $('controlTitle').textContent = c ? `${c}${state.handle && state.handle !== c ? ` · ${state.handle.split('.').pop()}` : ''}` : 'No control selected';
  const isLimb = LIMBS.includes(c);
  $('limbSwitch').hidden = !isLimb || !at;
  const key = `${c}|${state.poser ? state.poser.name : ''}`;
  if (panelFor !== key) {
    panelFor = key;
    buildPanel(c);
  }
  renderPanelValues(at);
}
function buildPanel(c) {
  const box = $('channels');
  box.replaceChildren();
  if (!c || !CONTROLS[c]) return;
  const chans = CONTROLS[c];
  const groups = LIMBS.includes(c) ? GROUPS.limb : GROUPS[c] || [[null, Object.keys(chans)]];
  for (const [title, names] of groups) {
    if (title) { const h = document.createElement('p'); h.className = 'chan-group'; h.textContent = title; box.append(h); }
    for (const ch of names) {
      if (!chans[ch] || ch === 'ikfk') continue;
      const spec = chans[ch], track = `${c}.${ch}`;
      const row = $('chanRow').content.firstElementChild.cloneNode(true);
      row.dataset.track = track;
      row.querySelector('.chan-name').textContent = ch;
      row.querySelector('.chan-name').title = [spec.doc, spec.unit].filter(Boolean).join(' · ');
      const edit = row.querySelector('.chan-edit');
      if (spec.kind === 'enum') {
        const sel = document.createElement('select');
        sel.setAttribute('aria-label', track);
        for (const v of spec.values) { const o = document.createElement('option'); o.value = v; o.textContent = v; sel.append(o); }
        edit.append(sel);
      } else {
        const n = spec.kind === 'number' ? 1 : 3;
        for (let i = 0; i < n; i++) {
          const inp = document.createElement('input');
          inp.type = 'number'; inp.step = String(stepOf(spec));
          if (spec.min !== undefined) inp.min = spec.min;
          if (spec.max !== undefined) inp.max = spec.max;
          inp.dataset.comp = String(n === 1 ? -1 : i);
          inp.setAttribute('aria-label', n === 1 ? track : `${track} ${'xyz'[i]}`);
          edit.append(inp);
        }
      }
      box.append(row);
    }
  }
}
function renderPanelValues(at) {
  if (!at) return;
  const f = whole(state.frame);
  for (const row of $('channels').querySelectorAll('.chan-row')) {
    const track = row.dataset.track;
    const t = state.clip.tracks[track];
    const keys = t ? keysOf(t) : [];
    row.classList.toggle('is-animated', keys.length > 0);
    row.classList.toggle('is-key', keys.some(k => k[0] === f));
    row.classList.toggle('is-keyed', keys.length > 0);
    const v = currentValue(track, at);
    for (const inp of row.querySelectorAll('input, select')) {
      if (inp === document.activeElement) continue;
      inp.classList.remove('is-error');
      if (inp.tagName === 'SELECT') inp.value = v;
      else { const comp = Number(inp.dataset.comp); inp.value = fmt(comp < 0 ? v : v[comp]); }
    }
  }
  if (LIMBS.includes(state.control) && document.activeElement !== $('ikfk')) {
    $('ikfk').value = at.ev.value(`${state.control}.ikfk`, state.frame);
    syncRange($('ikfk'));
  }
}
$('channels').addEventListener('change', (e) => {
  const row = e.target.closest('.chan-row');
  if (!row || !state.poser) return;
  const track = row.dataset.track, spec = channelOf(track);
  const at = poseAt(state.frame, state.clip);
  let value;
  if (spec.kind === 'enum') value = row.querySelector('select').value;
  else {
    const inputs = [...row.querySelectorAll('input')];
    const nums = inputs.map(i => Number(i.value));
    const bad = inputs.filter((i, k) => i.value === '' || !Number.isFinite(nums[k]));
    for (const i of inputs) i.classList.toggle('is-error', bad.includes(i));
    if (bad.length) { setStatus(`${track} wants a number`, 'error'); return; }
    value = spec.kind === 'number' ? nums[0] : nums;
  }
  const ops = [{ op: 'key', track, frame: whole(state.frame), value }];
  // A pole keyed by hand stays where it is put, so it no longer follows the limb.
  if (track.endsWith('.pole') && !at.ev.has(track)) ops.push({ op: 'key', track: track.replace('pole', 'poleFollow'), frame: whole(state.frame), value: 0 });
  if (track === 'lookAt.target' && !(at.ev.value('lookAt.weight', state.frame) > 0)) ops.push({ op: 'key', track: 'lookAt.weight', frame: whole(state.frame), value: 1 });
  commit(ops);
});
$('channels').addEventListener('click', (e) => {
  const b = e.target.closest('[data-action="key"]');
  if (!b || !state.poser) return;
  const track = b.closest('.chan-row').dataset.track;
  const f = whole(state.frame);
  const t = state.clip.tracks[track];
  if (t && keysOf(t).some(k => k[0] === f)) commit([{ op: 'deleteKey', track, frame: f }]);
  else commit([{ op: 'key', track, frame: f, value: currentValue(track, poseAt(state.frame, state.clip)) }]);
});

// Key the selected control: the channels it has keys on, or its main ones.
const MAIN = { root: ['translate', 'rotate'], cog: ['translate', 'rotate'], spine: ['bend', 'side', 'twist'], handL: ['curl', 'spread'], handR: ['curl', 'spread'], lookAt: ['target', 'weight'] };
function keyControl() {
  const c = state.control;
  if (!c || !state.poser) return;
  const at = poseAt(state.frame, state.clip);
  let chans = Object.keys(state.clip.tracks).filter(t => t.startsWith(c + '.')).map(t => t.slice(c.length + 1));
  if (!chans.length) {
    if (LIMBS.includes(c)) chans = at.pose.limbs[c] && at.pose.limbs[c].k >= 0.5 ? ['target', 'targetRotate'] : ['fkUpper', 'fkLower', 'fkEnd'];
    else chans = MAIN[c] || Object.keys(CONTROLS[c]).filter(ch => ch !== 'follow' && ch !== 'isolate');
  }
  const f = whole(state.frame);
  commit(chans.map(ch => ({ op: 'key', track: `${c}.${ch}`, frame: f, value: currentValue(`${c}.${ch}`, at) })), { quiet: true });
  setStatus(`Keyed ${c} on frame ${f}`);
}
$('keyControl').addEventListener('click', keyControl);

// FK ↔ IK: a keyed blend, and the switches that match the pose first.
$('ikfk').addEventListener('change', () => {
  const c = state.control;
  if (LIMBS.includes(c)) commit([{ op: 'key', track: `${c}.ikfk`, frame: whole(state.frame), value: Number($('ikfk').value) }]);
});
$('toIK').addEventListener('click', () => {
  const c = state.control;
  if (LIMBS.includes(c) && commit([{ op: 'matchIkFk', limb: c, frame: whole(state.frame), direction: 'ikToFk' }])) { state.handle = `${c}.target`; render(); }
});
$('toFK').addEventListener('click', () => {
  const c = state.control;
  if (LIMBS.includes(c) && commit([{ op: 'matchIkFk', limb: c, frame: whole(state.frame), direction: 'fkToIk' }])) { state.handle = `${c}.fkUpper`; render(); }
});

// ---------- poses ----------
$('poseButtons').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-pose]');
  if (b && state.poser) commit([{ op: 'setPose', frame: whole(state.frame), pose: b.dataset.pose }]);
});
$('handButtons').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-preset]');
  if (!b || !state.poser) return;
  const which = radio('presetHand'), weight = Number($('presetWeight').value);
  const hands = which === 'both' ? ['handL', 'handR'] : [which];
  commit(hands.map(hand => ({ op: 'handPose', hand, frame: whole(state.frame), preset: b.dataset.preset, weight })));
});

// ---------- clip file, name, range ----------
$('newClip').addEventListener('click', () => {
  state.undo.push(state.clip); state.redo = [];
  state.clip = emptyClip({ name: 'clip', fps: state.clip.fps, frames: state.clip.range[1] - state.clip.range[0] + 1, skeleton: state.charName });
  state.frame = 0;
  clipChanged();
  setStatus('A new clip: the bind pose, no keys');
});
$('clipFile').addEventListener('change', async () => {
  const file = $('clipFile').files[0];
  $('clipFile').value = '';
  if (file) openClip(file);
});
async function openClip(file) {
  const text = await file.text();
  const r = readClip(text);
  const errors = r.diagnostics.filter(d => d.severity === 'error');
  if (!r.clip || errors.length) { setStatus(`${file.name}: ${(errors[0] || r.diagnostics[0] || { message: 'not an ico-clip' }).message}`, 'error'); return; }
  state.undo.push(state.clip); state.redo = [];
  state.clip = r.clip;
  state.frame = r.clip.range[0];
  clipChanged();
  const warn = r.diagnostics.find(d => d.severity === 'warning');
  setStatus(warn ? `${file.name}: ${warn.message}` : `Opened ${file.name}: ${Object.keys(r.clip.tracks).length} tracks, frames ${r.clip.range[0]}–${r.clip.range[1]}`);
}
$('saveClip').addEventListener('click', () => {
  const text = writeClip(state.clip);
  downloadBlob(new Blob([text], { type: 'application/json' }), `${state.clip.name}.clip.json`);
  setStatus(`Saved ${state.clip.name}.clip.json`);
});
$('clipName').addEventListener('change', () => {
  const name = $('clipName').value.trim();
  if (name && name !== state.clip.name) commit([{ op: 'rename', name }]);
  else $('clipName').value = state.clip.name;
});
for (const id of ['clipFps', 'clipFirst', 'clipLast']) $(id).addEventListener('change', () => {
  const fps = Number($('clipFps').value), a = Number($('clipFirst').value), b = Number($('clipLast').value);
  if (!commit([{ op: 'setRange', range: [a, b], fps }])) clipChanged({ keepBake: true });
});

// ---------- export settings and the bake ----------
$('exLoop').addEventListener('change', () => commit([{ op: 'setExport', loop: $('exLoop').checked }]));
for (const box of document.querySelectorAll('input[name="rootMotion"]')) box.addEventListener('change', () => {
  const rm = {};
  for (const b of document.querySelectorAll('input[name="rootMotion"]')) rm[b.value] = b.checked;
  commit([{ op: 'setExport', rootMotion: rm.xz || rm.y || rm.yaw ? rm : null }]);
});
function markBakeStale() {
  $('dlAnim').disabled = true; $('dlFbx').disabled = true;
  $('showBaked').disabled = true;
  if ($('showBaked').checked) { $('showBaked').checked = false; }
  state.baked = null;
  $('bakeNote').textContent = 'The clip changed since the last bake.';
}
$('bake').addEventListener('click', async () => {
  if (!state.poser) return;
  const clip = state.clip;
  $('bake').disabled = true;
  setStatus('Baking: solving every frame and writing the .anim…', 'busy');
  try {
    const r = await request({ type: 'bake', clip, overrides: {}, strict: $('strict').checked });
    if (!r.ok) {
      state.diagnostics = r.diagnostics;
      renderDiagnostics();
      document.querySelector('input[name="inspector"][value="diagnostics"]').checked = true;
      const first = r.diagnostics.find(d => d.severity === 'error') || r.diagnostics.find(d => d.severity === 'warning');
      setStatus(`Not baked: ${first ? first.message : 'the checks failed'}`, 'error');
      return;
    }
    if (state.clip !== clip) { setStatus('The clip changed while it baked; bake again'); return; }
    state.baked = r;
    $('dlAnim').disabled = false; $('dlFbx').disabled = false; $('showBaked').disabled = false;
    $('bakeNote').textContent = `${r.fileName}: ${count(r.frames)} frames at ${r.fps} fps, ${count(r.bytes.length)} bytes${r.lines && r.lines.length ? ` · ${r.lines[0]}` : ''}`;
    $('fileInfo').textContent = `${r.fileName} · ${count(r.bytes.length)} B`;
    const warns = r.diagnostics.filter(d => d.severity === 'warning').length;
    setStatus(`Baked ${r.fileName} in ${r.elapsed.toFixed(2)} s${warns ? ` with ${warns} warning${warns === 1 ? '' : 's'} (see Checks)` : ''}`);
  } catch (e) {
    setStatus(`Bake failed: ${e.message}`, 'error');
  } finally { $('bake').disabled = !state.poser; }
});
$('dlAnim').addEventListener('click', () => { if (state.baked) downloadBlob(new Blob([state.baked.bytes]), state.baked.fileName); });
$('dlFbx').addEventListener('click', () => { if (state.baked) downloadBlob(new Blob([state.baked.fbx]), `${state.clip.name}.fbx`); });
$('showBaked').addEventListener('change', render);

// The last bake at the playhead, posed by venus's own sampler in the worker.
async function requestBakedPose() {
  if (state.bakedBusy) { state.bakedAgain = true; return; }
  state.bakedBusy = true;
  try {
    const t = (state.frame - state.clip.range[0]) / state.clip.fps;
    const r = await request({ type: 'baked-pose', time: t });
    if (r.dq && $('showBaked').checked && state.baked && hasGL) preview.setPose(r.dq);
  } catch (e) { setStatus(e.message, 'error'); }
  finally {
    state.bakedBusy = false;
    if (state.bakedAgain) { state.bakedAgain = false; requestBakedPose(); }
  }
}

// ---------- checks, script, history ----------
function renderDiagnostics() {
  const list = $('diagList');
  list.replaceChildren();
  const ds = state.diagnostics;
  for (const d of ds) {
    const li = $('diagItem').content.firstElementChild.cloneNode(true);
    li.classList.add(d.severity === 'error' ? 'is-error' : d.severity === 'warning' ? 'is-warn' : 'is-info');
    const text = li.querySelector('.diag-text');
    const code = document.createElement('b');
    code.textContent = `${d.code}${d.frame !== null && d.frame !== undefined ? ` · ${d.frames ? `${d.frames[0]}–${d.frames[1]}` : d.frame}` : ''} `;
    text.append(code, d.message);
    const btn = li.querySelector('button');
    btn.dataset.frame = d.frame ?? '';
    btn.dataset.control = d.control ?? '';
    list.append(li);
  }
  const errors = ds.filter(d => d.severity === 'error').length, warns = ds.filter(d => d.severity === 'warning').length;
  $('diagCount').textContent = errors || warns ? String(errors + warns) : '';
  $('diagCount').classList.toggle('is-error', errors > 0);
  $('diagNote').textContent = ds.length ? 'Pick one to go to its frame and control.' : 'Every frame solves cleanly.';
}
$('diagList').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.frame !== '') { state.frame = Number(b.dataset.frame); }
  const c = b.dataset.control && b.dataset.control.split('.')[0];
  if (c && CONTROLS[c]) selectControl(c); else render();
});
$('runScript').addEventListener('click', () => {
  const out = $('scriptResult');
  out.replaceChildren();
  let ops;
  try { ops = JSON.parse($('script').value); } catch (e) { setStatus(`The script is not JSON: ${e.message}`, 'error'); return; }
  if (!Array.isArray(ops)) ops = [ops];
  const r = applyOps(state.clip, ops, state.poser);
  for (const d of r.diagnostics) {
    const li = $('healthItem').content.firstElementChild.cloneNode(true);
    li.classList.add(d.severity === 'error' ? 'is-error' : d.severity === 'warning' ? 'is-warn' : 'is-info');
    li.querySelector('.health-text').textContent = d.message;
    out.append(li);
  }
  if (r.diagnostics.some(d => d.severity === 'error')) { setStatus('The script stopped; nothing was changed', 'error'); return; }
  state.undo.push(state.clip); state.redo = [];
  state.clip = r.clip;
  clipChanged();
  setStatus(`Ran ${ops.length} op${ops.length === 1 ? '' : 's'}`);
});
function renderHistory() {
  const list = $('historyList');
  const h = (state.clip.meta && state.clip.meta.history) || [];
  list.replaceChildren(...h.slice(-200).map(op => { const li = document.createElement('li'); li.textContent = JSON.stringify(op); return li; }));
}

// ---------- transport ----------
function play() {
  if (state.playing || !state.poser) return;
  state.playing = true;
  state.last = performance.now();
  $('playPause').setAttribute('aria-pressed', 'true');
  $('playPause').textContent = 'Pause';
  requestAnimationFrame(tick);
}
function stop() {
  if (!state.playing) return;
  state.playing = false;
  state.frame = whole(state.frame);
  $('playPause').setAttribute('aria-pressed', 'false');
  $('playPause').textContent = 'Play';
  render();
}
function tick(now) {
  if (!state.playing) return;
  const c = state.clip, len = c.range[1] - c.range[0] + 1;
  const dt = Math.min(0.1, (now - state.last) / 1000);
  state.last = now;
  state.frame = c.range[0] + ((state.frame - c.range[0] + dt * c.fps * state.speed) % len + len) % len;
  if (state.frame > c.range[1]) state.frame = c.range[0];
  render();
  requestAnimationFrame(tick);
}
function step(d) {
  stop();
  const c = state.clip;
  let f = whole(state.frame) + d;
  if (f > c.range[1]) f = c.range[0];
  if (f < c.range[0]) f = c.range[1];
  state.frame = f;
  render();
}
$('playPause').addEventListener('click', () => (state.playing ? stop() : play()));
$('frameBack').addEventListener('click', () => step(-1));
$('frameForward').addEventListener('click', () => step(1));
$('undo').addEventListener('click', undo);
$('redo').addEventListener('click', redo);

// ---------- view ----------
$('wireframe').addEventListener('change', () => { if (hasGL) preview.setView({ wireframe: $('wireframe').checked }); });
for (const id of ['onion', 'gizmoSpace']) $(id).addEventListener('change', render);
for (const r of document.querySelectorAll('input[name="tool"]')) r.addEventListener('change', render);

// ---------- keys ----------
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t && (t.tagName === 'INPUT' && t.type !== 'radio' && t.type !== 'checkbox' && t.type !== 'range' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return; }
  if (mod || e.altKey) return;
  const set = (name, v) => { const r = document.querySelector(`input[name="${name}"][value="${v}"]`); if (r) { r.checked = true; render(); } };
  switch (e.key) {
    case 'w': case 'W': set('tool', 'move'); break;
    case 'e': case 'E': set('tool', 'rotate'); break;
    case 'k': case 'K': keyControl(); break;
    case ' ': e.preventDefault(); state.playing ? stop() : play(); break;
    case 'ArrowLeft': e.preventDefault(); step(-1); break;
    case 'ArrowRight': e.preventDefault(); step(1); break;
    case 'Home': e.preventDefault(); stop(); state.frame = state.clip.range[0]; render(); break;
    case 'End': e.preventDefault(); stop(); state.frame = state.clip.range[1]; render(); break;
    case 'Delete': case 'Backspace': e.preventDefault(); deleteSelectedKeys(); break;
    case 'Escape': state.handle = null; state.selectedKeys = []; timeline.select([]); render(); break;
    default: return;
  }
});

// ---------- the character drop ----------
$('charFile').addEventListener('change', () => { const f = $('charFile').files[0]; $('charFile').value = ''; if (f) loadCharacter('file', f); });
setupDrop($('charDrop'), (f) => loadCharacter('file', f));
$('loadSample').addEventListener('click', () => loadCharacter('sample'));
// A new scale re-imports the character on show; the clip stays, keyed in metres.
$('charScale').addEventListener('change', () => {
  const c = state.charSource;
  if (c) loadCharacter(c.kind, c.file);
});
// A clip dropped anywhere on the timeline opens.
setupDrop($('timeline'), (f) => openClip(f));

initRanges(document);
clipChanged({ keepBake: true });
renderDiagnostics();
loadCharacter('sample');
