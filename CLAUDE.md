# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Static site for **icosahedra.com** (see `CNAME`): browser-only image tools for game developers. There is no build step, bundler or package.json: plain HTML, CSS and ES modules, deployed by uploading the directory as-is (GitHub Pages; `.nojekyll` keeps it literal). The compiled artefacts are the wasm modules (`dxt/bcn*.wasm`, `normals/heightfield*.wasm`, `sdf/sdf*.wasm`): their Rust source lives in the venus_engine repo (`core/bcn`, `core/heightfield`, `core/sdf` and the `core/*_wasm` shims), and the binaries are checked in here with a `tests/<name>-provenance.txt` each and rebuilt only on purpose (`core/<name>_wasm/build.sh` there, which wraps `scripts/build_wasm.sh`). Everything in this repo is served, so nothing that is not part of the site belongs in it.

| Route | Files | Purpose |
|---|---|---|
| `/` | `index.html`, `landing.css` | Landing page, no JS |
| `/normals/` | `normals/` | Normal Map Generator: height/depth image → normal, height and AO maps (the pipeline is `heightfield*.wasm` in a module worker), with optional on-device AI depth |
| `/dxt/` | `dxt/` | BCn Texture Exporter: channel packing → BC1/3/4/5/7 → DDS |
| `/sdf/` | `sdf/` | SDF Generator: shape image → 1-channel SDF, 2-channel convex-corner field, or 3-channel MSDF (the generator is `sdf*.wasm` in a module worker) |
| `/credits/` | `credits/` | Credits and licenses: third-party notices, the msdfgen MIT text, model, paper and font attributions |
| | `shared/` | Design tokens, base and component CSS, fonts, `ui.js`, `wasm.js` (SIMD probe, file pick, event-loop yield), canonical header and footer snippets |
| | `ad/` | The sponsored slot, currently disabled (see below): `ad.css`, `ad.html` (canonical snippet), `moccamaster.webp` |
| | `tests/` | jsc golden-output tests for the `*/lib/` modules and the wasm binaries; `bench.js` timings |
| | `normals/vendor/`, `normals/models/` | Self-hosted AI depth runtime (Transformers.js, ONNX Runtime wasm) and model (Depth Anything V2 Small, fp16 and q8). `normals/vendor/PROVENANCE.txt` has source URLs, sizes and hashes |

The pages brand themselves "NYX Graphics"; `README.md` calls the project "Icosahedra Tool Suite". Both names are in use.

## Running and testing

Node is not installed on this machine. Serve from the repo root, because every asset and nav link is root-absolute (`/shared/…`, `/normals/`):

```sh
./serve.sh            # python3 -m http.server on :8000 from the repo root, opens the browser
./serve.sh 9000 --lan # another port; --lan binds all interfaces for phone testing
./serve.sh test sdf   # shorthand for the jsc tests below
```

`file://` does not work: the pages are ES modules with real worker files. AI depth needs WebGPU or WASM; its runtime and model are served from the site itself.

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
- **Privacy promise: image data never leaves the tab, and nothing is requested from other hosts.** Every request is a same-origin asset, including the AI depth runtime and model under `normals/vendor/` and `normals/models/` (fetched lazily on first use). Fonts are self-hosted (`shared/fonts/`, OFL). Do not add third-party requests.
- **Third-party notices live on `/credits/`.** The three-channel SDF is a port of msdfgen (MIT), compiled into `sdf/sdf*.wasm` from venus_engine `core/sdf/src/msdf_*.rs`: keep the one-line header on those files, `core/sdf/LICENSE-msdfgen.txt` there and `sdf/LICENSE-msdfgen.txt` here beside the binary. Anything new that is ported, downloaded at runtime or bundled (code, model, font) gets an entry on the credits page with its license; papers whose algorithms are implemented go there too.
- Browser floor: Chrome/Edge 111, Safari 16.2, Firefox 121 (`:has()`, `color-mix()`, module workers).

## Design system (`shared/`)

`tokens.css` (palette, type scale, density and control-size tokens, `@font-face`) → `base.css` (reset, element defaults, `.note`, `.mono-label`, `.visually-hidden`, `.is-busy` / `.is-error`) → `components.css` → (`/ad/ad.css`, only while the ad is enabled) → page CSS, linked in that order. The Normal Map Generator's compact look is the reference; its spacing became the density tokens, and there is no density toggle.

Components: `.suitebar` / `.suite-nav`; `.suitefoot` (in `base.css`, because the landing page loads no `components.css`); `.shell > .workbench` (rail + panes; a page sets `--wb-cols`, `--wb-cols-lg`, `--wb-cols-md`); `.toolrail` of `.rail-section`s with `.section-heading`; `.panel.pane` with `.pane-head` / `.pane-body` / `.pane-foot`; `.control-group`, `.control-grid`; slider row `.control > .control-head + input[type=range]`; `label.toggle-row > .toggle-copy + .switch`; `.seg`, `.tabs`; `.select-row`, `.field`, `.field-grid`; `.btn` + `-primary | -secondary | -ghost`, `-sm | -xs`, `-block`, `.btn-grid`; `label.drop` with `.drop-art` / `.drop-copy`; `.stage` (checkerboard viewport, `.is-ready` hides its `.empty`); `.statusbar`, `.status-line`, `progress.progress`. Breakpoints: 1180 / 940 / 700 / 420, and 760 inside `ad.css`. `components.css` hides `.ad-wrap` and `ad.css` re-shows it, so a blocked ad stylesheet hides the slot rather than leaving an unstyled image.

## `normals/`

`app.js` owns `state`, loading, `generate()` scheduling, the three output canvases and exports. `eq-widget.js` is the EQ canvas control, `preview-gl.js` the lit preview, `ai-depth.js` the depth estimator. The processing itself is **`heightfield.wasm` / `heightfield-simd.wasm`** (venus_engine `core/heightfield`, a faithful port of the former `lib/{filters,height,eq,normals,half}.js`: bit-identical output, f64 arithmetic on f32 storage) driven by `lib/heightfield.js` inside the module worker `heightfield-worker.js`. Nothing heavy runs on the main thread any more.

**Two input paths converge on the worker's session** (`{type:'source'}` message; `state.depthFloat` is kept on the main thread only for the 16-bit height export):

1. Depth image → `loadDepth`. `lib/png.js` `decodePNG16` is a hand-written PNG reader (chunk walk, inflate through `DecompressionStream`, all five filter types) so 16-bit PNGs keep full precision (`kind:'f32'`). Anything else goes through a canvas and yields 8-bit luma (`kind:'u8'`).
2. Texture image → "Generate depth" → `ai-depth.js` lazily imports `/normals/vendor/transformers/transformers.min.js` (Transformers.js 4.2.0) and points it at the local files: `env.localModelPath = '/normals/models/'` with remote models disabled, and `env.backends.onnx.wasm.wasmPaths` at the ONNX Runtime pair in `/normals/vendor/onnxruntime-web/` (`ort-wasm-simd-threaded.asyncify.{mjs,wasm}`, or the plain pair on Safari, mirroring the runtime's own choice). Model `onnx-community/depth-anything-v2-small`: WebGPU with `fp16` when the adapter has `shader-f16`; otherwise WASM with `q8` (`onnx/model_quantized.onnx`), also used when WebGPU init throws. The fp32 file is deliberately not shipped. Nothing big loads until the button is pressed; the status line names the device and model in use. The 518×518 prediction goes to the worker as `kind:'tensor'`; the wasm min/max-normalises and bilinearly upsamples it and hands back `depthFloat` + `luma`.

**The pipeline** (stage ids 1–11 in the wasm; see `core/heightfield/CLAUDE.md` in venus): levels → unsharp on a 1 px box blur → direct Gaussian smooth → invert → four direct Gaussian blurs at the EQ radii (**the cache**) → 5-band recombination (band energies go to the EQ widget as soon as this completes) → Sobel (clamp-to-edge, `ySign` for GL/DX; per-band when gains differ, to avoid cancellation at high gain; 4×4 Bayer dither; the RGBA16F preview halves stream out of the same rows) → cavity AO → height view. `lib/heightfield.js` `controlParams()` turns raw control values into the params snapshot; **`adaptiveEQRadii` (`lib/eq.js`) is computed in JS and passed in**, so the widget labels and the blurs agree by construction.

- The EQ: `adaptiveEQRadii` picks four radii from 4 px up to shortEdge/8; bands are differences of successive Gaussian blurs (direct separable Gaussians, O(n·σ): a 2048² cold run is ~10 s in wasm, an EQ drag ~0.2 s), the fifth band is the residual. The blurs are cached in the wasm session, keyed on the source and every pre-EQ param, so EQ, power, convention, dither and AO drags reuse them while any other slider recomputes them. Gains are log-mapped; ×2 is the reference gain (dashed line; double-tap or Enter resets a band). The EQ canvas is fixed at 126 px tall because `eq-widget.js` lays out with pixel paddings.
- **Cancellation:** every control calls `scheduleGenerate`, which bumps `state.token` immediately and throttles to one run per 500 ms. `generate()` posts `cancel` then `generate` to the worker; the worker runs the wasm in row-striped sub-steps and yields to its event loop between them (`shared/wasm.js` `yieldToEvents`), which is where a cancel lands. A stale `jobId` is ignored on the way back. A new image at least 4× smaller than the previous one gets a fresh worker, because wasm memory never shrinks.
- **Export:** 8-bit PNGs come from `canvas.toBlob`. 16-bit exports (`encodeRGB16PNG`, `encodeGray16PNG` in `lib/png.js`) are a hand-rolled PNG writer returning byte chunks: `deflate` through `CompressionStream` with a stored-block `zlibStore` fallback. The float normals are not kept: "Download 16-bit normal" asks the worker (`{type:'export'}`) to recompute them. `heightToUint16` maps 0–255 to 0–65535 directly; "Download 16-bit" exports the input `depthFloat`, not the processed height.
- **WebGL preview:** WebGL2 preferred, WebGL1 fallback; one program whose GLSL is a template string so both versions share the GGX shader. `previewSize(w, h)` (≤ 2048 px) is passed to the worker, which packs RGBA16F halves at that size; they upload when the probe passes, otherwise the 8-bit canvas is drawn down to that size. Nothing renders until there is a height or texture to show.
- **Rebuilding the wasm:** in venus_engine, `core/heightfield_wasm/build.sh` writes both files and `tests/heightfield-provenance.txt` here; then `jsc -m tests/run.js -- normals` (expect only `hf.*` / `generate.*` / `ai.generate.*` to move) and `--update`. `jsc -m tests/bench.js -- normals` prints the timings.

## `dxt/`

- `bcn.wasm` is **venus-bcn**, the clean-room BC1/3/4/5/7 codec from the venus_engine repo (`~/Documents/venus_engine/core/bcn`, zero dependencies), compiled for `wasm32-unknown-unknown`: no imports; exports `memory`, `bcn_alloc`, `bcn_free`, `bcn_block_bytes`, `bcn_encoded_size`, `bcn_encode`, `bcn_decode`. The thin C-ABI crate around it is also in venus (`core/bcn_wasm`); `~/Documents/venus_engine/core/bcn_wasm/build.sh` rebuilds both wasm files straight into `dxt/` and writes `tests/bcn-provenance.txt` (hashes, venus commit, rustc). **No codec source lives in this repo, and codec work happens in venus-bcn**; its output is byte-identical between the wasm and native aarch64 builds. The tests pin both files' bytes and their output. The binaries link Rust's std and the dlmalloc-rs allocator (MIT or Apache-2.0), credited on `/credits/`; they also embed source paths (`/venus/core/bcn/src/...`) as panic locations.
- `bcn-simd.wasm` is the same code built with `+simd128` (3× faster BC4/BC5 High, same bytes; a golden check holds them equal). `bcn-worker.js` picks it when `wasmSimdSupported()` (`shared/wasm.js`) validates a SIMD probe module, because the browser floor includes Safari 16.2–16.3, which predate WebAssembly SIMD.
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

`sdf/NOTES.md` is the design document for the algorithms (the Rust comments cite its sections) and records what was measured and why. `app.js` rasterizes the input, posts it to `sdf-worker.js` (module worker, one cancel flag per job) and draws the field and a CPU emulation of an SDF shader (`lib/preview.js`, the only processing left in JS). The generator is **`sdf.wasm` / `sdf-simd.wasm`** (venus_engine `core/sdf`, a faithful port of the former `lib/{edt,contours,two-field,msdf,msdf-ec,pipeline}.js`: every output bit-identical to the JS on the golden job matrix and on 512²/1024² shapes, stats included) driven by `lib/sdf-job.js`: `createSdf(bytes)` → `newJob(msg)` with `step(rows)` / `result()` / `free()`, and `runSdfJob(sdf, msg, {isCancelled, onProgress, yieldFn})`, the loop the worker runs. A job is mask → pad → capped-resolution EDT → 1-channel downsample, or the two-field (Green 2007 wedges), or the three-field (msdfgen port + error correction); the three-field texel loop runs 32 output rows per step, so progress now moves through it and a cancel lands within a step, and each texel tests only its grid cell's candidate edges (exact by construction: NOTES §5.5 / §8.9). The plain `eval_texel` stays in the crate as the reference the cell lists are tested against. Rebuild: `core/sdf_wasm/build.sh` in venus writes both files and `tests/sdf-provenance.txt`; then `jsc -m tests/run.js -- sdf` (expect only `sdf.*` / `job.*.meta` to move) and `--update`. `jsc -m tests/bench.js -- sdf` prints the timings.

## Ad slot

**Currently disabled** (September 2026): no tool page links `/ad/ad.css` or carries the `<!-- shared:ad -->` block. The slot's files stay in `ad/` so it can come back. To re-enable, add `<link rel="stylesheet" href="/ad/ad.css" />` after the `components.css` link and paste `ad/ad.html` directly under the header block on all three tool pages, then run the sync check above with `ad:ad/ad.html` included.

When enabled, it is an Amazon Associates card for the Technivorm Moccamaster (`https://amzn.to/4rgH0i2`, `rel="sponsored"`) directly under the header. Rules: the disclosure line stays with the slot, never show a price, and the photo is the author's own, served from `/ad/` so there is no third-party image request. The earlier README says the link is tracked outside this repo in `~/workspace/affiliate-audit/links.csv` under the slug `moccamaster`.
