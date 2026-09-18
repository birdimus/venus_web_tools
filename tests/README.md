# Tests

Golden-output regression tests for the DOM-free processing modules
(`sdf/lib`, `dxt/lib`, `normals/lib`) and the wasm binaries they drive
(`dxt/bcn*.wasm`, `normals/heightfield*.wasm`, read with jsc's `readFile(path,
'binary')`; both files' bytes are pinned and their outputs held equal). There
is no Node on the dev machine, so they run under the JavaScriptCore shell that
ships with macOS:

```sh
alias jsc=/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc
jsc -m tests/run.js                # check everything (run from the repo root)
jsc -m tests/run.js -- sdf         # one page
jsc -m tests/run.js -- --update    # re-capture tests/golden.json from the current code
jsc -m tests/bench.js -- normals   # timings per stage at 512/1024/2048 px (not a test)
```

`scenarios/<page>.js` feeds synthetic inputs through the page's lib functions
and returns named results; `run.js` fingerprints each (FNV-1a over the raw
bytes) and compares with `golden.json`. A mismatch throws, which is the only way
to get a non-zero exit code out of jsc. `api/<page>.js` is the flat import of
that page's lib modules, so anything under `*/lib/` that touches the DOM or the
network fails here first.

The goldens were first captured from the pre-refactor inline scripts, so a pass
means "numerically identical to the original single-file pages"; the
heightfield wasm was checked bit-for-bit against the JavaScript it replaced
before its digests were captured (2026-09-18). The JS digests depend on the
engine's `Math.pow`/`Math.exp`/`Math.sin` results: if a macOS update changes
them, confirm nothing else changed and re-capture with `--update`. The wasm
digests do not (wasm arithmetic is deterministic).

jsc notes: `print()` instead of `console`, no `window`/`Blob`/`ImageData`/
`CompressionStream`; `read()`/`writeFile()` resolve against the cwd, imports
against the importing file.
