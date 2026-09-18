import { decodePNG16, encodeRGB16PNG, encodeGray16PNG } from '../shared/png.js';
import { powerGain, adaptiveEQRadii } from './lib/eq.js';
import { controlParams, heightToUint16 } from './lib/heightfield.js';
import { createEQWidget } from './eq-widget.js';
import { createPreview } from './preview-gl.js';
import { createDepthEstimator } from './ai-depth.js';
import { downloadBlob, setupDrop, initRanges, syncRange } from '../shared/ui.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

// `token` is bumped by every control change; a generate() run that sees a
// different token than the one it started with abandons its work. The image
// itself lives in the worker's wasm session; depthFloat is kept here only for
// the 16-bit height export.
const state = {
  width: 0, height: 0, depthFloat: null, textureBitmap: null,
  convention: 'gl', token: 0, ready: false,
  lightX: .44, lightY: .44, normalName: 'normal-map', depthName: 'height-16bit', aoName: 'ao-cavity',
};

const depthInput = $('#depthInput'), textureInput = $('#textureInput');
const depthDrop = $('#depthDrop'), textureDrop = $('#textureDrop');
const normalCanvas = $('#normalCanvas'), heightCanvas = $('#heightCanvas'), aoCanvas = $('#aoCanvas');
const statusEl = $('#status'), dimensionsEl = $('#dimensions');
const downloadBtn = $('#download'), downloadDepthBtn = $('#downloadDepth'), downloadAOBtn = $('#downloadAO');
const normalDepth = $('#normalDepth'), dithering = $('#dithering');
const generateDepthBtn = $('#generateDepth'), aiStatus = $('#aiStatus');
const stage = $('#stage'), normalStage = $('#normalStage'), lightDot = $('#lightDot');
const smooth = $('#smooth'), invert = $('#invert');
const blackPoint = $('#blackPoint'), whitePoint = $('#whitePoint'), gamma = $('#gamma');
const power = $('#power');
const sharpen = $('#sharpen'), aoIntensity = $('#aoIntensity');
const previewRoughness = $('#previewRoughness'), previewMetalness = $('#previewMetalness');
const previewDiffuse = $('#previewDiffuse'), previewAlbedo = $('#previewAlbedo');

function setStatus(text, busy = false, error = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('is-busy', busy);
  statusEl.classList.toggle('is-error', error);
}

// ---------- pipeline worker ----------
// One worker holds the wasm session (source + EQ blur cache). Messages are
// answered by jobId; progress and band energy arrive before the result.
let worker = null, workerPixels = 0, nextJobId = 0;
const pendingJobs = new Map(); // jobId -> { resolve, reject, onProgress, onBandEnergy }
function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./heightfield-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const msg = e.data, job = pendingJobs.get(msg.jobId);
    if (!job) return;
    if (msg.type === 'progress') { if (job.onProgress) job.onProgress(msg.done, msg.total); return; }
    if (msg.type === 'bandEnergy') { if (job.onBandEnergy) job.onBandEnergy(msg.energy); return; }
    pendingJobs.delete(msg.jobId);
    if (msg.type === 'error') job.reject(new Error(msg.message)); else job.resolve(msg);
  };
  worker.onerror = (e) => {
    // A browser without module workers (or a failed wasm fetch) lands here.
    const err = new Error(e.message || 'the processing worker could not start; a current browser is required');
    for (const job of pendingJobs.values()) job.reject(err);
    pendingJobs.clear();
  };
  return worker;
}
function request(msg, transfer = [], callbacks = {}) {
  const jobId = msg.jobId || `job-${++nextJobId}`;
  return new Promise((resolve, reject) => {
    pendingJobs.set(jobId, { resolve, reject, ...callbacks });
    getWorker().postMessage({ ...msg, jobId }, transfer);
  });
}
// wasm memory never shrinks: after a much smaller image, start a fresh worker.
function prepareWorkerFor(w, h) {
  const pixels = w * h;
  if (worker && pixels * 4 < workerPixels) { worker.terminate(); worker = null; pendingJobs.clear(); workerPixels = 0; }
  workerPixels = Math.max(workerPixels, pixels);
}

const eq = createEQWidget($('#frequencyEQ'), {
  getSize: () => ({ w: state.width, h: state.height }),
  onChange: () => scheduleGenerate(),
});
const depthEstimator = createDepthEstimator({ onStatus: (text) => { aiStatus.textContent = text; } });

// ---------- WebGL preview ----------
let preview = { available: false, setNormals() {}, setAlbedo() {}, render() {} };
try {
  preview = createPreview($('#preview'));
  if (!preview.available) setStatus('WEBGL UNAVAILABLE', false, true);
} catch (e) { setStatus('WEBGL SHADER ERROR', false, true); console.error(e); }

function renderPreview() {
  if (!state.ready && !state.textureBitmap) return;
  preview.render({
    flipY: state.convention === 'gl' ? 1 : -1, lightX: state.lightX, lightY: state.lightY,
    roughness: +previewRoughness.value, metalness: +previewMetalness.value,
    diffuse: +previewDiffuse.value, useAlbedo: previewAlbedo.checked,
  });
}
function updateTexturePreview() { preview.setAlbedo(state.textureBitmap); renderPreview(); }

// ---------- loading ----------
async function decodeImage(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (_) { try { return await createImageBitmap(file); } catch (_) {} }
  }
  return await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not decode this image.')); };
    img.src = url;
  });
}

function thumbFromFile(file, el) {
  if (el.dataset.url) URL.revokeObjectURL(el.dataset.url);
  const url = URL.createObjectURL(file);
  el.dataset.url = url; el.src = url;
}

function setOutputNames(fileName, fallback) {
  const base = fileName.replace(/\.[^.]+$/, '') || fallback;
  state.normalName = base + '-normal';
  state.depthName = base + '-height-16bit';
  state.aoName = base + '-ao-cavity';
}

async function showLoadedHeight(w, h) {
  dimensionsEl.textContent = `${w} × ${h} PX`;
  stage.style.setProperty('--stage-ratio', `${w} / ${h}`);
  normalStage.style.setProperty('--stage-ratio', `${w} / ${h}`);
  stage.classList.add('is-ready'); normalStage.classList.add('is-ready');
  await generate();
}

async function loadDepth(file) {
  if (!file || !file.type.startsWith('image/')) return;
  setStatus('READING IMAGE', true);
  try {
    // 16-bit PNGs are decoded by hand: a canvas read would truncate them to 8 bits.
    let w, h, luma, depthFloat = null;
    let png16 = null;
    try { png16 = await decodePNG16(new Uint8Array(await file.arrayBuffer())); } catch (_) { png16 = null; }
    if (png16) {
      w = png16.w; h = png16.h; luma = png16.luma8; depthFloat = png16.luma;
      $('#depthFile').textContent = file.name + ' · 16-bit';
    } else {
      const bitmap = await decodeImage(file);
      w = bitmap.width || bitmap.naturalWidth; h = bitmap.height || bitmap.naturalHeight;
      if (!w || !h) throw new Error('Image has no readable pixels.');
      const readCanvas = document.createElement('canvas');
      readCanvas.width = w; readCanvas.height = h;
      const ctx = readCanvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bitmap, 0, 0, w, h);
      const rgba = ctx.getImageData(0, 0, w, h).data;
      luma = new Uint8Array(w * h);
      for (let i = 0, p = 0; i < luma.length; i++, p += 4) {
        luma[i] = Math.round(rgba[p] * .2126 + rgba[p + 1] * .7152 + rgba[p + 2] * .0722);
      }
      if (bitmap.close) bitmap.close();
      readCanvas.width = readCanvas.height = 1;
      $('#depthFile').textContent = file.name;
    }
    state.width = w; state.height = h; state.depthFloat = depthFloat; state.ready = false;
    state.token++;
    downloadDepthBtn.disabled = !state.depthFloat; downloadAOBtn.disabled = true;
    setOutputNames(file.name, 'height-map');
    depthDrop.classList.add('has-file');
    thumbFromFile(file, $('#depthThumb'));
    prepareWorkerFor(w, h);
    const source = depthFloat ? depthFloat.slice() : luma; // the worker takes its own copy
    await request({ type: 'source', w, h, kind: depthFloat ? 'f32' : 'u8', buffer: source.buffer }, [source.buffer]);
    await showLoadedHeight(w, h);
  } catch (err) {
    setStatus(err.message || 'IMAGE READ FAILED', false, true);
  }
}

async function loadTexture(file) {
  if (!file || !file.type.startsWith('image/')) return;
  try {
    if (state.textureBitmap && state.textureBitmap.close) state.textureBitmap.close();
    state.textureBitmap = await decodeImage(file);
    textureDrop.classList.add('has-file');
    $('#textureFile').textContent = file.name;
    thumbFromFile(file, $('#textureThumb'));
    setOutputNames(file.name, 'image');
    generateDepthBtn.disabled = false;
    aiStatus.textContent = depthEstimator.loaded ? `MODEL READY · ${depthEstimator.label}` : 'READY TO GENERATE';
    updateTexturePreview();
  } catch (err) {
    setStatus(err.message || 'TEXTURE READ FAILED', false, true);
  }
}

// ---------- AI depth ----------
function setGeneratedDepthThumb(luma, w, h) {
  const size = 96, c = document.createElement('canvas');
  c.width = size; c.height = size;
  const image = c.getContext('2d').createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const sx = Math.min(w - 1, Math.floor(x * w / size));
    const sy = Math.min(h - 1, Math.floor(y * h / size));
    const v = luma[sy * w + sx], i = (y * size + x) * 4;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = v; image.data[i + 3] = 255;
  }
  c.getContext('2d').putImageData(image, 0, 0);
  c.toBlob(blob => {
    if (!blob) return;
    const el = $('#depthThumb');
    if (el.dataset.url) URL.revokeObjectURL(el.dataset.url);
    el.dataset.url = URL.createObjectURL(blob); el.src = el.dataset.url;
  }, 'image/png');
}

async function generateAIDepth() {
  if (!state.textureBitmap) return;
  generateDepthBtn.disabled = true;
  downloadDepthBtn.disabled = true;
  downloadAOBtn.disabled = true;
  state.ready = false;
  setStatus('AI DEPTH', true);
  try {
    const { data, ow, oh } = await depthEstimator.estimate(state.textureBitmap);
    const w = state.textureBitmap.width || state.textureBitmap.naturalWidth;
    const h = state.textureBitmap.height || state.textureBitmap.naturalHeight;
    state.token++;
    prepareWorkerFor(w, h);
    const tensor = new Float32Array(data); // the worker takes its own copy
    const { depthFloat, luma } = await request({ type: 'source', w, h, kind: 'tensor', buffer: tensor.buffer, ow, oh }, [tensor.buffer]);
    state.width = w; state.height = h; state.depthFloat = depthFloat;
    downloadDepthBtn.disabled = !state.depthFloat;
    depthDrop.classList.add('has-file');
    $('#depthFile').textContent = 'AI depth · 16-bit';
    setGeneratedDepthThumb(luma, w, h);
    await showLoadedHeight(w, h);
    aiStatus.textContent = `DEPTH READY · 16-BIT · ${depthEstimator.label}`;
  } catch (err) {
    console.error(err);
    aiStatus.textContent = 'AI DEPTH FAILED';
    setStatus(err.message || 'AI DEPTH FAILED', false, true);
  } finally {
    generateDepthBtn.disabled = !state.textureBitmap;
  }
}

// ---------- generate ----------
const GENERATE_INTERVAL_MS = 500;
let lastGenerateStartedAt = -Infinity;
let pendingGenerateTimer = 0;

function scheduleGenerate() {
  if (!state.width) return;
  // Invalidate in-flight work now, even while the replacement waits for the throttle window.
  state.token++;
  if (pendingGenerateTimer) return;
  const delay = Math.max(0, lastGenerateStartedAt + GENERATE_INTERVAL_MS - performance.now());
  pendingGenerateTimer = window.setTimeout(() => {
    pendingGenerateTimer = 0;
    generate();
  }, delay);
}

function readControls() {
  return {
    blackPoint: +blackPoint.value, whitePoint: +whitePoint.value, gamma: +gamma.value,
    sharpen: +sharpen.value, smooth: +smooth.value, invert: invert.checked,
    power: +power.value, eqGains: eq.gains, convention: state.convention,
    dithering: dithering.checked, aoIntensity: +aoIntensity.value,
  };
}

async function generate() {
  if (!state.width) return;
  if (pendingGenerateTimer) {
    clearTimeout(pendingGenerateTimer);
    pendingGenerateTimer = 0;
  }
  lastGenerateStartedAt = performance.now();
  const myToken = ++state.token;
  const isCancelled = () => myToken !== state.token;
  const w = state.width, h = state.height;
  setStatus('GENERATING', true);
  downloadBtn.disabled = true; downloadDepthBtn.disabled = !state.depthFloat; downloadAOBtn.disabled = true;
  await new Promise(r => requestAnimationFrame(r));
  if (isCancelled()) return;
  const params = controlParams(readControls(), adaptiveEQRadii(w, h), preview.available ? preview.previewSize(w, h) : null);
  getWorker().postMessage({ type: 'cancel' });
  let maps;
  try {
    maps = await request({ type: 'generate', jobId: `gen-${myToken}`, params }, [], {
      onProgress: (done, total) => { if (!isCancelled()) setStatus(`GENERATING ${Math.round(done / total * 100)}%`, true); },
      onBandEnergy: (energy) => { if (!isCancelled()) eq.setBandEnergy(energy); },
    });
  } catch (err) {
    if (isCancelled()) return;
    console.error(err); setStatus(err.message || 'GENERATE FAILED', false, true);
    return;
  }
  if (isCancelled()) return;

  normalCanvas.width = heightCanvas.width = aoCanvas.width = w;
  normalCanvas.height = heightCanvas.height = aoCanvas.height = h;
  normalCanvas.getContext('2d').putImageData(new ImageData(maps.normalRGBA, w, h), 0, 0);
  heightCanvas.getContext('2d').putImageData(new ImageData(maps.heightRGBA, w, h), 0, 0);
  aoCanvas.getContext('2d').putImageData(new ImageData(maps.aoRGBA, w, h), 0, 0);
  preview.setNormals(maps.halfNormals, maps.pw, maps.ph, normalCanvas);
  updateTexturePreview();
  state.ready = true;
  setStatus('READY');
  downloadBtn.disabled = false; downloadDepthBtn.disabled = !state.depthFloat; downloadAOBtn.disabled = false;
  $('#exportNote').textContent = `${w} × ${h} · ${state.convention === 'gl' ? 'OpenGL +Y' : 'DirectX −Y'} · full-resolution Sobel`;
}

// ---------- export ----------
downloadBtn.addEventListener('click', async () => {
  if (!state.ready) return;
  const baseName = `${state.normalName}-${state.convention}`;
  if (normalDepth.value === '16') {
    downloadBtn.disabled = true; setStatus('ENCODING 16-BIT NORMAL', true);
    try {
      const { normalFloat } = await request({ type: 'export' });
      const parts = await encodeRGB16PNG(state.width, state.height, normalFloat);
      downloadBlob(new Blob(parts, { type: 'image/png' }), `${baseName}-16bit.png`); setStatus('READY');
    } catch (err) {
      console.error(err); setStatus('16-BIT NORMAL EXPORT FAILED', false, true);
    } finally { downloadBtn.disabled = !state.ready; }
    return;
  }
  normalCanvas.toBlob(blob => {
    if (!blob) { setStatus('EXPORT FAILED', false, true); return; }
    downloadBlob(blob, `${baseName}.png`);
  }, 'image/png');
});

downloadDepthBtn.addEventListener('click', async () => {
  if (!state.depthFloat) return;
  downloadDepthBtn.disabled = true; setStatus('ENCODING 16-BIT PNG', true);
  try {
    const parts = await encodeGray16PNG(state.width, state.height, heightToUint16(state.depthFloat), false);
    downloadBlob(new Blob(parts, { type: 'image/png' }), `${state.depthName}.png`); setStatus('READY');
  } catch (err) {
    console.error(err); setStatus('16-BIT EXPORT FAILED', false, true);
  } finally { downloadDepthBtn.disabled = !state.depthFloat; }
});

downloadAOBtn.addEventListener('click', () => {
  if (!state.ready) return;
  aoCanvas.toBlob(blob => {
    if (!blob) { setStatus('AO EXPORT FAILED', false, true); return; }
    downloadBlob(blob, `${state.aoName}.png`);
  }, 'image/png');
});

// ---------- wiring ----------
// The power slider is log-mapped, so its readout needs its own formatter.
initRanges(document, {
  power: (v) => { const gain = powerGain(v); return `×${gain < 10 ? gain.toFixed(1) : gain.toFixed(0)}`; },
});

generateDepthBtn.addEventListener('click', generateAIDepth);
depthInput.addEventListener('change', () => loadDepth(depthInput.files[0]));
textureInput.addEventListener('change', () => loadTexture(textureInput.files[0]));
setupDrop(depthDrop, loadDepth);
setupDrop(textureDrop, loadTexture);

for (const input of [smooth, gamma, sharpen, power, aoIntensity]) input.addEventListener('input', scheduleGenerate);
// Black and white points push each other so that black < white always holds.
blackPoint.addEventListener('input', () => {
  if (+blackPoint.value >= +whitePoint.value) { whitePoint.value = Math.min(100, +blackPoint.value + 1); syncRange(whitePoint); }
  scheduleGenerate();
});
whitePoint.addEventListener('input', () => {
  if (+whitePoint.value <= +blackPoint.value) { blackPoint.value = Math.max(0, +whitePoint.value - 1); syncRange(blackPoint); }
  scheduleGenerate();
});
invert.addEventListener('change', scheduleGenerate);
dithering.addEventListener('change', scheduleGenerate);
normalDepth.addEventListener('change', () => {
  downloadBtn.textContent = normalDepth.value === '16' ? 'Download 16-bit normal' : 'Download normal PNG';
});
for (const radio of $$('input[name="convention"]')) {
  if (radio.checked) state.convention = radio.value; // the browser may have restored it
  radio.addEventListener('change', () => { state.convention = radio.value; scheduleGenerate(); });
}

for (const input of [previewRoughness, previewMetalness, previewDiffuse]) input.addEventListener('input', renderPreview);
previewAlbedo.addEventListener('change', renderPreview);
renderPreview();

function moveLight(e) {
  if (!state.ready) return;
  const r = stage.getBoundingClientRect();
  const px = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), py = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  state.lightX = (px * 2 - 1) * 1.15; state.lightY = (1 - py * 2) * 1.15;
  lightDot.style.left = (px * 100) + '%'; lightDot.style.top = (py * 100) + '%';
  renderPreview();
}
stage.addEventListener('pointerdown', e => { stage.setPointerCapture(e.pointerId); moveLight(e); });
stage.addEventListener('pointermove', e => { if (stage.hasPointerCapture(e.pointerId)) moveLight(e); });
new ResizeObserver(renderPreview).observe(stage);
