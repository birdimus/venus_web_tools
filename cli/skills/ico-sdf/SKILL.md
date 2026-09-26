---
name: ico-sdf
description: Generate a 1-, 2- or 3-channel signed distance field from a rasterized shape PNG, headless, with the ico CLI. Use when a task needs a distance field for a logo, icon or decal. For glyph atlases from a font file, use ico-font instead.
---

# ico sdf

Distance fields from a shape image, with the same generator as the SDF Generator
on icosahedra.com: `sdf.wasm` (venus-sdf) driven by `sdf/lib/sdf-job.js`. The
three-channel mode is the msdfgen port with its error correction.

## Command

```bash
ico sdf <input.png> [options]
ico sdf --help        # the full flag table with defaults
```

- `--chan 1|2|3` — 1 standard SDF (default), 2 convex corners (Green 2007),
  3 MSDF (sharp corners under magnification)
- `--size 64` output size on the long edge, in texels
- `--spread 16` distance range in output pixels
- `--pad 0` padding in output pixels; negative crops in
- `--threshold 128` alpha or luminance cutoff
- `--sign inside|outside` which side is positive (default inside)
- `--out <path>` (default `sdf-<chan>ch-<w>x<h>.png`) · `--out-dir <dir>`
- `--json` a summary on stdout: output size, edge and corner counts, and the
  three-channel mode's per-texel statistics

## Operating rules

1. **The input is a rasterized shape, not a font.** For glyph atlases use
   `ico font`, which evaluates the outline itself and is 1.5–3× more accurate
   than rasterizing first.
2. **Alpha wins where the image has it**, luminance otherwise. Feed a clean
   binary-ish mask; `--threshold` is the cutoff, not a soft ramp.
3. **`--spread` is a budget, not a quality knob.** It is the distance the field
   can represent: too small clips and the shape stops growing outward, too large
   wastes precision. It scales with the effect you want (outlines, glow) and
   with the on-screen size, not with the texture size.
4. **`--chan 3` for anything with corners** that will be magnified; `--chan 1`
   is smaller and enough for soft shapes and for distance effects.
5. **A crop stops one texel short of half the output size**, the same limit the
   page enforces; a deeper `--pad` is a usage error rather than an empty field.
6. Input is PNG (any bit depth or colour type, non-interlaced). Errors go to
   stderr. Exit codes: 0 success · 1 usage error · 2 runtime failure.

## Examples

```bash
ico sdf logo.png
ico sdf logo.png --chan 3 --size 256 --spread 8 --out logo-msdf.png
ico sdf icon.png --size 128 --pad 8 --threshold 160 --json
ico sdf decal.png --chan 2 --sign outside
```
