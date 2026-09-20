# Icosahedra Tool Suite

Static site for game-dev image tools (icosahedra.com, "NYX Graphics"). Everything runs in the browser; images never leave the tab.

## Routes
- `/` — Suite landing
- `/normals/` — Normal Map Generator (16-bit PNG in and out, 5-band detail EQ, AI depth via Depth Anything V2)
- `/dxt/` — BCn Texture Exporter (channel packing, BC1/3/4/5/7, DDS with mips)
- `/sdf/` — SDF Generator (1-channel SDF, 2-channel convex corners, 3-channel MSDF)
- `/font/` — Font Atlas Generator (TTF/OTF/TTC → SDF, MSDF or MTSDF glyph atlas, msdf-atlas-gen JSON, venus `.font`)
- `/credits/` — third-party notices and licenses (msdfgen port, AI depth model and runtime, papers, fonts)

## Layout
- `shared/` — design tokens, base and component CSS, self-hosted fonts, `ui.js`, canonical header and footer snippets
- `ad/` — the sponsored slot (CSS, canonical markup, photo); not linked from any page at the moment
- `<tool>/index.html`, `<tool>.css`, `app.js` — the page; `<tool>/lib/` — DOM-free processing modules
- `normals/vendor/`, `normals/models/` — the self-hosted AI depth runtime (Transformers.js, ONNX Runtime) and model (Depth Anything V2 Small, fp16 and q8), loaded on first use
- `cli/`, `nyx.sh` — the same four tools on the command line: `cli/` imports the pages' `lib/` modules and drives the same wasm, so nothing is copied (see `cli/README.md`)
- `tests/` — golden-output tests for the `lib/` modules, the wasm binaries and `cli/`; `bench.js` timings
- `dxt/bcn*.wasm`, `normals/heightfield*.wasm`, `sdf/sdf.wasm`, `font/font.wasm` — compiled Rust (venus_engine `core/bcn`, `core/heightfield`, `core/sdf`, `core/font`); each has a `tests/<name>-provenance.txt` and is rebuilt on purpose with `core/<name>_wasm/build.sh` in that repo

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

## Command line
The four tools also run headless, on jsc (or Node), for batch work and agents:

```sh
./nyx.sh --help                            # the tools and their flags
./nyx.sh normals height.png --all --out-dir out/
./nyx.sh dxt -a albedo.png --preset passthrough --psnr
./nyx.sh sdf logo.png --chan 3 --size 256
./nyx.sh font Inter.ttf --mode msdf --em 48
```

Each tool's defaults are its page's controls, and the golden suite checks that
the bytes match. Details and the differences that remain: `cli/README.md`.

## Deploy
Upload the contents of this directory to static hosting. No build step, no server required.
