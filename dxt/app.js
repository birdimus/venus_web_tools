// BCn Texture Exporter page: state, source slots, channel-mapping UI, preview
// and export wiring. Packing, mips, DDS and the view math live in ./lib
// (DOM-free); BCn encode/decode runs in ./bcn-worker.js.
import { clamp, formatBytes, sanitizeName } from './lib/util.js';
import { FORMATS } from './lib/formats.js';
import { CHANNELS, SOURCE_LETTERS, CHANNEL_LABELS, PRESETS, defaultMappings, presetMappings, guessSpace, packChannels } from './lib/pack.js';
import { buildMipLevels } from './lib/mips.js';
import { buildDDS, estimateDDSSize } from './lib/dds.js';
import { renderView, computePSNR, formatPSNR } from './lib/views.js';
import { downloadBlob } from '../shared/ui.js';

const MAX_SIZE = 16384;
const PACK_DEBOUNCE_MS = 20;

const state = {
  sources: SOURCE_LETTERS.map(() => null),
  mappings: defaultMappings(),
  width: 1024, height: 1024, packed: null, decoded: null, view: 'packed', dirty: true,
  busy: false, renderTimer: null,
};

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];
const sourceStack = $('#sourceStack');
const mappingList = $('#mappingList');
const previewCanvas = $('#previewCanvas');
const previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
const resizeCache = new Map();
let toastTimer;

const currentFormat = () => +$('#formatSelect').value;

function toast(message, error = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', error);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function escapeHtml(s) { return String(s).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c])); }

// ---------- source slots ----------
function renderSourceCards() {
  const roles = PRESETS[$('#presetSelect').value].roles;
  sourceStack.innerHTML = SOURCE_LETTERS.map((letter, i) => {
    const src = state.sources[i];
    return `<article class="source-card" data-slot="${i}">
      <div class="source-thumb">${src ? `<img src="${src.url}" alt="${escapeHtml(src.name)} thumbnail">` : letter}</div>
      <div class="source-meta">
        <div class="source-top"><span class="source-name">${src ? escapeHtml(src.name) : `Slot ${letter}`}</span><span class="slot-role">${escapeHtml(roles[i])}</span></div>
        <div class="source-actions">
          ${src ? `<select class="source-space" aria-label="Slot ${letter} color space"><option value="linear" ${src.space === 'linear' ? 'selected' : ''}>Data · linear</option><option value="srgb" ${src.space === 'srgb' ? 'selected' : ''}>Color · sRGB</option></select>` : `<label class="load-label" for="sourceInput${i}" role="button" tabindex="0">Choose image</label>`}
          ${src ? `<button type="button" class="remove-source" aria-label="Remove slot ${letter}">×</button>` : `<span></span>`}
        </div>
      </div>
      <input class="source-input" id="sourceInput${i}" type="file" accept="image/png,image/jpeg,image/webp,image/gif" />
    </article>`;
  }).join('');
  $$('.source-card').forEach(card => {
    const slot = +card.dataset.slot;
    const input = card.querySelector('input[type=file]');
    input.addEventListener('change', e => e.target.files[0] && loadSource(slot, e.target.files[0]));
    card.querySelector('.load-label')?.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    card.addEventListener('dragover', e => { e.preventDefault(); card.classList.add('drag'); });
    card.addEventListener('dragleave', () => card.classList.remove('drag'));
    card.addEventListener('drop', e => { e.preventDefault(); card.classList.remove('drag'); const f = e.dataTransfer.files[0]; if (f) loadSource(slot, f); });
    card.querySelector('.remove-source')?.addEventListener('click', () => removeSource(slot));
    card.querySelector('.source-space')?.addEventListener('change', e => { state.sources[slot].space = e.target.value; updateSpaceSuggestion(); });
  });
}

async function bitmapFromFile(file) {
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    const url = URL.createObjectURL(file);
    try { const img = new Image(); img.src = url; await img.decode(); return await createImageBitmap(img); }
    finally { URL.revokeObjectURL(url); }
  }
}

async function loadSource(slot, file) {
  if (!file.type.startsWith('image/')) { toast('Choose a PNG, JPEG, WebP, or GIF image.', true); return; }
  try {
    const bitmap = await bitmapFromFile(file);
    const c = document.createElement('canvas'); c.width = bitmap.width; c.height = bitmap.height;
    const cx = c.getContext('2d', { willReadFrequently: true }); cx.drawImage(bitmap, 0, 0);
    const data = cx.getImageData(0, 0, c.width, c.height);
    bitmap.close?.();
    const old = state.sources[slot]; if (old?.url) URL.revokeObjectURL(old.url);
    const url = URL.createObjectURL(file);
    state.sources[slot] = { name: file.name, w: c.width, h: c.height, data, space: guessSpace(file.name), url };
    resizeCache.clear();
    if (state.sources.filter(Boolean).length === 1) { state.width = c.width; state.height = c.height; syncSizeInputs(); }
    renderSourceCards(); updateMatchButton(); markDirty();
    toast(`Loaded ${file.name} · ${c.width}×${c.height}`);
  } catch (err) { toast(`Could not read that image: ${err.message}`, true); }
}

function removeSource(slot) {
  const src = state.sources[slot]; if (src?.url) URL.revokeObjectURL(src.url);
  state.sources[slot] = null; resizeCache.clear(); renderSourceCards(); updateMatchButton(); markDirty();
}
function updateMatchButton() { $('#matchFirstBtn').disabled = !state.sources.some(Boolean); }
function syncSizeInputs() { $('#outWidth').value = state.width; $('#outHeight').value = state.height; $('#sizeHint').textContent = `${state.width} × ${state.height}`; }

// ---------- channel mappings ----------
function renderMappings() {
  mappingList.innerHTML = CHANNELS.map((letter, i) => {
    const m = state.mappings[i];
    return `<article class="channel-card" data-channel="${i}">
      <div class="channel-main">
        <div class="channel-id ${letter.toLowerCase()}">${letter}</div>
        <select class="chan-source" aria-label="Output ${letter} source">
          ${SOURCE_LETTERS.map(s => `<option value="${s}" ${m.source === s ? 'selected' : ''}>Source ${s}</option>`).join('')}
          <option value="CONST" ${m.source === 'CONST' ? 'selected' : ''}>Constant</option>
        </select>
        <select class="chan-value" aria-label="Output ${letter} input channel">
          ${Object.keys(CHANNEL_LABELS).map(ch => `<option value="${ch}" ${m.channel === ch ? 'selected' : ''}>${CHANNEL_LABELS[ch]}</option>`).join('')}
        </select>
        <label class="invert-wrap"><input type="checkbox" class="chan-invert" ${m.invert ? 'checked' : ''}> Invert</label>
      </div>
      <div class="adjust-grid">
        ${rangeMarkup(`${letter} black`, 'Black', 'black', 0, 254, 1, m.black, String(Math.round(m.black)))}
        ${rangeMarkup(`${letter} white`, 'White', 'white', 1, 255, 1, m.white, String(Math.round(m.white)))}
        ${rangeMarkup(`${letter} gamma`, 'Gamma', 'gamma', .2, 3, .01, m.gamma, m.gamma.toFixed(2))}
      </div>
    </article>`;
  }).join('');
  $$('.channel-card').forEach(card => {
    const i = +card.dataset.channel;
    card.querySelector('.chan-source').addEventListener('change', e => { state.mappings[i].source = e.target.value; setCustom(); markDirty(); });
    card.querySelector('.chan-value').addEventListener('change', e => { state.mappings[i].channel = e.target.value; setCustom(); markDirty(); });
    card.querySelector('.chan-invert').addEventListener('change', e => { state.mappings[i].invert = e.target.checked; setCustom(); markDirty(); });
    card.querySelectorAll('input[type=range]').forEach(input => input.addEventListener('input', e => {
      const key = e.target.dataset.key; let v = +e.target.value;
      if (key === 'black') v = Math.min(v, state.mappings[i].white - 1);
      if (key === 'white') v = Math.max(v, state.mappings[i].black + 1);
      state.mappings[i][key] = v;
      e.target.closest('.mini-range').querySelector('output').value = key === 'gamma' ? v.toFixed(2) : Math.round(v);
      setCustom(); markDirty();
    }));
  });
}
function rangeMarkup(aria, label, key, min, max, step, value, display) { return `<div class="mini-range"><label>${label}</label><input type="range" aria-label="${aria}" data-key="${key}" min="${min}" max="${max}" step="${step}" value="${value}"><output>${display}</output></div>`; }
function setCustom() { $('#presetSelect').value = 'custom'; updatePresetBadge(); renderSourceCards(); }

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset.mappings) { updatePresetBadge(); renderSourceCards(); return; }
  state.mappings = presetMappings(name);
  $('#formatSelect').value = preset.format;
  if (preset.srgb === 'from-source-a') updateSpaceSuggestion();
  else $('#srgbCheck').checked = preset.srgb;
  renderMappings(); renderSourceCards(); updatePresetBadge(); updateFormatUI(); markDirty();
}
function updatePresetBadge() {
  const [code, label] = PRESETS[$('#presetSelect').value].badge;
  $('#presetCode').textContent = code; $('#presetLabel').textContent = label;
}

// ---------- packing ----------
function resizedSource(slot, w, h) {
  const src = state.sources[slot]; if (!src) return null;
  const key = `${slot}:${w}x${h}:${src.name}`; if (resizeCache.has(key)) return resizeCache.get(key);
  if (src.w === w && src.h === h) { resizeCache.set(key, src.data.data); return src.data.data; }
  const a = document.createElement('canvas'); a.width = src.w; a.height = src.h; a.getContext('2d').putImageData(src.data, 0, 0);
  const b = document.createElement('canvas'); b.width = w; b.height = h;
  const bx = b.getContext('2d', { willReadFrequently: true }); bx.imageSmoothingEnabled = true; bx.imageSmoothingQuality = 'high'; bx.drawImage(a, 0, 0, w, h);
  const data = bx.getImageData(0, 0, w, h).data; resizeCache.set(key, data); return data;
}

function packNow() {
  if (!state.sources.some(Boolean)) { state.packed = null; state.decoded = null; drawPreview(); updateUI(); return; }
  const w = state.width, h = state.height;
  const resized = SOURCE_LETTERS.map((_, i) => resizedSource(i, w, h));
  state.packed = { w, h, data: packChannels(resized, state.mappings, w, h) };
  state.decoded = null; state.dirty = false;
  drawPreview(); updateUI();
}
function markDirty() { state.dirty = true; state.decoded = null; clearTimeout(state.renderTimer); state.renderTimer = setTimeout(packNow, PACK_DEBOUNCE_MS); updateUI(); }

// ---------- preview ----------
function drawPreview() {
  const empty = $('#emptyPreview');
  if (!state.packed) { previewCanvas.width = 1; previewCanvas.height = 1; previewCtx.clearRect(0, 0, 1, 1); empty.style.display = 'grid'; $('#dimensionCaption').textContent = '—'; return; }
  empty.style.display = 'none';
  const { w, h, data } = state.packed; previewCanvas.width = w; previewCanvas.height = h;
  let shown = renderView(state.view, data, state.decoded, w, h);
  if (!shown) { state.view = 'packed'; syncTabs(); shown = renderView('packed', data, null, w, h); }
  previewCtx.putImageData(new ImageData(shown, w, h), 0, 0);
  $('#dimensionCaption').textContent = `${w} × ${h}`;
  const captions = { packed: 'PACKED RGBA', r: 'RED CHANNEL', g: 'GREEN CHANNEL', b: 'BLUE CHANNEL', a: 'ALPHA CHANNEL', decoded: `${FORMATS[currentFormat()].name} DECODED`, diff: 'ABSOLUTE ERROR × 6' };
  $('#viewCaption').textContent = captions[state.view]; $('#previewState').textContent = state.view;
}
function syncTabs() { $$('.preview-tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === state.view)); }

function updateUI() {
  const has = !!state.packed, loaded = state.sources.filter(Boolean).length;
  $('#statusDot').classList.toggle('ready', loaded > 0);
  $('#statusCopy').textContent = loaded ? `${loaded} source${loaded === 1 ? '' : 's'} · ${state.width}×${state.height}` : 'Waiting for a source texture';
  $('#packStatus').textContent = has ? 'Packed texture is current' : 'Load a source to render the packed texture';
  $('#previewCompressionBtn').disabled = !has || state.busy; $('#downloadDdsBtn').disabled = !has || state.busy; $('#downloadPngBtn').disabled = !has || state.busy;
  $('#rawMetric').textContent = has ? formatBytes(state.width * state.height * 4) : '—';
  updateEstimate();
}

function updateFormatUI() {
  const fmt = currentFormat(), info = FORMATS[fmt];
  $('#qualityLabel').style.opacity = fmt === 7 ? '1' : '.45'; $('#qualitySelect').disabled = fmt !== 7;
  const supportsSrgb = !!info.dxgiSrgb; $('#srgbCheck').disabled = !supportsSrgb; if (!supportsSrgb) $('#srgbCheck').checked = false;
  $('#formatNote').textContent = info.note + (supportsSrgb ? ' Use the sRGB tag only for color textures.' : ' Stored as linear UNORM.');
  state.decoded = null; if (['decoded', 'diff'].includes(state.view)) { state.view = 'packed'; syncTabs(); drawPreview(); }
  updateEstimate();
}
function updateSpaceSuggestion() {
  const name = $('#presetSelect').value;
  if (!FORMATS[currentFormat()]?.dxgiSrgb) return;
  if (name === 'passthrough' && state.sources[0]) $('#srgbCheck').checked = state.sources[0].space === 'srgb';
}
function updateEstimate() {
  if (!state.packed) { $('#bcnMetric').textContent = '—'; return; }
  $('#bcnMetric').textContent = formatBytes(estimateDDSSize(currentFormat(), state.width, state.height, $('#mipCheck').checked));
}

// ---------- BCn worker ----------
const worker = new Worker(new URL('./bcn-worker.js', import.meta.url), { type: 'module' });
const pendingJobs = new Map(); // jobId -> {resolve, reject}
let nextJob = 0;
worker.onmessage = e => {
  const msg = e.data, job = pendingJobs.get(msg.jobId); if (!job) return;
  if (msg.type === 'progress') { $('#progressBar').style.width = `${Math.max(6, msg.done / msg.total * 100)}%`; return; }
  pendingJobs.delete(msg.jobId);
  if (msg.type === 'result') job.resolve(msg);
  else if (msg.type === 'error') job.reject(new Error(msg.message));
};
worker.onerror = e => {
  for (const job of pendingJobs.values()) job.reject(new Error(e.message || 'Encoder worker failed'));
  pendingJobs.clear();
};

async function encodeLevels(includeMips, decodeBase) {
  const levels = buildMipLevels(state.packed.data, state.width, state.height, { mips: includeMips, srgb: $('#srgbCheck').checked });
  const fmt = currentFormat(), quality = +$('#qualitySelect').value;
  const jobId = `job-${++nextJob}`; state.busy = true; updateUI(); $('#progressBar').style.width = '4%';
  const payload = levels.map(l => ({ w: l.w, h: l.h, buffer: l.data.buffer }));
  const promise = new Promise((resolve, reject) => pendingJobs.set(jobId, { resolve, reject }));
  worker.postMessage({ jobId, fmt, quality, levels: payload, decodeBase }, payload.map(x => x.buffer));
  try { return await promise; } finally { state.busy = false; updateUI(); setTimeout(() => $('#progressBar').style.width = '0%', 500); }
}

async function buildCompressionPreview() {
  if (!state.packed) return;
  try {
    const result = await encodeLevels(false, true); state.decoded = new Uint8Array(result.decoded);
    $('#psnrMetric').textContent = formatPSNR(computePSNR(state.packed.data, state.decoded, state.width, state.height, currentFormat()));
    state.view = 'decoded'; syncTabs(); drawPreview(); toast(`${FORMATS[currentFormat()].name} preview ready`);
  } catch (err) { toast(`Compression failed: ${err.message}`, true); }
}

// ---------- export ----------
async function downloadDDS() {
  if (!state.packed) return;
  try {
    const include = $('#mipCheck').checked, result = await encodeLevels(include, false), fmt = currentFormat();
    const dds = buildDDS(result.encoded, fmt, state.width, state.height, result.encoded.length, $('#srgbCheck').checked);
    downloadBlob(new Blob([dds], { type: 'application/octet-stream' }), `${sanitizeName(state.sources.find(Boolean)?.name)}-${FORMATS[fmt].name.toLowerCase()}.dds`);
    toast(`DDS ready · ${formatBytes(dds.byteLength)} · ${result.encoded.length} mip${result.encoded.length === 1 ? '' : 's'}`);
  } catch (err) { toast(`DDS export failed: ${err.message}`, true); }
}
function downloadPNG() {
  if (!state.packed) return;
  const c = document.createElement('canvas'); c.width = state.width; c.height = state.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(state.packed.data), state.width, state.height), 0, 0);
  c.toBlob(blob => blob && downloadBlob(blob, `${sanitizeName(state.sources.find(Boolean)?.name)}-packed.png`), 'image/png');
}

function resetSession() {
  for (const s of state.sources) if (s?.url) URL.revokeObjectURL(s.url);
  state.sources = SOURCE_LETTERS.map(() => null); state.mappings = defaultMappings(); state.width = 1024; state.height = 1024; state.packed = null; state.decoded = null; state.view = 'packed'; resizeCache.clear();
  $('#presetSelect').value = 'custom'; $('#formatSelect').value = '7'; $('#qualitySelect').value = '1'; $('#srgbCheck').checked = false; $('#mipCheck').checked = true; $('#psnrMetric').textContent = '—';
  syncSizeInputs(); renderSourceCards(); renderMappings(); updatePresetBadge(); updateFormatUI(); syncTabs(); drawPreview(); updateMatchButton(); updateUI(); toast('Session cleared');
}

// ---------- wiring ----------
$('#presetSelect').addEventListener('change', e => applyPreset(e.target.value));
$('#formatSelect').addEventListener('change', () => { updateFormatUI(); markDirty(); });
$('#qualitySelect').addEventListener('change', () => { state.decoded = null; $('#psnrMetric').textContent = '—'; if (['decoded', 'diff'].includes(state.view)) { state.view = 'packed'; syncTabs(); drawPreview(); } });
$('#srgbCheck').addEventListener('change', updateEstimate); $('#mipCheck').addEventListener('change', updateEstimate);
$('#outWidth').addEventListener('change', e => { state.width = clamp(Math.round(+e.target.value || 1), 1, MAX_SIZE); syncSizeInputs(); resizeCache.clear(); markDirty(); });
$('#outHeight').addEventListener('change', e => { state.height = clamp(Math.round(+e.target.value || 1), 1, MAX_SIZE); syncSizeInputs(); resizeCache.clear(); markDirty(); });
$('#matchFirstBtn').addEventListener('click', () => { const s = state.sources.find(Boolean); if (s) { state.width = s.w; state.height = s.h; syncSizeInputs(); resizeCache.clear(); markDirty(); } });
$('#previewCompressionBtn').addEventListener('click', buildCompressionPreview); $('#downloadDdsBtn').addEventListener('click', downloadDDS); $('#downloadPngBtn').addEventListener('click', downloadPNG); $('#resetBtn').addEventListener('click', resetSession);
$$('.preview-tabs button').forEach(b => b.addEventListener('click', () => { if (['decoded', 'diff'].includes(b.dataset.view) && !state.decoded) { toast('Build a compression preview first.'); return; } state.view = b.dataset.view; syncTabs(); drawPreview(); }));

renderSourceCards(); renderMappings(); syncSizeInputs(); updatePresetBadge(); updateFormatUI(); updateMatchButton(); drawPreview(); updateUI();
