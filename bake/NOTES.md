# Bake: high-to-low texture baker, the plan

Written 2026-09-23 as the design the tool is built to, in the order it is
built. It follows the assessment of the prototype in
`examples/xnormal-web-ao/ASSESSMENT.md` (untracked), which holds the
measurements every number below comes from. Where building it corrected the
plan, the text below says so and **Status** lists it. Sections:

1. What ships
2. Conventions (the spec the code is written to)
3. Architecture: two backends, one contract
4. venus work: four crates
5. The page
6. Tests, CLI, API
7. Site integration
8. Order of work, and what is done when
9. Follow-ups, deliberately not in v1
10. Risks

---

## Status (2026-09-23)

Done: V1–V4, G1, G2, W0–W2, C, S. Everything is uncommitted, in both repos.

**FBX reader (2026-09-24)**: `import.wasm` and `mesh.wasm` no longer carry
`fbxcel-dom`; venus `core/mesh_import` reads binary and ASCII FBX 7.x with
its own reader (`fbx/` there; the crate has zero dependencies again), held
to the old one by a tree-equality gate over 695 files, dogHero's bytes and
this repo's goldens. `import.wasm` went from 465 KB to 338 KB. The §10 risk
line about fbxcel covering 7.4 only is history; the `/credits/` entry went
with the crate.

**`.mesh` input (2026-09-24, the first §9 item done)**: a venus `.mesh` loads
into any of the three slots. The worker fetches `mesh/mesh.wasm` (the Mesh
Importer's reader) the way it fetches `import.wasm` for FBX, reads the file
with the engine's own loader and moves the decoded arrays across; venus
stores v down and §2 has the baker v up, so v is flipped on the way in as
glTF's is (`meshFromVenus`). `loadMesh` in `lib/bake-job.js` is now the one
loader the worker, `ico bake` and `ico.bake()` share; the goldens hold a
`.mesh` cube's positions and UVs to the OBJ it came from (the normals come
back octahedral, so a bake from a `.mesh` is not bit-identical to one from
its source). No venus change.

**G2, as built**: not "the worker returns a G-buffer instead of maps" (§5.2)
but a *split job*: the wasm bakes each strip's one-ray maps as always and
leaves its samples in a G-buffer (16 f32 each), `kernels.wgsl` runs the
hemisphere estimator over it, and the planes go back into the same job,
which dilates and fills as always. The CPU can fill the same strips
(`fill_hemisphere`), and split + CPU fill writes the plain job's bytes, which
proves the G-buffer holds everything the estimator reads. `check.html` bakes
the test pairs both ways: AO and thickness identical, bent normals within
1 LSB, one texel in 262 144 a ray apart at 512² × 64 rays. The page's 1024²
AO + bent at 64 rays takes ~3 s against about a minute in wasm; what is left
is the wasm projection and the strip round trips (pipelining is the obvious
next step). The browser floor stays: the page bakes everything without
WebGPU, and CLAUDE.md says where the GPU path runs (§7 is superseded).

**G1, measured** (a throwaway WGSL port of `Bvh::closest` over the packed
nodes and slots `bake_high_nodes` / `bake_high_tris` export, on the 2.09 M
triangle heightfield, Apple Silicon GPU through Chrome's WebGPU, Metal 3):
incoherent hemisphere rays (cosine-weighted, reach 0.1 of the diagonal)
~200 M closest hits/s at 512² and 1024², 16 and 64 rays; coherent projection
rays 839 M/s at 2048²; every projection ray hit, within 2.2e-5 of the analytic
surface. One wasm thread does 0.95 M hemisphere and 1.41 M projection rays/s,
so the GPU is ~200× on AO, ten times the 20× §3 asked for: 1024² at 64 rays
goes from about 70 s to 0.35 s. §3 stands. Two WGSL constraints from the port:
WGSL may assume no infinities or NaNs, so the reciprocal direction clamps
zero components to ±1e-20 rather than sanitising NaNs as `slab` does; and a
dispatch dimension stops at 65 535 workgroups, so a 2048² grid of 64-wide
groups is dispatched in two dimensions.

**Checked against Blender** (5.2 LTS, Cycles, the same OBJ files, a
harness in the session scratchpad: an analytic heightfield, a sphere band
with a mirrored UV island, a displaced Suzanne Blender made). Green
direction, mirrored-UV handedness and row order agree (flipping any costs
5–43° median); AO matches Cycles' cosine-weighted AO with no bias. Two
defaults differed and were changed (2026-09-23): smooth projection now
averages the mesh's own normals (it recomputed area-weighted face normals:
13% of Suzanne's texels over 1°), and MikkTSpace runs on the triangles as
given in the baker and in venus's `mesh_tool` (the oriented variant flipped
the bitangent on triangles wound against their normals, and every engine
runs the reference as given; venus's assets were re-exported, only their
tangent lanes changing). Suzanne then agrees to median 0.000°, p99 0.03°,
and on every texel (max 0.54°) once the 97 where its UVs overlap go to the
same triangle: the raster keeps the first there, Cycles the last (the health
report counts them).
Venus also has analytic references now (`core/bake/tests/references.rs`).

What building it changed, each also corrected in place below:

- **The encoding is the exact inverse of the decode**, not `(n·T, n·B, n·N)`:
  the renderer decodes `normalize(x T + y B + z N)` with the interpolated,
  unnormalised N and T, so the baker encodes with the cross-product rows of
  that frame (`core/bake` `to_tangent`). Tangent- and object-space bakes then
  preview identically, which is the check the page makes easy.
- **Conservative samples move 1/32 texel inside their triangle.** The nearest
  point lies on an edge, and where the high mesh coincides with the low (a
  self-bake, a shared shell) the ray tied between the two triangles on that
  edge and the rounding picked one per texel: stripes along every island
  border. Found by baking Suzanne onto itself on the page.
- **No `bake-simd.wasm`**: `+simd128` measured no gain under jsc, as with
  `font.wasm`. `f32::min`/`max` cost 40% in wasm; `core/bake` uses
  compare-and-select `min2`/`max2`, bit-neutral where it is used.
- `core/bake` does not depend on `core/math` (its SIMD paths could order a dot
  product differently per target), and threads with `std::thread::scope`, not
  rayon: `bake_threads` writes the bytes `Job::step` writes.
- The page adds `orbit.js` (the camera the preview and the editor share; now
  `shared/orbit.js`, moved to be shared with the Mesh Importer, 2026-09-23) and
  needs no `lib/mesh-import.js` or `lib/testgeo.js`: import is in
  `bake-job.js`, the test pairs in the wasm (`bake_testgeo`). The worker
  protocol as built is in the site CLAUDE.md's `bake/` section.
- A step of `runBakeJob` is sized by the worst-case rays per row at the
  measured rate, not by the last step's time: rows outside the islands cost
  nothing, and time-based sizing grew a step to 16 rows of full AO before a
  cancel could land.
- `ico bake` has `venus-mesh-tool bake`'s flags (`--size N|WxH`, no
  `--simd`); both write to the current directory by default.
- Findings for venus: its UVs run v down, so its normal maps are DirectX
  convention (noted in `venus_common.hlsl`); 99.3% of the Unreal bench
  meshes' triangles are wound clockwise about their normals, so a CCW-front
  back-cull would cull them from outside (not yet checked on screen); FBX
  import is still the first mesh only, without node transforms.

## 1. What ships

`/bake/`: load a high-poly mesh, a low-poly mesh with UVs and optionally a
cage; bake normal (tangent or object space), height, ambient occlusion,
thickness and bent-normal maps onto the low mesh's UVs; preview the result
on the mesh; download 8- or 16-bit PNGs. Inputs are OBJ, glTF/GLB and FBX.
The same bake runs headless as `ico bake` and natively in venus as
`venus-mesh-tool bake`, and the golden suite proves the three write the same
bytes.

Alongside it, because the baker needs it and the engine needs it more:
venus's tangent generation becomes MikkTSpace (§4.1), and its mesh importers
move into a library crate the engine, the CLI and the wasm share (§4.2).

---

## 2. Conventions

Every one of these was wrong or unstated in the prototype. They are decided
here so the Rust, the WGSL, the page and the CLI are written to the same
sentence.

**Coordinates.** Meshes are used as loaded, in their own units; no axis
conversion in the baker (that is the importer's job, with the venus import
options). UV origin bottom-left, v up, so PNG row 0 is v = 1.

**Distances** (front, back, cage extrusion, AO bias and limit) are
*fractions of the low mesh's bounding-box diagonal*, shown in mesh units in
every readout, with a per-control override to type mesh units. Defaults:
front and back 0.02, cage extrusion 0.02, AO limit 0.1, AO bias 0.

**Projection ray.** Without a cage: origin `P + N·front`, direction `−N`,
length `front + back`, where N is the *projection normal*. With a cage:
origin `C + outD·front`, direction `−outD = −(C − P)/|C − P|`, length
`front + |C − P| + back`. The closest hit wins. No flip of the hit normal.
`ignoreBackface` culls triangles whose geometric normal faces along the ray;
off by default. A double-sided high mesh keeps its outward normal.

**Projection normal** = the low mesh's own normals averaged across
coincident positions (welded by position within 1e-6 of the diagonal), each
corner weighted by its angle, the default: the mesh's normal wherever it is
continuous and a softened edge across a hard one; or the mesh's own
normals as they are when `smoothProjection` is off, which keeps hard edges
hard. It moves the ray only, never the encoding. (Built until the Blender
comparison from area-weighted face normals, which sent rays elsewhere than
Blender's even on smooth meshes; see Status.)

**Encoding frame** = the mesh's own normal N, the MikkTSpace tangent T from
`core/mikktspace` (the reference on the triangles as given, as every engine
runs it) and `B = sign · cross(N, T)`, with N and T interpolated
across the triangle and B built from the interpolated pair at the texel; the
renderer's contract is the same expression per pixel, now in
`venus_common.hlsl` as `tangentToWorld` beside `decodeOctahedralTangent`.
Tangent-space output is the exact inverse of that decode (the cross-product
rows of the frame; `(n·T, n·B, n·N)` is only right for an orthonormal frame,
which the interpolated one is not); object space is the hit normal as-is.

**Height** = signed distance from the low surface to the hit along the ray,
positive outward, mapped so `−back → 0` and `+front → 1`; the result
reports the min and max actually hit.

**AO.** Cosine-weighted hemisphere sampling around the hit normal (the
importance-sampled estimator), `uniform` as the legacy alternative; spread
cone (default 162°); origin offset by `bias`; ray length `limit` (0 = the
scene); an occluding ray weighs `1 / (a0 + a1·d + a2·d²)` clamped to ≤ 1,
with `a0 ≥ 1` enforced; `allow100` off clamps a texel to `1 / rays`. No
jitter option and no cosine-weighting option: the first is a noise style and
the second double-weights the cosine sampler.

**Thickness** = AO cast inward (`−N` hemisphere) with the same controls.
**Bent normal** = the mean unoccluded direction, in the encoding frame.

**Sampling.** Per texel, a stratified (Sobol or R2) sequence rotated by a
hashed offset of `(x, y, jobSeed)`; `jobSeed` is a hash of the parameters
unless `--seed` is given. Deterministic on the CPU path; per-texel
reproducible on the GPU path.

**Texels.** The G-buffer samples the low mesh at texel centres; with
conservative coverage on (default), a texel any part of which a UV triangle
covers is baked from the nearest covered point, moved 1/32 texel inside the
triangle (see Status). Supersampling 2× / 4× is a regular n × n grid of
subsamples per texel, averaged, not a larger texture. Dilation pushes valid
texels outward `padding` texels (default 12); what remains is flat-filled
(flat normal, the height of the low surface itself, AO 1). Overlapping UV islands resolve by draw
order and are counted in the health report.

**Output.** Normal RGB, height and AO and thickness grey, bent normal RGB;
8-bit with the 4×4 Bayer dither `/normals/` uses, or 16-bit; the `/normals/`
Y-convention control (OpenGL +Y or DirectX −Y) for tangent space. File names
`<low>-<map>.png`.

**Progress** is in output rows, for both backends; a cancel lands within one
row strip on the CPU and one tile on the GPU.

---

## 3. Architecture: two backends, one contract

Measured on a plain Rust tracer (binned SAH, ordered traversal, no SIMD): one
wasm thread does 1.2 M closest-hit and 0.6 M AO any-hit rays/s on a
2 M-triangle mesh. One-ray maps are fine there (2048² normals in 3.5 s);
64-ray AO is 110 s at 1024² and 7.5 min at 2048². So:

- **CPU reference: `core/bake` → `bake/bake.wasm` in one module worker.**
  Defines the answer. Golden-tested under jsc, drives `ico bake`, drives the
  page's one-ray maps (normal, height) and is the fallback for the rest.
  Native, over rayon, it is `venus-mesh-tool bake`.
- **GPU accelerator: WebGPU compute, `bake/bake-gpu.js` + `bake/kernels.wgsl`,
  on the main thread**, for AO, thickness and bent normals. It takes the
  packed BVH and geometry the wasm built (one transfer out of the worker),
  uploads them as storage buffers, dispatches one tile of texels at a time
  with a fence between tiles (progress, cancel, no watchdog resets), and
  reads back into the same result layout the wasm produces. The kernels are
  ported function for function from the Rust: same traversal, sampler, RNG
  and estimator, in two languages rather than two designs. It runs wherever
  `navigator.gpu` exists, the way `normals/ai-depth.js` already picks WebGPU
  or WASM; without it the wasm path bakes AO with the status line saying so.
- **Equality**: the Rust tests fix the expected output on the test pairs;
  `bake/check.html` bakes the same pairs on both backends in a browser and
  asserts one-ray maps equal within float noise and AO maps within sampling
  noise at the same seeds. The suite's first browser test, run by hand.
- **Rendering on the page is WebGL2, hand-written**, like `/normals/` and
  `/font/`: the lit preview and the cage editor. No library. A WebGPU
  renderer would need a WebGL2 twin for the fallback path and would buy only
  a skipped readback that has to happen for the export anyway.

Dropped: the prototype's WebGL2 fragment-shader raycast. A third backend to
keep equal, for faster AO on Linux Chrome until its flag flips.

Not in v1 (§9): a wasm worker pool, the GPU driver inside the worker.

---

## 4. venus work

Four crates in `venus_engine/core/`, in this order; the first two are useful
to the engine on their own.

### 4.1 `core/mikktspace`

A clean Rust port of Mikkelsen's reference: per-face tangent and bitangent
normalised then weighted by corner angle, the four-rule grouping of faces
around a vertex (shared position, normal, uv; same orientation; edge
connected), the degenerate-face fix-up, and the sign. API: `generate(&[pos],
&[nrm], &[uv], &[idx]) -> Vec<[f32; 4]>` per corner, plus `split_vertices`
that returns the welded vertex list a mesh needs so every corner of a vertex
carries one frame (3.1% of corners on the Unreal asset set need it). The
`mikktspace` crate (the C translated, MIT/Apache-2.0) is the dev-dependency
oracle: a test asserts bit-equality on generated fixtures and a script runs
the same over a directory of real meshes. Then:

- `mesh_tool` uses it in place of `tangent.rs`; the importer splits vertices
  per the contract, checks winding against normals instead of trusting
  `flip_winding` (the Unreal exports were 98.6% wound against their normals),
  and reports the mixed-winding remainder.
- Existing `.mesh` assets are re-exported. The vertex format (`tangent_oct`
  with the sign in the MSB) does not change; no shader reads the lane yet.
- The decode contract of §2 goes into `venus_common.hlsl` as a function, so
  the first material to use it cannot get it wrong.

Why now: against the reference on 580 real meshes, venus's current tangents
are off by more than 5° on one corner in seven and arbitrary on one in
thirty. Every externally baked normal map decodes with that error today.

### 4.2 `core/mesh_import`

`obj_parser`, `fbx_parser`, `mesh_types` and the import options moved out of
`mesh_tool` (they depend only on `fbxcel-dom` and each other; only the
writer touches engine crates), plus a glTF/GLB reader. Output: positions,
normals, uvs (set 0), indices, names, and a health report (missing UVs,
degenerate triangles, zero-area UV triangles, split verts, winding against
normals, overlapping UV islands). `mesh_tool` becomes a thin binary over it.
`fbxcel-dom` builds for wasm32 (336 KB, checked).

### 4.3 `core/bake`

No dependencies beyond `core/math` (its NaN-safe slab test and ray-triangle
test) and the two crates above. Modules:

- `bvh`: binned SAH (16 bins, leaf ≤ 4), ordered traversal by child
  distance, closest-hit and any-hit; a packed layout (`nodes: [min, first |
  count, max, …]`, indexed triangles) that is also the GPU's.
- `raster`: the low mesh into a texel-centre G-buffer (position, projection
  normal, encoding frame, cage position), conservative coverage optional,
  island-overlap count.
- `project`: the ray of §2, cage or not.
- `kernels`: normal (tangent, object), height, ao, thickness, bent; each a
  function of the hit and the frame; `sampler` and `hash` beside them.
- `post`: supersample accumulation, dilation, flat fill, 8-bit dither.
- `job`: `new(params, meshes) → step(rows) → result() → free()` with a
  cancel flag, the same shape as `venus_sdf::Job`.
- `cage`: extrude along the projection normal, relax the displacement,
  validate (inside the high mesh by parity cast, behind the surface, too
  tangential), so the page and the CLI share it.
- `testgeo`: the analytic heightfield over a quad and the sphere over a
  cube, from the prototype; tests pin the angular error against the analytic
  normal (0.63° median at 96² / 64², as measured with the corrected ray).
- `venus-mesh-tool bake`: the native CLI over rayon, same flags as `ico bake`.

### 4.4 `core/bake_wasm`

The C ABI in the shape of `core/font_wasm`: a `#[repr(C)]` params struct
whose size the driver asserts, `bake_new_job`, `bake_step`, `bake_result`,
`bake_free`, error codes, and three extra entry points: `bake_build_high`
(returns the packed BVH and geometry buffers for the GPU path),
`bake_cage_*` (generate, validate) and `bake_import` (the importers, behind
a *second* module `bake/import.wasm`, so a page that only ever drops OBJs
does not fetch fbxcel's 336 KB until an FBX arrives). `build.sh` writes
`bake/bake.wasm`, `bake/import.wasm` and `tests/bake-provenance.txt` (no
SIMD twin: it measured no gain).

---

## 5. The page

### 5.1 Files

```
bake/
  index.html           the page; header and footer blocks; rail + two panes
  bake.css             only what is unique to this tool
  app.js               state, loading, the bake button, downloads
  bake-worker.js       one module worker: import.wasm + bake.wasm, one job at a time
  bake-gpu.js          WebGPU device, buffers, tiled dispatch, readback
  kernels.wgsl         the GPU kernels, fetched by bake-gpu.js
  preview-gl.js        WebGL2 lit preview of the low mesh with a baked map (now
                       shared/mesh-preview.js, with shared/orbit.js: moved to be
                       shared with the Mesh Importer, 2026-09-23)
  cage-editor.js       WebGL2 cage editor (orbit, pick, push-pull, nudge, inflate)
  check.html           both backends on the test pairs, by hand
  lib/
    bake-job.js        DOM-free driver of bake.wasm (shape of font/lib/font-job.js)
    mesh-import.js     DOM-free driver of import.wasm
    cage.js            offsets in the (T,B,N) frame, undo model, OBJ round trip
    testgeo.js         the two test pairs
  bake.wasm, bake-simd.wasm, import.wasm
```

Gone from the prototype: `png16.js` (`shared/png.js`), `mikktspace.js`,
`normals.js`, `obj.js`, `bvh.js`, `shaders.js`, `baker.js`. Kept in spirit:
`cage.js`, `testgeo.js`, `preview.js` → `preview-gl.js` (canonical pixels
through `setPixels`, correct row order, the GGX shader from
`normals/preview-gl.js`, colours through `tokenRGB`; since 2026-09-23
`shared/mesh-preview.js`, shared with the Mesh Importer), `viewport.js` →
`cage-editor.js` (same interaction; vertex colours from `--ok`, `--error`,
`--accent`), and the AO shader's structure as the seed of `kernels.wgsl`.

### 5.2 Worker protocol

```
in   { type:'import', jobId, name, bytes }                    bytes transferred
out  { type:'imported', jobId, mesh:{positions,normals,uvs,indices,names,health,diagonal} }
in   { type:'high', jobId, mesh }        builds the BVH; kept across bakes
out  { type:'highReady', jobId, tris, nodes, packed:{nodes,tris,verts} }   packed transferred out for the GPU
in   { type:'low', jobId, mesh, cage? }  frames, projection normals, G-buffer inputs
out  { type:'lowReady', jobId, frames, health }
in   { type:'cage', jobId, op:'generate'|'validate', params }
out  { type:'cageResult', jobId, positions | status }
in   { type:'bake', jobId, params, maps:['normal','height',…] }
out  { type:'progress', jobId, done, total }
     { type:'result', jobId, maps:{ normal:{rgba, float16?}, height:{…}, … }, elapsed, stats }
in   { type:'cancel' }
out  { type:'error', jobId, message }
```

`app.js` keeps pending jobs in a `Map` by `jobId`, as `/font/` does; a newer
`bake` supersedes an older one. A high mesh at least 4× smaller than the
previous one gets a fresh worker (wasm memory never shrinks).

The GPU path: `app.js` hands `packed` to `bake-gpu.js` once per high mesh;
for a bake it asks the worker for the G-buffer (`{type:'bake', gpu:true}`
returns the G-buffer instead of maps), dispatches the many-ray kernels on the
GPU, and merges the results into the same `maps` object. From the rest of
the page's point of view there is one `bake()`.

### 5.3 Layout

Workbench three-up (`--wb-cols` as `/normals/`):

- Rail **01 Meshes**: three `label.drop`s (high, low, cage), each showing
  the file, the triangle count and one health line in `.drop-copy small`
  (the first problem found: "no UVs", "3% overlapping islands", "wound
  against normals"); a `btn-ghost` **Load test pair** with a select.
- **02 Projection**: `.control` sliders for front and back in fractions of
  the diagonal with mesh-unit readouts (an `initRanges` formatter), a
  **Smooth projection normals** switch, the cage group: **Generate** with
  extrusion and relax passes, **Edit** (swaps the cage editor into pane B),
  **Validate** with a result line, **Import** / **Export** OBJ.
- **03 Maps**: a `.check` row per map (normal, height, AO, thickness, bent),
  each followed by its `.control-group` shown by `:has(:checked)`: normal
  has the space `.seg` (tangent / object) and the Y-convention `.seg` with
  the `/normals/` wording; AO and thickness share rays (select), spread
  cone, bias, limit, attenuation (three `.field`s), allow-100%.
- **04 Output**: size select (256–4096), AA `.seg` (off / 2× / 4×), padding
  slider, bit depth select, dither switch, `btn-primary btn-block` **Bake**,
  a `btn-grid` of per-map downloads enabled after a bake. Any control
  change after a bake sets `is-stale` on the stage and disables the
  downloads, as `/font/` does.
- Pane **A** (map): `.pane-head` with `.tabs` radios per baked map and a
  **Misses** toggle; `.stage` of stacked canvases switched by `:has()`, the
  `/normals/` pattern; `progress.progress`; `.statusbar` with the status
  ("BAKING AO · WEBGPU", "BAKING AO · WASM, SLOW WITHOUT WEBGPU", "DONE")
  and the numbers (size, high tris, rays/s, time).
- Pane **B** (3D): `.pane-head` with **Preview** / **Cage** radios; one
  `.stage` holding the two canvases; `.pane-body` with the preview's light
  and roughness controls, or the editor's mode `.seg` (push-pull / nudge),
  select-all / clear / undo `btn-xs` row and inflate slider; `.pane-foot`
  with the gesture hint.

Colours only through tokens; GL clear and vertex colours through
`tokenRGB()`; no inline style; radios and `:has()` for every switch that
does not feed logic.

---

## 6. Tests, CLI, API

**`tests/api/bake.js`** imports `bake/lib/*` and the three wasm files.
**`tests/scenarios/bake.js`** pins: the wasm bytes; every map on both test
pairs at 64² (normal in both spaces and both conventions, height, AO at 16
rays, thickness, bent), 8- and 16-bit; the heightfield's angular error as a
number; the cube's tangent frames against the oracle's values; conservative
vs centre coverage; dilation and flat fill; supersampling; the cage
generate / validate / OBJ round trip; cancellation mid-job; the simd build
equal to the base build; import of a generated OBJ, glTF and FBX fixture
(the FBX one from `tests/lib/harness.js`, in memory, like `tinyTTF()`); the
health report. **`tests/bench.js -- bake`**: rays/s per map at 512² / 1024² /
2048², BVH build time at 200 k / 2 M triangles.

**`cli/bake.js`**, spec-driven like the others:

```
ico bake <high> <low> [options]
  --cage <file>              cage mesh in the low mesh's vertex order
  --out-dir <dir>            where the default names land
  --normal --height --ao --thickness --bent   which maps (default: normal)
  --all
  --size 1024  --aa 1|2|4  --padding 12  --bits 8|16  --[no-]dither
  --front 0.02  --back 0.02  --units    (front/back/bias/limit in mesh units)
  --space tangent|object  --convention gl|dx
  --[no-]smooth-projection  --[no-]conservative  --ignore-backface
  --ao-rays 64  --ao-uniform  --ao-cone 162  --ao-bias 0  --ao-limit 0.1
  --ao-atten 1,0,0  --ao-allow-100
  --seed <n>  --json  --quiet  --[no-]simd
```

Defaults are the page's controls and `bake.parity` proves it, map by map.
`ico.bake({ high, low, cage }, opts)` in `api/ico.js` takes three named
inputs like `ico.dxt`'s slots. `llms.txt` gets the flag table (the
`llms.flags.bake` golden checks it), `cli/skills/ico-bake/SKILL.md` the
skill, `cli/lib/manifest.js` the three wasm files, `jsc -m tests/manifest.js`
the regenerated manifest.

---

## 7. Site integration

- `shared/header.html` gains **Bake**; paste into every page that carries
  the header and run the sync check; add `bake/index.html` to the check's
  file lists in CLAUDE.md.
- Landing card 05, `sitemap.xml`, `README.md` routes and layout, a CLAUDE.md
  section for `bake/`.
- `/credits/`: Möller and Trumbore, *Fast, Minimum Storage Ray-Triangle
  Intersection* (1997); Mikkelsen, *Simulation of Wrinkled Surfaces
  Revisited* (2008) and the `mikktspace` crate if it ships rather than
  serves as the oracle; Wald, *On fast Construction of SAH-based Bounding
  Volume Hierarchies* (2007); a line that the option set follows xNormal's
  manual by Santiago Orgaz (inspiration, no code); `fbxcel-dom`
  (MIT/Apache-2.0) in the compiled-code list; the Rust std / dlmalloc line
  extended to the new wasm files.
- Browser floor: keep the wasm path on the current floor; raise the stated
  floor to Chrome 113 / Safari 17 so the docs can say where the GPU path
  runs without caveats. The page must load and bake one-ray maps without
  WebGPU.

---

## 8. Order of work

Three tracks; V and G can start now, W after V4.

| step | what | done when |
|---|---|---|
| V1 | `core/mikktspace` + oracle test; `mesh_tool` on it with the split and winding checks; decode contract in `venus_common.hlsl`; assets re-exported | the oracle test is bit-equal on fixtures and the 580-mesh script; venus renders re-exported assets unchanged |
| V2 | `core/mesh_import` with glTF and the health report; `mesh_tool` thin | `mesh_tool` output is byte-identical before and after on its fixtures |
| V3 | `core/bake` with tests on the test pairs; `venus-mesh-tool bake` | the heightfield bakes at ≤ 0.7° median error; every kernel has a pinned test; a 2 M-tri AO at 1024² runs on all cores |
| V4 | `core/bake_wasm`, the three wasm files, `build.sh`, provenance | `bake/lib/bake-job.js` drives them under jsc; `tests/scenarios/bake.js` captures goldens |
| G1 | a throwaway WGSL closest-hit kernel over V3's packed layout, timed on the 2 M-tri heightfield | a rays/s number replaces the expectation; if it is under 20× one wasm thread, §3 is revisited before G2 |
| G2 | `kernels.wgsl` + `bake-gpu.js`; `check.html` | both backends agree on the test pairs within tolerance |
| W0 | `bake/lib/cage.js`, `testgeo.js` as modules; `preview-gl.js` and `cage-editor.js` reworked against the test pairs (no wasm needed yet) | the preview shows the prototype's canonical map the right way up on the cube |
| W1 | `index.html`, `bake.css`, `app.js`, `bake-worker.js` on V4 | a test pair bakes normal and height end to end on the page |
| W2 | AO, thickness, bent through G2 with the wasm fallback; downloads; stale handling | the status line names the backend; cancel works on both |
| C | `cli/bake.js`, `api/ico.js`, `llms.txt`, skill, manifest, parity goldens | `jsc -m tests/run.js` passes with `bake` and `cli` |
| S | §7 | the sync check prints 1 per block; credits updated |

---

## 9. Follow-ups, deliberately not in v1

- A wasm worker pool (`min(hardwareConcurrency, 6)`, row ranges, the packed
  BVH broadcast from the lead worker) for AO without WebGPU: 6× memory for
  a 6× speed-up on the fallback path only. Add if the fallback is used.
- The GPU driver inside the bake worker (needs `navigator.gpu` in workers
  everywhere the page runs).
- Swizzle (channel permutation and sign) as an export option.
- Curvature and cavity from the high mesh; vertex colour and position maps;
  several high meshes; a bake queue.
- A native GPU bake through the venus renderer.

---

## 10. Risks

- **GPU throughput is unmeasured** until G1. The plan assumes two orders of
  magnitude over one wasm thread; if it is one, AO at 2048² stays a
  progress-bar wait and the pool moves up from §9.
- **Vertex growth from the MikkTSpace split** on venus's assets is
  unmeasured (3.1% of corners on the Unreal set need it; the vertex count
  grows by less than that). Measure in V1.
- **Memory**: a 2 M-triangle high mesh is ~40 MB of BVH plus ~90 MB of
  geometry in wasm and again on the GPU; 8 M is the practical ceiling at
  default WebGPU limits, higher with `requiredLimits`.
- **fbxcel-dom** covers FBX 7.4 only, as `mesh_tool` does today.
- **The first browser test** (`check.html`) has no runner; it is a page and
  a checklist until the suite grows one.
