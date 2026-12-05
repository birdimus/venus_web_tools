import { defaultParams, isMeshFile } from './lib/mesh-job.js';
import { PRESETS, parseAxes, formatAxes, presetFor, axesToWords } from './lib/axes.js';
import { geometryLabel, sourceRows, summaryRows, healthItems, statusLine, outputName, formatBytes } from './lib/report.js';
import { pick } from './lib/pick.js';
import { createMeshPreview } from '../shared/mesh-preview.js';
import { downloadBlob, setupDrop } from '../shared/ui.js';

// ---------- state ----------
const $ = (id) => document.getElementById(id);
const radio = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
const THROTTLE_MS = 300;
const state = {
  worker: null, pending: new Map(), seq: 0, token: 0, workerBytes: 0,
  file: null,            // the File open in the worker, to refill a fresh one
  source: null,          // what the worker listed: { name, info }
  viewing: false,        // a dropped .mesh: the reader only
  result: null,          // the last export or view: { bytes, report, warnings, health, problem, file, elapsed }
  timer: 0, busy: false,
  inspecting: false,     // taps on the preview pick a vertex
};
let preview = null;
try { preview = createMeshPreview($('previewCanvas')); } catch (e) { preview = null; console.error(e); }

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('is-error', kind === 'error');
  s.classList.toggle('is-busy', kind === 'busy');
}
const count = (n) => Math.round(n).toLocaleString('en-US');

// ---------- worker ----------
function ensureWorker() {
  if (state.worker) return state.worker;
  const w = new Worker(new URL('./mesh-worker.js', import.meta.url), { type: 'module' });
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
    state.pending.set(jobId, { resolve, reject });
    worker.postMessage({ ...msg, jobId }, transfers);
  });
}
function cancelExports() {
  if (state.worker) state.worker.postMessage({ type: 'cancel' });
  for (const [id, p] of state.pending) {
    if (id.startsWith('export-')) { state.pending.delete(id); p.reject(new Error('cancelled')); }
  }
}
// wasm memory never shrinks: a much smaller file gets a fresh worker.
function freshWorker() {
  cancelExports();
  if (state.worker) state.worker.terminate();
  state.worker = null;
  for (const p of state.pending.values()) p.reject(new Error('restarted'));
  state.pending.clear();
  state.workerBytes = 0;
}

// ---------- loading ----------
async function loadFile(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  cancelExports();
  state.token++;
  clearTimeout(state.timer);
  if (state.worker && state.workerBytes >= 4 * bytes.length) freshWorker();
  state.workerBytes = Math.max(state.workerBytes, bytes.length);
  const drop = $('drop');
  $('fileName').textContent = file.name;
  drop.classList.add('has-file');
  drop.classList.remove('is-error');
  setStatus(`Reading ${file.name}…`, 'busy');
  $('progress').removeAttribute('value');
  invalidate();
  try {
    if (isMeshFile(file.name, bytes)) {
      const r = await request({ type: 'view', name: file.name, bytes: buf }, [buf]);
      state.file = file;
      onViewed(r, file.name, bytes.length);
    } else {
      const r = await request({ type: 'open', name: file.name, bytes: buf }, [buf]);
      state.file = file;
      onOpened(r);
    }
  } catch (e) {
    if (e.message === 'restarted') return;
    drop.classList.add('is-error');
    $('fileName').textContent = `${file.name} · ${e.message}`;
    setStatus(e.message, 'error');
    $('progress').value = 0;
    if (!state.source) setViewerMode(false, true);
  }
}

// The picked geometry's index; 0 for OBJ and glTF.
const geometryIndex = () => Math.max(0, $('geometry').selectedIndex);

function fillSource(info, name) {
  for (const [label, value] of sourceRows(info)) {
    const id = { Format: 'metaFormat', Units: 'metaUnits', Meshes: 'metaMeshes', Models: 'metaModels' }[label];
    $(id).textContent = value;
  }
  const sel = $('geometry');
  sel.replaceChildren();
  for (const g of info.geometries) {
    const o = document.createElement('option');
    o.textContent = geometryLabel(g);
    sel.append(o);
  }
  sel.disabled = info.geometries.length < 2;
  const note = $('sourceNote');
  note.classList.remove('is-error');
  if (info.warnings.length) note.textContent = info.warnings.join(' · ');
  else note.textContent = info.geometries.length > 1 ? `${info.geometries.length} meshes; each exports on its own.` : `${name}: ready to export.`;
}

// The controls that only an FBX with a model chain can use.
function syncBakeControl(info) {
  const g = info && info.geometries[geometryIndex()];
  const owner = g && g.model !== null && info.models[g.model];
  const can = info && info.format === 'fbx' && !!owner;
  $('bakeTransform').disabled = !can;
  if (!can) $('bakeTransform').checked = false;
  $('bakeNote').textContent = can ? `Apply the world transform of model '${owner.name}' to the vertices.` : info && info.format === 'gltf'
    ? 'glTF places every primitive by its node transforms already.' : 'Apply the owner model\'s world transform to the vertices. FBX only.';
}

function setViewerMode(viewing, failed = false) {
  state.viewing = viewing;
  for (const section of document.querySelectorAll('[data-import-controls]')) section.disabled = viewing || failed || !state.source;
  $('geometry').disabled = viewing || !state.source || state.source.info.geometries.length < 2;
  $('healthNote').textContent = viewing ? 'Reported for a fresh import: drop the FBX, OBJ or glTF this came from.' : 'What venus\'s health report and the export found, worst first.';
}

function onOpened(r) {
  state.source = { name: r.name, info: r.source };
  state.result = null;
  fillSource(r.source, r.name);
  setViewerMode(false);
  syncBakeControl(r.source);
  setStatus(`${r.name}: ${r.source.geometries.length} ${r.source.geometries.length === 1 ? 'mesh' : 'meshes'}; importing…`, 'busy');
  scheduleExport(true);
}

function onViewed(r, name, size) {
  state.source = null;
  state.result = { ...r, bytes: null, report: reportFromFile(r.file), warnings: [], health: null, problem: null };
  $('metaFormat').textContent = 'venus .mesh V2';
  $('metaUnits').textContent = '—';
  $('metaMeshes').textContent = '1';
  $('metaModels').textContent = '—';
  $('geometry').replaceChildren(new Option(`${name} · ${count(r.file.counts.triangles)} tris`));
  $('sourceNote').textContent = 'A venus .mesh, shown as the engine loads it. Export needs its source file.';
  setViewerMode(true);
  syncBakeControl(null);
  showResult(size);
  setStatus(`${name}: read in ${r.elapsed.toFixed(2)} s`);
}

// A viewed file has no export report; the summary is built from its counts.
function reportFromFile(file) {
  const c = file.counts;
  return { vertices: c.vertices, indices: c.indices, triangles: c.triangles, bones: c.bones, indexWidth: c.indexWidth, reversed: 0, split: 0, droppedUv45: [], truncatedBoneNames: 0, uvSets: 0, droppedUvSets: 0, colorSets: 0, droppedColorSets: 0, defaultedLookups: 0, normalsGenerated: 0, clustersIgnored: 0, params: null };
}

// ---------- export ----------
function invalidate() {
  $('dlMesh').disabled = true;
  if (state.result) {
    $('previewStage').classList.add('is-stale');
    if (state.source) setStatus('Changed: importing…', 'busy');
  }
}

// Every control bumps the token at once and runs one export per THROTTLE_MS.
function scheduleExport(now = false) {
  if (!state.source || state.viewing) return;
  state.token++;
  invalidate();
  clearTimeout(state.timer);
  state.timer = setTimeout(exportNow, now ? 0 : THROTTLE_MS);
}

function readParams() {
  const p = defaultParams();
  const scale = parseFloat($('scale').value);
  if (!(Number.isFinite(scale) && scale > 0)) throw new Error(`scale must be positive and finite, got ${$('scale').value || 'nothing'}`);
  p.scale = scale;
  p.axes = formatAxes(parseAxes($('axes').value)); // throws the options.rs message
  p.flipWinding = $('flipWinding').checked;
  p.flipV = $('flipV').checked;
  p.generateNormals = $('generateNormals').checked;
  p.mesh = geometryIndex();
  p.bakeTransform = $('bakeTransform').checked;
  return p;
}

async function exportNow() {
  if (!state.source || state.viewing) return;
  let params;
  try {
    params = readParams();
    $('axesField').classList.remove('is-error');
  } catch (e) {
    if (/^axes/.test(e.message)) $('axesField').classList.add('is-error');
    setStatus(e.message, 'error');
    return;
  }
  const token = ++state.token;
  cancelExports();
  state.busy = true;
  $('progress').removeAttribute('value');
  try {
    const r = await request({ type: 'export', params });
    if (token !== state.token) return;
    state.result = r;
    state.busy = false;
    showResult(r.bytes.length);
    setStatus(statusLine(r.report, r.elapsed), r.problem && /no triangles|no UVs/.test(r.problem) ? 'error' : '');
  } catch (e) {
    if (token !== state.token) return;
    state.busy = false;
    $('progress').value = 0;
    if (e.message !== 'cancelled' && e.message !== 'restarted') setStatus(e.message, 'error');
  }
}

// ---------- the report and the preview ----------
function showResult(size) {
  const r = state.result;
  $('progress').value = 100;
  setTimeout(() => { if (!state.busy) $('progress').value = 0; }, 500);
  const info = r.file.counts;
  $('fileInfo').textContent = formatBytes(size);
  $('dlMesh').disabled = state.viewing || !r.bytes;
  // Summary.
  const dl = $('summary');
  dl.replaceChildren();
  for (const [label, value] of summaryRows({ report: r.report, file: r.file, source: state.source && state.source.info, bytes: size, elapsed: r.elapsed })) {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label; dd.textContent = value;
    dl.append(dt, dd);
  }
  const tbody = $('vertexFormat').querySelector('tbody');
  tbody.replaceChildren();
  for (const a of r.file.attributes) {
    const row = $('attrRow').content.cloneNode(true);
    const cells = row.querySelectorAll('th, td');
    cells[0].textContent = a.name; cells[1].textContent = a.type; cells[2].textContent = a.offset; cells[3].textContent = a.size;
    tbody.append(row);
  }
  // Health.
  const ul = $('healthList');
  ul.replaceChildren();
  if (r.health) {
    for (const item of healthItems(r.health, r.report)) {
      const li = $('healthItem').content.cloneNode(true);
      li.querySelector('li').classList.add(`is-${item.level}`);
      li.querySelector('.health-text').textContent = item.text;
      ul.append(li);
    }
    // The tool's own warning lines: what the importer and the writer dropped.
    for (const w of r.warnings) {
      const li = $('healthItem').content.cloneNode(true);
      li.querySelector('li').classList.add('is-warn');
      li.querySelector('.health-text').textContent = w.replace(/^warning: /, '');
      ul.append(li);
    }
    if (!ul.childElementCount) {
      const li = $('healthItem').content.cloneNode(true);
      li.querySelector('li').classList.add('is-info');
      li.querySelector('.health-text').textContent = 'No problems found.';
      ul.append(li);
    }
  }
  // Skeleton.
  const tree = $('boneTree');
  tree.replaceChildren();
  const { names, parents } = r.file.skeleton;
  if (!names.length) $('skeletonNote').textContent = 'No bones: a static mesh.';
  else {
    $('skeletonNote').textContent = `${count(names.length)} bones, children under their parents.`;
    const lists = names.map(() => document.createElement('ul'));
    names.forEach((name, i) => {
      const li = document.createElement('li'), span = document.createElement('span');
      span.textContent = name;
      li.append(span, lists[i]);
      (parents[i] >= 0 && parents[i] < names.length ? lists[parents[i]] : tree).append(li);
    });
    for (const l of lists) if (!l.childElementCount) l.remove();
  }
  // Header.
  $('headerText').textContent = r.file.headerText;
  // Preview.
  const g = state.source && state.source.info.geometries[geometryIndex()];
  const hasColour = state.viewing || !!(g && g.colorSets);
  const hasWeights = info.bones > 0;
  document.querySelector('input[name="viewMode"][value="colour"]').disabled = !hasColour;
  document.querySelector('input[name="viewMode"][value="weights"]').disabled = !hasWeights;
  if ((radio('viewMode') === 'colour' && !hasColour) || (radio('viewMode') === 'weights' && !hasWeights)) {
    document.querySelector('input[name="viewMode"][value="lit"]').checked = true;
  }
  if (preview && preview.available) {
    preview.setMesh(r.file.arrays, { zUp: $('upAxis').value === 'z', vDown: true });
    applyView();
    $('previewStage').classList.add('is-ready');
  }
  $('previewStage').classList.remove('is-stale');
  $('inspector').hidden = true; // the vertices are new
}

// ---------- the vertex inspector ----------
function setInspect(on) {
  state.inspecting = on;
  $('previewStage').classList.toggle('is-inspecting', on);
  $('orbitHint').hidden = on;
  $('inspectHint').hidden = !on;
  if (!on) {
    $('inspector').hidden = true;
    if (preview && preview.available) preview.setMarker(null);
  }
}

const fix = (v, d = 4) => { const s = v.toFixed(d).replace(/\.?0+$/, ''); return s === '-0' || s === '' ? '0' : s; };
const vec = (a, d) => a.map(v => fix(v, d)).join(', ');

// A tap on the canvas (CSS pixels): the vertex under it, and every vertex the
// file keeps at that point, as the exported bytes store them.
function inspectAt(p) {
  if (!state.inspecting || !state.result || !preview || !preview.available) return;
  const { origin, dir } = preview.orbit.ray(p[0], p[1]);
  const hit = pick(state.result.file.arrays, origin, dir);
  const box = $('inspector'), table = $('inspectTable'), tbody = table.querySelector('tbody');
  box.hidden = false;
  tbody.replaceChildren();
  preview.setMarker(hit ? hit.position : null);
  if (!hit) {
    $('inspectTitle').textContent = 'No vertex';
    $('inspectNote').textContent = 'tap on the mesh';
    return;
  }
  // The vertex format always carries uv1 and a colour; the columns show when
  // the source has them (or the file is all there is), as the views do.
  const arrays = state.result.file.arrays;
  const g = state.source && state.source.info.geometries[geometryIndex()];
  table.classList.toggle('has-uv1', !!arrays.uvs1 && (state.viewing || !!(g && g.uvSets > 1)));
  table.classList.toggle('has-colour', !!arrays.colors && (state.viewing || !!(g && g.colorSets)));
  table.classList.toggle('has-bones', !!(arrays.boneIndices && arrays.boneWeights));
  const n = hit.vertices.length;
  const split = new Set(hit.records.flatMap(r => r.differs));
  $('inspectTitle').textContent = `Vertex ${count(hit.vertex)}`;
  $('inspectNote').textContent = n === 1 ? `triangle ${count(hit.tri)} · one vertex at this point`
    : `triangle ${count(hit.tri)} · ${n} vertices at this point, split on ${[...split].join(', ')}`;
  for (const r of hit.records) {
    const row = $('inspectRow').content.cloneNode(true);
    const tr = row.querySelector('tr');
    tr.classList.toggle('is-picked', r.index === hit.vertex);
    tr.querySelector('th').textContent = count(r.index);
    const cell = (col, text) => { const td = tr.querySelector(`[data-col="${col}"]`); td.textContent = text; td.classList.toggle('is-diff', r.differs.includes(col)); };
    cell('position', vec(r.position));
    cell('normal', vec(r.normal, 3));
    cell('tangent', `${vec(r.tangent.slice(0, 3), 3)} · ${r.tangent[3] < 0 ? '−' : '+'}`);
    cell('uv', vec(r.uv));
    if (r.uv1) cell('uv1', vec(r.uv1));
    if (r.colour) cell('colour', vec(r.colour, 3));
    if (r.bones) {
      const pairs = [];
      for (let k = 0; k < 4; k++) if (r.weights[k] > 0) pairs.push(`${r.bones[k]} · ${fix(r.weights[k], 3)}`);
      cell('bones', pairs.join('  ') || '—');
      if (r.differs.includes('weights')) tr.querySelector('[data-col="bones"]').classList.add('is-diff');
    }
    tbody.append(row);
  }
}

function applyView() {
  if (preview && preview.available) preview.setView({ mode: radio('viewMode'), wireframe: $('wireframe').checked, cull: $('cull').checked });
}

// ---------- axes ----------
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

// ---------- downloads ----------
function download() {
  const r = state.result;
  if (!r || !r.bytes || !state.source) return;
  const name = outputName(state.source.name, state.source.info, geometryIndex());
  downloadBlob(new Blob([r.bytes], { type: 'application/octet-stream' }), name);
  setStatus(`${name} saved · ${formatBytes(r.bytes.length)}`);
}

// ---------- wiring ----------
ensureWorker(); // mesh.wasm starts downloading now
$('file').addEventListener('change', (e) => { loadFile(e.target.files[0]); e.target.value = ''; });
setupDrop($('drop'), loadFile);
for (const id of ['scale', 'axes']) $(id).addEventListener('input', () => { if (id === 'axes') { $('axesPreset').value = presetFor($('axes').value); syncAxesField(); } scheduleExport(); });
$('axesPreset').addEventListener('change', () => { syncAxesField(); scheduleExport(); });
for (const id of ['flipWinding', 'flipV', 'generateNormals', 'bakeTransform']) $(id).addEventListener('change', () => scheduleExport());
$('geometry').addEventListener('change', () => { syncBakeControl(state.source && state.source.info); scheduleExport(); });
$('dlMesh').addEventListener('click', download);
for (const r of document.querySelectorAll('input[name="viewMode"]')) r.addEventListener('change', applyView);
$('wireframe').addEventListener('change', applyView);
$('cull').addEventListener('change', applyView);
$('upAxis').addEventListener('change', () => { if (preview && preview.available) preview.setZUp($('upAxis').value === 'z'); });
$('inspect').addEventListener('change', () => setInspect($('inspect').checked));
if (preview && preview.available) {
  new ResizeObserver(() => preview.render()).observe($('previewStage'));
  preview.orbit.hooks.tap = inspectAt;
} else {
  $('inspect').disabled = true;
  $('previewStage').classList.add('is-unsupported');
  $('previewTitle').textContent = 'No WebGL2';
  $('previewNote').textContent = 'This browser cannot draw the preview; importing, the report and the download still work.';
}
syncAxesField();
