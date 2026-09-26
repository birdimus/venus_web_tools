---
name: ico-bake
description: Bake normal, height, ambient occlusion, thickness and bent-normal maps from a high-poly mesh onto a low-poly mesh's UVs, headless, with the ico CLI. Reads OBJ, glTF, GLB, FBX and venus .mesh; MikkTSpace tangents; optional cage. Use whenever a detailed mesh has to become texture maps for a game-ready one.
---

# ico bake

High-to-low texture baking with the same baker as the Texture Baker on
icosahedra.com: `bake.wasm` (venus-bake: a SAH BVH, a MikkTSpace port bit-exact
to the reference, Sobol-sampled occlusion) driven by `bake/lib/bake-job.js`,
with `import.wasm` for FBX and `mesh/mesh.wasm` (the Mesh Importer's reader)
for a venus `.mesh`. The defaults are the page's controls, and the same
flags work natively as `venus-mesh-tool bake` in the venus engine.

## Command

```bash
ico bake <high> <low> [options]
ico bake --help             # the full flag table with defaults
```

- Maps: `--normal` (the default when none is named) `--height` `--ao`
  `--thickness` `--bent`, or `--all`. Each lands as `<low>-<map>.png` in
  `--out-dir` (default `.`).
- `--size 1024` or `--size 2048x1024` · `--aa 1|2|4` samples per texel axis ·
  `--padding 12` texels of dilation · `--bits 8|16` · `--[no-]dither`
- `--front 0.02 --back 0.02`: how far outside the low surface a ray starts and
  how far inside it still looks, as **fractions of the low mesh's bounding
  diagonal** (2%); `--units` makes these, `--ao-bias` and `--ao-limit` mesh units
- `--space tangent|object` · `--convention gl|dx` (tangent-space green up or down)
- `--cage <file>`: the low mesh pushed out, same triangles in the same order
  (any DCC's "push" or "shell" of the low mesh qualifies)
- `--[no-]smooth-projection` · `--[no-]conservative` · `--ignore-backface`
- Occlusion (AO, thickness and bent normals share them): `--ao-rays 64`
  `--ao-cone 162` `--ao-bias 0` `--ao-limit 0.1` (0: unlimited)
  `--ao-atten 1,0,0` `--ao-uniform` `--ao-allow-100` · `--seed N`
- `--json` prints the run summary (rays, texels hit and missed, height range,
  the resolved distances in mesh units, outputs) on stdout

## Operating rules

1. **Check the summary's `texelsMissed`.** A miss is a texel whose ray found
   nothing within front + back; it is filled by dilation, not baked. Raise
   `--front`/`--back`, or give a cage when one distance cannot fit the shape
   (deep concavities next to protrusions).
2. **Distances are relative by default.** `0.02` is 2% of the low mesh's
   diagonal whatever its units; pass `--units` to give mesh units, and read the
   resolved values back from the summary's `front` and `back`.
3. **Tangent space is MikkTSpace on the low mesh as loaded**, so the maps are
   right for any engine that computes MikkTSpace tangents from the same mesh
   (Unreal, Unity, Blender, glTF viewers). Decode with `B = sign · cross(N, T)`
   from the interpolated, unnormalised N and T. `--convention dx` for DirectX
   engines (Unreal, venus); `gl` for OpenGL-style ones (Unity, Blender, glTF).
4. **UVs matter.** The low mesh needs UVs in 0–1 without overlaps for a clean
   bake; the tool warns on stderr (no UVs, overlapping islands, triangles wound
   against their normals) but bakes anyway. Mirrored or stacked islands bake
   once, first triangle wins.
5. **Layered or double-sided high meshes**: closest hit wins, so a strap lying
   on a body bakes the strap. `--ignore-backface` skips flipped duplicate
   shells that face away from the ray.
6. **AO costs rays.** 64 rays at 1024² is ~67 M rays: seconds natively on every
   core, about a minute in wasm on one. Start at `--size 512 --ao-rays 32` to
   check framing.
   The result is deterministic: the same inputs and flags give the same bytes.
7. Errors go to stderr. Exit codes: 0 success · 1 usage error · 2 runtime failure.

## Examples

```bash
ico bake rock_high.obj rock_low.obj
ico bake rock_high.obj rock_low.obj --all --size 2048 --ao-rays 128 --out-dir maps/
ico bake statue.glb statue_low.glb --cage statue_cage.obj --convention dx --bits 16
ico bake hi.fbx lo.fbx --normal --ao --front 0.5 --back 0.1 --units --json
```
