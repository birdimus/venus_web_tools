---
name: ico-font
description: Build an SDF, MSDF or MTSDF glyph atlas with metrics and kerning from a TTF, OTF or TTC, headless, with the ico CLI. Writes the atlas PNG, msdf-atlas-gen-compatible JSON and venus .font bytes. Use whenever text has to be rendered from a texture atlas.
---

# ico font

Glyph atlases straight from a font file, with the same generator as the Font
Atlas Generator on icosahedra.com: `font.wasm` (venus-font, ttf-parser plus the
msdfgen port) driven by `font/lib/font-job.js`. The layout JSON is
msdf-atlas-gen's shape, which most engine importers already read.

## Command

```bash
ico font <font.ttf> [options]
ico font --help             # the full flag table with defaults
ico font <f> --info         # face, metrics, glyph count, charset coverage; no atlas
ico font --list-charsets    # the charset presets and their sizes
```

- `--mode sdf|msdf|mtsdf` — 1, 3 or 4 channels (default msdf)
- `--em 48` glyph size in pixels per em · `--px-range 8` the shader's `pxRange`
- `--outline curves|raster` (default curves: the outline's own lines and Béziers)
  · `--raster-factor 4|8|12|16` for the raster path and the curve path's fallback
- `--charset latin` comma-separated presets (ASCII is always included)
  · `--chars "→←✓"` · `--ranges "U+2190-21FF,20AC"`
- `--padding 1` · `--atlas-max 2048` · `--pot` · `--y-origin bottom|top`
- `--face N` for a TrueType collection · `--weight 700` for an instance of a
  variable font (clamped to its axis, which `--info` prints; the outputs are
  named after it, 700 as Bold)
- `--png <path>` `--json <path>` (default `<font>-<mode>-<em>px.{png,json}`),
  `--font <path>` the venus `.font` bytes, `--all` to add them in SDF mode
- `--json-summary` prints the run summary on stdout (`--json` names the layout file)

## Operating rules

1. **Atlas and layout belong together.** The PNG is useless without the JSON's
   `planeBounds`/`atlasBounds`, and both are written unless you name only one.
2. **MSDF for UI and body text**, where corners must stay sharp under
   magnification; SDF when the renderer expects one channel or when the venus
   `.font` export is the target; MTSDF when a single texture has to carry both
   a sharp field and true alpha.
3. **`--px-range` is a contract with the shader**: the same number goes into
   `screenPxRange = max(1, pxRange · previewPx / pxPerEm)`. Raising `--em`
   without raising `--px-range` does not widen the usable distance range.
4. **Curves is the default and the accurate path.** A glyph whose contour
   overlaps itself cannot be signed from its edges and falls back to the raster
   path; the count is in the summary and in the JSON's `generator` block. A
   non-zero fallback count is worth reporting, not hiding.
5. **Charsets cost.** `--charset cjk_common` is ~21 000 code points: check
   `--info` first for coverage and glyph count, and expect a long run and a large
   atlas. Raise `--atlas-max` or lower `--em` when the run fails to fit.
6. **`--font` only exists in SDF mode**, because that is the only mode the venus
   `.font` writer takes.
7. WOFF is rejected: convert to TTF or OTF first. Errors go to stderr. Exit
   codes: 0 success · 1 usage error · 2 runtime failure.

## Examples

```bash
ico font Inter.ttf --info
ico font Inter.ttf --mode msdf --em 48
ico font Inter.ttf --mode sdf --em 64 --all --out-dir atlas/
ico font NotoSans.ttf --charset latin,greek,cyrillic --ranges "U+2190-21FF" --atlas-max 4096
ico font Fonts.ttc --face 2 --mode mtsdf --em 32 --json-summary
```
