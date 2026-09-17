// On-device depth estimation (Depth Anything V2 Small through transformers.js).
// The runtime comes from jsDelivr and the model from Hugging Face on first use;
// the image itself never leaves the tab. V2 Small is a deliberate choice over
// newer releases: it is the one that runs reliably in phone browsers.
const TRANSFORMERS_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0';
const DEPTH_MODEL_ID = 'onnx-community/depth-anything-v2-small';
const MODEL_INPUT_SIZE = 518;

// onStatus(text) receives progress lines for the UI.
export function createDepthEstimator({ onStatus }) {
  let model = null, processor = null, RawImage = null, backend = '';

  function onProgress(info) {
    if (!info) return;
    if (info.status === 'progress' && Number.isFinite(info.progress)) {
      const pct = info.progress <= 1 ? info.progress * 100 : info.progress;
      onStatus(`DOWNLOADING MODEL · ${Math.max(0, Math.min(100, pct)).toFixed(0)}%`);
    } else if (info.status === 'ready') {
      onStatus('MODEL READY');
    } else if (info.status) {
      onStatus(String(info.status).replaceAll('_', ' ').toUpperCase());
    }
  }

  // WebGPU (fp16 when the adapter has shader-f16, else fp32); WASM q8 if
  // WebGPU is missing or fails to initialize.
  async function load() {
    if (model) return;
    onStatus('LOADING AI RUNTIME');
    const mod = await import(TRANSFORMERS_URL);
    RawImage = mod.RawImage;
    let options;
    if (navigator.gpu) {
      let dtype = 'fp32';
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (adapter && adapter.features.has('shader-f16')) dtype = 'fp16';
      } catch (_) {}
      options = { device: 'webgpu', dtype, progress_callback: onProgress };
    } else {
      options = { device: 'wasm', dtype: 'q8', progress_callback: onProgress };
    }
    try {
      model = await mod.AutoModel.from_pretrained(DEPTH_MODEL_ID, options);
      backend = options.device;
    } catch (err) {
      if (options.device !== 'webgpu') throw err;
      onStatus('WEBGPU FAILED · TRYING CPU');
      model = await mod.AutoModel.from_pretrained(DEPTH_MODEL_ID, { device: 'wasm', dtype: 'q8', progress_callback: onProgress });
      backend = 'wasm';
    }
    processor = await mod.AutoProcessor.from_pretrained(DEPTH_MODEL_ID, { progress_callback: onProgress });
    if (processor.feature_extractor) processor.feature_extractor.size = { width: MODEL_INPUT_SIZE, height: MODEL_INPUT_SIZE };
    onStatus(`MODEL READY · ${backend.toUpperCase()}`);
  }

  // image: anything drawImage accepts. Returns the raw prediction
  // { data, ow, oh }; lib/height.js depthTensorToHeight() maps it to a height.
  async function estimate(image) {
    await load();
    onStatus('ESTIMATING DEPTH');
    await new Promise(r => requestAnimationFrame(r));
    const c = document.createElement('canvas');
    c.width = MODEL_INPUT_SIZE; c.height = MODEL_INPUT_SIZE;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(image, 0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
    const pixels = cx.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
    const raw = new RawImage(pixels.data, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE, 4);
    const inputs = await processor(raw);
    const { predicted_depth } = await model(inputs);
    const dims = predicted_depth.dims;
    return { data: predicted_depth.data, ow: dims[dims.length - 1], oh: dims[dims.length - 2] };
  }

  return { load, estimate, get loaded() { return !!model; }, get backend() { return backend; } };
}
