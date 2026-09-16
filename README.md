# Normal Map Generator

A single-file web tool that turns a depth image into a normal map, with a live
lit preview — or estimates depth from a texture on-device and then generates
normals from that. Built phone-first; everything runs locally in the browser.

## Quick start

No build step. Serve the folder and open it (a static server is required for
the on-device AI depth model; plain `file://` works for depth-image input):

```sh
npx serve .
# or
python3 -m http.server 8000
```

Then open http://localhost:8000.

It also deploys as-is to GitHub Pages / Netlify / any static host.

## What it does

- **Depth image in** (grayscale) → full-resolution Sobel normals, clamp-to-edge
  sampling (no wrap artifacts at borders).
- **Texture/albedo image in** (optional) → used for the Lit preview, and as
  input to on-device monocular depth estimation.
- **Controls:** strength, smoothing (separable 3-tap blur passes), depth
  inversion, OpenGL (+Y) / DirectX (−Y) normal convention switch.
- **Preview:** WebGL viewport with a draggable light. Views: Lit / Normals /
  Depth / Texture.
- **Export:** normal map PNG at the depth image's original resolution; when
  depth was AI-estimated, a true 16-bit grayscale depth PNG (hand-rolled
  encoder, CRC-verified, with a `CompressionStream` → manual-zlib fallback).

## On-device depth estimation

Optional monocular depth from the texture input, via
[Depth Anything V2 Small](https://huggingface.co/onnx-community/depth-anything-v2-small)
running in the browser with
[`@huggingface/transformers`](https://cdn.jsdelivr.net/npm/@huggingface/transformers)
(pinned v4.2.0, loaded from jsDelivr):

- **WebGPU** when available (`fp16` if `shader-f16` is supported, else `fp32`),
  with automatic fallback to **WASM CPU** (`q8`) if WebGPU init fails.
- The model (~100 MB) downloads from Hugging Face on first use and is cached
  by the browser afterwards.
- Estimated depth is normalized to 16-bit, bilinearly upsampled to the texture
  resolution, and feeds the same Sobel pipeline and export path as a loaded
  depth image.

## Verified

- JS syntax clean; page serves as `text/html`.
- Sobel math checked against analytic cases: flat field → `(128, 128, 255)`;
  ramps tilt the correct way; invert flips; strength scales; OpenGL/DirectX
  green-channel conventions behave as labeled; no NaN/out-of-range output.
- 16-bit PNG export round-trips pixel-exact through an independent decoder
  (valid PNG signature, chunk CRCs, bit depth 16 / color type 0, invert flag
  honored) on both the `CompressionStream` and fallback paths.
- `@huggingface/transformers@4.2.0` resolves on jsDelivr; the
  `onnx-community/depth-anything-v2-small` repo contains the `fp32`, `fp16`,
  and `q8`-quantized ONNX files plus configs the app requests.

## Affiliate ad slot

A 728×90 leaderboard below the header (320×50 on mobile), styled like the
site. Currently filled with a single affiliate card for the Technivorm
Moccamaster (`https://amzn.to/4rgH0i2`, Amazon Associates, `rel="sponsored"`).

- The product photo is the author's own, inlined as a data URI
  (no third-party image request). Current creative: photo shown plain on the
  left of the slot (880×198 crop of the brewer's base, no overlay); copy sits
  on the site's solid panel. Source crops in the working copy under
  `img/affiliate/` (not deployed).
- No prices are shown in the ad (Amazon policy: never type prices manually).
- The required Associates disclosure
  ("As an Amazon Associate I earn from qualifying purchases.") sits directly
  under the slot.
- The affiliate URL is tracked in `~/workspace/affiliate-audit/links.csv`
  (slug `moccamaster`) and verified with `affiliate_audit.py`.

## Notes

- Depth Anything 3 is deliberately *not* used: V2 Small is the reliable
  phone-browser path today.
- Related reading: `papers/2d/INDEX.md` (Moreira et al. 2022 normal-map survey;
  Nikolov 2025 "Light the Sprite") and the sparkle/glint papers
  (Kneiphof & Klein 2025) in the author's graphics library.
