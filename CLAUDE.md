# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static site for **icosahedra.com** (see `CNAME`): browser-only image tools for game developers. There is no build step, bundler or package.json: plain HTML, CSS and ES modules, deployed by uploading the directory as-is (GitHub Pages; `.nojekyll` keeps it literal). The one compiled artefact is the BCn codec (`dxt/bcn*.wasm`): its source lives in the venus_engine repo, and the binaries are checked in here and rebuilt only on purpose (see `dxt/` below). Everything in this repo is served, so nothing that is not part of the site belongs in it.

| Route | Files | Purpose |
|---|---|---|
| `/` | `index.html`, `landing.css` | Landing page, no JS |
| `/normals/` | `normals/` | Normal Map Generator: height/depth image → normal, height and AO maps, with optional on-device AI depth |
| `/dxt/` | `dxt/` | BCn Texture Exporter: channel packing → BC1/3/4/5/7 → DDS |
| `/sdf/` | `sdf/` | SDF Generator: shape image → 1-channel SDF, 2-channel convex-corner field, or 3-channel MSDF |
| `/credits/` | `credits/` | Credits and licenses: third-party notices, the msdfgen MIT text, model, paper and font attributions |
| | `shared/` | Design tokens, base and component CSS, fonts, `ui.js`, canonical header and footer snippets |
| | `ad/` | The sponsored slot, currently disabled (see below): `ad.css`, `ad.html` (canonical snippet), `moccamaster.webp` |
| | `tests/` | jsc golden-output tests for the `*/lib/` modules |

The pages brand themselves "NYX Graphics"; `README.md` calls the project "Icosahedra Tool Suite". Both names are in use.

## Running and testing

Node is not installed on this machine. Serve from the repo root, because every asset and nav link is root-absolute (`/shared/…`, `/normals/`):

```sh
./serve.sh            # python3 -m http.server on :8000 from the repo root, opens the browser
./serve.sh 9000 --lan # another port; --lan binds all interfaces for phone testing
./serve.sh test sdf   # shorthand for the jsc tests below
```

`file://` does not work: the pages are ES modules with real worker files. AI depth additionally needs WebGPU or WASM and network access to jsDelivr and Hugging Face.

Processing code is tested under the JavaScriptCore shell that ships with macOS (see `tests/README.md`):

```sh
alias jsc=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
jsc -m tests/run.js              # all pages, from the repo root; prints RESULT: PASS or throws
jsc -m tests/run.js -- sdf       # one page
jsc -m tests/run.js -- --update  # re-capture tests/golden.json after an intended output change
```

The goldens were first captured from the original single-file pages, so a pass means "numerically identical to before the refactor". An algorithm change is supposed to fail them: check that only the expected digests moved, then `--update`. There is no lint and no browser test; verify UI changes by loading the page with the console open and exercising the affected control.

## Rules that hold everywhere

- **`*/lib/` is DOM-free and network-free.** Every file there must load under `jsc -m` (the test `api/` files import them all). Canvas, WebGL, `fetch`, dynamic `import()` and element lookups live beside `app.js`, never in `lib/`. Do not rearrange floating-point expressions in `lib/` for style: the goldens are bit-exact.
- **Colours live only in `shared/tokens.css`.** Everything else uses `var(--token)`; canvas drawing reads tokens through `readTokens()` / `tokenRGB()` in `shared/ui.js`. The one exception is each page's `<meta name="theme-color">`, which must equal `--bg`. Check with:
  `grep -rnE '#[0-9a-fA-F]{3,8}\b|rgba?\(' --include='*.css' --include='*.html' --include='*.js' . | grep -v shared/tokens.css`
  The palette is the original warm sepia rotated −80° in OKLCH hue; `--error`, `--ok` and `--chan-*` are deliberately not part of the rotation.
- **No inline `<style>`, `style=""` or `on*=""`.** Page CSS is `<page>/<page>.css` and holds only what is unique to that tool; anything two pages need goes in `shared/components.css`. JS sets state through `is-*` / `has-*` classes, `hidden`, `disabled`, `data-*` and `aria-*`, and looks elements up by id or `data-*`, not by styling class.
- **Prefer HTML/CSS to presentation JS.** Tabs and segmented controls are radio inputs (`.tabs`, `.seg`) styled with `:checked`; a listener exists only where the choice feeds logic. Slider readouts are `<output for>` filled by the one delegated listener in `initRanges()` (format with `data-decimals` / `data-prefix` / `data-suffix`, or pass a formatter for non-linear sliders; call `syncRange(input)` after setting a value from script). Progress is `<progress>`. The `--range-fill` sync must stay in JS because WebKit has no native filled-track part.
- **Header, footer (and ad, when enabled) are duplicated markup, shared CSS.** There is no include mechanism. The blocks between `<!-- shared:header -->` / `<!-- shared:footer -->` comments must match `shared/header.html` / `shared/footer.html` exactly, except for `aria-current="page"`; the same holds for `<!-- shared:ad -->` and `ad/ad.html` whenever the ad is on. The header is on the three tool pages and `/credits/`; the footer is on the three tool pages and the landing page (which has no header: its cards are the navigation). After editing one, copy it everywhere and check (must print `1` per block):
  `for b in header:shared/header.html:normals/index.html,dxt/index.html,sdf/index.html,credits/index.html footer:shared/footer.html:normals/index.html,dxt/index.html,sdf/index.html,index.html; do IFS=: read n c p <<<"$b"; for f in $(tr , " " <<<"$p") $c; do sed -n "/<!-- shared:$n -->/,/<!-- \/shared:$n -->/p" $f | sed 's/ aria-current="page"//' | shasum; done | sort -u | wc -l; done`
  (add `ad:ad/ad.html:normals/index.html,dxt/index.html,sdf/index.html` while the ad is enabled).
- **Privacy promise: image data never leaves the tab.** The only network requests are same-origin assets, plus `@huggingface/transformers` from jsDelivr and the model download from Hugging Face when AI depth is used. Fonts are self-hosted (`shared/fonts/`, OFL). Do not add others.
- **Third-party notices live on `/credits/`.** `sdf/lib/msdf.js` and `msdf-ec.js` are a port of msdfgen (MIT): keep their one-line header and `sdf/lib/LICENSE-msdfgen.txt`. Anything new that is ported, downloaded at runtime or bundled (code, model, font) gets an entry on the credits page with its license; papers whose algorithms are implemented go there too.
- Browser floor: Chrome/Edge 111, Safari 16.2, Firefox 121 (`:has()`, `color-mix()`, module workers).

## Design system (`shared/`)

`tokens.css` (palette, type scale, density and control-size tokens, `@font-face`) → `base.css` (reset, element defaults, `.note`, `.mono-label`, `.visually-hidden`, `.is-busy` / `.is-error`) → `components.css` → (`/ad/ad.css`, only while the ad is enabled) → page CSS, linked in that order. The Normal Map Generator's compact look is the reference; its spacing became the density tokens, and there is no density toggle.

Components: `.suitebar` / `.suite-nav`; `.suitefoot` (in `base.css`, because the landing page loads no `components.css`); `.shell > .workbench` (rail + panes; a page sets `--wb-cols`, `--wb-cols-lg`, `--wb-cols-md`); `.toolrail` of `.rail-section`s with `.section-heading`; `.panel.pane` with `.pane-head` / `.pane-body` / `.pane-foot`; `.control-group`, `.control-grid`; slider row `.control > .control-head + input[type=range]`; `label.toggle-row > .toggle-copy + .switch`; `.seg`, `.tabs`; `.select-row`, `.field`, `.field-grid`; `.btn` + `-primary | -secondary | -ghost`, `-sm | -xs`, `-block`, `.btn-grid`; `label.drop` with `.drop-art` / `.drop-copy`; `.stage` (checkerboard viewport, `.is-ready` hides its `.empty`); `.statusbar`, `.status-line`, `progress.progress`. Breakpoints: 1180 / 940 / 700 / 420, and 760 inside `ad.css`. `components.css` hides `.ad-wrap` and `ad.css` re-shows it, so a blocked ad stylesheet hides the slot rather than leaving an unstyled image.

## `normals/`

`app.js` owns `state`, loading, `generate()` scheduling, the three output canvases and exports. `eq-widget.js` is the EQ canvas control, `preview-gl.js` the lit preview, `ai-depth.js` the depth estimator.

**Two input paths converge on `state.luma` (8-bit) and `state.depthFloat` (float, optional):**

1. Depth image → `loadDepth`. `lib/png.js` `decodePNG16` is a hand-written PNG reader (chunk walk, inflate through `DecompressionStream`, all five filter types) so 16-bit PNGs keep full precision in `depthFloat`. Anything else goes through a canvas and yields 8-bit `luma` only.
2. Texture image → "Generate depth" → `ai-depth.js` loads `@huggingface/transformers@4.2.0` by dynamic `import()` and `onnx-community/depth-anything-v2-small`: WebGPU with `fp16` when the adapter has `shader-f16`, else `fp32`; WASM `q8` if WebGPU is missing or init throws. Input is fixed at 518×518; `lib/height.js` `depthTensorToHeight` min/max-normalizes and bilinearly upsamples the prediction. V2 Small was chosen deliberately over newer Depth Anything releases for phone-browser reliability.

**`lib/pipeline.js` `generateMaps()`**, all main-thread on `Float32Array`s in 0–255 units: `buildHeightPipeline` (levels → unsharp sharpen on a 1 px box blur → Gaussian smooth → invert) → `lib/eq.js` `buildFrequencyHeight` (5-band EQ) → `lib/normals.js` `sobelNormals` (clamp-to-edge, `ySign` for GL/DX; per-band Sobel when gains differ, to avoid cancellation at high gain) → `buildCavityAO` → RGBA bytes for the three stacked canvases (the output tabs toggle them in pure CSS). `controlParams()` turns raw control values into the params snapshot a run uses.

- The EQ: `adaptiveEQRadii` picks four radii from 4 px up to shortEdge/8; bands are differences of successive Gaussian blurs (`gaussianLowpass` is a direct separable Gaussian), the fifth band is the residual. The blurs are memoized in a cache object keyed on the source and every pre-EQ param, so EQ and power drags are cheap while any other slider recomputes them. Gains are log-mapped; ×2 is the reference gain (dashed line; double-tap or Enter resets a band). The EQ canvas is fixed at 126 px tall because `eq-widget.js` lays out with pixel paddings.
- **Cancellation:** every control calls `scheduleGenerate`, which bumps `state.token` immediately and throttles to one run per 500 ms. `generate()` passes `isCancelled()` down; loops yield every 128 rows and bail when it is true. Any new stage that awaits must re-check it afterwards.
- **Export:** 8-bit PNGs come from `canvas.toBlob`, with an ordered 4×4 Bayer dither on the normals (toggleable). 16-bit exports (`encodeRGB16PNG`, `encodeGray16PNG`) are a hand-rolled PNG writer returning byte chunks: `deflate` through `CompressionStream` with a stored-block `zlibStore` fallback. `heightToUint16` maps 0–255 to 0–65535 directly. "Download 16-bit" exports the input `depthFloat`, not the processed height.
- **WebGL preview:** WebGL2 preferred, WebGL1 fallback; one program whose GLSL is a template string so both versions share the GGX shader. Normals upload as `RGBA16F` half floats when the probe passes (`lib/half.js`), otherwise from the 8-bit canvas. Preview textures are capped at 2048 px. Nothing renders until there is a height or texture to show.

## `dxt/`

- `bcn.wasm` is **venus-bcn**, the clean-room BC1/3/4/5/7 codec from the venus_engine repo (`~/Documents/venus_engine/core/bcn`, zero dependencies), compiled for `wasm32-unknown-unknown`: no imports; exports `memory`, `bcn_alloc`, `bcn_free`, `bcn_block_bytes`, `bcn_encoded_size`, `bcn_encode`, `bcn_decode`. The thin C-ABI crate around it is also in venus (`core/bcn_wasm`); `~/Documents/venus_engine/core/bcn_wasm/build.sh` rebuilds both wasm files straight into `dxt/` and writes `tests/bcn-provenance.txt` (hashes, venus commit, rustc). **No codec source lives in this repo, and codec work happens in venus-bcn**; its output is byte-identical between the wasm and native aarch64 builds. The tests pin both files' bytes and their output. The binaries link Rust's std and the dlmalloc-rs allocator (MIT or Apache-2.0), credited on `/credits/`; they also embed source paths (`/venus/core/bcn/src/...`) as panic locations.
- `bcn-simd.wasm` is the same code built with `+simd128` (3× faster BC4/BC5 High, same bytes; a golden check holds them equal). `bcn-worker.js` picks it when `wasmSimdSupported()` validates a SIMD probe module, because the browser floor includes Safari 16.2–16.3, which predate WebAssembly SIMD.
- Quality is `0` Fast / `1` High for every format (venus's exhaustive Reference tier is not exposed: minutes per texture). BC1 always goes through venus's *opaque* entry, which never spends the 3-colour transparent index: a DDS from this page is read by engines that sample BC1 alpha. Single-colour BC7 blocks are lossless.
- The codec this replaced (stb_dxt + bc7enc + bcdec under Emscripten) is kept for comparison in `~/Documents/venus_engine/reference_code/bcn-wasm-source/` (git-ignored there). Measured on the four vault textures venus-bcn's own figures use (barrel, ivy, bush, fir), venus High is +2.9 to +8.8 dB on BC1/BC3 colour, +1.4 to +12.9 dB on BC3 alpha, +2.7 to +6.5 dB on BC4/BC5, and 0 to +3.6 dB RGB with +4.8 to +7.0 dB alpha on BC7. Fast is ahead of the old codec as well, except BC7 on two-axis opaque content such as normal maps (−2.7 dB: use High, or BC5) and fir's BC7 RGB (−0.7 dB, for +4.2 dB alpha). The two decoders differ by at most 1 LSB on BC1–5 (rounding convention) and are bit-identical on BC7.
- `bcn-worker.js` (module worker) fetches the codec eagerly and runs `lib/bcn-codec.js` `encodeLevels`. One message protocol: in `{jobId, fmt, quality, levels:[{w,h,buffer}], decodeBase}`, out `progress` / `result` / `error` with the same `jobId`. `app.js` keeps pending jobs in a `Map`. `progress` counts 4×4 blocks over the whole mip chain: `encodeBCn` hands the codec `STRIP_ROWS` (64) rows per call so a slow tier reports inside a level; blocks are independent, so strips and a single call give the same bytes (golden-checked).

**Data flow:** up to four source slots A–D (`state.sources`, each an `ImageData` plus a colour space guessed from the filename) → `resizedSource` (canvas resize, memoized in `resizeCache`) → `lib/pack.js` `packChannels` evaluates each output channel's mapping (`source`, `channel` R/G/B/A/LUMA/ONE/ZERO, `invert`, black/white/gamma) → `lib/views.js` `renderView` for the preview tabs → export.

- `markDirty` debounces `packNow` by 20 ms and discards any compression result (which also disables the BCn/Diff tabs). Packing and mip generation are main-thread; only BCn encode/decode runs in the worker.
- `PRESETS` in `lib/pack.js` is the single table for badge, slot roles, mappings and the format/sRGB a preset forces; touching any mapping control reverts the select to `custom`.
- `lib/mips.js` box-filters 2×2, in linear light when sRGB is on. Levels go to the codec at their real size: it clamps reads at the right and bottom edges (the same result as padding by edge replication) and decodes only the w×h region.
- `lib/dds.js` writes a 148-byte DDS header with the DX10 extension. DXGI ids live in `FORMATS`; sRGB variants exist only for BC1, BC3 and BC7. `tests/check_dds.py` validates a file's header; venus_engine's own `parse_dds` accepts every format × colour space × mip chain this writes.
- The source and channel cards are static markup (4 + 4); `app.js` fills values in and toggles `.has-file` through delegated listeners. Do not reintroduce `innerHTML` templating.

## `sdf/`

`sdf/NOTES.md` is the design document for the algorithms (the code comments cite its sections) and records what was measured and why. `app.js` rasterizes the input, posts it to `sdf-worker.js` (module worker, one cancel flag per job) and draws the field and a CPU emulation of an SDF shader (`lib/preview.js`). `lib/pipeline.js` `runSdfJob` is the whole job: mask → pad → capped-resolution EDT (`edt.js`) → 1-channel downsample, or `two-field.js` (Green 2007 wedges), or `msdf.js` + `msdf-ec.js` (a port of msdfgen 1.13 with error correction) on the contours from `contours.js`. `msdfEvalTexel` is kept as the reference the EdgeCache evaluator is tested against.

## Ad slot

**Currently disabled** (September 2026): no tool page links `/ad/ad.css` or carries the `<!-- shared:ad -->` block. The slot's files stay in `ad/` so it can come back. To re-enable, add `<link rel="stylesheet" href="/ad/ad.css" />` after the `components.css` link and paste `ad/ad.html` directly under the header block on all three tool pages, then run the sync check above with `ad:ad/ad.html` included.

When enabled, it is an Amazon Associates card for the Technivorm Moccamaster (`https://amzn.to/4rgH0i2`, `rel="sponsored"`) directly under the header. Rules: the disclosure line stays with the slot, never show a price, and the photo is the author's own, served from `/ad/` so there is no third-party image request. The earlier README says the link is tracked outside this repo in `~/workspace/affiliate-audit/links.csv` under the slug `moccamaster`.
