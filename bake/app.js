import { CHANNELS, COVERAGE } from './lib/bake-job.js';
import { createCageModel } from './lib/cage.js';
import { createMeshPreview } from '../shared/mesh-preview.js';
import { createCageEditor } from './cage-editor.js';
import { createGpuBaker } from './bake-gpu.js';
import { encodePNG8, encodePNG16 } from '../shared/png.js';
import { downloadBlob, setupDrop, initRanges, syncRange, tokenRGB } from '../shared/ui.js';

// ---------- state ----------
const $ = (id) => document.getElementById(id);
const radio = (name) => document.querySelector(`input[name="${name}"]:checked`).value;
const LABEL = { normal: 'normal', height: 'height', ao: 'AO', thickness: 'thickness', bent: 'bent normal' };
const PAIR_N = 256; // the heightfield test pair's grid
const HEMISPHERE = ['ao', 'thickness', 'bent'];
const state = {
  worker: null, workerGen: 0, pending: new Map(), seq: 0, token: 0, workerHighBytes: 0,
  files: { high: null, low: null }, pair: null, // what the worker holds, to refill a fresh one
  high: null, low: null,        // what the worker said about them; low has `arrays`
  cage: null, cageSource: '',   // a lib/cage.js model, and where it came from
  result: null, baking: false, dirty: false,
};
let preview = null, editor = null;
try { preview = createMeshPreview($('previewCanvas')); } catch (e) { preview = null; console.error(e); }
try { editor = createCageEditor($('cageCanvas')); } catch (e) { editor = null; console.error(e); }

function setStatus(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('is-error', kind === 'error');
  s.classList.toggle('is-busy', kind === 'busy');
}
const count = (n) => Math.round(n).toLocaleString('en-US');
function sig(x) {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const a = Math.abs(x);
  return a >= 100 ? x.toFixed(0) : a >= 1 ? x.toPrecision(3) : x.toPrecision(2);
}
function rate(n) { return n >= 1e6 ? `${(n / 1e6).toFixed(2)} M` : n >= 1e3 ? `${(n / 1e3).toFixed(0)} k` : `${n.toFixed(0)}`; }
const diagonal = () => (state.low ? state.low.info.diagonal : 0);

// ---------- worker ----------
function ensureWorker() {
  if (state.worker) return state.worker;
  const w = new Worker(new URL('./bake-worker.js', import.meta.url), { type: 'module' });
  state.workerGen++;
  w.onmessage = (e) => {
    const msg = e.data, p = state.pending.get(msg.jobId);
    if (!p) {
      // A stale or cancelled job; a strip it sent still needs its answer.
      if (msg.type === 'strip') w.postMessage({ type: 'planes', jobId: msg.jobId, planes: null });
      return;
    }
    if (msg.type === 'progress') { if (p.onProgress) p.onProgress(msg); return; }
    if (msg.type === 'strip') { p.onStrip(msg); return; }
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
function request(msg, transfers = [], { onProgress = null, onStrip = null } = {}) {
  const worker = ensureWorker();
  const jobId = `${msg.type}-${++state.seq}`;
  return new Promise((resolve, reject) => {
    state.pending.set(jobId, { resolve, reject, onProgress, onStrip });
    worker.postMessage({ ...msg, jobId }, transfers);
  });
}
function cancelBake() {
  if (state.worker) state.worker.postMessage({ type: 'cancel' });
  for (const [id, p] of state.pending) {
    if (id.startsWith('bake-')) { state.pending.delete(id); p.reject(new Error('cancelled')); }
  }
}
// wasm memory never shrinks: a much smaller high mesh gets a fresh worker,
// refilled with the low mesh it held.
async function freshWorker() {
  cancelBake();
  state.worker.terminate();
  state.worker = null;
  for (const p of state.pending.values()) p.reject(new Error('restarted'));
  state.pending.clear();
  state.workerHighBytes = 0;
  if (state.files.low) {
    const buf = await state.files.low.arrayBuffer();
    await request({ type: 'load', slot: 'low', name: state.files.low.name, bytes: buf }, [buf]);
  } else if (state.pair) {
    await request({ type: 'testPair', which: state.pair, n: PAIR_N });
  }
}

// ---------- meshes ----------
// kind: '' (clean), 'note' (worth knowing) or 'error' (the maps will suffer).
function setDrop(slot, file, health, kind = '') {
  $(`${slot}File`).textContent = file;
  const h = $(`${slot}Health`);
  h.textContent = health;
  h.classList.toggle('is-error', kind === 'error');
  h.classList.toggle('is-note', kind === 'note');
}
// The health report's first problem, and whether it spoils the bake: a high
// mesh only needs triangles (degenerate ones are never hit, and its winding
// matters only when back faces are ignored); a low mesh or a cage needs UVs.
function healthLine(mesh, uv) {
  const h = mesh.health;
  if (!mesh.problem) return ['No problems found', ''];
  const severe = h.triangles === 0 || (uv && h.uvChecked && (h.zeroUvArea === h.triangles || h.uvOverlap > 0.005 || h.outsideUnitSquare > 0));
  return [mesh.problem, severe ? 'error' : 'note'];
}
function meshLine(name, mesh) { return `${name} · ${count(mesh.triangles)} tris`; }

async function loadMesh(slot, file) {
  if (!file) return;
  if (slot === 'cage' && !state.low) { setStatus('Load the low mesh before its cage.', 'error'); return; }
  const buf = await file.arrayBuffer();
  cancelBake();
  const drop = $(`${slot}Drop`);
  setDrop(slot, file.name, slot === 'high' ? 'Importing and building the BVH…' : 'Importing…');
  drop.classList.add('has-file');
  setStatus(`Loading ${file.name}…`, 'busy');
  try {
    if (slot === 'high' && state.worker && state.workerHighBytes >= 4 * buf.byteLength) await freshWorker();
    if (slot === 'high') state.workerHighBytes = Math.max(state.workerHighBytes, buf.byteLength);
    const r = await request({ type: 'load', slot, name: file.name, bytes: buf }, [buf]);
    if (slot === 'high') { state.files.high = file; onHigh(r.mesh, file.name); }
    else if (slot === 'low') { state.files.low = file; state.pair = null; onLow(r.mesh, file.name); }
    else onCageMesh(r.mesh, file.name);
  } catch (e) {
    setDrop(slot, file.name, e.message, 'error');
    setStatus(e.message, 'error');
  }
}

async function loadTestPair() {
  const which = $('testPair').value;
  cancelBake();
  setStatus('Making the test pair…', 'busy');
  try {
    const r = await request({ type: 'testPair', which, n: PAIR_N });
    state.files = { high: null, low: null };
    state.pair = which;
    $('upAxis').value = which === 'heightfield' ? 'z' : 'y';
    // Distances that reach each pair's high mesh: the heightfield rises up to
    // 12% of the quad's diagonal, the sphere 23% of the cube's past a face.
    $('front').value = which === 'heightfield' ? 15 : 30;
    $('back').value = 2;
    onHigh(r.high, which === 'heightfield' ? 'Analytic heightfield' : 'Sphere');
    onLow(r.low, which === 'heightfield' ? 'Quad' : 'Cube');
    $('highDrop').classList.add('has-file');
    $('lowDrop').classList.add('has-file');
  } catch (e) { setStatus(e.message, 'error'); }
}

function onHigh(mesh, name) {
  // The worker counts high meshes; with its generation that names this one for the GPU.
  state.high = { name, ...mesh, gpuKey: `${state.workerGen}:${mesh.serial}` };
  setDrop('high', meshLine(name, mesh), ...healthLine(mesh, false));
  invalidate();
  updateButtons();
  setStatus(`High mesh: ${count(mesh.triangles)} triangles; its BVH has ${count(mesh.info.nodes)} nodes, ${mesh.info.depth} deep.`);
  if (state.cage) validateCage(); // the inside test is against this mesh
}

function onLow(mesh, name) {
  state.low = { name, ...mesh };
  setDrop('low', meshLine(name, mesh), ...healthLine(mesh, true));
  dropCage();
  $('cageInput').disabled = false;
  const zUp = $('upAxis').value === 'z';
  if (preview && preview.available) { preview.setMesh(mesh.arrays, { zUp }); $('view3d').classList.add('is-ready'); }
  if (editor && editor.available) editor.setMesh(mesh.arrays, { zUp });
  for (const input of document.querySelectorAll('input[data-distance]')) syncRange(input);
  invalidate();
  updateButtons();
  const flipped = mesh.info.reversed ? ` ${count(mesh.info.reversed)} triangles are wound against their normals; their tangent frames follow the winding, as in any engine.` : '';
  setStatus(`Low mesh: ${count(mesh.triangles)} triangles, diagonal ${sig(mesh.info.diagonal)}.${flipped}`);
}

// ---------- cage ----------
function dropCage() {
  state.cage = null;
  state.cageSource = '';
  $('useCage').checked = false;
  $('cageDrop').classList.remove('has-file');
  setDrop('cage', 'The low mesh pushed out, same vertices', '');
  if (editor && editor.available) editor.setModel(null);
  updateCageUI('No cage yet: generate one, or load one above.');
}
function adoptCage(positions, source) {
  if (state.cage) state.cage.replace(positions);
  else {
    const a = state.low.arrays;
    state.cage = createCageModel({ positions: a.positions, smoothNormals: a.smoothNormals, diagonal: diagonal() }, positions);
    if (editor && editor.available) editor.setModel(state.cage);
  }
  state.cageSource = source;
  $('useCage').checked = true;
  if (editor && editor.available) editor.refresh();
  invalidate();
  updateCageUI(`${source}: validating…`);
  validateCage();
}
function onCageMesh(mesh, name) {
  setDrop('cage', meshLine(name, mesh), ...healthLine(mesh, true));
  $('cageDrop').classList.add('has-file');
  adoptCage(mesh.positions, name);
}
async function generateCage() {
  if (!state.low) return;
  const distance = +$('cageDistance').value / 100 * diagonal();
  try {
    const r = await request({ type: 'cage', op: 'generate', distance, relax: +$('cageRelax').value });
    adoptCage(r.positions, 'Generated');
  } catch (e) { setStatus(e.message, 'error'); }
}
let validateSeq = 0;
async function validateCage() {
  if (!state.cage) return;
  const seq = ++validateSeq, positions = state.cage.positions.slice();
  try {
    const r = await request({ type: 'cage', op: 'validate', positions, maxAngle: 75 }, [positions.buffer]);
    if (seq !== validateSeq) return;
    if (editor && editor.available) editor.setStatus(r.status);
    const worst = state.cage.groupStatus(r.status), tally = { ok: 0, inside: 0, tangential: 0, behind: 0 };
    for (const s of worst.values()) tally[['ok', 'inside', 'tangential', 'behind'][s]]++;
    const bad = [];
    if (tally.inside) bad.push(`${tally.inside} inside the high mesh`);
    if (tally.behind) bad.push(`${tally.behind} behind the low`);
    if (tally.tangential) bad.push(`${tally.tangential} leaning past 75°`);
    const total = worst.size;
    updateCageUI(bad.length ? `${state.cageSource}: ${bad.join(', ')} of ${count(total)} points.` : `${state.cageSource}: all ${count(total)} points valid.`, bad.length > 0);
  } catch (e) { setStatus(e.message, 'error'); }
}
let validateTimer = 0;
function cageEdited(final) {
  if (!/, edited$/.test(state.cageSource)) state.cageSource += ', edited';
  if (editor && editor.available) editor.setStatus(null);
  invalidate();
  updateCageUI(`${state.cageSource}: validating…`);
  clearTimeout(validateTimer);
  if (final) validateTimer = setTimeout(validateCage, 120);
  $('cageUndo').disabled = !(state.cage && state.cage.canUndo);
}
function updateCageUI(note, isError = false) {
  const has = !!state.cage;
  $('useCage').disabled = !has;
  $('cageValidate').disabled = !has;
  $('cageExport').disabled = !has;
  $('cageUndo').disabled = !(has && state.cage.canUndo);
  const n = $('cageNote');
  n.textContent = note;
  n.classList.toggle('is-error', isError);
}
async function exportCage() {
  if (!state.cage) return;
  try {
    const positions = state.cage.positions.slice();
    const r = await request({ type: 'cage', op: 'obj', positions }, [positions.buffer]);
    downloadBlob(new Blob([r.text], { type: 'text/plain' }), `${stem()}-cage.obj`);
  } catch (e) { setStatus(e.message, 'error'); }
}

// ---------- the GPU ----------
// Created on the first bake that needs it, and given the high mesh's BVH
// whenever it holds another one; null without WebGPU (the wasm then does all).
let gpuPromise = null;
async function gpuFor(high) {
  gpuPromise ??= createGpuBaker().catch((e) => { console.warn('WebGPU unavailable:', e); return null; });
  let gpu = await gpuPromise;
  if (gpu && gpu.lost) { gpuPromise = null; return gpuFor(high); }
  if (gpu && !gpu.hasHigh(high.gpuKey)) {
    setStatus('Uploading the high mesh to the GPU…', 'busy');
    try {
      const packed = await request({ type: 'packed' });
      gpu.setHigh(high.gpuKey, packed.nodes, packed.tris);
    } catch (e) { console.warn('WebGPU upload failed:', e); gpu = null; }
  }
  return gpu;
}

// ---------- bake ----------
function checkedMaps() {
  return Array.from(document.querySelectorAll('input[name="map"]:checked'), (el) => el.value);
}
function attenuation(id, fallback, min) {
  const v = parseFloat($(id).value);
  return Number.isFinite(v) ? Math.max(min, v) : fallback;
}
// The page's controls as bake-job.js params; distances are fractions of the diagonal.
function readParams() {
  const frac = (id) => +$(id).value / 100;
  return {
    width: +$('width').value, height: +$('height').value, aa: +radio('aa'), padding: +$('padding').value,
    maps: checkedMaps(),
    objectSpace: radio('space') === 'object', directx: radio('convention') === 'dx', units: false,
    front: frac('front'), back: frac('back'),
    smoothProjection: $('smoothProjection').checked, conservative: $('conservative').checked, ignoreBackface: $('ignoreBackface').checked,
    aoRays: +$('aoRays').value, aoUniform: radio('distribution') === 'uniform', aoCone: +$('aoCone').value,
    aoBias: frac('aoBias'), aoLimit: frac('aoLimit'),
    aoAtten: [attenuation('aoAtten0', 1, 1), attenuation('aoAtten1', 0, 0), attenuation('aoAtten2', 0, 0)],
    aoAllowFull: $('aoAllowFull').checked, seed: 0,
  };
}
function invalidate() {
  state.dirty = true;
  for (const b of document.querySelectorAll('#downloads button')) b.disabled = true;
  if (state.result) {
    $('mapStage').classList.add('is-stale');
    if (!state.baking) setStatus('Changed: press Bake.');
  }
}
function updateButtons() {
  const b = $('bake');
  b.disabled = !state.baking && !(state.high && state.low && checkedMaps().length);
  b.textContent = state.baking ? 'Cancel' : 'Bake';
  b.classList.toggle('btn-primary', !state.baking);
  b.classList.toggle('btn-secondary', state.baking);
  const hasLow = !!state.low;
  $('cageGenerate').disabled = !hasLow;
  $('cageEdit').disabled = !hasLow;
}

async function bake() {
  if (state.baking) {
    cancelBake();
    state.token++;
    state.baking = false;
    updateButtons();
    $('progress').value = 0;
    setStatus('Cancelled.');
    return;
  }
  if (!state.high || !state.low) return;
  const params = readParams();
  if (!params.maps.length) { setStatus('Tick a map to bake.', 'error'); return; }
  const useCage = $('useCage').checked && state.cage;
  const cage = useCage ? state.cage.positions.slice() : null;
  const dither = $('dither').checked;
  const token = ++state.token;
  cancelBake();
  state.baking = true;
  updateButtons();
  $('progress').value = 1;
  $('mapStage').classList.add('is-stale');
  const what = params.maps.map(m => LABEL[m]).join(', ');
  const cancelled = () => token !== state.token;
  // The hemisphere maps go to the GPU when there is one; the rest is wasm's.
  let gpu = null;
  if (params.maps.some(m => HEMISPHERE.includes(m))) {
    setStatus('Starting WebGPU…', 'busy');
    gpu = await gpuFor(state.high);
    if (cancelled()) return;
  }
  const backend = gpu ? 'WebGPU' : params.maps.some(m => HEMISPHERE.includes(m)) ? 'wasm, slow without WebGPU' : 'wasm';
  const t0 = performance.now();
  setStatus(`Baking ${what} · ${backend}`, 'busy');
  try {
    const res = await request({ type: 'bake', params, cage, dither, gpu: !!gpu }, cage ? [cage.buffer] : [], {
      onProgress: (m) => {
        if (cancelled()) return;
        const f = m.done / m.total;
        $('progress').value = Math.max(1, Math.round(f * 100));
        const s = (performance.now() - t0) / 1000, left = f > 0.02 ? s / f - s : 0;
        setStatus(`Baking ${what} · ${backend} · ${Math.round(f * 100)}%${left > 2 ? ` · about ${Math.ceil(left)} s left` : ''}`, 'busy');
      },
      // A strip's hemisphere maps; null back makes the worker fill it on the CPU.
      onStrip: async (m) => {
        let planes = null;
        try { planes = await gpu.strip(m, cancelled); }
        catch (e) { console.warn('WebGPU strip failed, finishing on the CPU:', e); gpuPromise = null; }
        state.worker.postMessage({ type: 'planes', jobId: m.jobId, planes }, planes ? [planes.buffer] : []);
      },
    });
    if (token !== state.token) return;
    state.result = { ...res, params, dither, cage: !!cage, lowName: state.low.name, backend };
    state.baking = false;
    showResult();
  } catch (e) {
    if (token !== state.token) return;
    state.baking = false;
    $('progress').value = 0;
    if (e.message !== 'cancelled' && e.message !== 'restarted') setStatus(e.message, 'error');
  } finally {
    if (token === state.token) updateButtons();
  }
}

function showResult() {
  const r = state.result;
  state.dirty = false;
  const baked = Object.keys(r.maps);
  for (const input of document.querySelectorAll('input[name="mapView"]')) input.disabled = !baked.includes(input.value);
  if (!baked.includes(radio('mapView'))) document.querySelector(`input[name="mapView"][value="${baked[0]}"]`).checked = true;
  drawMap();
  drawCoverage();
  $('mapStage').classList.add('is-ready');
  $('mapStage').classList.remove('is-stale');
  for (const b of document.querySelectorAll('#downloads button')) b.disabled = !baked.includes(b.dataset.map);
  $('progress').value = 100;
  setTimeout(() => { if (!state.dirty && !state.baking) $('progress').value = 0; }, 500);
  const s = r.stats, texels = r.width * r.height;
  const missed = s.texelsMissed ? ` · ${count(s.texelsMissed)} texels missed (${(100 * s.texelsMissed / texels).toFixed(1)}%)` : '';
  const overlaps = s.overlaps ? ` · ${count(s.overlaps)} overlapping UV samples` : '';
  setStatus(`Done in ${r.elapsed.toFixed(1)} s · ${r.backend}${missed}${overlaps}`, s.texelsHit ? '' : 'error');
  if (!s.texelsHit) setStatus('Nothing hit: check the UVs, raise the distances or use a cage.', 'error');
  $('bakeInfo').textContent = `${r.width}×${r.height} · ${rate(s.rays / Math.max(r.elapsed, 1e-3))} rays/s`;
  updatePreviewMaps();
}

// The map picked in the tabs, as RGBA.
function mapRGBA(m, w, h) {
  const n = w * h, rgba = new Uint8ClampedArray(n * 4), src = m.u8;
  if (m.channels === 1) for (let i = 0; i < n; i++) { const v = src[i]; rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; }
  else for (let i = 0; i < n; i++) { rgba[i * 4] = src[i * 3]; rgba[i * 4 + 1] = src[i * 3 + 1]; rgba[i * 4 + 2] = src[i * 3 + 2]; rgba[i * 4 + 3] = 255; }
  return new ImageData(rgba, w, h);
}
function drawMap() {
  const r = state.result;
  if (!r) return;
  const m = r.maps[radio('mapView')];
  if (!m) return;
  const c = $('mapCanvas');
  c.width = r.width; c.height = r.height;
  c.getContext('2d').putImageData(mapRGBA(m, r.width, r.height), 0, 0);
}
// Outside every UV island: veiled; rays that found nothing: --error.
function drawCoverage() {
  const r = state.result, cov = r.coverage, n = r.width * r.height;
  const veil = tokenRGB('--bg'), miss = tokenRGB('--error');
  const rgba = new Uint8ClampedArray(n * 4);
  const OUT = COVERAGE.indexOf('outside'), MISS = COVERAGE.indexOf('missed');
  for (let i = 0; i < n; i++) {
    const c = cov[i];
    if (c === OUT) { rgba.set(veil, i * 4); rgba[i * 4 + 3] = 170; }
    else if (c === MISS) { rgba.set(miss, i * 4); rgba[i * 4 + 3] = 255; }
  }
  const c = $('missCanvas');
  c.width = r.width; c.height = r.height;
  c.getContext('2d').putImageData(new ImageData(rgba, r.width, r.height), 0, 0);
}

// ---------- preview ----------
function mapFor(name) {
  const r = state.result;
  const m = r && r.maps[name];
  return m ? { w: r.width, h: r.height, channels: m.channels, u8: m.u8 } : null;
}
function updatePreviewMaps() {
  if (!preview || !preview.available || !state.result) return;
  const p = state.result.params;
  preview.setMaps({
    normal: mapFor('normal'), ao: $('previewAO').checked ? mapFor('ao') : null, view: mapFor(radio('mapView')),
    objectSpace: p.objectSpace, directx: p.directx,
  });
}
function renderPreview() {
  if (preview && preview.available) preview.render({ roughness: +$('roughness').value, light: +$('light').value, texture: radio('shading') === 'texture' });
}
function render3d() {
  renderPreview();
  if (editor && editor.available) editor.render();
}

// ---------- downloads ----------
function stem() {
  const name = state.result ? state.result.lowName : state.low ? state.low.name : 'bake';
  return name.replace(/\.[^.]+$/, '').replace(/\s+/g, '-').toLowerCase() || 'bake';
}
async function download(name) {
  const r = state.result;
  if (!r || !r.maps[name]) return;
  const m = r.maps[name], bits = +$('bits').value;
  setStatus(`Encoding ${LABEL[name]} PNG…`, 'busy');
  const parts = bits === 16 ? await encodePNG16(r.width, r.height, CHANNELS[name], m.u16) : await encodePNG8(r.width, r.height, CHANNELS[name], m.u8);
  downloadBlob(new Blob(parts, { type: 'image/png' }), `${stem()}-${name}.png`);
  setStatus(`${LABEL[name][0].toUpperCase()}${LABEL[name].slice(1)} PNG saved (${bits}-bit).`);
}

// ---------- wiring ----------
function distance(decimals, { zero = '', signed = false } = {}) {
  return (v) => {
    if (v === 0 && zero) return zero;
    const pct = `${signed && v > 0 ? '+' : ''}${v.toFixed(decimals)}%`;
    return diagonal() ? `${pct} · ${signed && v > 0 ? '+' : ''}${sig(v / 100 * diagonal())}` : pct;
  };
}
initRanges(document, {
  front: distance(1), back: distance(1), cageDistance: distance(1),
  aoBias: distance(2), aoLimit: distance(1, { zero: 'whole scene' }), cageInflate: distance(2, { signed: true }),
});
ensureWorker(); // bake.wasm starts downloading now

for (const slot of ['high', 'low', 'cage']) {
  $(`${slot}Input`).addEventListener('change', (e) => { loadMesh(slot, e.target.files[0]); e.target.value = ''; });
  setupDrop($(`${slot}Drop`), (file) => loadMesh(slot, file));
}
$('loadTestPair').addEventListener('click', loadTestPair);

// Every control the bake reads makes the last result stale.
const bakeControls = ['front', 'back', 'smoothProjection', 'conservative', 'ignoreBackface', 'useCage', 'aoRays', 'aoCone', 'aoBias',
  'aoLimit', 'aoAtten0', 'aoAtten1', 'aoAtten2', 'aoAllowFull', 'width', 'height', 'padding', 'dither'];
for (const id of bakeControls) $(id).addEventListener(/^(range|number)$/.test($(id).type) ? 'input' : 'change', invalidate);
for (const name of ['space', 'convention', 'distribution', 'aa']) {
  for (const r of document.querySelectorAll(`input[name="${name}"]`)) r.addEventListener('change', invalidate);
}
for (const c of document.querySelectorAll('input[name="map"]')) c.addEventListener('change', () => { invalidate(); updateButtons(); });
$('bits').addEventListener('change', () => { $('dither').disabled = $('bits').value === '16'; });
$('bake').addEventListener('click', bake);
for (const b of document.querySelectorAll('#downloads button')) b.addEventListener('click', () => download(b.dataset.map));

for (const r of document.querySelectorAll('input[name="mapView"]')) r.addEventListener('change', () => { drawMap(); updatePreviewMaps(); });

$('cageGenerate').addEventListener('click', generateCage);
$('cageValidate').addEventListener('click', validateCage);
$('cageExport').addEventListener('click', exportCage);
$('cageEdit').addEventListener('click', () => {
  document.querySelector('input[name="view3d"][value="cage"]').checked = true;
  if (!state.cage) generateCage();
  requestAnimationFrame(render3d);
});
$('cageSelectAll').addEventListener('click', () => {
  if (!state.cage) return;
  for (const r of state.cage.reps) state.cage.selection.add(r);
  editor.refresh();
});
$('cageClear').addEventListener('click', () => { if (state.cage) { state.cage.selection.clear(); editor.refresh(); } });
function undoCage() {
  if (!state.cage || !state.cage.undo()) return;
  editor.refresh();
  cageEdited(true);
}
$('cageUndo').addEventListener('click', undoCage);
$('cageCanvas').addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undoCage(); }
});
for (const r of document.querySelectorAll('input[name="cageMode"]')) r.addEventListener('change', () => editor && editor.setMode(radio('cageMode')));
// Inflate springs back: while it is held, the cage is the snapshot pushed out by its value.
let inflateBase = null;
$('cageInflate').addEventListener('input', (e) => {
  if (!state.cage) return;
  if (!inflateBase) { inflateBase = state.cage.positions.slice(); state.cage.snapshot(); }
  state.cage.inflateFrom(inflateBase, +e.target.value / 100 * diagonal());
  editor.refresh();
  cageEdited(false);
});
$('cageInflate').addEventListener('change', (e) => {
  if (inflateBase) { inflateBase = null; cageEdited(true); }
  e.target.value = 0;
  syncRange(e.target);
});
if (editor && editor.available) {
  editor.onEdit = cageEdited;
  editor.onSelect = () => {};
}

for (const r of document.querySelectorAll('input[name="view3d"]')) r.addEventListener('change', () => requestAnimationFrame(render3d));
for (const r of document.querySelectorAll('input[name="shading"]')) r.addEventListener('change', renderPreview);
$('roughness').addEventListener('input', renderPreview);
$('light').addEventListener('input', renderPreview);
$('previewAO').addEventListener('change', updatePreviewMaps);
$('upAxis').addEventListener('change', () => {
  const z = $('upAxis').value === 'z';
  if (preview && preview.available) preview.setZUp(z);
  if (editor && editor.available) editor.setZUp(z);
});
new ResizeObserver(render3d).observe($('view3d'));
if (!preview || !preview.available) {
  $('view3dTitle').textContent = 'No WebGL2';
  $('view3dNote').textContent = 'This browser cannot draw the preview; baking still works.';
}
updateButtons();
renderPreview();
