# Tests

Golden-output regression tests for the DOM-free processing modules
(`sdf/lib`, `dxt/lib`, `normals/lib`, `font/lib`, `bake/lib`, `mesh/lib`, `rig/lib`, `shared/png.js`, `cli/`) and the wasm binaries they drive
(`dxt/bcn*.wasm`, `normals/heightfield*.wasm`, `sdf/sdf.wasm`, `font/font.wasm`, `bake/bake.wasm`, `bake/import.wasm`, `mesh/mesh.wasm`, read with
jsc's `readFile(path, 'binary')`; the bytes are pinned, and where a `-simd`
twin ships its output is held equal). There
is no Node on the dev machine, so they run under the JavaScriptCore shell that
ships with macOS:

```sh
alias jsc=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
jsc -m tests/run.js                # check everything (run from the repo root)
jsc -m tests/run.js -- sdf         # one page (`cli` counts as a page)
jsc -m tests/run.js -- --update    # re-capture tests/golden.json from the current code
jsc -m tests/bench.js -- normals   # timings per stage at 512/1024/2048 px (not a test)
jsc -m tests/bench.js -- sdf       # timings per mode at 1024/2048 px input
jsc -m tests/bench.js -- font      # timings per mode and em size on a real TTF (path optional)
jsc -m tests/bench.js -- mesh      # open, export and read-back of a generated 100k-triangle OBJ
jsc -m tests/bench.js -- anim      # the cycle fixture: open, the default and every-op exports, the suggested loop, 300 poses
jsc -m tests/tiny-ttf.js -- out.ttf   # writes the harness's generated test font (--ttc for two faces)
jsc -m tests/tiny-mesh.js -- dir/    # writes the harness's fixtures: the cube as FBX (seven variants), GLB and OBJ, and the two animated takes
```

`scenarios/<page>.js` feeds synthetic inputs through the page's lib functions
and returns named results; `run.js` fingerprints each (FNV-1a over the raw
bytes) and compares with `golden.json`. A mismatch throws, which is the only way
to get a non-zero exit code out of jsc. `api/<page>.js` is the flat import of
that page's lib modules, so anything under `*/lib/` that touches the DOM or the
network fails here first.

The goldens were first captured from the pre-refactor inline scripts, so a pass
means "numerically identical to the original single-file pages"; the
heightfield and sdf wasm modules were checked bit-for-bit against the
JavaScript they replaced before their digests were captured (2026-09-18). The JS digests depend on the
engine's `Math.pow`/`Math.exp`/`Math.sin` results: if a macOS update changes
them, confirm nothing else changed and re-capture with `--update`. The wasm
digests do not (wasm arithmetic is deterministic).

The font tests need no font file: `tinyTTF()` in `lib/harness.js` builds a
minimal TrueType (six glyphs, a kern table, real checksums) in memory, and
`tiny-ttf.js` writes it out for the venus crate's fixtures.

The mesh tests need no mesh file either: `tinyFBX()`, `tinyGLB()` and
`tinyOBJ()` build one unit cube (8 corners, 6 quads, a UV per quad corner, a
normal per face) as a binary FBX 7400, a GLB and an OBJ. `tinyFBX(options)`
grows the FBX around the same cube — `{ normals: false }`, `{ uvSets: 2,
colors: true }`, `{ skinned: true }` (two bones, weights that do not sum to 1,
a rotated and translated bind pose) and `{ hierarchy: true }` (the mesh's
model with a translation, pre-rotation and pivot under a rotated, scaled
parent) — so every variant welds to the same 24 vertices and their digests
read across. `tiny-mesh.js` writes all eight files out for the venus crate's
fixtures (`engine/mesh_export/tests/fixtures`), where the same `.mesh` digests
are pinned: the one byte gate the two repos share.

`scenarios/mesh.js` is where that gate lives on this side: its
`export.<fixture>.default` keys are the `.mesh` bytes of the eight fixtures
under the page's default controls, and the digest strings in `golden.json`
(`Uint8Array[len]:fnv1a`) are the ones venus's
`engine/mesh_export/tests/fixtures.rs` asserts on the same files natively.
Byte identity with `venus-mesh-tool` is that equality, not a claim. The rest
of the page's scenarios are the knobs, the engine's reader on the exported
bytes, the refusals, and the axis and report formatters the page and
`ico mesh` share.

The `cli` page is different in kind: `scenarios/cli.js` runs whole `ico ...`
invocations through the router against `memoryIO()` (the wasm and the input
files go in as a Map, every write comes back as one) and pins the bytes of the
files each one writes, along with stdout, stderr and the exit code. It ends with
the `*.parity` checks, which compare what the CLI wrote with the same job driven
straight off the page's own modules: those are the CLI's claim that its defaults
reproduce the page, and a changed page default fails them rather than silently
diverging. Timings are normalised out of the pinned text; everything else,
including the CLI's own deflate output, is deterministic.

jsc notes: `print()` instead of `console`, no `window`/`Blob`/`ImageData`/
`CompressionStream`/`TextDecoder`; `read()`/`writeFile()` resolve against the cwd, imports
against the importing file.
