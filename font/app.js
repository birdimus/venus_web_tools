import { resolve, parseRanges } from './lib/charset.js';
import { GLYPH_STRIDE, metricsObject } from './lib/font-job.js';
import { layoutJSON, exportBaseName, modeName, weightName, instanceNames } from './lib/layout.js';
import { encodePNG8 } from '../shared/png.js';
import { createTextPreview } from './preview-gl.js';
import { downloadBlob, setupDrop, initRanges, syncRange, tokenRGB } from '../shared/ui.js';

// ---------- state ----------
const $ = (id) => document.getElementById(id);
const INK = tokenRGB('--ink'); // the preview draws text in the UI's text colour
const state = {
  fileName: '', faceCount: 0, faceIndex: 0, metrics: null, names: null, weightAxis: null,
  cps: new Uint32Array(0), result: null, dirty: false,
  token: 0, coverageSeq: 0, worker: null, workerFontSize: 0, pending: new Map(), seq: 0,
};
let preview = null;
try { preview = createTextPreview($('previewCanvas')); } catch (_) { preview = null; }

function setStatus(text, isError = false) {
  const s = $('status');
  s.textContent = text;
  s.classList.toggle('is-error', isError);
}

// ---------- worker ----------
function ensureWorker() {
  if (state.worker) return state.worker;
  const w = new Worker(new URL('./font-worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (e) => {
    const msg = e.data, p = state.pending.get(msg.jobId);
    if (!p) return; // stale or cancelled job
    if (msg.type === 'progress') { if (p.onProgress) p.onProgress(msg); return; }
    state.pending.delete(msg.jobId);
    if (msg.type === 'error') p.reject(new Error(msg.message)); else p.resolve(msg);
  };
  w.onerror = (e) => {
    // A browser without module workers fails here with a syntax error.
    setStatus(`Worker error: ${e.message || 'could not start; a current browser is required'}`, true);
    for (const p of state.pending.values()) p.reject(new Error(e.message || 'worker error'));
    state.pending.clear();
  };
  return (state.worker = w);
}
function request(msg, transfers = [], { onProgress = null } = {}) {
  const worker = ensureWorker();
  const jobId = `${msg.type}-${++state.seq}`;
  return new Promise((resolve, reject) => {
    state.pending.set(jobId, { resolve, reject, onProgress });
    worker.postMessage({ ...msg, jobId }, transfers);
  });
}
function cancelGenerate() {
  if (state.worker) state.worker.postMessage({ type: 'cancel' });
  for (const [id, p] of state.pending) {
    if (id.startsWith('generate-')) { state.pending.delete(id); p.reject(new Error('cancelled')); }
  }
}

// ---------- font ----------
async function loadFont(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  const b = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const tag = String.fromCharCode(...b);
  if (tag === 'wOFF' || tag === 'wOF2') { setStatus('WOFF is not supported yet: convert to TTF or OTF first.', true); return; }
  const sfnt = b.length === 4 && b[0] === 0 && b[1] === 1 && b[2] === 0 && b[3] === 0;
  if (!(sfnt || tag === 'OTTO' || tag === 'true' || tag === 'ttcf')) { setStatus('Not a TrueType or OpenType font.', true); return; }
  // wasm memory never shrinks: a much smaller font gets a fresh worker.
  if (state.worker && state.workerFontSize >= 4 * buf.byteLength) {
    cancelGenerate(); state.worker.terminate(); state.worker = null; state.pending.clear(); state.workerFontSize = 0;
  }
  state.workerFontSize = Math.max(state.workerFontSize, buf.byteLength);
  cancelGenerate();
  invalidate();
  state.fileName = file.name;
  $('fileName').textContent = file.name;
  setStatus('Opening font…');
  try {
    onOpened(await request({ type: 'open', bytes: buf, faceIndex: 0 }, [buf]));
  } catch (e) { setStatus(`Error: ${e.message}`, true); }
}
async function switchFace(index) {
  cancelGenerate();
  invalidate();
  try { onOpened(await request({ type: 'open', bytes: null, faceIndex: index })); } catch (e) { setStatus(`Error: ${e.message}`, true); }
}
function onOpened(r) {
  state.faceCount = r.faceCount; state.faceIndex = r.faceIndex; state.metrics = r.metrics; state.names = r.names;
  state.weightAxis = r.weight;
  const m = metricsObject(r.metrics);
  $('metaFamily').textContent = r.names.family || '—';
  // A variable face's weight: the slider snaps to the named weights (the
  // hundreds) inside its axis and starts at the one nearest its default; an axis
  // too narrow to hold two of them gets every whole value instead.
  const wt = $('weight'), a = r.weight;
  $('weightRow').hidden = !a;
  if (a) {
    const lo = Math.ceil(a.min / 100) * 100, hi = Math.floor(a.max / 100) * 100, snap = hi > lo;
    wt.step = snap ? '100' : '1';
    wt.min = String(snap ? lo : Math.ceil(a.min)); wt.max = String(snap ? hi : Math.floor(a.max));
    wt.value = String(snap ? Math.min(hi, Math.max(lo, Math.round(a.default / 100) * 100)) : Math.round(a.default));
    syncRange(wt);
  }
  showStyle();
  $('metaUpem').textContent = String(m.unitsPerEm);
  $('metaGlyphs').textContent = String(m.glyphCount);
  const face = $('face');
  face.replaceChildren();
  for (let i = 0; i < r.faceCount; i++) {
    const o = document.createElement('option');
    o.value = String(i);
    o.textContent = i === r.faceIndex ? `${i} · ${r.names.family} ${r.names.style}`.trim() : `Face ${i}`;
    face.appendChild(o);
  }
  face.value = String(r.faceIndex);
  $('faceRow').hidden = r.faceCount < 2;
  $('drop').classList.add('is-loaded');
  $('gen').disabled = false;
  setStatus(`${r.names.family || state.fileName} ${r.names.style || ''} loaded: ${m.glyphCount} glyphs${m.hasKern ? ', kerning' : ''}.`.replace('  ', ' '));
  updateCoverage();
}

// ---------- charset ----------
function checkedPresets() {
  return Array.from(document.querySelectorAll('input[name="preset"]:checked'), (el) => el.value);
}
let coverageTimer = 0;
function scheduleCoverage() { clearTimeout(coverageTimer); coverageTimer = setTimeout(updateCoverage, 150); }
async function updateCoverage() {
  state.cps = resolve(checkedPresets(), $('extraChars').value, parseRanges($('extraRanges').value));
  const n = state.cps.length, large = n > 5000 ? ' · large set, expect a long run' : '';
  if (!state.metrics) { $('coverage').textContent = `${n} code points · load a font to see its coverage`; return; }
  const seq = ++state.coverageSeq, copy = state.cps.slice();
  try {
    const r = await request({ type: 'coverage', cps: copy.buffer }, [copy.buffer]);
    if (seq !== state.coverageSeq) return;
    $('coverage').textContent = `${r.count} code points · ${r.missing} missing in this font${large}`;
  } catch (_) { /* the status line already shows worker errors */ }
}

// The weight to bake: 0 (the default instance) for a static face or the axis's own default.
function readWeight() {
  const a = state.weightAxis, w = +$('weight').value;
  return a && w !== Math.round(a.default) ? w : 0;
}
// "Style" names the instance the controls would bake.
function showStyle() {
  if (state.names) $('metaStyle').textContent = instanceNames(state.names, readWeight()).style || '—';
}
function weightLabel(v) {
  const name = weightName(v);
  return name.startsWith('Weight ') ? String(v) : `${v} · ${name}`;
}

// ---------- generate ----------
function readParams() {
  return {
    mode: +document.querySelector('input[name="mode"]:checked').value,
    pxPerEm: +$('emSize').value, pxRange: +$('pxRange').value,
    glyphPadding: +$('glyphPadding').value, atlasMax: +$('atlasMax').value,
    pot: $('pot').checked, upscale: +$('rasterFactor').value, curves: document.querySelector('input[name="outline"]:checked').value === 'curves', yOrigin: +$('yOrigin').value,
    weight: readWeight(),
  };
}
function invalidate() {
  state.dirty = true;
  for (const id of ['dlPng', 'dlJson', 'dlFont']) $(id).disabled = true;
  $('atlasStage').classList.add('is-stale');
  if (state.result && state.metrics) setStatus('Changed: press Generate.');
}
async function generate() {
  if (!state.metrics) return;
  const params = readParams(), cps = state.cps.slice();
  const token = ++state.token;
  cancelGenerate();
  $('progress').value = 4;
  $('atlasStage').classList.add('is-stale');
  setStatus('Generating…');
  try {
    const res = await request({ type: 'generate', params, cps: cps.buffer }, [cps.buffer], {
      onProgress: (m) => {
        if (token !== state.token) return;
        $('progress').value = Math.max(4, Math.round(m.done / m.total * 100));
        setStatus(`Generating… ${m.glyphsDone} of ${m.glyphCount} glyphs`);
      },
    });
    if (token !== state.token) return;
    // The job's metrics and names are the baked instance's.
    state.result = { ...res, params, names: instanceNames(state.names, params.weight), fileName: state.fileName };
    showResult();
  } catch (e) {
    if (token !== state.token) return;
    setStatus(`Error: ${e.message}`, true);
    $('progress').value = 0;
  }
}
function atlasSummary() {
  const r = state.result;
  return `${r.w}×${r.h} · ${r.channels} ch · ${modeName(r.params.mode).toUpperCase()} · ${r.params.curves ? 'curves' : `raster ${r.params.upscale}×`}`;
}
function showResult() {
  const r = state.result;
  state.dirty = false;
  drawAtlas();
  $('atlasStage').classList.add('is-ready');
  $('atlasStage').classList.remove('is-stale');
  const alphaTab = document.querySelector('input[name="atlasView"][value="alpha"]');
  alphaTab.disabled = r.channels !== 4;
  if (r.channels !== 4) document.querySelector('input[name="atlasView"][value="rgb"]').checked = true;
  $('dlPng').disabled = false;
  $('dlJson').disabled = false;
  $('dlFont').disabled = !r.venus;
  $('progress').value = 100;
  setTimeout(() => { if (!state.dirty) $('progress').value = 0; }, 500);
  setStatus(`Done in ${r.elapsed}s — ${r.glyphCount} glyphs, ${r.w}×${r.h}${r.kerningCount ? `, ${r.kerningCount} kerning pairs` : ''}${r.fallbacks ? `, ${r.fallbacks} by the raster path` : ''}.`);
  $('atlasInfo').textContent = atlasSummary();
  if (preview && preview.available) {
    preview.setAtlas(r.atlas, r.w, r.h, r.channels);
    preview.setGlyphs(r.glyphs, r.glyphCount, r.kerning, r.kerningCount, metricsObject(r.metrics), r.params.yOrigin);
    $('previewStage').classList.add('is-ready');
    renderPreview();
  } else {
    $('previewInfo').textContent = 'WebGL is unavailable: no text preview.';
  }
}
function drawAtlas() {
  const r = state.result;
  if (!r) return;
  const view = document.querySelector('input[name="atlasView"]:checked').value;
  const n = r.w * r.h, ch = r.channels, a = r.atlas, rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    let R, G, B;
    if (ch === 1) R = G = B = a[i];
    else if (view === 'alpha' && ch === 4) R = G = B = a[i * 4 + 3];
    else { R = a[i * ch]; G = a[i * ch + 1]; B = a[i * ch + 2]; }
    rgba[i * 4] = R; rgba[i * 4 + 1] = G; rgba[i * 4 + 2] = B; rgba[i * 4 + 3] = 255;
  }
  const c = $('atlasCanvas');
  c.width = r.w; c.height = r.h;
  c.getContext('2d').putImageData(new ImageData(rgba, r.w, r.h), 0, 0);
}
function hoverInfo(clientX, clientY) {
  const r = state.result;
  if (!r) return;
  const rect = $('atlasCanvas').getBoundingClientRect();
  const x = (clientX - rect.left) / rect.width * r.w, y = (clientY - rect.top) / rect.height * r.h;
  const g = r.glyphs, top = r.params.yOrigin === 1;
  for (let i = 0; i < r.glyphCount; i++) {
    const o = i * GLYPH_STRIDE;
    if (g[o + 7] === g[o + 9]) continue; // no box
    const l = g[o + 7] - 0.5, rr = g[o + 9] + 0.5;
    const t = top ? g[o + 10] - 0.5 : r.h - g[o + 10] - 0.5, b = top ? g[o + 8] + 0.5 : r.h - g[o + 8] + 0.5;
    if (x >= l && x < rr && y >= t && y < b) {
      const cp = g[o];
      $('atlasInfo').textContent = `U+${cp.toString(16).toUpperCase().padStart(4, '0')} "${String.fromCodePoint(cp)}" · ${Math.round(rr - l)}×${Math.round(b - t)} px`;
      return;
    }
  }
  $('atlasInfo').textContent = atlasSummary();
}

// ---------- preview ----------
function renderPreview() {
  if (!preview || !preview.available || !state.result) return;
  const r = state.result;
  const opts = { text: $('previewText').value, px: +$('previewPx').value, pxRange: r.params.pxRange, pxPerEm: r.params.pxPerEm, ink: INK };
  let info = preview.render(opts);
  // The stage grows to fit the wrapped rows: --content-h is its min-height, the
  // one inline style here (as --range-fill is the sliders'). The rows depend on
  // the width alone, so the second render lays out the same rows, taller.
  const stage = $('previewStage'), h = `${info.height}px`;
  if (stage.style.getPropertyValue('--content-h') !== h) { stage.style.setProperty('--content-h', h); info = preview.render(opts); }
  $('previewInfo').textContent = info.tooBig
    ? 'The atlas exceeds this GPU’s texture size.'
    : `screenPxRange ${info.screenPxRange.toFixed(2)}${info.missing ? ` · ${info.missing} character${info.missing > 1 ? 's' : ''} not in the atlas` : ''}`;
}

// ---------- downloads ----------
function baseName() {
  const r = state.result;
  return exportBaseName(r.names.family, r.names.style, r.fileName, r.params.mode, r.params.pxPerEm);
}
async function downloadPng() {
  const r = state.result;
  if (!r) return;
  setStatus('Encoding PNG…');
  const parts = await encodePNG8(r.w, r.h, r.channels, r.atlas);
  downloadBlob(new Blob(parts, { type: 'image/png' }), `${baseName()}.png`);
  setStatus('PNG saved.');
}
function downloadJson() {
  const r = state.result;
  if (!r) return;
  downloadBlob(new Blob([layoutJSON(r, r.params, r.metrics, r.names)], { type: 'application/json' }), `${baseName()}.json`);
}
function downloadFont() {
  const r = state.result;
  if (!r || !r.venus) return;
  const stem = r.names.family ? `${r.names.family}-${r.names.style || 'Regular'}`.replace(/\s+/g, '') : r.fileName.replace(/\.[^.]+$/, '');
  downloadBlob(new Blob([r.venus], { type: 'application/octet-stream' }), `${stem}.font`);
}

// ---------- wiring ----------
initRanges(document, { weight: weightLabel });
for (const id of ['emSize', 'pxRange', 'glyphPadding']) $(id).addEventListener('input', invalidate);
$('weight').addEventListener('input', () => { invalidate(); showStyle(); });
for (const id of ['rasterFactor', 'atlasMax', 'yOrigin']) $(id).addEventListener('change', invalidate);
for (const r of document.querySelectorAll('input[name="outline"]')) r.addEventListener('change', invalidate);
$('pot').addEventListener('change', invalidate);
for (const r of document.querySelectorAll('input[name="mode"]')) r.addEventListener('change', invalidate);
for (const c of document.querySelectorAll('input[name="preset"]')) c.addEventListener('change', () => { invalidate(); scheduleCoverage(); });
$('extraChars').addEventListener('input', () => { invalidate(); scheduleCoverage(); });
$('extraRanges').addEventListener('input', () => { invalidate(); scheduleCoverage(); });
for (const r of document.querySelectorAll('input[name="atlasView"]')) r.addEventListener('change', drawAtlas);
$('gen').addEventListener('click', generate);
$('dlPng').addEventListener('click', downloadPng);
$('dlJson').addEventListener('click', downloadJson);
$('dlFont').addEventListener('click', downloadFont);
$('file').addEventListener('change', (e) => loadFont(e.target.files[0]));
setupDrop($('drop'), loadFont);
$('face').addEventListener('change', (e) => switchFace(+e.target.value));
let hoverRaf = 0;
$('atlasCanvas').addEventListener('pointermove', (e) => {
  const { clientX, clientY } = e;
  if (hoverRaf) return;
  hoverRaf = requestAnimationFrame(() => { hoverRaf = 0; hoverInfo(clientX, clientY); });
});
$('atlasCanvas').addEventListener('pointerleave', () => { if (state.result) $('atlasInfo').textContent = atlasSummary(); });
$('previewText').addEventListener('input', renderPreview);
$('previewPx').addEventListener('input', renderPreview);
new ResizeObserver(() => renderPreview()).observe($('previewStage'));
// Start from what the controls hold (the browser may have restored them).
updateCoverage();
