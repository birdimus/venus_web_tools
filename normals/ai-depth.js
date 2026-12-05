// Depth Anything V2 Small through Transformers.js, fetched on first use. V2 Small rather
// than a newer release because it runs reliably in phone browsers.
//
// Local first, the public CDNs as the fallback: a deployment that carries
// /normals/vendor/ and /normals/models/ makes no third-party request, and one that does
// not still works, pulling the runtime from jsDelivr and the model from Hugging Face.
// That is what lets the vendored copies land whenever they are ready rather than being
// a precondition for the feature. Transformers.js already does this for the model (it
// tries env.localModelPath, then env.remoteHost, when both allow* flags are on); only
// the runtime import needs the fallback spelled out.
const LOCAL_RUNTIME_URL = '/normals/vendor/transformers/transformers.min.js';
const REMOTE_RUNTIME_URL = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0';
const ORT_DIR = '/normals/vendor/onnxruntime-web/';
const MODEL_PATH = '/normals/models/';
const DEPTH_MODEL_ID = 'onnx-community/depth-anything-v2-small';
const MODEL_INPUT_SIZE = 518;

// Transformers.js 4.2 picks the plain ONNX Runtime build on Safari; this mirrors its test.
// That build has no WebGPU execution provider, so asking it for WebGPU fails with
// "webgpuInit is not a function", whatever the browser itself supports.
function isSafari() {
  const ua = navigator.userAgent, vendor = navigator.vendor || '';
  return vendor.includes('Apple') && !/CriOS|FxiOS|EdgiOS|OPiOS|mercury|brave/i.test(ua) &&
    !ua.includes('Chrome') && !ua.includes('Android');
}

// Imports the runtime and points it at the local model and ONNX Runtime files. A non-empty
// `instance` (a query string, which every host here ignores) is a different module
// specifier, so it gets a module instance of its own: see the WebGPU fallback in load().
async function importRuntime(instance = '') {
  let mod, vendored = true;
  try {
    mod = await import(LOCAL_RUNTIME_URL + instance);
  } catch (_) {
    vendored = false;
    mod = await import(REMOTE_RUNTIME_URL + instance);
  }
  const env = mod.env;
  env.allowLocalModels = true;
  env.allowRemoteModels = true;
  env.localModelPath = MODEL_PATH;
  // Only point ONNX Runtime at our copy when the rest of the vendor directory is there
  // too; otherwise leave the runtime's own default, which resolves against the CDN.
  if (vendored) {
    const ort = isSafari() ? 'ort-wasm-simd-threaded' : 'ort-wasm-simd-threaded.asyncify';
    env.backends.onnx.wasm.wasmPaths = { wasm: `${ORT_DIR}${ort}.wasm`, mjs: `${ORT_DIR}${ort}.mjs` };
  }
  return mod;
}

// onStatus(text) receives progress lines for the UI.
export function createDepthEstimator({ onStatus }) {
  let model = null, processor = null, RawImage = null, device = '', dtype = '';
  const label = () => `${device.toUpperCase()} · ${dtype.toUpperCase()}`;

  function onProgress(info) {
    if (!info) return;
    if (info.status === 'progress' && Number.isFinite(info.progress)) {
      const pct = info.progress <= 1 ? info.progress * 100 : info.progress;
      onStatus(`LOADING MODEL · ${Math.max(0, Math.min(100, pct)).toFixed(0)}%`);
    } else if (info.status === 'ready') {
      onStatus('MODEL READY');
    } else if (info.status) {
      onStatus(String(info.status).replaceAll('_', ' ').toUpperCase());
    }
  }

  // fp16 on WebGPU when the adapter has shader-f16; otherwise the q8 model on WASM. WebGPU
  // without f16 gains nothing from q8 (its integer matmuls are not GPU-accelerated), and the
  // fp32 model is not shipped. Safari always takes WASM: its ONNX Runtime build has no
  // WebGPU provider (see isSafari).
  async function load() {
    if (model) return;
    onStatus('LOADING AI RUNTIME');
    let mod = await importRuntime();

    let f16 = false;
    if (navigator.gpu && !isSafari()) {
      try {
        const adapter = await navigator.gpu.requestAdapter();
        f16 = !!(adapter && adapter.features.has('shader-f16'));
      } catch (_) {}
    }
    if (f16) {
      try {
        model = await mod.AutoModel.from_pretrained(DEPTH_MODEL_ID, { device: 'webgpu', dtype: 'fp16', progress_callback: onProgress });
        device = 'webgpu'; dtype = 'fp16';
      } catch (err) {
        console.warn('WebGPU depth model failed, falling back to WASM', err);
        onStatus('WEBGPU FAILED · TRYING CPU');
        // Transformers.js queues every session creation on one promise chain, and a link
        // that rejects leaves the chain rejected: this instance would hand the WASM session
        // the same WebGPU error without trying it. A second instance has a chain of its own.
        mod = await importRuntime('?wasm');
      }
    }
    if (!model) {
      model = await mod.AutoModel.from_pretrained(DEPTH_MODEL_ID, { device: 'wasm', dtype: 'q8', progress_callback: onProgress });
      device = 'wasm'; dtype = 'q8';
    }
    RawImage = mod.RawImage;
    processor = await mod.AutoProcessor.from_pretrained(DEPTH_MODEL_ID, { progress_callback: onProgress });
    if (processor.feature_extractor) processor.feature_extractor.size = { width: MODEL_INPUT_SIZE, height: MODEL_INPUT_SIZE };
    onStatus(`MODEL READY · ${label()}`);
  }

  // image: anything drawImage accepts. Returns the raw prediction { data, ow, oh };
  // depthTensorToHeight() maps it to a height.
  async function estimate(image) {
    await load();
    onStatus('ESTIMATING DEPTH');
    // Let the status paint first. Hidden tabs get no animation frames, so a timeout runs the
    // model anyway rather than waiting for the tab to be shown again.
    await new Promise(r => { requestAnimationFrame(r); setTimeout(r, 100); });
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

  return { load, estimate, get loaded() { return !!model; }, get backend() { return device; }, get label() { return label(); } };
}
