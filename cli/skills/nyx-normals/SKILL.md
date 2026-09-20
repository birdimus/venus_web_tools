---
name: nyx-normals
description: Generate tangent-space normal maps, processed height views and cavity AO from a height or depth PNG, headless, with the nyx CLI. Use when a task needs a normal map from a heightfield or depth image, or when comparing GL and DirectX green-channel conventions.
---

# nyx normals

Normal, height and cavity-AO maps from a height or depth image, with the same
pipeline as the Normal Map Generator on icosahedra.com: `heightfield.wasm`
driven by `normals/lib/heightfield.js`. The defaults are the page's controls, so
a default run writes what the page's download button writes.

## Command

```bash
nyx normals <depth.png> [options]
nyx normals --help          # the full flag table with defaults
```

Outputs (with no output flag, the normal map goes to `<input>-normal-<gl|dx>.png`):

- `--out-dir <dir>` where the default names land (it must already exist)
- `--all` normal, height and AO, plus the 16-bit height when the input has it
- `--normal <path>` · `--normal16 <path>` · `--height <path>` · `--height16 <path>` · `--ao <path>`

Controls, all matching the page's sliders:

- `--black 0` `--white 100` `--gamma 1` — levels, in percent
- `--sharpen 0` unsharp amount · `--smooth 1` gaussian sigma in px · `--invert`
- `--power 1` overall height as the page's ×gain
- `--eq 2,2,2,2,2` the five band gains, finest to low (×2 is the reference)
- `--convention gl|dx` OpenGL +Y or DirectX −Y
- `--no-dither` turns off the 4×4 Bayer dither (on by default)
- `--ao-intensity 1`

`--json` prints a summary (dimensions, EQ radii, band energies, every file
written) on stdout; `--quiet` silences the progress lines on stderr.

## Operating rules

1. **Input is PNG.** Any bit depth or colour type, non-interlaced. A 16-bit PNG
   keeps full precision; anything else becomes 8-bit luminance, exactly as on
   the page. There is no JPEG or WebP decoder here.
2. **`--height16` needs 16-bit input.** It exports the *input* depth, not the
   processed height, which is what the page's button does; on an 8-bit file
   there is nothing extra to write and the run stops with a usage error.
3. **The EQ radii adapt to the image** (4 px up to the short edge / 8), so the
   same `--eq` gains mean different cutoffs at different sizes. `--json` reports
   the radii actually used.
4. **`--convention` picks the green channel's sign**, not a flip after the fact:
   pass `dx` for Unreal/DirectX-style maps rather than inverting the file later.
5. **No AI depth.** The page's "Generate depth" button is a WebGPU/ONNX runtime
   in the tab and has no CLI equivalent. Supply a depth image.
6. Errors go to stderr. Exit codes: 0 success · 1 usage error · 2 runtime failure.

## Examples

```bash
nyx normals height.png
nyx normals depth16.png --all --out-dir out/ --convention dx
nyx normals rock.png --smooth 2 --sharpen 0.6 --eq 3,2.5,2,1.5,1 --power 1.8 --json
nyx normals plate.png --normal16 plate-normal-16.png --ao plate-ao.png
```
