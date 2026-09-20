---
name: nyx-dxt
description: Pack channels from up to four PNGs and compress to a BC1/BC3/BC4/BC5/BC7 DDS with mips, headless, with the nyx CLI. Use when a task needs a GPU-ready compressed texture, an ORM/mask atlas, or a PSNR check on a compression choice.
---

# nyx dxt

Channel packing and BCn compression, with the same pipeline as the BCn Texture
Exporter on icosahedra.com: `dxt/lib/pack.js` → `mips.js` → venus-bcn
(`bcn.wasm`) → `dds.js`. The DDS carries a DX10 header and is byte-identical to
the page's download.

## Command

```bash
nyx dxt -a <source.png> [-b/-c/-d <png>] [options]
nyx dxt --help            # the full flag table with defaults
nyx dxt --list-presets    # the preset table: format, channel layout, slot roles
```

- `-a -b -c -d` the four source slots; an unused slot reads as 0
- `--preset custom|ue-orm|unity-mask|bc5-normal|passthrough` layout, format and
  colour space in one
- `--map <out>=<slot>.<channel>[,invert][,black=n][,white=n][,gamma=f]`
  one output channel; repeatable; overrides the preset.
  `<slot>` is A–D, or `ONE`/`ZERO` for a constant; `<channel>` is R, G, B, A or
  `LUMA`. `--map R=A` is shorthand for `R=A.R`.
- `--format bc1|bc3|bc4|bc5|bc7` (default bc7) · `--quality fast|high` (default high)
- `--srgb` / `--no-srgb` — tags the DXGI format sRGB *and* filters the mips in
  linear light. BC1, BC3 and BC7 only.
- `--no-mips` writes the base level alone (mips are on by default)
- `--width` / `--height` (default: the first slot's size)
- `--dds <path>` (default `<source>-<format>.dds`) · `--png <path>` the packed RGBA
- `--psnr` decodes the base level back and reports PSNR over the channels the
  format actually stores
- `--json` a summary on stdout, including every mapping and the DXGI id

## Operating rules

1. **Pick the format by content, not by habit.** BC4 for a single mask or
   height channel, BC5 for tangent-space normal X/Y, BC7 for colour with alpha,
   BC1 for opaque colour where size matters, BC3 when BC7 is not supported.
2. **`--srgb` is for colour, never for data.** Roughness, metalness, AO, masks,
   normals and heights are linear. Tagging them sRGB changes both the mip
   filtering and how the GPU samples them.
3. **BC1 here always takes the opaque path** and never spends the 3-colour
   transparent index, so engines that sample BC1 alpha read the file correctly.
   Use BC3 or BC7 when alpha matters.
4. **Sources of different sizes are resampled** to the output size by the CLI's
   own filter, which is not the browser's canvas filter. A run where every
   source already matches is byte-identical to the page; one that resizes is
   not. Prefer resizing upstream when that matters.
5. **Use `--psnr` to justify a choice**, not to decorate the output: it is the
   cheap way to show that Fast is or is not good enough for a given texture.
6. Input is PNG (any bit depth or colour type, non-interlaced). Errors go to
   stderr. Exit codes: 0 success · 1 usage error · 2 runtime failure.

## Examples

```bash
nyx dxt -a albedo.png --preset passthrough --psnr
nyx dxt -a ao.png -b roughness.png -c metallic.png --preset ue-orm
nyx dxt -a normal.png --format bc5 --map R=A.R --map G=A.G --map B=ZERO --map A=ONE
nyx dxt -a height.png --format bc4 --map R=A.LUMA --no-mips --dds height-bc4.dds
nyx dxt -a mask.png --format bc7 --map R=A.R,black=12,white=240,gamma=1.7 --json
```
