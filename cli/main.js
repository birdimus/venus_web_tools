// nyx — the four icosahedra.com tools on the command line.
//
//   ./nyx.sh <tool> [options]         from anywhere (the launcher finds the repo)
//   jsc -m cli/main.js -- <tool> ...  from the repo root
//
// Each tool imports the page's own */lib/ modules and drives the same wasm
// binary the page loads, so there is nothing to keep in sync: a rebuilt wasm or
// an edited lib is picked up here on the next run. The dispatch is in
// lib/router.js and the host layer in lib/runtime.js; this file is the entry
// point those two meet at.

import { hostIO } from './lib/runtime.js';
import { main } from './lib/router.js';

await main(await hostIO());
