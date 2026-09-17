// BCn Texture Exporter page: state, source slots, channel-mapping controls,
// preview and export wiring. Packing, mips, DDS and the view math live in
// ./lib (DOM-free); BCn encode/decode runs in ./bcn-worker.js.
// The markup is static: this file only fills values in and toggles state.
import { clamp, formatBytes, sanitizeName } from './lib/util.js';
import { FORMATS } from './lib/formats.js';
import { SOURCE_LETTERS, PRESETS, defaultMappings, presetMappings, guessSpace, packChannels } from './lib/pack.js';
import { buildMipLevels } from './lib/mips.js';
import { buildDDS, estimateDDSSize } from './lib/dds.js';
import { renderView, computePSNR, formatPSNR, DIFF_GAIN } from './lib/views.js';
import { downloadBlob, initRanges, syncRange } from '../shared/ui.js';

const MAX_SIZE = 16384;
const PACK_DEBOUNCE_MS = 20;
const TOAST_MS = 2600;
const COMPRESSED_VIEWS = ['decoded', 'diff']; // need a compression preview

const state = {
  sources: SOURCE_LETTERS.map(() => null),   // {name, w, h, data: ImageData, space, url}
  mappings: defaultMappings(),
  width: 1024, height: 1024, packed: null, decoded: null, view: 'packed',
  busy: false, renderTimer: null,
};

const byId = (id) => document.getElementById(id);
const el = Object.fromEntries([
  'sourceStack', 'mappingList', 'previewStage', 'previewCanvas', 'toast', 'presetSelect', 'presetCode', 'presetLabel',
  'formatSelect', 'qualitySelect', 'srgbCheck', 'mipCheck', 'formatNote', 'outWidth', 'outHeight', 'sizeHint', 'matchFirstBtn',
  'statusDot', 'statusCopy', 'resetBtn', 'packStatus', 'previewState', 'viewCaption', 'dimensionCaption',
  'previewCompressionBtn', 'downloadDdsBtn', 'downloadPngBtn', 'progressBar', 'rawMetric', 'bcnMetric', 'psnrMetric',
].map(id => [id, byId(id)]));
const sourceCards = [...el.sourceStack.querySelectorAll('.source-card')];
const channelCards = [...el.mappingList.querySelectorAll('.channel-card')];
const viewRadios = [...document.querySelectorAll('input[name="view"]')];
const previewCtx = el.previewCanvas.getContext('2d', { willReadFrequently: true });
const resizeCache = new Map();
let toastTimer;

const currentFormat = () => +el.formatSelect.value;

function toast(message, error = false) {
  el.toast.textContent = message;
  el.toast.classList.toggle('is-error', error);
  el.toast.classList.add('is-show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-show'), TOAST_MS);
}

// ---------- source slots ----------
function updateSourceCard(slot) {
  const card = sourceCards[slot], src = state.sources[slot], img = card.querySelector('img');
  card.classList.toggle('has-file', !!src);
  card.querySelector('.source-name').textContent = src ? src.name : `Slot ${SOURCE_LETTERS[slot]}`;
  if (src) { img.src = src.url; card.querySelector('.source-space').value = src.space; }
  else img.removeAttribute('src');
}
// What each slot holds depends on the preset.
function updateRoles() {
  const roles = PRESETS[el.presetSelect.value].roles;
  sourceCards.forEach((card, i) => { card.querySelector('.slot-role').textContent = roles[i]; });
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
    state.sources[slot] = { name: file.name, w: c.width, h: c.height, data, space: guessSpace(file.name), url: URL.createObjectURL(file) };
    resizeCache.clear();
    if (state.sources.filter(Boolean).length === 1) { state.width = c.width; state.height = c.height; syncSizeInputs(); }
    updateSourceCard(slot); updateMatchButton(); markDirty();
    toast(`Loaded ${file.name} · ${c.width}×${c.height}`);
  } catch (err) { toast(`Could not read that image: ${err.message}`, true); }
}

function removeSource(slot) {
  const src = state.sources[slot]; if (src?.url) URL.revokeObjectURL(src.url);
  state.sources[slot] = null; resizeCache.clear(); updateSourceCard(slot); updateMatchButton(); markDirty();
}
function updateMatchButton() { el.matchFirstBtn.disabled = !state.sources.some(Boolean); }
function syncSizeInputs() { el.outWidth.value = state.width; el.outHeight.value = state.height; el.sizeHint.textContent = `${state.width} × ${state.height}`; }

// ---------- channel mappings ----------
// Push state.mappings into the (static) controls, e.g. after a preset or reset.
function syncMappingControls() {
  channelCards.forEach((card, i) => {
    const m = state.mappings[i];
    card.querySelector('.chan-source').value = m.source;
    card.querySelector('.chan-value').value = m.channel;
    card.querySelector('.chan-invert').checked = m.invert;
    for (const input of card.querySelectorAll('input[type="range"]')) { input.value = m[input.dataset.key]; syncRange(input); }
  });
}
// Any hand edit of a mapping leaves the preset.
function setCustom() { el.presetSelect.value = 'custom'; updatePresetBadge(); updateRoles(); }

function applyPreset(name) {
  const preset = PRESETS[name];
  updatePresetBadge(); updateRoles();
  if (!preset.mappings) return;
  state.mappings = presetMappings(name);
  el.formatSelect.value = preset.format;
  if (preset.srgb === 'from-source-a') updateSpaceSuggestion();
  else el.srgbCheck.checked = preset.srgb;
  syncMappingControls(); updateFormatUI(); markDirty();
}
function updatePresetBadge() {
  const [code, label] = PRESETS[el.presetSelect.value].badge;
  el.presetCode.textContent = code; el.presetLabel.textContent = label;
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
  if (!state.sources.some(Boolean)) { state.packed = null; setDecoded(null); drawPreview(); updateUI(); return; }
  const w = state.width, h = state.height;
  const resized = SOURCE_LETTERS.map((_, i) => resizedSource(i, w, h));
  state.packed = { w, h, data: packChannels(resized, state.mappings, w, h) };
  setDecoded(null);
  drawPreview(); updateUI();
}
// Anything that changes the packed pixels: repack soon, and drop the compression preview.
function markDirty() { setDecoded(null); clearTimeout(state.renderTimer); state.renderTimer = setTimeout(packNow, PACK_DEBOUNCE_MS); updateUI(); }

// ---------- preview ----------
// The BCn and Diff tabs exist only while a compression preview does.
function setDecoded(decoded) {
  state.decoded = decoded;
  for (const radio of viewRadios) if (COMPRESSED_VIEWS.includes(radio.value)) radio.disabled = !decoded;
  if (!decoded && COMPRESSED_VIEWS.includes(state.view)) setView('packed');
}
function setView(view) {
  state.view = view;
  for (const radio of viewRadios) radio.checked = radio.value === view;
}

function drawPreview() {
  el.previewStage.classList.toggle('is-ready', !!state.packed);
  if (!state.packed) { el.previewCanvas.width = 1; el.previewCanvas.height = 1; previewCtx.clearRect(0, 0, 1, 1); el.dimensionCaption.textContent = '—'; return; }
  const { w, h, data } = state.packed; el.previewCanvas.width = w; el.previewCanvas.height = h;
  let shown = renderView(state.view, data, state.decoded, w, h);
  if (!shown) { setView('packed'); shown = renderView('packed', data, null, w, h); }
  previewCtx.putImageData(new ImageData(shown, w, h), 0, 0);
  el.dimensionCaption.textContent = `${w} × ${h}`;
  const captions = { packed: 'PACKED RGBA', r: 'RED CHANNEL', g: 'GREEN CHANNEL', b: 'BLUE CHANNEL', a: 'ALPHA CHANNEL', decoded: `${FORMATS[currentFormat()].name} DECODED`, diff: `ABSOLUTE ERROR × ${DIFF_GAIN}` };
  el.viewCaption.textContent = captions[state.view]; el.previewState.textContent = state.view;
}

function updateUI() {
  const has = !!state.packed, loaded = state.sources.filter(Boolean).length;
  el.statusDot.classList.toggle('is-ready', loaded > 0);
  el.statusCopy.textContent = loaded ? `${loaded} source${loaded === 1 ? '' : 's'} · ${state.width}×${state.height}` : 'Waiting for a source texture';
  el.packStatus.textContent = has ? 'Packed texture is current' : 'Load a source to render the packed texture';
  el.previewCompressionBtn.disabled = !has || state.busy; el.downloadDdsBtn.disabled = !has || state.busy; el.downloadPngBtn.disabled = !has || state.busy;
  el.rawMetric.textContent = has ? formatBytes(state.width * state.height * 4) : '—';
  updateEstimate();
}

function updateFormatUI() {
  const fmt = currentFormat(), info = FORMATS[fmt];
  el.qualitySelect.disabled = fmt !== 7; // BC7 is the only format with a quality setting
  const supportsSrgb = !!info.dxgiSrgb; el.srgbCheck.disabled = !supportsSrgb; if (!supportsSrgb) el.srgbCheck.checked = false;
  el.formatNote.textContent = info.note + (supportsSrgb ? ' Use the sRGB tag only for color textures.' : ' Stored as linear UNORM.');
  const wasCompressedView = COMPRESSED_VIEWS.includes(state.view);
  setDecoded(null); if (wasCompressedView) drawPreview();
  updateEstimate();
}
function updateSpaceSuggestion() {
  if (!FORMATS[currentFormat()]?.dxgiSrgb) return;
  if (el.presetSelect.value === 'passthrough' && state.sources[0]) el.srgbCheck.checked = state.sources[0].space === 'srgb';
}
function updateEstimate() {
  el.bcnMetric.textContent = state.packed ? formatBytes(estimateDDSSize(currentFormat(), state.width, state.height, el.mipCheck.checked)) : '—';
}

// ---------- BCn worker ----------
const worker = new Worker(new URL('./bcn-worker.js', import.meta.url), { type: 'module' });
const pendingJobs = new Map(); // jobId -> {resolve, reject}
let nextJob = 0;
worker.onmessage = e => {
  const msg = e.data, job = pendingJobs.get(msg.jobId); if (!job) return;
  if (msg.type === 'progress') { el.progressBar.value = Math.max(6, msg.done / msg.total * 100); return; }
  pendingJobs.delete(msg.jobId);
  if (msg.type === 'result') job.resolve(msg);
  else if (msg.type === 'error') job.reject(new Error(msg.message));
};
worker.onerror = e => {
  for (const job of pendingJobs.values()) job.reject(new Error(e.message || 'Encoder worker failed'));
  pendingJobs.clear();
};

async function encodeLevels(includeMips, decodeBase) {
  const levels = buildMipLevels(state.packed.data, state.width, state.height, { mips: includeMips, srgb: el.srgbCheck.checked });
  const fmt = currentFormat(), quality = +el.qualitySelect.value;
  const jobId = `job-${++nextJob}`; state.busy = true; updateUI(); el.progressBar.value = 4;
  const payload = levels.map(l => ({ w: l.w, h: l.h, buffer: l.data.buffer }));
  const promise = new Promise((resolve, reject) => pendingJobs.set(jobId, { resolve, reject }));
  worker.postMessage({ jobId, fmt, quality, levels: payload, decodeBase }, payload.map(x => x.buffer));
  try { return await promise; } finally { state.busy = false; updateUI(); setTimeout(() => { el.progressBar.value = 0; }, 500); }
}

async function buildCompressionPreview() {
  if (!state.packed) return;
  try {
    const result = await encodeLevels(false, true);
    setDecoded(new Uint8Array(result.decoded));
    el.psnrMetric.textContent = formatPSNR(computePSNR(state.packed.data, state.decoded, state.width, state.height, currentFormat()));
    setView('decoded'); drawPreview(); toast(`${FORMATS[currentFormat()].name} preview ready`);
  } catch (err) { toast(`Compression failed: ${err.message}`, true); }
}

// ---------- export ----------
const exportName = () => sanitizeName(state.sources.find(Boolean)?.name);

async function downloadDDS() {
  if (!state.packed) return;
  try {
    const result = await encodeLevels(el.mipCheck.checked, false), fmt = currentFormat();
    const dds = buildDDS(result.encoded, fmt, state.width, state.height, result.encoded.length, el.srgbCheck.checked);
    downloadBlob(new Blob([dds], { type: 'application/octet-stream' }), `${exportName()}-${FORMATS[fmt].name.toLowerCase()}.dds`);
    toast(`DDS ready · ${formatBytes(dds.byteLength)} · ${result.encoded.length} mip${result.encoded.length === 1 ? '' : 's'}`);
  } catch (err) { toast(`DDS export failed: ${err.message}`, true); }
}
function downloadPNG() {
  if (!state.packed) return;
  const c = document.createElement('canvas'); c.width = state.width; c.height = state.height;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(state.packed.data), state.width, state.height), 0, 0);
  c.toBlob(blob => blob && downloadBlob(blob, `${exportName()}-packed.png`), 'image/png');
}

function resetSession() {
  for (const s of state.sources) if (s?.url) URL.revokeObjectURL(s.url);
  state.sources = SOURCE_LETTERS.map(() => null); state.mappings = defaultMappings(); state.width = 1024; state.height = 1024; state.packed = null; resizeCache.clear();
  el.presetSelect.value = 'custom'; el.formatSelect.value = '7'; el.qualitySelect.value = '1'; el.srgbCheck.checked = false; el.mipCheck.checked = true; el.psnrMetric.textContent = '—';
  setDecoded(null); setView('packed');
  sourceCards.forEach((_, i) => updateSourceCard(i));
  syncSizeInputs(); syncMappingControls(); updatePresetBadge(); updateRoles(); updateFormatUI(); drawPreview(); updateMatchButton(); updateUI(); toast('Session cleared');
}

// ---------- wiring ----------
initRanges(document);

const slotOf = (node) => { const card = node.closest?.('.source-card'); return card ? +card.dataset.slot : -1; };
el.sourceStack.addEventListener('change', e => {
  const slot = slotOf(e.target); if (slot < 0) return;
  if (e.target.type === 'file') { if (e.target.files[0]) loadSource(slot, e.target.files[0]); e.target.value = ''; }
  else if (e.target.classList.contains('source-space')) { state.sources[slot].space = e.target.value; updateSpaceSuggestion(); }
});
el.sourceStack.addEventListener('click', e => { if (e.target.closest('.source-remove')) removeSource(slotOf(e.target)); });
el.sourceStack.addEventListener('dragover', e => { const card = e.target.closest('.source-card'); if (card) { e.preventDefault(); card.classList.add('is-drag'); } });
el.sourceStack.addEventListener('dragleave', e => e.target.closest('.source-card')?.classList.remove('is-drag'));
el.sourceStack.addEventListener('drop', e => {
  const card = e.target.closest('.source-card'); if (!card) return;
  e.preventDefault(); card.classList.remove('is-drag');
  const file = e.dataTransfer.files[0]; if (file) loadSource(+card.dataset.slot, file);
});

const mappingOf = (node) => state.mappings[+node.closest('.channel-card').dataset.channel];
el.mappingList.addEventListener('change', e => {
  const t = e.target, m = mappingOf(t);
  if (t.classList.contains('chan-source')) m.source = t.value;
  else if (t.classList.contains('chan-value')) m.channel = t.value;
  else if (t.classList.contains('chan-invert')) m.invert = t.checked;
  else return;
  setCustom(); markDirty();
});
el.mappingList.addEventListener('input', e => {
  const t = e.target; if (t.type !== 'range') return;
  const m = mappingOf(t), key = t.dataset.key; let v = +t.value;
  // black < white always; write the clamped value back so the readout (synced
  // by initRanges as this event bubbles on) shows what is actually used
  if (key === 'black') v = Math.min(v, m.white - 1);
  if (key === 'white') v = Math.max(v, m.black + 1);
  m[key] = v; t.value = v;
  setCustom(); markDirty();
});

el.presetSelect.addEventListener('change', e => applyPreset(e.target.value));
el.formatSelect.addEventListener('change', () => { updateFormatUI(); markDirty(); });
el.qualitySelect.addEventListener('change', () => { const wasCompressedView = COMPRESSED_VIEWS.includes(state.view); setDecoded(null); el.psnrMetric.textContent = '—'; if (wasCompressedView) drawPreview(); });
el.srgbCheck.addEventListener('change', updateEstimate); el.mipCheck.addEventListener('change', updateEstimate);
const onSize = (key) => e => { state[key] = clamp(Math.round(+e.target.value || 1), 1, MAX_SIZE); syncSizeInputs(); resizeCache.clear(); markDirty(); };
el.outWidth.addEventListener('change', onSize('width')); el.outHeight.addEventListener('change', onSize('height'));
el.matchFirstBtn.addEventListener('click', () => { const s = state.sources.find(Boolean); if (s) { state.width = s.w; state.height = s.h; syncSizeInputs(); resizeCache.clear(); markDirty(); } });
el.previewCompressionBtn.addEventListener('click', buildCompressionPreview); el.downloadDdsBtn.addEventListener('click', downloadDDS); el.downloadPngBtn.addEventListener('click', downloadPNG); el.resetBtn.addEventListener('click', resetSession);
for (const radio of viewRadios) radio.addEventListener('change', () => { setView(radio.value); drawPreview(); });

// The browser may have restored form values (reload, back/forward): start from the defaults.
el.presetSelect.value = 'custom'; el.formatSelect.value = '7'; el.qualitySelect.value = '1'; el.srgbCheck.checked = false; el.mipCheck.checked = true;
setDecoded(null); setView('packed');
syncSizeInputs(); syncMappingControls(); updatePresetBadge(); updateRoles(); updateFormatUI(); updateMatchButton(); drawPreview(); updateUI();
