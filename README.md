# Icosahedra Tool Suite

Static site for game-dev graphics tools (icosahedra.com, "ICO Graphics"). Everything runs in the browser; images and meshes never leave the tab.

## Routes
- `/` — Suite landing
- `/normals/` — Normal Map from Image (16-bit PNG in and out, 5-band detail EQ, AI depth via Depth Anything V2)
- `/dxt/` — BCn Texture Exporter (channel packing, BC1/3/4/5/7, DDS with mips)
- `/sdf/` — SDF from Mask (1-channel SDF, 2-channel convex corners, 3-channel MSDF)
- `/font/` — Font Atlas Generator (TTF/OTF/TTC → SDF, MSDF or MTSDF glyph atlas, msdf-atlas-gen JSON, venus `.font`)
- `/bake/` — Texture Baker (high + low mesh as OBJ, glTF, FBX or venus .mesh → normal, height, AO, thickness and bent-normal maps; MikkTSpace, cage editor, lit preview)
- `/mesh/` — Mesh Importer (FBX, OBJ, glTF or GLB → venus `.mesh`, byte-identical to `venus-mesh-tool`; six preview views, health report, `.mesh` viewer)
- `/anim/` — Animation Importer (a rig plus FBX takes → venus `.anim` clips, byte-identical to `venus-mesh-tool anim`: trim, a suggested loop, loop frame or crossfade, mirror, additive, root motion, events; the rig posed by the engine's own sampler; `.anim` viewer)
- `/rig/` — Rig Animator (pose a `.mesh` character, or the sample mannequin, with IK/FK handles; key it on a dope sheet and curves; save the `ico-clip`; bake the venus `.anim` and its FBX take through the same exporter as `/anim/`)
- `/cli/` — the tools without their interface: `ico.run` and `ico.<tool>` on the page for a browser, install instructions for a shell
- `/credits/` — third-party notices and licenses (msdfgen port, AI depth model and runtime, papers, fonts)

## Layout
- `shared/` — design tokens, base and component CSS, self-hosted fonts, `ui.js`, `mesh-preview.js` and `orbit.js` (the WebGL2 mesh preview and orbit camera the baker and the importer share), `cabi.js` (the C-ABI scaffolding their wasm drivers share), canonical header and footer snippets
- `ad/` — the sponsored slot (CSS, canonical markup, photo); not linked from any page at the moment
- `<tool>/index.html`, `<tool>.css`, `app.js` — the page; `<tool>/lib/` — DOM-free processing modules (`anim/` drives `mesh/lib/anim-job.js`, the animation half of `mesh/mesh.wasm`)
- `normals/vendor/`, `normals/models/` — the self-hosted AI depth runtime (Transformers.js, ONNX Runtime) and model (Depth Anything V2 Small, fp16 and q8), loaded on first use
- `cli/`, `ico.sh` — the same tools on the command line: `cli/` imports the pages' `lib/` modules and drives the same wasm, so nothing is copied (see `cli/README.md`)
- `api/ico.js` — the same CLI in a browser tab: `fetch` and base64 where `cli/lib/runtime.js` has `readFile` and `writeFile`, so `cli/` itself stays DOM-free and network-free. Loaded by `/cli/`, importable from any origin
- `tests/` — golden-output tests for the `lib/` modules, the wasm binaries and `cli/`; `bench.js` timings
- `dxt/bcn*.wasm`, `normals/heightfield*.wasm`, `sdf/sdf.wasm`, `font/font.wasm`, `bake/bake.wasm` + `bake/import.wasm`, `mesh/mesh.wasm` — compiled Rust (venus_engine `core/bcn`, `core/heightfield`, `core/sdf`, `core/font`, `core/bake` with `core/mesh_import` and `core/mikktspace`, `engine/mesh_export` + `engine/mesh_export_wasm` with `core/mesh_import`); each has a `tests/<name>-provenance.txt` and is rebuilt on purpose with that crate's `build.sh` in that repo (`core/<name>_wasm/`, `engine/mesh_export_wasm/`)

## Run
Serve the directory over HTTP (the pages are ES modules with workers, so `file://` will not work):

```sh
./serve.sh          # serves on http://localhost:8000 and opens the browser
./serve.sh --lan    # also reachable from a phone on the same network
```

## Test
No Node needed; macOS ships a JavaScript shell:

```sh
./serve.sh test     # = jsc -m tests/run.js
```

## Without the interface
The tools also run headless, for batch work and for agents — in a browser tab,
or on jsc (or Node) in a shell.

In a tab, which is what `/cli/` loads and what an agent with no shell uses:

```js
const { sdf, dxt, run } = await import('https://icosahedra.com/api/ico.js');
const out = await sdf(pngBase64, { chan: 3, size: 256 });
// out.file — the PNG, base64 · out.ok · out.json · out.stdout, out.stderr
await run('sdf in.png --chan 3', { 'in.png': bytes });   // or the command line itself
```

An option is its flag (`atlasMax: 4096` is `--atlas-max 4096`, `simd: false` is
`--no-simd`), and the tool rejects what it does not know, so there is no second
flag table to keep.

In a shell:

```sh
./ico.sh --help                            # the tools and their flags
./ico.sh normals height.png --all --out-dir out/
./ico.sh dxt -a albedo.png --preset passthrough --psnr
./ico.sh sdf logo.png --chan 3 --size 256
./ico.sh font Inter.ttf --mode msdf --em 48
./ico.sh bake rock_high.obj rock_low.obj --all --size 2048
./ico.sh mesh dog.fbx --scale 0.1
```

Each tool's defaults are its page's controls, and the golden suite checks that
the bytes match — through both routes. Details and the differences that remain:
`cli/README.md`; `llms.txt` carries the full flag table, for agents.

## Deploy
Upload the contents of this directory to static hosting. No build step, no server required.
