# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static site for **icosahedra.com** (see `CNAME`): browser-only image tools for game developers. There is no build step, bundler, package.json, test runner, or lint config. Every route is one self-contained `index.html` with all CSS and JS inline.

| Route | File | Purpose |
|---|---|---|
| `/` | `index.html` | Landing page, pure HTML/CSS cards |
| `/normals/` | `normals/index.html` | Normal Map Generator: height/depth image → normal, height and AO maps, with optional on-device AI depth |
| `/dxt/` | `dxt/index.html` | BCn Texture Exporter: channel packing → BC1/3/4/5/7 → DDS |
| `/sdf/` | (none) | Linked from the landing page and the tool switcher as "Next"; does not exist yet |

The pages brand themselves "NYX Graphics"; `README.md` calls the project "Icosahedra Tool Suite". Both names are in use.

## Running locally

Node is not installed on this machine, so use Python. Serve from the repo root, because nav links are root-absolute (`/normals/`, `/dxt/`):

```sh
python3 -m http.server 8000
```

Opening a page over `file://` works for loading depth images, but the AI depth path (WebGPU plus a dynamic `import()` from a CDN) needs a real origin; `http://localhost` qualifies. Deploying is uploading the directory as-is (GitHub Pages, via `CNAME`).

There is no automated test or lint. Verify a change by loading the page with the browser console open and exercising the affected control.

## Working with these files

- Each tool page is 1k–2.5k lines and contains single lines that are hundreds of KB: the base64 WebAssembly codec in `dxt/index.html` (`const WASM_BASE64 = ...`) and the inlined ad photo (`data:image/webp;base64,...`) in both tool pages. Read by line range and pipe any grep through `cut -c1-200` so those lines do not flood the context.
- `grep -n '<script\|</script>\|<style\|</style>' */index.html` gives the section boundaries of every page.
- The tool pages share no code. Each has its own CSS custom-property theme: `normals/` is dark-only and imports Google Fonts; `dxt/` and the landing page use system fonts and honor `prefers-color-scheme`. The ad block (`.ad-wrap`) and the tool-switcher nav are duplicated verbatim across the two tool pages, so change both.
- Privacy promise: image data never leaves the tab. The only network requests are Google Fonts (normals), `@huggingface/transformers` from jsDelivr, and the model download from Hugging Face. Do not add others.

## `normals/index.html` architecture

One IIFE. `state` (top of the script) is the single source of truth; DOM nodes are looked up once into consts just below it.

**Two input paths converge on `state.luma` (8-bit) and `state.depthFloat` (float, optional):**

1. Depth image → `loadDepth`. `decodePNG16` is a hand-written PNG reader (chunk walk, inflate through `DecompressionStream`, all five filter types) so 16-bit PNGs keep full precision in `depthFloat`. Anything else goes through a canvas and yields 8-bit `luma` only.
2. Texture image → `loadTexture` → "Generate depth" → `generateAIDepth`. Loads `@huggingface/transformers@4.2.0` by dynamic `import()` from jsDelivr and the `onnx-community/depth-anything-v2-small` model. WebGPU with `fp16` when the adapter has `shader-f16`, else `fp32`; falls back to WASM `q8` if WebGPU init throws. Model input is fixed at 518×518; output is min/max-normalized and bilinearly upsampled to the texture's resolution. V2 Small was chosen deliberately over newer Depth Anything releases for phone-browser reliability.

**`generate()` pipeline**, all main-thread on `Float32Array`s in 0–255 units:
`buildHeightPipeline` (black/white/gamma levels → unsharp sharpen built on a box blur → Gaussian smooth → invert) → `buildFrequencyHeight` (5-band EQ) → Sobel normals with clamp-to-edge sampling and `ySign` for the GL/DX convention → `buildCavityAO` (radius-8 box blur minus height) → three stacked canvases (`heightCanvas`, `normalCanvas`, `aoCanvas`; the output tabs only toggle `.is-active`) → `updateGeneratedPreviews` uploads to WebGL.

- `gaussianLowpass` switches to a recursive half-resolution pyramid when sigma > 8. Do not replace it with a direct wide kernel.
- The EQ: `adaptiveEQRadii` picks four radii from 2 px up to shortEdge/16; bands are differences of successive Gaussian blurs, the fifth band is the residual. Blurs are memoized in `frequencyBlurCache`, keyed on every pre-EQ control, so EQ and power drags are cheap while any other slider recomputes the blurs. Gains are log-mapped (`gainToEQPosition` / `eqPositionToGain`); ×2 is the reference gain (dashed line; double-tap or Enter resets a band to it). The EQ canvas is drawn by `drawFrequencyEQ` and driven by pointer capture and arrow keys.
- **Cancellation:** every control calls `scheduleGenerate`, which bumps `state.token` immediately and throttles to one run per 500 ms. Long loops yield every 128 or 256 rows and bail when `myToken !== state.token`. Any new pipeline stage that awaits must re-check the token afterwards.

**Export:** 8-bit PNGs come from `canvas.toBlob` with an ordered 4×4 Bayer dither (`ditherThreshold`, toggleable). 16-bit exports (`encodeRGB16PNG` for normals, `encodeGray16PNG` for height) are a hand-rolled PNG writer: `pngChunk` + `crc32`, `deflate` through `CompressionStream` with a stored-block `zlibStore` fallback. `heightToUint16` rescales to the full range only if values have left 0–255.

**WebGL preview:** WebGL2 preferred, WebGL1 fallback; one program whose GLSL is a template string so both versions share the GGX shader. Normals upload as `RGBA16F`/`HALF_FLOAT` when `probeHalfFloatNormals` passes (manual float→half in `float32ToFloat16Bits`), otherwise from the 8-bit canvas; the `normalIsFloat` uniform selects the decode. Preview textures are capped at 2048 px (`previewSize`). The shader still has `mode` 1/2/3 debug views, but nothing in the UI changes `state.mode` from 0.

## `dxt/index.html` architecture

Two scripts:

- `<script type="text/plain" id="bcnWorkerSource">` is the Web Worker as text. It holds the BCn codec as a base64 WebAssembly module (Emscripten build; imports `__assert_fail` and `emscripten_resize_heap`; exports `bcn_init`, `bcn_encoded_size`, `bcn_encode`, `bcn_decode`, `bcn_block_bytes`, `malloc`, `free`) plus the `encodeBCn` / `decodeBCn` wrapper. **The codec's source is not in this repo and never was in its history.** Replacing it means rebuilding externally and pasting a new base64 string.
- `<script type="module">` is the app. It turns the text node into a Blob-URL worker so the page stays a single file with no relative fetches.

**Data flow:** up to four source slots A–D (`state.sources`, each an `ImageData` plus a color space guessed from the filename) → `resizedSource` (canvas resize to the output size, memoized in `resizeCache`) → `packNow` builds `state.packed` RGBA by evaluating each output channel's mapping (`source`, `channel` R/G/B/A/LUMA/ONE/ZERO, `invert`, black/white/gamma) → the preview tabs read `state.packed` or `state.decoded` → export.

- `markDirty` debounces `packNow` by 20 ms and discards any compression result. Packing and mip generation are main-thread; only BCn encode/decode runs in the worker.
- Presets (`presets`, `rolesByPreset`) set the mappings and also force format and sRGB in `applyPreset`; touching any mapping control reverts the select to `custom` via `setCustom`.
- `buildMipLevels` box-filters 2×2, in linear light when the sRGB checkbox is on. Levels are transferred to the worker, which pads each one to a 4×4 block multiple and crops the decoded base level back (`padToBlock` / `cropRGBA`).
- One worker job at a time, matched by `jobId` through `state.activeJob`. `decodeBase: true` asks the worker to also decode level 0 for the "BCn" and "Diff" views and the PSNR metric.
- `buildDDS` writes a 148-byte DDS header with the DX10 extension. DXGI format ids live in `formatInfo`; sRGB variants exist only for BC1, BC3 and BC7. BC7 is the only format with a quality setting.

## Ad slot

Both tool pages carry an Amazon Associates card for the Technivorm Moccamaster (`https://amzn.to/4rgH0i2`, `rel="sponsored"`). Rules carried over from the earlier README: the disclosure line stays directly under the slot, never show a price, and the photo is the author's own, inlined as a data URI so there is no third-party image request. The earlier README says the link is tracked outside this repo in `~/workspace/affiliate-audit/links.csv` under the slug `moccamaster`.
